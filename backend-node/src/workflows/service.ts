import { purchaseReference, receiptAliases } from '../operations/purchase-reference.js';
import { invoiceDiscount } from '../operations/invoice-discount.js';
import { discountLines } from '../operations/receipt-discount.js';
import {post,postPayment} from '../books/post.js';
import {businessDateRange,reportTimezone} from '../businesses/date-range.js';
import {checkSupplierBalance,supplierBalance} from '../finance/service.js';
import {lockCash} from '../finance/cash.js';
import {reverseReturnedVisit} from '../loyalty/service.js';
import {originalLayers,sliceCosts,sliceCostAmount,type CostSlice} from '../operations/fifo.js';
import {randomUUID} from 'node:crypto';
import type {AuthService,AuthContext,Tx} from '../auth/service.js';
import type {Prisma} from '../generated/prisma/client.js';
import {requireLocation} from '../locations/access.js';
import {requireBusiness} from '../businesses/access.js';
import {postStock} from '../operations/inventory.js';
import {scaled,fixed} from '../operations/decimal.js';
import {checked,currencyDigits,lineGross} from '../sales/money.js';
import {productFilter} from '../catalogue/product-search.js';
import {snapshotToken as countToken,fail,hash,entitled,permission,isReturn,locationScope,stockSnapshot} from './shared.js';
import type {AdjustmentInput,ManualLines} from './contracts.js';
type Doc=Prisma.AdjustmentGetPayload<{include:{lines:true}}>;
type Access=Awaited<ReturnType<typeof requireLocation>>;
const present=async(tx:Tx,d:Doc,a:Access)=>({
 ...d,sourceReference:(await receiptAliases(tx,d.businessId,[d.sourceReference])).get(d.sourceReference)??d.sourceReference,
 clientKey:undefined,requestHash:undefined,total:d.kind==='SUPPLIER_RETURN'&&!a.permissions['catalogue.cost']?undefined:d.total,lines:d.lines.map(({unitCost,costAmount,amount,...l})=>({...l,...(d.kind==='SUPPLIER_RETURN'&&!a.permissions['catalogue.cost']?{}:{amount}),...(a.permissions['catalogue.cost']?{unitCost,costAmount}:{})})),capabilities:{confirm:d.status==='DRAFT'&&a.permissions[permission(d.kind,'approve')]&&(d.kind!=='SUPPLIER_RETURN'||a.permissions['purchasing.manage']),cancel:d.status==='DRAFT'&&a.permissions[permission(d.kind,'delete')]&&(d.actorId===a.user.id&&a.permissions[permission(d.kind,'create')]||a.permissions[permission(d.kind,'approve')])}});
