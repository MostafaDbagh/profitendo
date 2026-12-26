import { ledgerStartDay } from '../books/start.js';
import {invoiceTimeSql} from './invoice-time.js';
import {moveSaleRecognition,postSale} from '../books/post.js';
import {reportTimezone} from '../businesses/date-range.js';
import { exclusiveTax } from './tax.js';
import {recordVisit,programOf} from '../loyalty/service.js';
import { businessDay,lockCash } from '../finance/cash.js';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import { Prisma } from '../generated/prisma/client.js';
import { requireAssignedLocation, requireLocation } from '../locations/access.js';
import { requireBusiness, requireOwnerPin } from '../businesses/access.js';
import { billingState } from '../billing/entitlements.js';
import { ApiError } from '../errors.js';
import { postSaleStock } from './sale-stock.js';
import { fixed, scaled } from '../operations/decimal.js';
import { pageTotal, productFilter } from '../catalogue/product-search.js';
import { convertPack } from '../catalogue/packs.js';
import { checked, exactMoney, lineGross, currencyDigits, priceDiscountPercent } from './money.js';
import type { SaleInput, SalePatch, Checkout, InvoiceDateInput } from './contracts.js';
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function fail(code:string,status=409):never{throw new ApiError(status,code,code);}
// The reporting day determines when revenue and COGS appear. The journal
// separately checks the ledger day of the actual payment in postSale().
function checkInvoiceDay(business: Access['business'], invoiceDate: Date, now: Date, zone=reportTimezone(business)) {
 const day=businessDay(invoiceDate,zone);
 if(day>businessDay(now,zone))fail('FUTURE_INVOICE_DATE',422);
 if(business.booksClosedThrough && day<=business.booksClosedThrough)fail('PERIOD_CLOSED');
 if(day<ledgerStartDay(business))fail('INVOICE_BEFORE_OPENING',422);
 return day;
}
const returnState={select:{fullyReturned:true}} as const;
const include={lines:{include:{product:{select:{active:true,unit:true,sellingPrice:true,packs:{where:{retiredAt:null},select:{id:true,name:true,baseQuantity:true}}}}}},payment:true,returnState} as const;
type Sale=Prisma.SaleGetPayload<{include:typeof include}>;
type Access=Awaited<ReturnType<typeof requireLocation>>;
function checkUnitPriceChange(access:Access, belowCatalogue:boolean) {
 if(access.membership.role==='CASHIER'){
  if(!access.business.allowCashierPriceChanges)fail('CASHIER_PRICES_LOCKED',403);
 }else if(belowCatalogue&&!access.permissions['sales.discount'])fail('FORBIDDEN',403);
}
function mayManageSale(actorId:string,access:Pick<Access,'user'|'permissions'>){
 return access.permissions['sales.create']&&(actorId===access.user.id||access.permissions['sales.manage']);
}
function invoiceStatus(status:string,returns:{fullyReturned:boolean}|null){
 if(status!=='COMPLETED'||!returns)return status;
 return returns.fullyReturned?'FULLY_RETURNED':'PARTIALLY_RETURNED';
}
function invoiceStatusFilter(status:string){
 const returns=Prisma.sql`SELECT 1 FROM sale_return_states r WHERE r.business_id=d.business_id AND r.sale_id=d.id`;
 if(status==='COMPLETED')return Prisma.sql`d.status='COMPLETED' AND NOT EXISTS (${returns})`;
 if(status==='PARTIALLY_RETURNED'||status==='FULLY_RETURNED'){
  return Prisma.sql`d.status='COMPLETED' AND EXISTS (${returns} AND r.fully_returned=${status==='FULLY_RETURNED'})`;
 }
 return Prisma.sql`d.status=${status}`;
}
function canCorrectDate(access:Access){
 return access.membership.role==='OWNER' && access.permissions['sales.manage'];
}
function present(doc:Sale,access:Access){
 const {requestHash,clientKey,checkoutKey,checkoutHash,returnState,...data}=doc;
 const edit=doc.status==='DRAFT'&&mayManageSale(doc.actorId,access);
 return {...data,ledger_start:ledgerStartDay(access.business),ledger_start_confirmed:access.business.booksStartDay!=null,
   timezone:doc.status==='DRAFT'?reportTimezone(access.business):doc.timezone,invoiceStatus:invoiceStatus(doc.status,returnState),lines:doc.lines.map(({unitCost,costAmount,product,...line})=>({...line,...(edit?{availablePacks:product.active?product.packs:[]}:{})})),
   capabilities:{edit,cancel:edit&&access.permissions['sales.delete'],checkout:edit,
     ...(doc.status==='COMPLETED'&&{editInvoiceDate:canCorrectDate(access)&&!access.location.archivedAt})}};
}
async function customerFields(tx:Tx,businessId:string,input:Pick<SalePatch,'customerId'|'customerName'|'customerPhone'>) {
 if(!input.customerId)return {customerName:input.customerName,...(input.customerPhone!==undefined?{customerPhone:input.customerPhone}:{}),...(input.customerId===null?{customerId:null}:{})};
 const customer=await tx.customer.findFirst({where:{businessId,id:input.customerId}});
 if(!customer)fail('NOT_FOUND',404);
 return {customerId:customer.id,customerName:customer.name,customerPhone:customer.phone};
}
async function entitled(tx:Tx,bid:string){if(!(await billingState(tx,bid)).active)fail('SUBSCRIPTION_REQUIRED',402);}
async function availableStock(tx:Tx,businessId:string,locationId:string,productIds:string[]){
 const balances=await tx.stockBalance.findMany({
  where:{businessId,locationId,productId:{in:productIds}},select:{productId:true,onHand:true,reserved:true},
 });
 return new Map(balances.map(row=>[row.productId,scaled(row.onHand.toFixed(4))-scaled(row.reserved.toFixed(4))]));
}
export class SalesService{
 constructor(readonly auth:AuthService){}
 private async document(tx:Tx,ctx:AuthContext,bid:string,id:string,lock=false){
  const business=await requireBusiness(this.auth,tx,ctx,bid,'sales.view');
  const found=await tx.sale.findFirst({where:{businessId:bid,id},select:{locationId:true}});if(!found)fail('NOT_FOUND',404);
  const access=await requireAssignedLocation(tx,business,found.locationId,false);
  if(lock)await tx.$queryRaw`SELECT id FROM sales WHERE id=${id}::uuid AND business_id=${bid}::uuid FOR UPDATE`;
  return {doc:await tx.sale.findUniqueOrThrow({where:{id},include}),access};
 }
 private edit(doc:Sale,access:Access,revision:number){
  if(!mayManageSale(doc.actorId,access))fail('FORBIDDEN',403);
  if(doc.status!=='DRAFT')fail('SALE_STATE');if(doc.revision!==revision)fail('REVISION_CONFLICT');
 }
 private async price(tx:Tx,bid:string,input:SalePatch['lines'],access:Access,locationId:string){
  const digits=currencyDigits(access.business.baseCurrency),lines=[],taxRate=access.business.countryCode==='SY'?'0.0000':access.business.salesTaxRate.toFixed(4);let subtotal=0n,discount=0n,tax=0n;
  const products=await tx.product.findMany({
   where:{businessId:bid,id:{in:[...new Set(input.map(line=>line.productId))]},active:true},
   include:{barcodes:true,packs:true},
  });
  const byId=new Map(products.map(p=>[p.id,p]));
  for(const entry of input){
   const p=byId.get(entry.productId.toLowerCase());if(!p)fail('PRODUCT_INACTIVE');
   if(entry.unit!==undefined&&entry.unit!==p.unit)fail('SALE_UNIT_CHANGED');
   const pack=entry.packId?p.packs.find(p=>p.id===entry.packId&&!p.retiredAt):null;if(entry.packId&&!pack)fail('PACK_NOT_FOUND',404);
   const listPrice=p.sellingPrice.toFixed(4);
   const unitPrice=entry.unitPriceOverride??listPrice;
   const catalogueUnitPrice=p.sellingPrice.equals(unitPrice)?null:listPrice;
   if(catalogueUnitPrice!==null)checkUnitPriceChange(access,p.sellingPrice.gt(unitPrice));
   const factor=pack?.baseQuantity.toFixed(4)??'1.0000',baseQuantity=convertPack(entry.quantity,factor);
   const agreedGross=lineGross(baseQuantity,unitPrice,digits);
   const manualReduction=entry.discountPercent===undefined?exactMoney(entry.discount,digits):scaled(exclusiveTax(agreedGross,entry.discountPercent,digits));
   const manualDiscount=manualReduction>0n||Number(entry.discountPercent??0)>0;
   if(manualDiscount&&!access.permissions['sales.discount'])fail('FORBIDDEN',403);
   if(manualReduction>scaled(agreedGross))fail('DISCOUNT_EXCEEDED',422);
   // Explicit discounts on older negotiated drafts are relative to their agreed price.
   const automaticRate=manualDiscount?null:priceDiscountPercent(listPrice,unitPrice);
   const gross=automaticRate===null?agreedGross:lineGross(baseQuantity,listPrice,digits);
   const reduction=scaled(gross)-scaled(agreedGross)+manualReduction;
   subtotal+=scaled(gross);discount+=reduction;
   const lineTax=exclusiveTax(checked(scaled(gross)-reduction),taxRate,digits);tax+=scaled(lineTax);
   lines.push({businessId:bid,productId:p.id,packId:entry.packId,unitKey:entry.packId??'BASE',sku:p.sku,name:p.name,unit:p.unit,barcodes:p.barcodes.map(b=>b.value),packName:pack?.name??null,factor,quantity:entry.quantity,baseQuantity,unitPrice,catalogueUnitPrice,unitCost:p.purchasePrice.toFixed(4),gross,discount:checked(reduction),discountPercent:entry.discountPercent??(automaticRate===null?null:'0'),priceDiscountPercent:automaticRate,discountReason:entry.discountReason,tax:lineTax,total:checked(scaled(gross)-reduction+scaled(lineTax))});
  }
  const requested=new Map<string,bigint>();
  for(const line of lines)requested.set(line.productId,(requested.get(line.productId)??0n)+scaled(line.baseQuantity));
  const available=await availableStock(tx,bid,locationId,[...requested.keys()]);
  for(const [productId,quantity] of requested){
   if(quantity>(available.get(productId)??0n))fail('INSUFFICIENT_STOCK');
  }
  return {lines,taxRate,tax:checked(tax),subtotal:checked(subtotal),discount:checked(discount),total:checked(subtotal-discount+tax),currency:access.business.baseCurrency,currencyDigits:digits,expiresAt:new Date(Date.now()+15*60*1000)};
 }
 async availability(ctx:AuthContext,bid:string,locationId:string,ids:string[]){
  return this.auth.transaction(async tx=>{
   await requireLocation(this.auth,tx,ctx,bid,locationId,'sales.create');
   await entitled(tx,bid);
   const productIds=[...new Set(ids.map(id=>id.toLowerCase()))];
   const stock=await availableStock(tx,bid,locationId,productIds);
   return {items:productIds.map(productId=>({productId,available:fixed(stock.get(productId)??0n)}))};
  });
 }
 async products(ctx:AuthContext,bid:string,q:{locationId:string;page:number;search:string;barcode?:string}){
  return this.auth.transaction(async tx=>{
   await requireLocation(this.auth,tx,ctx,bid,q.locationId,'sales.create');
   const where={...await productFilter(tx,bid,q),active:true};
   const products=await tx.product.findMany({where,skip:(q.page-1)*25,take:25,orderBy:[{name:'asc'},{id:'asc'}],select:{id:true,name:true,sku:true,unit:true,sellingPrice:true,barcodes:{select:{value:true}},packs:{where:{retiredAt:null},select:{id:true,name:true,baseQuantity:true}},balances:{where:{locationId:q.locationId},select:{onHand:true,reserved:true}}}});
   return {page:q.page,pageSize:25,total:await pageTotal(q.page,products.length,()=>tx.product.count({where})),items:products.map(({balances,...p})=>({...p,available:fixed(balances.reduce((sum,b)=>sum+scaled(b.onHand.toFixed(4))-scaled(b.reserved.toFixed(4)),0n))}))};
  });
 }
 async list(ctx:AuthContext,bid:string,q:{page:number;locationId?:string;status?:string;invoiceStatus?:string;from?:string;to?:string}){
  return this.auth.transaction(async tx=>{
   const access=await requireBusiness(this.auth,tx,ctx,bid,'sales.view');if(!access.permissions['locations.view'])fail('FORBIDDEN',403);
   if(q.locationId)await requireLocation(this.auth,tx,ctx,bid,q.locationId,'sales.view',false);
   // Paid invoices retain their local day. Other rows use the current reporting
   // zone, exactly as in the table. Sort the full selection before paginating.
   const localDay=Prisma.sql`(${invoiceTimeSql} AT TIME ZONE ${reportTimezone(access.business)})::date`;
   const inRange=(day:Prisma.Sql)=>q.from&&q.to
    ?Prisma.sql`${day} BETWEEN ${q.from}::date AND ${q.to}::date`
    :q.from?Prisma.sql`${day} >= ${q.from}::date`:Prisma.sql`${day} <= ${q.to}::date`;
   // Keep the stored day directly searchable via sales_business_invoice_day.
   const dates=q.from||q.to?Prisma.sql`AND (${inRange(Prisma.sql`d.invoice_day`)}
     OR (d.invoice_day IS NULL AND ${inRange(localDay)}))`:Prisma.empty;
   const scope=Prisma.sql`FROM sales d WHERE d.business_id=${bid}::uuid
     ${access.permissions['locations.all']?Prisma.empty:Prisma.sql`AND EXISTS (
       SELECT 1 FROM location_assignments a WHERE a.business_id=d.business_id
         AND a.location_id=d.location_id AND a.membership_id=${access.membership.id}::uuid)`}
     ${q.locationId?Prisma.sql`AND d.location_id=${q.locationId}::uuid`:Prisma.empty}
     ${q.status?Prisma.sql`AND d.status=${q.status}`:Prisma.empty}
     ${q.invoiceStatus?Prisma.sql`AND ${invoiceStatusFilter(q.invoiceStatus)}`:Prisma.empty}
     ${dates}`;
   // Keep newest entries first within a day and when no dates are selected.
   const page=await tx.$queryRaw<{id:string}[]>`
     SELECT d.id ${scope}
     ORDER BY ${q.from||q.to?Prisma.sql`COALESCE(d.invoice_day, ${localDay}) ASC,`:Prisma.empty} d.created_at DESC, d.id DESC
     LIMIT 25 OFFSET ${(q.page-1)*25}`;
   const rows=await tx.sale.findMany({where:{businessId:bid,id:{in:page.map(r=>r.id)}},select:{id:true,reference:true,status:true,returnState,revision:true,locationName:true,customerName:true,total:true,currency:true,currencyDigits:true,actorId:true,actorName:true,actorRole:true,completedName:true,completedRole:true,createdAt:true,completedAt:true,invoiceDate:true,invoiceDay:true}});
   const byId=new Map(rows.map(row=>[row.id,row]));
   const items=page.map(({id})=>{
    const {actorId,returnState,...row}=byId.get(id)!;
    return {...row,invoiceStatus:invoiceStatus(row.status,returnState),canDelete:row.status==='DRAFT'&&access.permissions['sales.delete']&&mayManageSale(actorId,access)};
   });
   const totals=await tx.$queryRaw<{currency:string;digits:number|null;value:Prisma.Decimal|null;count:number}[]>`
     SELECT d.currency, COUNT(*)::int AS count,
       MAX(d.currency_digits) FILTER (WHERE d.status='COMPLETED') AS digits,
       SUM(d.total) FILTER (WHERE d.status='COMPLETED') AS value
     ${scope} GROUP BY d.currency ORDER BY d.currency`;
   const salesTotals=totals.flatMap(row=>row.value===null?[]:[{
    currency:row.currency,currencyDigits:row.digits??currencyDigits(row.currency),value:row.value.toFixed(),
   }]);
   if(!salesTotals.length){
    const currency=access.business.baseCurrency;
    salesTotals.push({currency,currencyDigits:currencyDigits(currency),value:'0'});
   }
   return {items,page:q.page,pageSize:25,total:totals.reduce((sum,row)=>sum+row.count,0),salesTotals};
  });
 }
 async read(ctx:AuthContext,bid:string,id:string){return this.auth.transaction(async tx=>{
  const {doc,access}=await this.document(tx,ctx,bid,id);
  const sale=present(doc,access);
  if(!sale.capabilities.edit)return sale;
  // Reopened drafts use today's available stock. Drafts never reserve it.
  const available=await availableStock(tx,bid,doc.locationId,sale.lines.map(l=>l.productId));
  return {...sale,lines:sale.lines.map(l=>({...l,available:fixed(available.get(l.productId)??0n)}))};
 });}
 async create(ctx:AuthContext,bid:string,input:SaleInput,retry=true):Promise<ReturnType<typeof present>>{
  try{return await this.auth.transaction(async tx=>{
   const business=await requireBusiness(this.auth,tx,ctx,bid,'sales.view');
   if(!business.permissions['sales.create'])fail('FORBIDDEN',403);
   const access=await requireAssignedLocation(tx,business,input.locationId,false);
   if(input.customerId&&!access.permissions['customers.view'])fail('FORBIDDEN',403);
   const prior=await tx.sale.findUnique({where:{businessId_clientKey:{businessId:bid,clientKey:input.clientKey}},include}),requestHash=hash(input);
   if(prior){if(prior.actorId!==ctx.user.id&&!access.permissions['sales.manage'])fail('FORBIDDEN',403);if(prior.requestHash!==requestHash)fail('IDEMPOTENCY_CONFLICT');return present(prior,access);}
   if(access.location.archivedAt)fail('LOCATION_ARCHIVED');await entitled(tx,bid);
   const {lines,...pricing}=await this.price(tx,bid,input.lines,access,input.locationId),id=randomUUID();
   await tx.sale.create({data:{id,businessId:bid,locationId:input.locationId,clientKey:input.clientKey,requestHash,reference:`SALE-${id.slice(0,8).toUpperCase()}`,businessName:access.business.name,locationName:access.location.name,locationCode:access.location.code,timezone:reportTimezone(access.business),...await customerFields(tx,bid,input),notes:input.notes,actorId:ctx.user.id,actorName:access.user.name,actorRole:access.membership.role,pricedBy:ctx.user.id,pricedName:ctx.user.name,...pricing}});
   await tx.saleLine.createMany({data:lines.map(l=>({...l,saleId:id}))});
   await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'sale.created',targetId:id,changes:{}}});
   return present(await tx.sale.findUniqueOrThrow({where:{id},include}),access);
  });}catch(e){if(retry&&(e as {code?:string}).code==='P2002')return this.create(ctx,bid,input,false);throw e;}
 }
 async update(ctx:AuthContext,bid:string,id:string,input:SalePatch){return this.auth.transaction(async tx=>{
  const {doc,access}=await this.document(tx,ctx,bid,id,true);this.edit(doc,access,input.revision);await requireLocation(this.auth,tx,ctx,bid,doc.locationId,'sales.create');await entitled(tx,bid);
  if(input.customerId&&!access.permissions['customers.view'])fail('FORBIDDEN',403);
  // Earlier clients omit the expected unit. Preserve the saved unit until the
  // cashier explicitly reviews the item in its corrected catalogue unit.
  const savedUnits=new Map(doc.lines.map(line=>[line.productId,line.unit]));
  const entries=input.lines.map(line=>({...line,unit:line.unit??savedUnits.get(line.productId.toLowerCase())}));
  const {lines,...pricing}=await this.price(tx,bid,entries,access,doc.locationId);await tx.saleLine.deleteMany({where:{businessId:bid,saleId:id}});await tx.saleLine.createMany({data:lines.map(l=>({...l,saleId:id}))});
  await tx.sale.update({where:{id},data:{...pricing,...await customerFields(tx,bid,{...input,customerId:input.customerId===undefined?doc.customerId:input.customerId}),notes:input.notes,pricedBy:ctx.user.id,pricedName:ctx.user.name,revision:{increment:1}}});
  await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'sale.repriced',targetId:id,changes:{}}});return present(await tx.sale.findUniqueOrThrow({where:{id},include}),access);
 });}
 async updateInvoiceDate(ctx:AuthContext,bid:string,id:string,change:InvoiceDateInput){return this.auth.postingTransaction(bid,async tx=>{
  const {revision,invoiceDate:input}=change;
  const {doc,access}=await this.document(tx,ctx,bid,id,true);
  const completed=doc.status==='COMPLETED';
  if(completed){
   if(!canCorrectDate(access))fail('FORBIDDEN',403);
   requireOwnerPin(access);
   if(access.location.archivedAt)fail('LOCATION_ARCHIVED');
   if(!change.confirm||!change.reason)fail('VALIDATION_ERROR',422);
   if(doc.revision!==revision)fail('REVISION_CONFLICT');
   await entitled(tx,bid);
  }else this.edit(doc,access,revision);
  const zone=completed ? doc.timezone : reportTimezone(access.business);
  // datetime-local is wall time in the business zone, even on a travelling cashier's device.
  let invoiceDate:Date;
  if(input.length===16){
   const [local]=await tx.$queryRaw<{instant:Date;valid:boolean}[]>`
    SELECT instant, instant AT TIME ZONE ${zone} = ${input}::timestamp AS valid
    FROM (SELECT ${input}::timestamp AT TIME ZONE ${zone} AS instant) t`;
   if(!local?.valid)fail('VALIDATION_ERROR',422);
   invoiceDate=local.instant;
  }else invoiceDate=new Date(input);
  const now=new Date();
  const day=checkInvoiceDay(access.business,invoiceDate,now,zone);
  const previousDate=doc.invoiceDate??doc.completedAt;
  if(completed){
   if(!previousDate||!doc.invoiceDay)fail('SALE_STATE');
   const previousDay=doc.invoiceDay.toISOString().slice(0,10);
   const {booksClosedThrough}=access.business;
   if(booksClosedThrough && previousDay<=booksClosedThrough)fail('PERIOD_CLOSED');
   if(previousDay<ledgerStartDay(access.business))fail('INVOICE_BEFORE_OPENING',422);
   if(previousDate.getTime()===invoiceDate.getTime())fail('INVOICE_UNCHANGED',422);
   const firstReturn=await tx.adjustment.findFirst({
    where:{businessId:bid,sourceId:id,kind:'CUSTOMER_RETURN',status:'COMPLETED'},
    orderBy:{completedAt:'asc'},select:{completedAt:true},
   });
   if(firstReturn?.completedAt && day>businessDay(firstReturn.completedAt,zone))fail('INVOICE_AFTER_RETURN',422);
   const prior=await tx.saleDateCorrection.findFirst({where:{businessId:bid,saleId:id},select:{id:true}});
   const correction=await tx.saleDateCorrection.create({data:{
    businessId:bid,saleId:id,revision:revision+1,previousDate,invoiceDate,
    actorId:ctx.user.id,actorName:access.user.name,reason:change.reason!,createdAt:now,
   }});
   await moveSaleRecognition(tx,{
    businessId:bid,sourceId:correction.id,reference:doc.reference,currency:doc.currency,
    locationId:doc.locationId,actorId:ctx.user.id,postedAt:now,
   },id,previousDay,day,!prior);
  }
  const updated=await tx.sale.update({where:{id},data:{invoiceDate,revision:{increment:1}},include});
  await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'sale.invoice_date_changed',targetId:id,
   changes:{invoiceDate:invoiceDate.toISOString(),...(completed&&{previousDate:previousDate!.toISOString(),revision:updated.revision})}}});
  return present(updated,access);
 });}
 async closeDraft(ctx:AuthContext,bid:string,id:string,revision:number,status:'CANCELLED'|'DELETED'){
  return this.auth.transaction(async tx=>{
   const {doc,access}=await this.document(tx,ctx,bid,id,true);
   if(!access.permissions['sales.delete']||!mayManageSale(doc.actorId,access))fail('FORBIDDEN',403);
   if(status==='DELETED'&&doc.status==='DELETED')return present(doc,access);
   this.edit(doc,access,revision);
   const updated=await tx.sale.update({where:{id},data:{status,revision:{increment:1}},include});
   await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:status==='DELETED'?'sale.deleted':'sale.cancelled',targetId:id,changes:{}}});
   return present(updated,access);
  });
 }
 async checkout(ctx:AuthContext,bid:string,id:string,input:Checkout){return this.auth.postingTransaction(bid,async tx=>{
  const {doc,access}=await this.document(tx,ctx,bid,id,true),requestHash=hash(input);
  if(!access.permissions['sales.create']||(doc.actorId!==ctx.user.id&&!access.permissions['sales.manage']))fail('FORBIDDEN',403);
  if(doc.status==='COMPLETED'){if(doc.checkoutKey!==input.clientKey||doc.checkoutHash!==requestHash)fail('IDEMPOTENCY_CONFLICT');return present(doc,access);}
  this.edit(doc,access,input.revision);if(access.location.archivedAt)fail('LOCATION_ARCHIVED');await entitled(tx,bid);
  if(await tx.sale.findUnique({where:{businessId_checkoutKey:{businessId:bid,checkoutKey:input.clientKey}}}))fail('IDEMPOTENCY_CONFLICT');
  if(doc.expiresAt<=new Date())fail('QUOTE_EXPIRED');if(exactMoney(input.expectedTotal,doc.currencyDigits)!==scaled(doc.total.toFixed(4)))fail('TOTAL_CHANGED');
  for(const line of doc.lines){
   if(line.catalogueUnitPrice!==null)checkUnitPriceChange(access,line.catalogueUnitPrice.gt(line.unitPrice));
   if(!access.permissions['sales.discount']&&line.priceDiscountPercent===null&&(line.discount.gt(0)||line.discountPercent?.gt(0)))fail('FORBIDDEN',403);
  }
  const details=input.customerDetails;
  if(details?.customerId!==undefined && details.customerId!==doc.customerId && !access.permissions['customers.view'])fail('FORBIDDEN',403);
  const customerId=details?.customerId===undefined?doc.customerId:details.customerId;
  const metadata=details?{...await customerFields(tx,bid,{...details,customerId}),notes:details.notes}:{};
  const received=exactMoney(input.payment.received,doc.currencyDigits),total=scaled(doc.total.toFixed(4));
  if(received<total||(input.payment.method!=='CASH'&&(received!==total||!input.payment.reference)))fail('PAYMENT_INVALID',422);
  const postedAt=input.payment.method==='CASH'?(await lockCash(tx,bid,doc.locationId,access.business.timezone)).at:new Date();
  const invoiceDay=checkInvoiceDay(access.business,doc.invoiceDate??postedAt,postedAt);
  for(const line of doc.lines){
   if(!line.product.active)fail('PRODUCT_INACTIVE');
   if(line.product.unit!==line.unit)fail('SALE_UNIT_CHANGED');
   if(line.packId&&!line.product.packs.some(pack=>pack.id===line.packId&&pack.baseQuantity.equals(line.factor)))fail('PACK_NOT_FOUND');
   if(!line.product.sellingPrice.equals(line.catalogueUnitPrice??line.unitPrice))fail('PRICE_CHANGED');
  }
  const cost=await postSaleStock(tx,doc,ctx.user.id,details?.notes??doc.notes);
  const tax=scaled(doc.tax.toFixed(4));
  await postSale(tx,{businessId:bid,locationId:doc.locationId,sourceId:id,reference:doc.reference,
    currency:doc.currency,actorId:ctx.user.id,postedAt},invoiceDay,input.payment.method,total,
    {sales:-scaled(doc.subtotal.toFixed(4)),returns:scaled(doc.discount.toFixed(4)),tax:-tax,cost,inventory:-cost});
  await tx.salePayment.create({data:{businessId:bid,saleId:id,method:input.payment.method,createdAt:postedAt,amount:doc.total,received:input.payment.received,change:checked(received-total),reference:input.payment.reference,actorId:ctx.user.id,actorName:ctx.user.name}});
  const program=programOf(access.business.loyaltyProgram);
  const day=customerId&&program.enabled?businessDay(postedAt,access.business.timezone):null;
  if(customerId&&day)await recordVisit(tx,bid,customerId,id,day,program);
  await tx.sale.update({where:{id},data:{...metadata,timezone:reportTimezone(access.business),loyaltyDay:day,status:'COMPLETED',revision:{increment:1},checkoutKey:input.clientKey,checkoutHash:requestHash,completedBy:ctx.user.id,completedName:access.user.name,completedRole:access.membership.role,completedAt:postedAt}});
  await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'sale.completed',targetId:id,changes:{}}});return present(await tx.sale.findUniqueOrThrow({where:{id},include}),access);
 }).catch(error=>{if((error as {code?:string}).code==='P2002')fail('IDEMPOTENCY_CONFLICT');throw error;});}
}
