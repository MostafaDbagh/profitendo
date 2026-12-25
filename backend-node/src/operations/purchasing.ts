import { invoiceDiscount, invoiceDiscountSql } from './invoice-discount.js';
import {discountLines,receiptDiscount} from './receipt-discount.js';
import {FinanceService} from '../finance/service.js';
import { nextPurchaseReference, purchaseReference } from './purchase-reference.js';
import {post} from '../books/post.js';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import { Prisma } from '../generated/prisma/client.js';
import {supplierActivity} from '../finance/supplier-balances.js';
import { ownerPinStatus, requireBusiness } from '../businesses/access.js';
import { requireAssignedLocation, requireLocation } from '../locations/access.js';
import { billingState } from '../billing/entitlements.js';
import { ApiError } from '../errors.js';
import { convertPack } from '../catalogue/packs.js';
import type { DocumentInput, DocumentPatch, InventoryDocumentInput } from './contracts.js';
import {checked,currencyDigits,roundedLineValue} from '../sales/money.js';
import { fixed, scaled } from './decimal.js';
import { postReceiptStock } from './inventory.js';
const details={lines:true,plannedItems:{orderBy:{position:'asc' as const}}} as const;
type Doc=Prisma.PurchaseDocumentGetPayload<{include:typeof details}>;
type PlanInput=Extract<DocumentInput,{plannedItems:unknown}>;
type PlanPatch=Extract<DocumentPatch,{plannedItems:unknown}>;
type BusinessAccess=Awaited<ReturnType<typeof requireBusiness>>;
const conflict=()=>new ApiError(409,'REVISION_CONFLICT','Reload before saving');
const stateError=()=>new ApiError(409,'DOCUMENT_STATE','This action is not available for the current document status');
// A receipt with omitted legacy terms is unpaid too. Only CASH settles on posting.
function requireReceiptSupplier(kind:string, terms:string|null|undefined, supplierId:string|null|undefined) {
 if(kind==='RECEIPT' && terms!=='CASH' && !supplierId)
  throw new ApiError(422,'CREDIT_SUPPLIER_REQUIRED','Choose a supplier for credit purchases');
}
// Keep the exact extensions for export. Amounts payable are rounded once
// per line, with the same precision as receipt posting and settlement.
function invoiceTotal(doc:Doc){
 const digits=currencyDigits(doc.currency);
 return doc.lines.reduce((sum,l)=>
   sum+(l.netAmount?scaled(l.netAmount.toFixed(4)):roundedLineValue(scaled(l.baseQuantity.toFixed(4)),scaled(l.unitCost.toFixed(4)),digits)),0n);
}
const present=async (tx:Tx,doc:Doc,cost:boolean)=>{
 const additional=cost && doc.status==='COMPLETED' && doc.kind==='RECEIPT'
   ? await invoiceDiscount(tx,doc.businessId,doc.id) : 0n;
 const total=cost && doc.locationId ? invoiceTotal(doc)-additional : 0n;
 return {
 ...doc,reference:purchaseReference(doc),shortReference:undefined,requestHash:undefined,clientKey:undefined,
 documentDate:doc.documentDate.toISOString().slice(0,10),
 ...(cost&&doc.locationId?{
   discount:fixed(receiptDiscount(doc.lines,doc.currency)+additional),
   ...(additional?{invoiceDiscount:fixed(additional)}:{}),
   invoiceTotal:fixed(total),
   totalValue:fixed(additional?total*10000n:doc.lines.reduce((sum,l)=>sum+(l.netAmount?scaled(l.netAmount.toFixed(4))*10000n:scaled(l.baseQuantity.toFixed(4))*scaled(l.unitCost.toFixed(4))),0n),8)}:{}),
 plannedItems:doc.plannedItems.map(item=>({...item,quantity:item.quantity.toFixed(4),receivedQuantity:item.receivedQuantity.toFixed(4)})),
 lines:doc.lines.map(({unitCost,originalUnitCost,netAmount,...l})=>({...l,factor:l.factor.toFixed(4),quantity:l.quantity.toFixed(4),baseQuantity:l.baseQuantity.toFixed(4),receivedQuantity:l.receivedQuantity.toFixed(4),...(cost?{...(originalUnitCost?{originalUnitCost:originalUnitCost.toFixed(4)}:{}),unitCost:unitCost.toFixed(4),lineTotal:netAmount?.toFixed(8)??fixed(scaled(l.baseQuantity.toFixed(4))*scaled(unitCost.toFixed(4)),8)}:{})}))
 };
};
async function entitled(tx:Tx,businessId:string){if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','Active subscription required');}
function checkPlanAccess(access:BusinessAccess,doc:{actorId:string}){
 if(!access.permissions['locations.all']&&access.user.id!==doc.actorId)throw new ApiError(404,'NOT_FOUND','Purchase order not found');
}
// Only the existing payments audience may see that an old cash receipt
// has an open balance. Scope the lookup to the authorized page of receipts.
async function unassignedCash(tx:Tx, access:BusinessAccess, rows:Pick<Doc,'id'|'kind'|'status'|'paymentTerms'|'supplierId'>[]){
 const {enabled,unlockedUntil}=ownerPinStatus(access);
 if(!access.permissions['payments.view'] || !access.permissions['catalogue.cost'] ||
    (enabled && (!unlockedUntil || unlockedUntil<=new Date()))) return;
 const ids=rows.filter(r=>r.kind==='RECEIPT' && r.status==='COMPLETED' && r.paymentTerms==='CASH' && !r.supplierId).map(r=>r.id);
 if(!ids.length)return;
 const activity=await supplierActivity(tx,access.business.id,ids);
 return (id:string,invoice:string)=>{
  if(!ids.includes(id))return;
  const {outstanding,refundDue}=activity(id,scaled(invoice));
  if(outstanding || refundDue)return {unassignedBalance:true};
 };
}
export class PurchasingService{
 constructor(readonly auth:AuthService){}
 async read(ctx:AuthContext,businessId:string,id:string){
  return this.auth.transaction(async tx=>{
   const businessAccess=await requireBusiness(this.auth,tx,ctx,businessId,'purchasing.view');
   const doc=await tx.purchaseDocument.findFirst({where:{businessId,id},include:details});
   if(!doc)throw new ApiError(404,'NOT_FOUND','Document not found');
   if(!doc.locationId)checkPlanAccess(businessAccess,doc);
   const access=doc.locationId?await requireAssignedLocation(tx,businessAccess,doc.locationId,false):businessAccess;
   const result=await present(tx,doc,access.permissions['catalogue.cost']);
   const flag=await unassignedCash(tx,access,[doc]);
   return {...result,...(result.invoiceTotal && flag?.(doc.id,result.invoiceTotal))};
  });
 }
 async list(ctx:AuthContext,businessId:string,query:{page:number;kind:'ALL'|'ORDER'|'RECEIPT';locationId?:string;supplierId?:string;status?:string;includeValues?:'true';reference?:string;from?:string;to?:string}){
  return this.auth.transaction(async tx=>{
   const access=await requireBusiness(this.auth,tx,ctx,businessId,'purchasing.view');
   if(!access.permissions['locations.view'])throw new ApiError(403,'FORBIDDEN','Location access required');
   if(query.locationId)await requireAssignedLocation(tx,access,query.locationId,false);
   const where:Prisma.PurchaseDocumentWhereInput={businessId,...(query.kind==='ALL'?{}:{kind:query.kind}),...(query.locationId?{locationId:query.locationId}:{}),...(query.supplierId?{supplierId:query.supplierId}:{}),...(query.status?{status:query.status}:{}),...(access.permissions['locations.all']?{}:{OR:[{location:{assignments:{some:{businessId,membershipId:access.membership.id}}}},{locationId:null,actorId:access.user.id}]} )};
   if(query.reference){
     // Match the displayed reference literally, retaining the location access OR above.
     const match={contains:query.reference.replace(/[\\%_]/g,'\\$&'),mode:'insensitive' as const};
     where.AND=[{OR:[{shortReference:match},{shortReference:null,reference:match}]}];
   }
   // Supplier document dates are calendar dates, independent of posting time.
   if(query.from||query.to)where.documentDate={
     ...(query.from && {gte:new Date(query.from)}),
     ...(query.to && {lte:new Date(query.to)}),
   };
   const rows=await tx.purchaseDocument.findMany({where,skip:(query.page-1)*25,take:25,orderBy:[{createdAt:'desc'},{id:'desc'}]});
   const items=rows.map(({requestHash,clientKey,...row})=>({...row,reference:purchaseReference(row),shortReference:undefined,documentDate:row.documentDate.toISOString().slice(0,10)}));
   const result={page:query.page,pageSize:25,total:await tx.purchaseDocument.count({where}),items};
   if(!query.includeValues||!access.permissions['catalogue.cost'])return result;

   const currencies=await tx.purchaseDocument.groupBy({by:['currency'],where});
   const digits=currencies.length?Prisma.sql`CASE d.currency ${Prisma.join(currencies.map(row=>
     Prisma.sql`WHEN ${row.currency} THEN ${currencyDigits(row.currency)}::int`),' ')} END`:Prisma.sql`2`;
   // Aggregate once per receipt before subtracting its invoice-only discounts.
   const amounts=Prisma.sql`CROSS JOIN LATERAL (
     SELECT SUM(COALESCE(line.net_amount,line.base_quantity * line.unit_cost)) AS value,
            SUM(COALESCE(line.net_amount,ROUND(line.base_quantity * line.unit_cost,${digits}))) AS invoice,
            ${invoiceDiscountSql} AS discount
     FROM purchase_lines line WHERE line.business_id=d.business_id AND line.document_id=d.id
   ) amounts`;
   const value=Prisma.sql`CASE WHEN amounts.discount > 0 THEN amounts.invoice - amounts.discount ELSE amounts.value END`;
   const ids=items.filter(row=>row.locationId).map(row=>row.id);
   const values=ids.length?await tx.$queryRaw<{id:string;value:string;invoice:string}[]>`
     SELECT d.id, (${value})::numeric(38,8)::text AS value,
            (amounts.invoice - amounts.discount)::numeric(38,4)::text AS invoice
     FROM purchase_documents d ${amounts}
     WHERE d.business_id=${businessId}::uuid AND d.id=ANY(${ids}::uuid[])`:[];
   const valueById=new Map(values.map(row=>[row.id,row]));
   const flag=await unassignedCash(tx,access,rows);

   const includesCompletedReceipts=query.kind!=='ORDER'&&(!query.status||query.status==='COMPLETED');
   // Keep each receipt lookup on the composite index even before PostgreSQL
   // has collected statistics for a newly populated business.
   const purchaseTotals=includesCompletedReceipts?await tx.$queryRaw<{currency:string;value:string;invoice:string}[]>`
     SELECT d.currency, SUM(${value})::numeric(38,8)::text AS value,
            SUM(amounts.invoice - amounts.discount)::numeric(38,4)::text AS invoice
     FROM purchase_documents d ${amounts}
     WHERE d.business_id=${businessId}::uuid AND d.kind='RECEIPT' AND d.status='COMPLETED'
       ${query.reference?Prisma.sql`AND strpos(lower(coalesce(d.short_reference,d.reference)), lower(${query.reference}::text)) > 0`:Prisma.empty}
       ${query.from?Prisma.sql`AND d.document_date >= ${query.from}::date`:Prisma.empty}
       ${query.to?Prisma.sql`AND d.document_date <= ${query.to}::date`:Prisma.empty}
       ${query.supplierId?Prisma.sql`AND d.supplier_id=${query.supplierId}::uuid`:Prisma.empty}
       ${query.locationId?Prisma.sql`AND d.location_id=${query.locationId}::uuid`:Prisma.empty}
       ${access.permissions['locations.all']?Prisma.empty:Prisma.sql`AND EXISTS (
         SELECT 1 FROM location_assignments a WHERE a.business_id=d.business_id
           AND a.location_id=d.location_id AND a.membership_id=${access.membership.id}::uuid)`}
     GROUP BY d.currency ORDER BY d.currency`:[];
   return {...result,
     items:items.map(row=>row.locationId?{...row,...flag?.(row.id,valueById.get(row.id)?.invoice??'0'),totalValue:valueById.get(row.id)?.value??'0.00000000',invoiceTotal:valueById.get(row.id)?.invoice??'0.0000'}:row),
     invoiceTotals:purchaseTotals.length?purchaseTotals.map(({currency,invoice})=>({currency,value:invoice})):[{currency:access.business.baseCurrency,value:'0.0000'}],
     purchaseTotals:purchaseTotals.length?purchaseTotals.map(({currency,value})=>({currency,value})):[{currency:access.business.baseCurrency,value:'0.00000000'}],
   };
  });
 }
 private async lines(tx:Tx,businessId:string,input:InventoryDocumentInput['lines'],cost:boolean,existing?:Doc){
  const products=await tx.product.findMany({where:{businessId,id:{in:input.map(l=>l.productId)}},include:{barcodes:true}});
  const packIds=input.flatMap(l=>l.packId?[l.packId]:[]);
  const packs=packIds.length?await tx.productPack.findMany({where:{businessId,id:{in:packIds},retiredAt:null}}):[];
  const productById=new Map(products.map(p=>[p.id,p])),packById=new Map(packs.map(p=>[p.id,p]));
  const previous=new Map(existing?.lines.map(l=>[l.productId,l]));
  const output=[];
  for(const line of input){
   const product=productById.get(line.productId);
   if(!product)throw new ApiError(404,'PRODUCT_NOT_FOUND','Product not found');
   if(!product.active)throw new ApiError(409,'PRODUCT_INACTIVE','Product inactive');
   if(line.unitCost!==undefined&&!cost)throw new ApiError(403,'FORBIDDEN','Cost permission required');
   const pack=line.packId?packById.get(line.packId):null;
   if(line.packId&&pack?.productId!==product.id)throw new ApiError(404,'PACK_NOT_FOUND','Pack not found');
   const factor=pack?.baseQuantity.toFixed(4)??'1.0000';
   const old=previous.get(line.productId);
   if(line.unit!==undefined&&line.unit!==product.unit&&line.unit!==old?.unit)
    throw new ApiError(409,'RECEIPT_UNIT_CHANGED','Review quantities after a unit change');
   output.push({businessId,plannedItemId:line.plannedItemId,productId:product.id,sku:product.sku,name:product.name,unit:line.unit??old?.unit??product.unit,barcodes:product.barcodes.map(b=>b.value),
    packName:pack?.name??null,factor,quantity:line.quantity,baseQuantity:convertPack(line.quantity,factor),
    unitCost:line.unitCost??old?.originalUnitCost?.toFixed(4)??old?.unitCost.toFixed(4)??product.purchasePrice.toFixed(4)});
  }
  return output;
 }
 private async order(tx:Tx,businessId:string,orderId:string|undefined|null,supplierId:string|null|undefined,locationId:string,lines:{productId:string;baseQuantity:string;plannedItemId?:string|null}[],access:BusinessAccess){
  if(!orderId){
   if(lines.some(line=>line.plannedItemId))throw new ApiError(422,'ORDER_MISMATCH','Link planned items to their purchase order');
   return null;
  }
  const order=await tx.purchaseDocument.findFirst({where:{id:orderId,businessId,kind:'ORDER'},include:details});
  if(!order)throw new ApiError(404,'NOT_FOUND','Purchase order not found');
  if(!order.locationId)checkPlanAccess(access,order);
  if((order.supplierId&&order.supplierId!==supplierId)||(order.locationId&&order.locationId!==locationId))
   throw new ApiError(422,'ORDER_MISMATCH','Supplier and location must match the order');
  if(!['OPEN','PARTIAL'].includes(order.status))throw stateError();
  const used=new Set<string>();
  for(const line of lines){
   const planned=order.locationId
    ?order.lines.find(l=>l.productId===line.productId&&!line.plannedItemId)
    :order.plannedItems.find(item=>item.id===line.plannedItemId);
   const quantity=planned&&('baseQuantity' in planned?planned.baseQuantity:planned.quantity);
   if(!planned||!quantity||used.has(planned.id)||scaled(line.baseQuantity)>scaled(quantity.toFixed(4))-scaled(planned.receivedQuantity.toFixed(4)))
    throw new ApiError(409,'ORDER_QUANTITY_EXCEEDED','Receipt exceeds remaining order quantity');
   used.add(planned.id);
  }
  return order;
 }
 private async savePlan(tx:Tx,ctx:AuthContext,businessId:string,input:PlanInput|PlanPatch,doc?:Doc){
  const access=await requireBusiness(this.auth,tx,ctx,businessId,'purchasing.manage');
  if(!access.permissions['purchasing.view'])throw new ApiError(403,'FORBIDDEN','Purchasing view permission required');
  const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  if('clientKey' in input){
   const prior=await tx.purchaseDocument.findUnique({where:{businessId_clientKey:{businessId,clientKey:input.clientKey}},include:details});
   if(prior){
    if(prior.locationId||prior.requestHash!==hash)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Request key already used');
    checkPlanAccess(access,prior);
    return present(tx,prior,false);
   }
  }
  if(doc){
   checkPlanAccess(access,doc);
   if(doc.status!=='DRAFT')throw stateError();
   if(!('revision' in input)||doc.revision!==input.revision)throw conflict();
  }
  await entitled(tx,businessId);
  const supplier=input.supplierId?await tx.supplier.findFirst({where:{id:input.supplierId,businessId,active:true}}):null;
  if(input.supplierId&&!supplier)throw new ApiError(409,'SUPPLIER_INACTIVE','Choose an active supplier');
  const id=doc?.id??randomUUID();
  const fields={supplierId:supplier?.id??null,supplierName:supplier?.name??'',documentDate:new Date(input.documentDate),notes:input.notes};
  if(doc&&'revision' in input){
   const updated=await tx.purchaseDocument.updateMany({where:{id,businessId,revision:input.revision,status:'DRAFT'},data:{...fields,revision:{increment:1}}});
   if(!updated.count)throw conflict();
   await tx.purchasePlanItem.deleteMany({where:{businessId,documentId:id}});
  }else if('clientKey' in input){
   await tx.purchaseDocument.create({data:{...fields,id,businessId,kind:'ORDER',reference:await nextPurchaseReference(tx,businessId,'ORDER'),clientKey:input.clientKey,requestHash:hash,
    locationName:'',currency:access.business.baseCurrency,actorId:ctx.user.id,actorName:ctx.user.name}});
  }
  await tx.purchasePlanItem.createMany({data:input.plannedItems.map((item,position)=>({...item,position,businessId,documentId:id}))});
  await tx.authAudit.create({data:{businessId,userId:ctx.user.id,action:doc?'purchase.updated':'purchase.created',targetId:id,changes:{kind:'ORDER'}}});
  return present(tx,await tx.purchaseDocument.findUniqueOrThrow({where:{id},include:details}),false);
 }
 async create(ctx:AuthContext,businessId:string,input:DocumentInput,retry=true):ReturnType<typeof present>{
  try{return await this.auth.transaction(async tx=>{
   if('plannedItems' in input)return this.savePlan(tx,ctx,businessId,input);
   const access=await requireLocation(this.auth,tx,ctx,businessId,input.locationId,input.kind==='ORDER'?'purchasing.manage':'receiving.create');
   if(!access.permissions['purchasing.view'])throw new ApiError(403,'FORBIDDEN','Purchasing view permission required');
   const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
   const previous=await tx.purchaseDocument.findUnique({where:{businessId_clientKey:{businessId,clientKey:input.clientKey}},include:details});
   if(previous){
    // Do not return another location's record through a reused request key.
    if(previous.locationId)await requireLocation(this.auth,tx,ctx,businessId,previous.locationId,'purchasing.view',false);
    else checkPlanAccess(access,previous);
    if(previous.requestHash!==hash)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Request key already used');
    return present(tx,previous,access.permissions['catalogue.cost']);
   }
   await entitled(tx,businessId);
   requireReceiptSupplier(input.kind,input.paymentTerms,input.supplierId);
   const supplier=input.supplierId?await tx.supplier.findFirst({where:{id:input.supplierId,businessId,active:true}}):null;
   if(input.supplierId&&!supplier)throw new ApiError(409,'SUPPLIER_INACTIVE','Choose an active supplier');
   const lines=await this.lines(tx,businessId,input.lines,access.permissions['catalogue.cost']);
   const order=await this.order(tx,businessId,input.orderId,input.supplierId,input.locationId,lines,access);
   if(order?.locationId)for(const line of lines){if(input.lines.find(l=>l.productId===line.productId)?.unitCost===undefined)line.unitCost=order.lines.find(l=>l.productId===line.productId)!.unitCost.toFixed(4);}
   const id=randomUUID(),{lines:ignored,discount,...data}=input;
   const priced=discount===undefined?lines:discountLines(lines,discount,access.business.baseCurrency,access.permissions['catalogue.cost']);
   const doc=await tx.purchaseDocument.create({data:{...data,id,businessId,requestHash:hash,reference:await nextPurchaseReference(tx,businessId,input.kind),supplierId:supplier?.id??null,supplierName:supplier?.name??'',locationName:access.location.name,currency:access.business.baseCurrency,
    documentDate:new Date(input.documentDate),actorId:ctx.user.id,actorName:ctx.user.name}});
   await tx.purchaseLine.createMany({data:priced.map(l=>({...l,documentId:id}))});
   if(!access.business.currencyLockedAt)await tx.business.update({where:{id:businessId},data:{currencyLockedAt:new Date(),revision:{increment:1}}});
   await tx.authAudit.create({data:{businessId,userId:ctx.user.id,action:'purchase.created',targetId:id,changes:{kind:doc.kind,reference:doc.reference}}});
   return present(tx,await tx.purchaseDocument.findUniqueOrThrow({where:{id},include:details}),access.permissions['catalogue.cost']);
  });}catch(error){
   if(retry&&(error as {code?:string}).code==='P2002')return this.create(ctx,businessId,input,false);
   throw error;
  }
 }
 async update(ctx:AuthContext,businessId:string,id:string,input:DocumentPatch){
  return this.auth.transaction(async tx=>{
   await requireBusiness(this.auth,tx,ctx,businessId,'purchasing.view');
   const doc=await tx.purchaseDocument.findFirst({where:{id,businessId},include:details});
   if(!doc)throw new ApiError(404,'NOT_FOUND','Document not found');
   if('plannedItems' in input){
    if(doc.kind!=='ORDER'||doc.locationId)throw stateError();
    return this.savePlan(tx,ctx,businessId,input,doc);
   }
   if(!doc.locationId||(doc.kind==='ORDER'&&!doc.supplierId))throw stateError();
   const access=await requireLocation(this.auth,tx,ctx,businessId,doc.locationId,doc.kind==='ORDER'?'purchasing.manage':'receiving.create');
   if(doc.revision!==input.revision)throw conflict();
   if(doc.status!=='DRAFT')throw stateError();
   await entitled(tx,businessId);
   // A supplierless draft may acquire a supplier, never replace an existing one.
   if(input.supplierId&&(doc.kind!=='RECEIPT'||doc.supplierId))throw stateError();
   const supplierId=doc.supplierId??input.supplierId;
   requireReceiptSupplier(doc.kind,input.paymentTerms??doc.paymentTerms,supplierId);
   const supplier=input.supplierId?await tx.supplier.findFirst({where:{businessId,id:input.supplierId,active:true}}):null;
   if(input.supplierId&&!supplier)throw new ApiError(409,'SUPPLIER_INACTIVE','Choose an active supplier');
   const lines=await this.lines(tx,businessId,input.lines,access.permissions['catalogue.cost'],doc);
   const order=await this.order(tx,businessId,doc.orderId,supplierId,doc.locationId,lines,access);
   // Newly added receipt lines inherit the approved order price, just as on
   // creation. Preserve existing receipt snapshots and explicit authorized edits.
   if(order?.locationId)for(const line of lines){
    if(!doc.lines.some(old=>old.productId===line.productId)&&input.lines.find(l=>l.productId===line.productId)?.unitCost===undefined)
     line.unitCost=order.lines.find(l=>l.productId===line.productId)!.unitCost.toFixed(4);
   }
   if((input.paymentTerms||input.discount!==undefined)&&doc.kind!=='RECEIPT')throw stateError();
   const discount=input.discount??fixed(receiptDiscount(doc.lines,doc.currency));
   const priced=input.discount===undefined&&!scaled(discount)?lines:discountLines(lines,discount,doc.currency,access.permissions['catalogue.cost']);
   const changed=await tx.purchaseDocument.updateMany({where:{id,businessId,revision:input.revision,status:'DRAFT'},data:{...(supplier&&{supplierId:supplier.id,supplierName:supplier.name}),paymentTerms:input.paymentTerms,documentDate:new Date(input.documentDate),notes:input.notes,supplierReference:input.supplierReference,revision:{increment:1}}});
   if(!changed.count)throw conflict();
   await tx.purchaseLine.deleteMany({where:{businessId,documentId:id}});
   await tx.purchaseLine.createMany({data:priced.map(l=>({...l,documentId:id}))});
   await tx.authAudit.create({data:{businessId,userId:ctx.user.id,action:'purchase.updated',targetId:id,changes:{revision:input.revision+1}}});
   return present(tx,await tx.purchaseDocument.findUniqueOrThrow({where:{id},include:details}),access.permissions['catalogue.cost']);
  });
 }
 async transition(ctx:AuthContext,businessId:string,id:string,input:{revision:number;action:'submit'|'reopen'|'confirm'|'receive'|'cancel'}){
  const changeStatus=async(tx:Tx)=>{
   const access=await requireBusiness(this.auth,tx,ctx,businessId,'purchasing.view');
   await tx.$queryRaw`SELECT id FROM purchase_documents WHERE business_id=${businessId}::uuid AND id=${id}::uuid FOR UPDATE`;
   const doc=await tx.purchaseDocument.findFirst({where:{id,businessId},include:details});
   if(!doc)throw new ApiError(404,'NOT_FOUND','Document not found');
   const locationId=doc.locationId;
   const supplierId=doc.supplierId;
   if(input.action==='receive'&&doc.kind!=='RECEIPT')throw stateError();
   const actionPermission=doc.kind==='ORDER'?'purchasing.manage':['confirm','receive'].includes(input.action)?'receiving.confirm':'receiving.create';
   if(!access.permissions[actionPermission])throw new ApiError(403,'FORBIDDEN','You do not have permission for this action');
   const locationAccess=locationId?await requireAssignedLocation(tx,access,locationId,false):null;
   if(!locationId)checkPlanAccess(access,doc);
   // Direct receiving combines preparation and approval; neither permission is optional.
   if(input.action==='receive'&&!access.permissions['receiving.create'])throw new ApiError(403,'FORBIDDEN','Receiving preparation permission required');
   // Durable confirm replay is authorized but independent of current trial/status revision.
   if(['confirm','receive'].includes(input.action)&&doc.kind==='RECEIPT'&&doc.status==='COMPLETED')return present(tx,doc,access.permissions['catalogue.cost']);
   if(doc.revision!==input.revision)throw conflict();
   let status:string,inventory=0n,amount=0n;
   if(input.action==='cancel'){
    if(!access.permissions[doc.kind==='ORDER'?'purchasing.delete':'receiving.delete'])throw new ApiError(403,'FORBIDDEN','Cancellation permission required');
    if(!['DRAFT','PENDING','OPEN','PARTIAL'].includes(doc.status))throw stateError();
    if(doc.kind==='ORDER'&&await tx.purchaseDocument.count({where:{businessId,orderId:id,status:{in:['DRAFT','PENDING']}}}))throw new ApiError(409,'OPEN_RECEIPTS','Cancel outstanding receipts first');
    status='CANCELLED';
   }else if(input.action==='reopen'){
    if(doc.kind!=='RECEIPT'||doc.status!=='PENDING')throw stateError();status='DRAFT';
   }else{
    if(locationAccess?.location.archivedAt)throw new ApiError(409,'LOCATION_ARCHIVED','Location archived');
    await entitled(tx,businessId);
    requireReceiptSupplier(doc.kind,doc.paymentTerms,supplierId);
    if(supplierId&&!(await tx.supplier.findFirst({where:{id:supplierId,businessId,active:true}})))throw new ApiError(409,'SUPPLIER_INACTIVE','Supplier inactive');
    const units=await tx.product.findMany({where:{businessId,id:{in:doc.lines.map(l=>l.productId)},active:true},select:{id:true,unit:true}});
    if(units.length!==doc.lines.length)throw new ApiError(409,'PRODUCT_INACTIVE','Product inactive');
    if(doc.kind==='RECEIPT'){
     if(doc.currency!==access.business.baseCurrency&&doc.lines.some(l=>l.netAmount!==null))
      throw new ApiError(409,'PAYMENT_CURRENCY_MISMATCH','Discounted receipt currency has changed');
     const current=new Map(units.map(p=>[p.id,p.unit]));
     if(doc.lines.some(l=>current.get(l.productId)!==l.unit))
      throw new ApiError(409,'RECEIPT_UNIT_CHANGED','Review quantities after a unit change');
    }
    if(input.action==='submit'){if(doc.status!=='DRAFT')throw stateError();status=doc.kind==='ORDER'?'OPEN':'PENDING';}
    else{
     if(doc.kind!=='RECEIPT'||doc.status!==(input.action==='receive'?'DRAFT':'PENDING')||!locationId)throw stateError();
     // Product movements use the receipt's document day. Recheck it under
     // the posting lock, even for drafts submitted before the period closed.
     const through=access.business.booksClosedThrough;
     if(through && doc.documentDate.toISOString().slice(0,10)<=through)
      throw new ApiError(409,'PERIOD_CLOSED','Accounting period closed');
     const order=await this.order(tx,businessId,doc.orderId,supplierId,locationId,doc.lines.map(l=>({productId:l.productId,plannedItemId:l.plannedItemId,baseQuantity:l.baseQuantity.toFixed(4)})),access);
     // Receipt lines are nonnegative. Checking the rounded sum covers each
     // line and the full supplier balance before stock or order progress changes.
     amount=invoiceTotal(doc);
     checked(amount);
     inventory=await postReceiptStock(tx,{businessId,locationId,sourceId:id,reference:purchaseReference(doc),actorId:ctx.user.id,notes:doc.notes},
      doc.lines.map(line=>({productId:line.productId,sourceLineId:line.id,quantity:line.baseQuantity.toFixed(4),amount:line.netAmount?.toFixed(4),unitCost:line.unitCost.toFixed(4)})));
     if(order)for(const line of doc.lines){
      if(line.plannedItemId)await tx.purchasePlanItem.update({where:{id:line.plannedItemId},data:{receivedQuantity:{increment:line.baseQuantity}}});
      else{const planned=order.lines.find(l=>l.productId===line.productId)!;await tx.purchaseLine.update({where:{id:planned.id},data:{receivedQuantity:{increment:line.baseQuantity}}});}
     }
     if(order){
      const complete=order.locationId
       ?(await tx.purchaseLine.findMany({where:{businessId,documentId:order.id}})).every(l=>l.receivedQuantity.equals(l.baseQuantity))
       :(await tx.purchasePlanItem.findMany({where:{businessId,documentId:order.id}})).every(l=>l.receivedQuantity.equals(l.quantity));
      await tx.purchaseDocument.update({where:{id:order.id},data:{status:complete?'RECEIVED':'PARTIAL',revision:{increment:1}}});
     }
     status='COMPLETED';
    }
   }
   const completedAt=new Date();
   if(status==='COMPLETED'&&doc.kind==='RECEIPT'){
    // Without FIFO the inventory screen and sales both use catalogue cost.
    // Keep the supplier obligation at invoice cost and book the difference separately.
    await post(tx,{businessId,locationId:doc.locationId!,source:'RECEIPT',sourceId:id,reference:purchaseReference(doc),
      currency:doc.currency,actorId:ctx.user.id,postedAt:completedAt},{inventory,variance:amount-inventory,supplier:-amount});
   }
   const updated=await tx.purchaseDocument.update({where:{id},data:{status,revision:{increment:1},...(status==='COMPLETED'?{completedAt,completedBy:ctx.user.id,completedName:ctx.user.name}:{})}});
   if(status==='COMPLETED'&&doc.paymentTerms==='CASH'&&amount>0n){
    await new FinanceService(this.auth).createInTransaction(tx,ctx,businessId,{
     clientKey:randomUUID(),kind:'SUPPLIER_PAYMENT',method:'CASH',sourceId:id,
     locationId:doc.locationId!,amount:fixed(amount),reference:purchaseReference(doc),
     reason:'Cash purchase · '+purchaseReference(doc),confirm:true,
    });
   }
   await tx.authAudit.create({data:{businessId,userId:ctx.user.id,action:'purchase.status_changed',targetId:id,changes:{from:doc.status,to:status}}});
   // Only the header changes here. Partial receipts update the parent order's lines.
   return present(tx,{...updated,lines:doc.lines,plannedItems:doc.plannedItems},access.permissions['catalogue.cost']);
  };
  return input.action==='receive'||input.action==='confirm'
   ?this.auth.postingTransaction(businessId,changeStatus)
   :this.auth.transaction(changeStatus);
 }
}