// Cumulative proportional credit means the final return receives exactly the
// original tax-inclusive line amount, without rounding drift over partial returns.
// Allocate returned tax against cumulative refunded money so it never exceeds
// the refund, even when tiny partial quantities round to zero.
export function credit(total:string,qty:string,returned:bigint,credited:bigint,next:bigint,digits:number){const step=10n**BigInt(4-digits),units=scaled(total)/step,den=scaled(qty);const cumulative=(units*(returned+next)*2n+den)/(2n*den);return checked(cumulative*step-credited);}
export class WorkflowService{
 constructor(readonly auth:AuthService){}
 async countProducts(ctx:AuthContext,bid:string,q:{locationId:string;page:number;search?:string}){
  return this.auth.transaction(async tx=>{
   const {locationId,page}=q,pageSize=25;
   const access=await requireLocation(this.auth,tx,ctx,bid,locationId,'counts.create');
   if(!access.permissions['catalogue.view'])fail('FORBIDDEN',403);
   const where={...await productFilter(tx,bid,q),active:true,deletedAt:null};
   const scope={businessId:bid,locationId};
   const products=await tx.product.findMany({
    where,orderBy:[{name:'asc'},{id:'asc'}],skip:(page-1)*pageSize,take:pageSize,
    select:{id:true,sku:true,name:true,unit:true,balances:{where:scope,select:{onHand:true}},
     _count:{select:{movements:{where:scope}}}},
   });
   return {page,pageSize,total:await tx.product.count({where}),items:products.map(p=>({
    productId:p.id,name:p.name,sku:p.sku,unit:p.unit,expected:p.balances[0]?.onHand.toFixed(4)??'0.0000',
    snapshotToken:countToken(bid,locationId,p.id,p._count.movements),
   }))};
  });
 }
 async snapshot(ctx:AuthContext,bid:string,locationId:string,productId:string){return this.auth.transaction(async tx=>{await requireLocation(this.auth,tx,ctx,bid,locationId,'counts.create');if(!await tx.product.findFirst({where:{businessId:bid,id:productId,deletedAt:null}}))fail('NOT_FOUND',404);const balance=await tx.stockBalance.findFirst({where:{businessId:bid,locationId,productId}});return {expected:balance?.onHand.toFixed(4)??'0.0000',snapshotToken:await stockSnapshot(tx,bid,locationId,productId)};});}
 async source(tx:Tx,ctx:AuthContext,bid:string,kind:string,id:string){
  if(kind==='CUSTOMER_RETURN'){
   const d=await tx.sale.findFirst({where:{id,businessId:bid,status:'COMPLETED'},include:{lines:true}});if(!d)fail('NOT_FOUND',404);
   await requireLocation(this.auth,tx,ctx,bid,d.locationId,'returns.view',false);
   return {locationId:d.locationId,reference:d.reference,currency:d.currency,digits:d.currencyDigits,lines:d.lines.map(l=>({id:l.id,productId:l.productId,name:l.name,sku:l.sku,unit:l.unit,quantity:l.baseQuantity.toFixed(4),total:l.total.toFixed(4),tax:l.tax.toFixed(4),unitCost:l.unitCost.toFixed(4)}))};
  }
  const d=await tx.purchaseDocument.findFirst({where:{id,businessId:bid,kind:'RECEIPT',status:'COMPLETED'},include:{lines:true}});if(!d?.locationId)fail('NOT_FOUND',404);
  await requireLocation(this.auth,tx,ctx,bid,d.locationId,'purchasing.view',false);const digits=currencyDigits(d.currency);
  const lines=d.lines.map(l=>({
   id:l.id,productId:l.productId,name:l.name,sku:l.sku,unit:l.unit,quantity:l.baseQuantity.toFixed(4),
   tax:'0.0000',total:l.netAmount?.toFixed(4)??lineGross(l.baseQuantity.toFixed(4),l.unitCost.toFixed(4),digits),
   unitCost:l.unitCost.toFixed(4),
  }));
  const discount=await invoiceDiscount(tx,bid,d.id);
  if(discount>0n){
   // Prorate the supplier credit only. The original unit costs still govern stock movements.
   const credits=discountLines(lines.map(l=>({
    productId:l.productId,baseQuantity:l.quantity,unitCost:l.unitCost,netAmount:l.total,
   })),fixed(discount),d.currency,true);
   for(const [index,line] of lines.entries())line.total=credits[index]!.netAmount;
  }
  return {locationId:d.locationId,reference:purchaseReference(d),currency:d.currency,digits,lines};
 }
 async sourceView(ctx:AuthContext,bid:string,kind:string,id:string){return this.auth.transaction(async tx=>{
  await requireBusiness(this.auth,tx,ctx,bid,'returns.view');const source=await this.source(tx,ctx,bid,kind,id),a=await requireLocation(this.auth,tx,ctx,bid,source.locationId,'returns.view',false);
  const {lines,remainingToken}=await this.remaining(tx,bid,kind,id,source.lines);
  return {...source,...(kind==='SUPPLIER_RETURN'?{remainingToken}:{}),lines:lines.map(({unitCost,tax,total,...line})=>({
   ...line,...(kind==='CUSTOMER_RETURN'||a.permissions['catalogue.cost']?{total}:{})
  }))};
 });}
 private async remaining(tx:Tx,bid:string,kind:string,id:string,sourceLines:Awaited<ReturnType<WorkflowService['source']>>['lines']){
  const returned=await tx.adjustmentLine.groupBy({by:['sourceLineId'],where:{businessId:bid,document:{businessId:bid,sourceId:id,kind,status:'COMPLETED'}},_sum:{quantity:true}});
  const used=new Map(returned.map(line=>[line.sourceLineId,scaled(line._sum.quantity!.toFixed(4))]));
  const lines=sourceLines.map(l=>({...l,remaining:fixed(scaled(l.quantity)-(used.get(l.id)??0n))}));
  const remainingToken=hash([bid,id,lines.map(l=>[l.id,l.remaining,l.total]).sort()]);
  return {lines,remainingToken};
 }
 private async used(tx:Tx,bid:string,lineId:string){const rows=await tx.adjustmentLine.findMany({where:{businessId:bid,sourceLineId:lineId,document:{status:'COMPLETED',kind:{in:['CUSTOMER_RETURN','SUPPLIER_RETURN']}}}});return {quantity:rows.reduce((s,l)=>s+scaled(l.quantity.toFixed(4)),0n),tax:rows.reduce((s,l)=>s+scaled(l.tax.toFixed(4)),0n),amount:rows.reduce((s,l)=>s+scaled(l.amount.toFixed(4)),0n)};}
 private async doc(tx:Tx,ctx:AuthContext,bid:string,id:string,lock=false){
  const d=await tx.adjustment.findFirst({where:{businessId:bid,id},include:{lines:true}});if(!d)fail('NOT_FOUND',404);
  const access=await requireLocation(this.auth,tx,ctx,bid,d.locationId,permission(d.kind,'view'),false);
  if(d.kind==='SUPPLIER_RETURN'&&!access.permissions['purchasing.view'])fail('FORBIDDEN',403);
  if(lock)await tx.$queryRaw`SELECT id FROM adjustments WHERE id=${id}::uuid AND business_id=${bid}::uuid FOR UPDATE`;
  return {doc:lock?await tx.adjustment.findUniqueOrThrow({where:{id},include:{lines:true}}):d,access};
 }
 async read(ctx:AuthContext,bid:string,id:string){return this.auth.transaction(async tx=>{const {doc,access}=await this.doc(tx,ctx,bid,id);return present(tx,doc,access);});}
 async list(ctx:AuthContext,bid:string,query:{kind:string;page:number;locationId?:string;status?:string;supplierId?:string;from?:string;to?:string}){
  const {kind,page,locationId,status,supplierId}=query;
  return this.auth.transaction(async tx=>{const {where,access}=await locationScope(this.auth,tx,ctx,bid,permission(kind,'view'));if(kind==='SUPPLIER_RETURN'&&!access.permissions['purchasing.view'])fail('FORBIDDEN',403);if(locationId)await requireLocation(this.auth,tx,ctx,bid,locationId,permission(kind,'view'),false);let sourceIds:string[]|undefined;if(supplierId){if(kind!=='SUPPLIER_RETURN')fail('VALIDATION_ERROR',422);if(!await tx.supplier.findFirst({where:{id:supplierId,businessId:bid}}))fail('NOT_FOUND',404);sourceIds=(await tx.purchaseDocument.findMany({where:{businessId:bid,supplierId,kind:'RECEIPT'},select:{id:true}})).map(r=>r.id);}
 const createdAt=await businessDateRange(tx,reportTimezone(access.business),query);
 const filter={...where,kind,...(createdAt&&{createdAt}),...(sourceIds?{sourceId:{in:sourceIds}}:{}),...(locationId?{locationId}:{}),...(status?{status}:{})};
 const rows=await tx.adjustment.findMany({where:filter,skip:(page-1)*25,take:25,orderBy:[{createdAt:'desc'},{id:'desc'}]});
 const aliases=await receiptAliases(tx,bid,rows.map(r=>r.sourceReference));
 return {page,pageSize:25,total:await tx.adjustment.count({where:filter}),items:rows.map(({clientKey,requestHash,total,...d})=>({...d,sourceReference:aliases.get(d.sourceReference)??d.sourceReference,...(kind==='SUPPLIER_RETURN'&&!access.permissions['catalogue.cost']?{}:{total})}))};});}
 async create(ctx:AuthContext,bid:string,input:AdjustmentInput,retry=true):Promise<Awaited<ReturnType<typeof present>>>{
  try{return await this.auth.transaction(tx=>this.createInTransaction(tx,ctx,bid,input));}
  catch(e){if(retry&&(e as {code?:string}).code==='P2002')return this.create(ctx,bid,input,false);throw e;}
 }
 // The catalogue can create and post opening stock in its product transaction.
 async createInTransaction(tx:Tx,ctx:AuthContext,bid:string,input:AdjustmentInput){
   const a=await requireLocation(this.auth,tx,ctx,bid,input.locationId,permission(input.kind,'create'),false);if(!a.permissions[permission(input.kind,'view')])fail('FORBIDDEN',403);
   if(input.kind==='SUPPLIER_RETURN'&&!a.permissions['purchasing.view'])fail('FORBIDDEN',403);
   const prior=await tx.adjustment.findUnique({where:{businessId_clientKey:{businessId:bid,clientKey:input.clientKey}},include:{lines:true}});if(prior){if(prior.requestHash!==hash(input))fail('IDEMPOTENCY_CONFLICT');return present(tx,prior,a);}
   if(a.location.archivedAt)fail('LOCATION_ARCHIVED');await entitled(tx,bid);
   const source=input.sourceId?await this.source(tx,ctx,bid,input.kind,input.sourceId):null;if(source&&source.locationId!==input.locationId)fail('SOURCE_LOCATION_MISMATCH',422);
   const lines=[];let total=0n;const digits=source?.digits??currencyDigits(a.business.baseCurrency);
   let entries:ManualLines;
   if('remainingToken' in input){
    if(!source)fail('NOT_FOUND',404);
    const current=await this.remaining(tx,bid,input.kind,input.sourceId,source.lines);
    if(current.remainingToken!==input.remainingToken)fail('RETURN_QUANTITY_EXCEEDED');
    entries=current.lines.filter(l=>scaled(l.remaining)>0n).map(l=>({
     productId:l.productId,sourceLineId:l.id,quantity:l.remaining,condition:'RESTOCK' as const,
    }));
    if(!entries.length)fail('RETURN_QUANTITY_EXCEEDED');
   }else {
    entries=input.lines;
    if(input.invoiceCancellation){
     if(!source||!input.sourceId)fail('NOT_FOUND',404);
     // Cancellation reverses all and only the unreturned quantity. Ordinary
     // full returns are still returns, even when their quantities match.
     const current=await this.remaining(tx,bid,input.kind,input.sourceId,source.lines);
     const requested=new Map(entries.map(l=>[l.sourceLineId,scaled(l.quantity)]));
     if(current.lines.some(l=>scaled(l.remaining)!==(requested.get(l.id)??0n)))fail('RETURN_QUANTITY_EXCEEDED');
    }
   }
   for(const entry of entries){
    const p=await tx.product.findFirst({where:{businessId:bid,id:entry.productId}});if(!p)fail('PRODUCT_NOT_FOUND',404);
    if(p.deletedAt&&!(input.kind==='CUSTOMER_RETURN'&&entry.condition==='DAMAGED'))fail('PRODUCT_DELETED');
    const origin=source?.lines.find(l=>l.id===entry.sourceLineId&&l.productId===entry.productId);if(source&&!origin)fail('SOURCE_LINE_INVALID',422);
    const balance=await tx.stockBalance.findFirst({where:{businessId:bid,locationId:input.locationId,productId:p.id}}),expected=balance?.onHand.toFixed(4)??'0.0000',snapshotToken=await stockSnapshot(tx,bid,input.locationId,p.id);
    if(input.kind==='COUNT'&&(entry.snapshotToken!==snapshotToken||scaled(entry.expected!)!==scaled(expected)))fail('COUNT_STALE');
    if(entry.unit!==undefined&&entry.unit!==p.unit)fail('COUNT_STALE');
    if(input.kind==='OPENING'&&snapshotToken)fail('OPENING_STOCK_EXISTS');
    let amount='0.0000',tax='0.0000';if(origin){const used=await this.used(tx,bid,origin.id);if(used.quantity+scaled(entry.quantity)>scaled(origin.quantity))fail('RETURN_QUANTITY_EXCEEDED');amount=credit(origin.total,origin.quantity,used.quantity,used.amount,scaled(entry.quantity),digits);if(scaled(origin.total)>0n)tax=credit(origin.tax,origin.total,used.amount,used.tax,scaled(amount),digits);}
    const delta=input.kind==='COUNT'?scaled(entry.quantity)-scaled(expected):input.kind==='DAMAGE'||input.kind==='SUPPLIER_RETURN'?-scaled(entry.quantity):entry.condition==='DAMAGED'?0n:scaled(entry.quantity);total+=scaled(amount);
    lines.push({businessId:bid,productId:p.id,sourceLineId:entry.sourceLineId??null,name:origin?.name??p.name,sku:origin?.sku??p.sku,unit:origin?.unit??p.unit,quantity:entry.quantity,condition:entry.condition,expected,snapshotToken,delta:fixed(delta),amount,tax,unitCost:origin?.unitCost??p.purchasePrice.toFixed(4)});
   }
   const id=randomUUID();await tx.adjustment.create({data:{id,businessId:bid,locationId:input.locationId,kind:input.kind,invoiceCancellation:!!input.invoiceCancellation,sourceId:input.sourceId??null,sourceReference:source?.reference??'',reference:`${input.kind}-${id.slice(0,8).toUpperCase()}`,locationName:a.location.name,clientKey:input.clientKey,requestHash:hash(input),reason:input.reason,currency:source?.currency??a.business.baseCurrency,currencyDigits:digits,total:checked(total),actorId:ctx.user.id,actorName:ctx.user.name}});
   await tx.adjustmentLine.createMany({data:lines.map(l=>({...l,documentId:id}))});await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'adjustment.created',targetId:id,changes:{kind:input.kind}}});return present(tx,await tx.adjustment.findUniqueOrThrow({where:{id},include:{lines:true}}),a);
 }
 async transition(ctx:AuthContext,bid:string,id:string,input:{revision:number;action:'confirm'|'cancel'}){
  return this.auth.transaction(tx=>this.transitionInTransaction(tx,ctx,bid,id,input));
 }
 async transitionInTransaction(tx:Tx,ctx:AuthContext,bid:string,id:string,input:{revision:number;action:'confirm'|'cancel'}){
  const {doc:d,access:a}=await this.doc(tx,ctx,bid,id,true);
  if(input.action==='cancel'&&!a.permissions[permission(d.kind,'delete')])fail('FORBIDDEN',403);
  if(input.action==='confirm'){await requireLocation(this.auth,tx,ctx,bid,d.locationId,permission(d.kind,'approve'),false);if(d.kind==='SUPPLIER_RETURN'&&!a.permissions['purchasing.manage'])fail('FORBIDDEN',403);}else if(!(d.actorId===a.user.id&&a.permissions[permission(d.kind,'create')]||a.permissions[permission(d.kind,'approve')]))fail('FORBIDDEN',403);
  if(input.action==='confirm'&&d.status==='COMPLETED'||input.action==='cancel'&&d.status==='CANCELLED')return present(tx,d,a);
  if(d.status!=='DRAFT')fail('DOCUMENT_STATE');if(d.revision!==input.revision)fail('REVISION_CONFLICT');
  if(input.action==='confirm'){
   if(a.location.archivedAt)fail('LOCATION_ARCHIVED');await entitled(tx,bid);
   const source=d.sourceId?await this.source(tx,ctx,bid,d.kind,d.sourceId):null;let total=0n,returnedTax=0n,stock=0n,recoveredCost=0n;
   const movementType=d.invoiceCancellation?(d.kind==='CUSTOMER_RETURN'?'SALE_CANCEL':'PURCHASE_CANCEL'):d.kind;
   for(const l of [...d.lines].sort((a,b)=>a.productId.localeCompare(b.productId)||a.id.localeCompare(b.id))){
    let amount=l.amount.toFixed(4),tax=l.tax.toFixed(4);
    if(source){const origin=source.lines.find(x=>x.id===l.sourceLineId)!;const used=await this.used(tx,bid,origin.id);if(used.quantity+scaled(l.quantity.toFixed(4))>scaled(origin.quantity))fail('RETURN_QUANTITY_EXCEEDED');amount=credit(origin.total,origin.quantity,used.quantity,used.amount,scaled(l.quantity.toFixed(4)),d.currencyDigits);if(scaled(origin.total)>0n)tax=credit(origin.tax,origin.total,used.amount,used.tax,scaled(amount),d.currencyDigits);if(scaled(amount)!==scaled(l.amount.toFixed(4))||scaled(tax)!==scaled(l.tax.toFixed(4)))fail('RETURN_VALUE_CHANGED');}
    if(d.kind==='COUNT'||d.kind==='OPENING'){if(!await tx.product.count({where:{businessId:bid,id:l.productId,unit:l.unit,deletedAt:null}}))fail('COUNT_STALE');const latest=await stockSnapshot(tx,bid,d.locationId,l.productId);if(latest!==l.snapshotToken)fail('COUNT_STALE');const b=await tx.stockBalance.findFirst({where:{businessId:bid,locationId:d.locationId,productId:l.productId}});if((b?.onHand.toFixed(4)??'0.0000')!==l.expected.toFixed(4))fail('COUNT_STALE');}
    let layers:CostSlice[]|undefined,costAmount:string|undefined;
    if(d.kind==='CUSTOMER_RETURN'&&l.sourceLineId&&!a.business.fifoStartedAt){
     const prior=await originalLayers(tx,bid,'SALE',l.sourceLineId);
     if(prior){
      const used=await this.used(tx,bid,l.sourceLineId);
      layers=sliceCosts(prior,used.quantity,scaled(l.quantity.toFixed(4)),d.currencyDigits);
      costAmount=sliceCostAmount(prior,used.quantity,scaled(l.quantity.toFixed(4)),d.currencyDigits);
     }
    }
    if(a.business.fifoStartedAt&&d.kind==='CUSTOMER_RETURN'&&l.sourceLineId){
     const original=await tx.saleLine.findFirstOrThrow({where:{businessId:bid,id:l.sourceLineId},include:{sale:{select:{completedAt:true}}}});
     const originalCost=await originalLayers(tx,bid,'SALE',l.sourceLineId)??[{amount:original.costAmount?.toFixed(4),quantity:original.baseQuantity.toFixed(4),unitCost:original.unitCost.toFixed(4),acquiredAt:(original.sale.completedAt??new Date()).toISOString(),originId:l.sourceLineId}];
     const used=await this.used(tx,bid,l.sourceLineId);
     layers=sliceCosts(originalCost,used.quantity,scaled(l.quantity.toFixed(4)),d.currencyDigits);
     costAmount=sliceCostAmount(originalCost,used.quantity,scaled(l.quantity.toFixed(4)),d.currencyDigits);
    }
    if(d.kind==='CUSTOMER_RETURN'&&l.sourceLineId&&costAmount===undefined){
     const original=await tx.saleLine.findFirstOrThrow({where:{businessId:bid,id:l.sourceLineId}});
     const used=await this.used(tx,bid,l.sourceLineId),qty=original.baseQuantity.toFixed(4);
     const full=original.costAmount?.toFixed(4)??lineGross(qty,original.unitCost.toFixed(4),d.currencyDigits);
     const prior=scaled(credit(full,qty,0n,0n,used.quantity,d.currencyDigits));
     costAmount=credit(full,qty,used.quantity,prior,scaled(l.quantity.toFixed(4)),d.currencyDigits);
    }
    returnedTax+=scaled(tax);
    if(!l.delta.isZero()){
     const movement=await postStock(tx,{businessId:bid,locationId:d.locationId,productId:l.productId,delta:l.delta.toFixed(4),unitCost:l.unitCost.toFixed(4),layers,type:movementType,
      ...(movementType==='PURCHASE_CANCEL'&&l.sourceLineId&&{receiptLineId:l.sourceLineId}),
      sourceId:id,sourceLineId:l.id,reference:d.reference,actorId:ctx.user.id,notes:d.reason});
     // A customer credit reverses the historical cost sold. The restocked
     // item may now have a different catalogue value, or a rounding remainder.
     const value=scaled(movement.costAmount!.toFixed(4));
     if(d.kind==='CUSTOMER_RETURN')recoveredCost+=scaled(costAmount!);
     else if(d.kind!=='SUPPLIER_RETURN'||a.business.fifoStartedAt)costAmount=movement.costAmount!.toFixed(4);
     stock+=l.delta.isNegative()?-value:value;
    }
    await tx.adjustmentLine.update({where:{id:l.id},data:{amount,tax,costAmount}});total+=scaled(amount);
   }
   if(d.kind==='SUPPLIER_RETURN' && d.sourceId && total>0n){
    checkSupplierBalance(await supplierBalance(tx,bid,d.sourceId),-total);
   }
   let completedAt=new Date();
   if(d.kind==='CUSTOMER_RETURN'&&d.sourceId&&total>0n){
    const payment=await tx.salePayment.findUnique({where:{businessId_saleId:{businessId:bid,saleId:d.sourceId}},select:{method:true}});
    if(payment?.method==='CASH'){
     const payer=await requireLocation(this.auth,tx,ctx,bid,d.locationId,'payments.manage',false);
     if(!payer.permissions['payments.view'])fail('FORBIDDEN',403);
     if(d.currency!==a.business.baseCurrency)fail('PAYMENT_CURRENCY_MISMATCH');
     completedAt=(await lockCash(tx,bid,d.locationId,a.business.timezone)).at;
     const refund=await tx.moneyEntry.create({data:{
      businessId:bid,locationId:d.locationId,sourceId:id,kind:'CUSTOMER_REFUND',method:'CASH',
      amount:checked(total),currency:d.currency,reference:d.sourceReference,reason:d.reason,
      clientKey:randomUUID(),requestHash:hash({cashReturn:id}),actorId:ctx.user.id,actorName:ctx.user.name,createdAt:completedAt,
     }});
     await postPayment(tx,refund);
     await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'payment.recorded',targetId:refund.id,changes:{kind:'CUSTOMER_REFUND',returnId:id}}});
    }
   }
   const lines:Record<string,bigint>={inventory:stock};
   if(d.kind==='CUSTOMER_RETURN')Object.assign(lines,{returns:total-returnedTax,tax:returnedTax,refund:-total,cost:-recoveredCost,variance:recoveredCost-stock});
   else if(d.kind==='SUPPLIER_RETURN')Object.assign(lines,{supplier:total,variance:-total-stock});
   else lines[d.kind==='OPENING'?'capital':d.kind==='DAMAGE'?'damage':'variance']=-stock;
   await post(tx,{businessId:bid,locationId:d.locationId,source:d.kind,sourceId:id,reference:d.reference,
     actorId:ctx.user.id,currency:d.currency,postedAt:completedAt},lines);
   await tx.adjustment.update({where:{id},data:{total:checked(total),status:'COMPLETED',revision:{increment:1},completedBy:ctx.user.id,completedName:ctx.user.name,completedAt}});
   if(d.kind==='CUSTOMER_RETURN'&&d.sourceId)await reverseReturnedVisit(tx,bid,d.sourceId);
  }else await tx.adjustment.update({where:{id},data:{status:'CANCELLED',revision:{increment:1}}});
  await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:`adjustment.${input.action}`,targetId:id,changes:{kind:d.kind,...(d.invoiceCancellation&&{invoiceCancellation:true})}}});return present(tx,await tx.adjustment.findUniqueOrThrow({where:{id},include:{lines:true}}),a);
 }
}
