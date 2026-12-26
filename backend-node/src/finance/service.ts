import { ledgerStartDay } from '../books/start.js';
import {supplierActivity} from './supplier-balances.js';
import { invoiceDiscount } from '../operations/invoice-discount.js';
import {businessDateRange,localDayStart,reportTimezone} from '../businesses/date-range.js';
import { purchaseReference } from '../operations/purchase-reference.js';
import {withVarianceEntries} from './variance.js';
import {postPayment} from '../books/post.js';
import {queueClosingReports} from '../reports/delivery.js';
import {randomUUID} from 'node:crypto';
import type {AuthService,AuthContext,Tx} from '../auth/service.js';
import {requireLocation} from '../locations/access.js';
import {scaled,fixed} from '../operations/decimal.js';
import {checked,exactMoney,currencyDigits,lineGross} from '../sales/money.js';
import {fail,hash,entitled,locationScope} from '../workflows/shared.js';
import {businessDay,lockCash} from './cash.js';
import type {PaymentInput,CloseInput,ReversalInput} from './contracts.js';
export const incoming=(kind:string)=>kind==='SUPPLIER_REFUND'||kind==='CASH_IN';
// Drawer totals and history include payment movements, just like the cash report.
async function requireDrawerAccess(auth:AuthService,tx:Tx,ctx:AuthContext,bid:string,locationId:string){
 const access=await requireLocation(auth,tx,ctx,bid,locationId,'cash.close',false);
 if(!access.permissions['payments.view'])fail('FORBIDDEN',403);
 return access;
}
export async function supplierBalance(tx:Tx,bid:string,id:string){
 const d=await tx.purchaseDocument.findFirst({where:{businessId:bid,id,kind:'RECEIPT',status:'COMPLETED'},include:{lines:true}});if(!d?.locationId)fail('NOT_FOUND',404);
 const digits=currencyDigits(d.currency),gross=d.lines.reduce((s,l)=>s+scaled(l.netAmount?.toFixed(4)??lineGross(l.baseQuantity.toFixed(4),l.unitCost.toFixed(4),digits)),0n)-await invoiceDiscount(tx,bid,id);
 const activity=await supplierActivity(tx,bid,[id]);
 return {doc:{...d,locationId:d.locationId},gross,...activity(id,gross)};
}
// Positive deltas increase the payable. Negative deltas increase the refund due.
// Walk-in cash purchases may settle in full without opening a supplier account.
export function checkSupplierBalance(balance:Awaited<ReturnType<typeof supplierBalance>>,delta:bigint) {
 if(!balance.doc.supplierId && balance.outstanding-balance.refundDue+delta!==0n)
  fail('SUPPLIER_BALANCE_REQUIRED',422);
}
export async function refundBalance(tx:Tx,bid:string,id:string){const d=await tx.adjustment.findFirst({where:{businessId:bid,id,kind:'CUSTOMER_RETURN',status:'COMPLETED'}});if(!d)fail('NOT_FOUND',404);const paid=(await tx.moneyEntry.findMany({where:{businessId:bid,sourceId:id,kind:'CUSTOMER_REFUND'}})).reduce((s,e)=>s+scaled(e.amount.toFixed(4)),0n);return {doc:d,paid,remaining:scaled(d.total.toFixed(4))-paid};}
export class FinanceService{
 constructor(readonly auth:AuthService){}
 async balance(ctx:AuthContext,bid:string,kind:string,id:string){return this.auth.transaction(async tx=>{
  if(kind==='SUPPLIER'){
   const b=await supplierBalance(tx,bid,id),a=await requireLocation(this.auth,tx,ctx,bid,b.doc.locationId,'payments.view',false);
   if(!a.permissions['catalogue.cost']||!a.permissions['purchasing.view'])fail('FORBIDDEN',403);
   // Older receipts can exceed the limit for an individual payment. Preserve
   // their full totals so users can settle the outstanding balance in stages.
   return {id,locationId:b.doc.locationId,reference:purchaseReference(b.doc),currency:b.doc.currency,currencyDigits:currencyDigits(b.doc.currency),
    gross:fixed(b.gross),credit:fixed(b.credits),paid:fixed(b.paid),refunded:fixed(b.refunded),
    outstanding:fixed(b.outstanding),refundDue:fixed(b.refundDue)};
  }
  const b=await refundBalance(tx,bid,id);await requireLocation(this.auth,tx,ctx,bid,b.doc.locationId,'payments.view',false);return {id,locationId:b.doc.locationId,reference:b.doc.reference,currency:b.doc.currency,currencyDigits:b.doc.currencyDigits,total:b.doc.total,paid:checked(b.paid),outstanding:checked(b.remaining)};
 });}
 async list(ctx:AuthContext,bid:string,query:{page:number;locationId?:string;kind?:'EXPENSE'|'CASH_OUT';expenseCategory?:string;from?:string;to?:string}){return this.auth.transaction(async tx=>{
  const {page,locationId,kind}=query;
  const {where,access}=await locationScope(this.auth,tx,ctx,bid,'payments.view');if(locationId)await requireLocation(this.auth,tx,ctx,bid,locationId,'payments.view',false);
  const createdAt=await businessDateRange(tx,reportTimezone(access.business),query);
  const category=query.expenseCategory==='other'
    ? {OR:[{expenseCategory:null},{expenseCategory:'other'}]}
    : query.expenseCategory ? {expenseCategory:query.expenseCategory} : {};
  const filter={...where,...category,...(createdAt&&{createdAt}),...(kind?{kind}:{}),...(locationId?{locationId}:{}),...(!kind&&(!access.permissions['catalogue.cost']||!access.permissions['purchasing.view'])?{kind:{notIn:['SUPPLIER_PAYMENT','SUPPLIER_REFUND']}}:{})};
  return {page,pageSize:25,total:await tx.moneyEntry.count({where:filter}),items:(await tx.moneyEntry.findMany({where:filter,skip:(page-1)*25,take:25,orderBy:[{createdAt:'desc'},{id:'desc'}],include:{location:{select:{name:true}},reversedBy:{select:{id:true,reason:true,actorName:true,createdAt:true}},reversalOf:{select:{id:true,reason:true,actorName:true,createdAt:true}}}})).map(({clientKey,requestHash,...e})=>e)};
 });}
 async create(ctx:AuthContext,bid:string,input:PaymentInput,retry=true):Promise<{id:string}>{try{return await this.auth.transaction(tx=>this.createInTransaction(tx,ctx,bid,input));}catch(e){if(retry&&(e as {code?:string}).code==='P2002')return this.create(ctx,bid,input,false);throw e;}}
 // Receipt confirmation must commit stock, the payable and its cash settlement together.
 async createInTransaction(tx:Tx,ctx:AuthContext,bid:string,input:PaymentInput){
  const a=await requireLocation(this.auth,tx,ctx,bid,input.locationId,'payments.manage',false);if(!a.permissions['payments.view'])fail('FORBIDDEN',403);
  if(input.kind.startsWith('SUPPLIER')&&(!a.permissions['catalogue.cost']||!a.permissions['purchasing.manage']))fail('FORBIDDEN',403);
  const requestHash=hash(input),prior=await tx.moneyEntry.findUnique({where:{businessId_clientKey:{businessId:bid,clientKey:input.clientKey}}});if(prior){if(prior.requestHash!==requestHash)fail('IDEMPOTENCY_CONFLICT');return {id:prior.id};}
  if(a.location.archivedAt)fail('LOCATION_ARCHIVED');await entitled(tx,bid);const amount=exactMoney(input.amount,currencyDigits(a.business.baseCurrency));
  if(input.kind.startsWith('SUPPLIER')){const b=await supplierBalance(tx,bid,input.sourceId!);if(b.doc.locationId!==input.locationId)fail('SOURCE_LOCATION_MISMATCH',422);if(b.doc.currency!==a.business.baseCurrency)fail('PAYMENT_CURRENCY_MISMATCH',409);if(amount>(input.kind==='SUPPLIER_PAYMENT'?b.outstanding:b.refundDue))fail('PAYMENT_EXCEEDS_BALANCE');
   checkSupplierBalance(b,input.kind==='SUPPLIER_PAYMENT'?-amount:amount);
  }
  if(input.kind==='CUSTOMER_REFUND'){const b=await refundBalance(tx,bid,input.sourceId!);if(b.doc.locationId!==input.locationId)fail('SOURCE_LOCATION_MISMATCH',422);if(b.doc.currency!==a.business.baseCurrency)fail('PAYMENT_CURRENCY_MISMATCH',409);if(amount>b.remaining)fail('PAYMENT_EXCEEDS_BALANCE');}
  const postedAt=input.method==='CASH'?(await lockCash(tx,bid,input.locationId,a.business.timezone)).at:new Date();
  await tx.business.update({where:{id:bid},data:{currencyLockedAt:a.business.currencyLockedAt??new Date()}});
  const entry=await tx.moneyEntry.create({data:{id:randomUUID(),businessId:bid,locationId:input.locationId,kind:input.kind,expenseCategory:input.expenseCategory,createdAt:postedAt,sourceId:input.sourceId??null,clientKey:input.clientKey,requestHash,method:input.method,amount:input.amount,currency:a.business.baseCurrency,reference:input.reference,reason:input.reason,actorId:ctx.user.id,actorName:ctx.user.name}});
  await postPayment(tx,entry);
  await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'payment.recorded',targetId:entry.id,changes:{kind:input.kind}}});return {id:entry.id};
 }
 async reverse(ctx:AuthContext,bid:string,id:string,input:ReversalInput,retry=true):Promise<{id:string}>{try{return await this.auth.transaction(async tx=>{
  const original=await tx.moneyEntry.findFirst({where:{businessId:bid,id}});if(!original)fail('NOT_FOUND',404);
  const a=await requireLocation(this.auth,tx,ctx,bid,original.locationId,'payments.reverse',false);
  if(!a.permissions['payments.view']||!a.permissions['payments.manage'])fail('FORBIDDEN',403);
  if(original.kind.startsWith('SUPPLIER')&&(!a.permissions['catalogue.cost']||!a.permissions['purchasing.manage']))fail('FORBIDDEN',403);
  await tx.$queryRaw`SELECT id FROM businesses WHERE id=${bid}::uuid FOR UPDATE`;
  const requestHash=hash({reversalOfId:id,...input}),prior=await tx.moneyEntry.findUnique({where:{businessId_clientKey:{businessId:bid,clientKey:input.clientKey}}});
  if(prior){if(prior.requestHash!==requestHash)fail('IDEMPOTENCY_CONFLICT');return {id:prior.id};}
  if(original.reversalOfId)fail('REVERSAL_NOT_ALLOWED');
  if(await tx.moneyEntry.findUnique({where:{reversalOfId:id}}))fail('PAYMENT_ALREADY_REVERSED');
  if(a.location.archivedAt)fail('LOCATION_ARCHIVED');await entitled(tx,bid);
  if(original.kind==='SUPPLIER_PAYMENT'||original.kind==='SUPPLIER_REFUND'){
   const b=await supplierBalance(tx,bid,original.sourceId!);
   const amount=scaled(original.amount.toFixed(4));
   checkSupplierBalance(b,original.kind==='SUPPLIER_PAYMENT'?amount:-amount);
  }
  const postedAt=original.method==='CASH'?(await lockCash(tx,bid,original.locationId,a.business.timezone)).at:new Date();
  const entry=await tx.moneyEntry.create({data:{businessId:bid,locationId:original.locationId,kind:original.kind,sourceId:original.sourceId,reversalOfId:id,expenseCategory:original.expenseCategory,clientKey:input.clientKey,requestHash,method:original.method,amount:original.amount.negated(),currency:original.currency,reference:original.reference,reason:input.reason,actorId:ctx.user.id,actorName:ctx.user.name,createdAt:postedAt}});
  await postPayment(tx,entry);
  await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'payment.reversed',targetId:id,changes:{reversalId:entry.id,reason:input.reason,amount:original.amount.toFixed(4),kind:original.kind}}});return {id:entry.id};
 });}catch(e){if(retry&&(e as {code?:string}).code==='P2002')return this.reverse(ctx,bid,id,input,false);throw e;}}
 async cashTotals(tx:Tx,bid:string,locationId:string,day:string){
  // SQL uses the business timezone, including DST, and includes all cash sources.
  // Gross flows are daily sums (38,4), so format them without the per-payment cap.
  const rows=await tx.$queryRaw<{currency:string;kind:string;amount:string;inflow:string;outflow:string}[]>`
   SELECT currency,kind,SUM(amount)::text AS amount,
     SUM(GREATEST(flow,0))::text AS inflow,SUM(GREATEST(-flow,0))::text AS outflow
   FROM (
    SELECT s.currency,'SALE' AS kind,p.amount,p.amount AS flow
    FROM sale_payments p JOIN sales s ON s.id=p.sale_id AND s.business_id=p.business_id JOIN businesses b ON b.id=s.business_id
    WHERE s.business_id=${bid}::uuid AND s.location_id=${locationId}::uuid AND p.method='CASH' AND to_char(p.created_at AT TIME ZONE b.timezone,'YYYY-MM-DD')=${day}
    UNION ALL
    SELECT e.currency,e.kind,e.amount,CASE WHEN e.kind IN ('SUPPLIER_REFUND','CASH_IN') THEN e.amount ELSE -e.amount END
    FROM money_entries e JOIN businesses b ON b.id=e.business_id
    WHERE e.business_id=${bid}::uuid AND e.location_id=${locationId}::uuid AND e.method='CASH' AND to_char(e.created_at AT TIME ZONE b.timezone,'YYYY-MM-DD')=${day}
   ) flows GROUP BY currency,kind`;
  if(new Set(rows.map(row=>row.currency)).size>1)fail('CASH_MIXED_CURRENCY',422);
  const amounts = new Map(rows.map(row => [row.kind, scaled(row.amount)]));
  const inflow = rows.reduce((sum,row)=>sum+scaled(row.inflow),0n),outflow = rows.reduce((sum,row)=>sum+scaled(row.outflow),0n);
  const sales = amounts.get('SALE') ?? 0n, refunds = amounts.get('CUSTOMER_REFUND') ?? 0n;
  const expenses = amounts.get('EXPENSE') ?? 0n, withdrawals = amounts.get('CASH_OUT') ?? 0n;
  const deposits=amounts.get('CASH_IN')??0n,supplierPayments=amounts.get('SUPPLIER_PAYMENT')??0n,supplierRefunds=amounts.get('SUPPLIER_REFUND')??0n;
  return {inflow,outflow,sales,refunds,expenses,withdrawals,deposits,supplierPayments,supplierRefunds,currency:rows[0]?.currency};
 }
 async cash(ctx:AuthContext,bid:string,locationId:string,day:string){return this.auth.transaction(async tx=>{
  const a=await requireDrawerAccess(this.auth,tx,ctx,bid,locationId);
  const totals=await this.cashTotals(tx,bid,locationId,day),closed=await tx.cashClose.findUnique({where:{businessId_locationId_day:{businessId:bid,locationId,day}}});
  const {inflow,outflow,sales,refunds,expenses,withdrawals} = totals;
  const currency=closed?.currency??totals.currency??a.business.baseCurrency;
  if(totals.currency&&totals.currency!==currency)fail('CASH_MIXED_CURRENCY',422);
  const previous=closed?null:await tx.cashClose.findFirst({where:{businessId:bid,locationId,day:{lt:day}},orderBy:{day:'desc'},select:{day:true,counted:true,currency:true}});
  const start=ledgerStartDay(a.business);
  const through=a.business.booksClosedThrough??'';
  const [pending]=await tx.$queryRaw<{day:string}[]>`
    SELECT c.day FROM cash_closes c WHERE c.business_id=${bid}::uuid AND c.location_id=${locationId}::uuid AND c.variance<>0
    AND c.day>=${start} AND c.day>${through}
    AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.business_id=c.business_id AND j.source='CASH_VARIANCE' AND j.source_id=c.id)
    ORDER BY c.day LIMIT 1`;
  const canSeeSupplier=a.permissions['catalogue.cost']&&a.permissions['purchasing.view'];
  return {varianceLocked:day<start||day<=through,previous,pendingDay:pending?.day??null,canApproveVariance:a.membership.role==='OWNER'&&a.permissions['payments.manage'],day,today:businessDay(new Date(),a.business.timezone),currency,currencyDigits:currencyDigits(currency),inflow:fixed(inflow),outflow:fixed(outflow),closed:closed?(await withVarianceEntries(tx,bid,[closed]))[0]:null,
    breakdown:{sales:fixed(sales),refunds:fixed(refunds),expenses:fixed(expenses),withdrawals:fixed(withdrawals),deposits:fixed(totals.deposits),
      other:fixed(totals.deposits+totals.supplierRefunds-totals.supplierPayments),
      ...(canSeeSupplier?{supplierPayments:fixed(totals.supplierPayments),supplierRefunds:fixed(totals.supplierRefunds)}:{restrictedNet:fixed(totals.supplierRefunds-totals.supplierPayments)})}};
 });}
 async cashHistory(ctx:AuthContext,bid:string,locationId:string,page:number){return this.auth.transaction(async tx=>{
  await requireDrawerAccess(this.auth,tx,ctx,bid,locationId);
  const where={businessId:bid,locationId};
  return {page,pageSize:25,total:await tx.cashClose.count({where}),
    items:await withVarianceEntries(tx,bid,await tx.cashClose.findMany({where,skip:(page-1)*25,take:25,orderBy:{day:'desc'}}))};
 });}
 async close(ctx:AuthContext,bid:string,input:CloseInput){return this.auth.transaction(async tx=>{
  const a=await requireDrawerAccess(this.auth,tx,ctx,bid,input.locationId);
  await tx.$queryRaw`SELECT id FROM businesses WHERE id=${bid}::uuid FOR UPDATE`;
  const prior=await tx.cashClose.findUnique({where:{businessId_locationId_day:{businessId:bid,locationId:input.locationId,day:input.day}}});if(prior){if(prior.opening.equals(input.opening)&&prior.counted.equals(input.counted)&&prior.expected.equals(input.expected)&&prior.reason===input.reason)return prior;fail('CASH_DAY_CLOSED');}
  if(a.business.booksClosedThrough&&input.day<=a.business.booksClosedThrough)fail('PERIOD_CLOSED');
  if(input.day>businessDay(new Date(),a.business.timezone))fail('FUTURE_DAY',422);await entitled(tx,bid);
  if(!await localDayStart(tx,a.business.timezone,input.day))fail('INVALID_DATE',422);
  const totals=await this.cashTotals(tx,bid,input.locationId,input.day);
  const currency=totals.currency??a.business.baseCurrency;
  const digits=currencyDigits(currency),opening=exactMoney(input.opening,digits),counted=exactMoney(input.counted,digits),expected=opening+totals.inflow-totals.outflow,variance=counted-expected;
  if(variance!==0n&&input.day<ledgerStartDay(a.business))fail('PERIOD_CLOSED');
  if(scaled(input.expected)!==expected)fail('CASH_TOTAL_CHANGED');if(variance!==0n&&input.reason.length<5)fail('VARIANCE_REASON_REQUIRED',422);if(expected>999999999999999999n||expected< -999999999999999999n||variance>999999999999999999n||variance< -999999999999999999n)fail('MONEY_OVERFLOW',422);
  await tx.business.update({where:{id:bid},data:{currencyLockedAt:a.business.currencyLockedAt??new Date()}});
  const entry=await tx.cashClose.create({data:{businessId:bid,locationId:input.locationId,day:input.day,opening:input.opening,counted:input.counted,inflow:fixed(totals.inflow),outflow:fixed(totals.outflow),expected:fixed(expected),variance:fixed(variance),reason:input.reason,currency,actorId:ctx.user.id,actorName:ctx.user.name}});await tx.authAudit.create({data:{businessId:bid,userId:ctx.user.id,action:'cash.closed',targetId:entry.id,changes:{day:input.day}}});await queueClosingReports(tx,entry);return entry;
 });}
}
