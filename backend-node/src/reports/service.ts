import {supplierActivity} from '../finance/supplier-balances.js';
import {invoiceDays} from '../sales/invoice-time.js';
import {reportTimezone} from '../businesses/date-range.js';
import { invoiceDiscounts } from '../operations/invoice-discount.js';
import { salesPage, saleTotals, receiptTotals, reportLocations, lowStockPage, layerTotals, type Margin, type ReportRange } from './aggregates.js';
import { purchaseReference, receiptAliases } from '../operations/purchase-reference.js';
import { ownerPinStatus, requireOwnerPin } from '../businesses/access.js';
import {catalogueValue} from '../operations/valuation.js';
import type {Prisma} from '../generated/prisma/client.js';
import type {AuthService,AuthContext,Tx} from '../auth/service.js';
import {requireLocation} from '../locations/access.js';
import {locationScope,fail} from '../workflows/shared.js';
import {credit} from '../workflows/service.js';
import {fixed,scaled} from '../operations/decimal.js';
import {currencyDigits,lineGross} from '../sales/money.js';
import {billingState, planFeatures} from '../billing/entitlements.js';
export type ReportQuery={from:string;to:string;locationId?:string;view:'summary'|'stock'|'sales'|'purchases'|'returns'|'payments'|'expenses'|'profit'|'cash'|'balances'|'refunds';page:number;lowStock:boolean;export:boolean;format?:'rows'};
export function csvCell(v:unknown){let s=v==null?'':String(v);if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}

// Only decimal amounts produced by the server may carry an unescaped minus.
// Keep spreadsheet formula protection for all user-supplied names and references.
const signedColumns = new Set(['amount','opening','inflow','outflow','expected','counted','variance',
  'paid','refundReceived','total','credit','outstanding','refundDue','onHand','reserved','available','estimatedValue']);
function reportCell(key:string,value:unknown){
 if(signedColumns.has(key) && typeof value==='string' && /^-\d+(?:\.\d+)?$/.test(value))return '"'+value+'"';
 return csvCell(value);
}

async function exportReport(tx:Tx, businessId:string, userId:string, q:ReportQuery,
 base:{currency:string;from:string;to:string}, headers:string[], rows:Record<string,unknown>[]) {
 await tx.authAudit.create({data:{businessId,userId,action:'report.exported',changes:{view:q.view,rowCount:rows.length}}});
 if(q.format==='rows')return {...base,headers,items:rows,total:rows.length};
 const csv=[headers.map(csvCell).join(','),...rows.map(row=>headers.map(key=>reportCell(key,row[key])).join(','))].join('\r\n');
 return {...base,filename:`${q.view}-${q.from}-${q.to}.csv`,csv,total:rows.length};
}

const metricRows=(metrics:Record<string,unknown>, currency:string)=>Object.entries(metrics)
 .map(([metric,amount])=>({metric,amount,currency:metric==='saleCount'||metric==='zeroStockProducts'?'':currency}));

export class ReportService{
 constructor(readonly auth:AuthService){}
 async read(ctx:AuthContext,bid:string,q:ReportQuery){return this.auth.transaction(async tx=>{
  const {where,access}=await locationScope(this.auth,tx,ctx,bid,'reports.view');if(q.locationId)await requireLocation(this.auth,tx,ctx,bid,q.locationId,'reports.view',false);
  const scoped={...where,...(q.locationId?{locationId:q.locationId}:{})},cost=access.permissions['catalogue.cost'],purchase=cost&&access.permissions['purchasing.view'],currency=access.business.baseCurrency,digits=currencyDigits(currency);
  if (['profit','payments','expenses','cash','balances','refunds'].includes(q.view)) requireOwnerPin(access);
  const pin = ownerPinStatus(access);
  const financeVisible = !pin.enabled || Boolean(pin.unlockedUntil && pin.unlockedUntil.getTime() > Date.now());
  const state = q.view==='profit'||q.view==='summary' ? await billingState(tx,bid) : null;
  const {growth:profitAllowed,pro:costAnalysis}=planFeatures(state?.subscription?.plan.tier,state?.active??false);
  const calendarDays=(new Date(q.to).getTime()-new Date(q.from).getTime())/86400000+1;
  if(calendarDays<1||calendarDays>366)fail('REPORT_RANGE',422);
  const timezone=q.view==='cash'?access.business.timezone:reportTimezone(access.business);
  const bounds=await tx.$queryRaw<{start:Date;end:Date}[]>`SELECT (${q.from}::date)::timestamp AT TIME ZONE ${timezone} AS start,(${q.to}::date+1)::timestamp AT TIME ZONE ${timezone} AS end`;
  const range={gte:bounds[0]!.start,lt:bounds[0]!.end};
  const calendarRange={...range,days:{from:q.from,to:q.to}};
  const base={currency,currencyDigits:digits,from:q.from,to:q.to,timeBasis:timezone};
  const limit=10000;
  if (q.view === 'profit') {
   if (!cost || !access.permissions['payments.view']) fail('FORBIDDEN',403);
   if (!profitAllowed) fail('PLAN_FEATURE_REQUIRED',403);
   const totals = await summaryTotals(tx,bid,calendarRange,scoped,digits);
   const { saleSubtotal, salesDiscounts, salesTax, sales, customerReturns, netTax, netSales, netSalesExTax, expenses, grossProfit, estimatedProfit, estimatedCost,
     damageCost, transferLossCost, supplierReturnAdjustment, inventoryAdjustment, purchaseDiscounts, countAdjustmentValue, unvaluedTransferLosses } = totals;
   const metrics = {saleSubtotal, salesDiscounts, negotiatedDiscounts:totals.negotiatedDiscounts, salesTax, sales, customerReturns, netTax, netSales, netSalesExTax,
     grossProfit, estimatedProfit,
     ...(costAnalysis && {estimatedCost, expenses, stockProfitImpact:totals.stockProfitImpact, cashVarianceExpense:totals.cashVarianceExpense, damageCost, transferLossCost, supplierReturnAdjustment, inventoryAdjustment, ...(purchase && purchaseDiscounts!=='0.0000' && {purchaseDiscounts}), countAdjustmentValue})};
   const currencies = new Set([...totals.salesCurrencies,...totals.expenseCurrencies,...totals.costCurrencies,
    ...(totals.hasTransferLosses?[currency]:[])]);
   if(currencies.size>1)fail('REPORT_MIXED_CURRENCY',422);
   const reportCurrency=[...currencies][0]??currency;
   const metadata={...base,currency:reportCurrency,currencyDigits:currencyDigits(reportCurrency)};
   if (q.export) {
    const result=await exportReport(tx,bid,ctx.user.id,q,metadata,['metric','amount','currency'],metricRows(metrics,reportCurrency));
    return {...result,unvaluedTransferLosses};
   }
   return {...metadata,...metrics,unvaluedTransferLosses};
  }
  if(q.view==='summary'){
   const totals=await summaryTotals(tx,bid,calendarRange,{...(q.locationId?{locationId:q.locationId}:{}),...(where.location?{location:where.location}:{})},digits);
   const {expenses,cashVarianceExpense,estimatedProfit,grossProfit,stockProfitImpact,transferLossCost,unvaluedTransferLosses,estimatedCost,damageCost,supplierReturnAdjustment,inventoryAdjustment,purchaseDiscounts,countAdjustmentValue,salesCurrencies,expenseCurrencies,costCurrencies,hasTransferLosses,...publicTotals}=totals;
   const received=purchase?await receiptTotals(tx,bid,range,scoped):null;
   const canSeeExpenses=financeVisible&&access.permissions['payments.view'];
   const canSeeProfit=canSeeExpenses&&cost&&profitAllowed;
   const currencies=new Set([...salesCurrencies,...(received?.currencies??[]),
    ...(canSeeExpenses?expenseCurrencies:[]),...(canSeeProfit?costCurrencies:[]),...(canSeeProfit&&hasTransferLosses?[currency]:[])]);
   if(currencies.size>1){
    if(q.export)fail('REPORT_MIXED_CURRENCY',422);
    return {...base,saleCount:totals.saleCount,zeroStockProducts:totals.zeroStockProducts,mixedCurrencies:true};
   }
   const reportCurrency=[...currencies][0]??currency;
   const metadata={...base,currency:reportCurrency,currencyDigits:currencyDigits(reportCurrency)};
   const metrics={...publicTotals,...(received?{purchases:fixed(received.amount)}:{}),
    ...(canSeeExpenses?{expenses,cashVarianceExpense}:{}),...(canSeeProfit?{grossProfit,estimatedProfit}:{}),...(canSeeProfit&&costAnalysis?{estimatedCost,stockProfitImpact,transferLossCost,damageCost,supplierReturnAdjustment,inventoryAdjustment,...(purchase && purchaseDiscounts!=='0.0000' && {purchaseDiscounts}),countAdjustmentValue}:{})};
   if(q.export){
    const result=await exportReport(tx,bid,ctx.user.id,q,metadata,['metric','amount','currency'],metricRows(metrics,reportCurrency));
    return {...result,...(canSeeProfit?{unvaluedTransferLosses}:{})};
   }
   return {...metadata,...metrics,...(canSeeProfit?{unvaluedTransferLosses}:{})};
  }
  if((q.view==='purchases'||q.view==='balances')&&!purchase)fail('FORBIDDEN',403);
  if(['payments','expenses','refunds','cash','balances'].includes(q.view)&&!access.permissions['payments.view'])fail('FORBIDDEN',403);
  if(q.view==='cash'&&!access.permissions['cash.close'])fail('FORBIDDEN',403);
  let rows:Record<string,unknown>[]=[];
  let pagedTotal:number|undefined;
  const paging={skip:q.export?0:(q.page-1)*25,take:q.export?limit+1:25};
  if(q.view==='stock'){
   const low=q.lowStock?await lowStockPage(tx,bid,scoped,paging):null;
   if(low&&low.ids.length>limit)fail('REPORT_TOO_LARGE',422);
   if(!q.export)pagedTotal=low?.total??await tx.stockBalance.count({where:scoped});
   const data=await tx.stockBalance.findMany({
    where:{...scoped,...(low?{id:{in:low.ids}}:{})},
    include:{product:{select:{sku:true,name:true,unit:true,minimumStock:true,purchasePrice:true,
      barcodes:{select:{value:true}}}},location:{select:{name:true}}},
    orderBy:[{locationId:'asc'},{productId:'asc'}],...(low?{}:paging),
   });
   if(data.length>limit)fail('REPORT_TOO_LARGE',422);
   const fifoValues=cost&&access.business.fifoStartedAt&&data.length
    ?await layerTotals(tx,bid,data.map(r=>r.id)):null;
   if(fifoValues)for(const r of data){
    if((fifoValues.get(r.id)?.quantity??0n)!==scaled(r.onHand.toFixed(4)))fail('FIFO_REVIEW_REQUIRED');
   }
   rows=data.map(r=>({
    location:r.location.name,sku:r.product.sku,barcodes:r.product.barcodes.map(b=>b.value).join(' | '),
    product:r.product.name,unit:r.product.unit,onHand:r.onHand.toFixed(4),reserved:r.reserved.toFixed(4),
    available:fixed(scaled(r.onHand.toFixed(4))-scaled(r.reserved.toFixed(4))),minimum:r.product.minimumStock.toFixed(4),
    ...(cost?{estimatedValue:fixed(fifoValues
     ? fifoValues.get(r.id)?.value??0n
     : r.carryingValue!==null?scaled(r.carryingValue.toFixed(4)):catalogueValue(scaled(r.onHand.toFixed(4)),scaled(r.product.purchasePrice.toFixed(4)),digits))}:{}),
   }));
  }else if(q.view==='sales'){
   const where={...scoped,status:'COMPLETED' as const,invoiceDay:invoiceDays(q)};
   if(!q.export)pagedTotal=await tx.sale.count({where});
   else if(await tx.sale.count({where,take:limit+1})>limit)fail('REPORT_TOO_LARGE',422);
   const invoices=await salesPage(tx,bid,calendarRange,scoped,paging);
   // Spreadsheets otherwise see the UTC day when local midnight falls on the preceding UTC date.
   if(q.export&&q.format!=='rows'){
    const calendars=new Map<string,Intl.DateTimeFormat>();
    rows=invoices.map(row=>{
     const zone=row.invoiceTimezone;
     if(!calendars.has(zone))calendars.set(zone,new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}));
     return {...row,date:calendars.get(zone)!.format(new Date(row.date))};
    });
   }else rows=invoices;
  }else if(q.view==='returns'){
   const where={...scoped,status:'COMPLETED',completedAt:range,kind:{in:purchase?['CUSTOMER_RETURN','SUPPLIER_RETURN']:['CUSTOMER_RETURN']}};
   if(!q.export)pagedTotal=await tx.adjustment.count({where});
   const returns=await tx.adjustment.findMany({where,orderBy:[{completedAt:'desc'},{id:'asc'}],...paging});
   const aliases=await receiptAliases(tx,bid,returns.map(r=>r.sourceReference));
   rows=returns.map(r=>({reference:r.reference,location:r.locationName,kind:r.kind,source:aliases.get(r.sourceReference)??r.sourceReference,date:r.completedAt?.toISOString(),credit:r.total.toFixed(currencyDigits(r.currency)),currency:r.currency}));
  } else if (q.view === 'cash') {
   const where = {...scoped,day:{gte:q.from,lte:q.to}};
   if (!q.export) pagedTotal = await tx.cashClose.count({where});
   const closes = await tx.cashClose.findMany({where,include:{location:{select:{name:true}}},orderBy:[{day:'desc'},{id:'asc'}],...paging});
   rows = closes.map(r => {
    const precision = currencyDigits(r.currency);
    return {day:r.day,location:r.location.name,opening:r.opening.toFixed(precision),inflow:r.inflow.toFixed(precision),
     outflow:r.outflow.toFixed(precision),expected:r.expected.toFixed(precision),counted:r.counted.toFixed(precision),
     variance:r.variance.toFixed(precision),currency:r.currency,reason:r.reason};
   });
  } else if (q.view === 'payments' || q.view === 'expenses') {
   const where = {...scoped,createdAt:range,...(q.view==='expenses'?{kind:'EXPENSE'}:!purchase?{kind:{notIn:['SUPPLIER_PAYMENT','SUPPLIER_REFUND']}}:{})};
   if (!q.export) pagedTotal = await tx.moneyEntry.count({where});
   const entries = await tx.moneyEntry.findMany({where,include:{location:{select:{name:true}}},orderBy:[{createdAt:'desc'},{id:'asc'}],...paging});
   rows = entries.map(r => ({reference:r.reference,location:r.location.name,kind:r.kind,reversalOfId:r.reversalOfId??'',
    method:r.method,date:r.createdAt.toISOString(),amount:r.amount.toFixed(currencyDigits(r.currency)),currency:r.currency,reason:r.reason}));
  }
  else if(q.view==='refunds'){
   const refundWhere={...scoped,kind:'CUSTOMER_RETURN',status:'COMPLETED'};
   if(!q.export)pagedTotal=await tx.adjustment.count({where:refundWhere});
   const returns=await tx.adjustment.findMany({where:refundWhere,orderBy:[{completedAt:'desc'},{id:'asc'}],...paging});if(returns.length>limit)fail('REPORT_TOO_LARGE',422);
   const paid=await tx.moneyEntry.groupBy({by:['sourceId'],where:{businessId:bid,sourceId:{in:returns.map(r=>r.id)},kind:'CUSTOMER_REFUND'},_sum:{amount:true}});
   const paidBySource=new Map(paid.map(p=>[p.sourceId,p._sum.amount?.toFixed(4)??'0']));
   rows=returns.map(r=>{const refund=scaled(paidBySource.get(r.id)??'0');return {reference:r.reference,source:r.sourceReference,location:r.locationName,credit:r.total.toFixed(currencyDigits(r.currency)),paid:fixed(refund),outstanding:fixed(scaled(r.total.toFixed(4))-refund),currency:r.currency};});
  }
  else{
   const receiptWhere={...scoped,kind:'RECEIPT',status:'COMPLETED',...(q.view==='purchases'?{completedAt:range}:{})};
   if(!q.export)pagedTotal=await tx.purchaseDocument.count({where:receiptWhere});
   const receipts=await tx.purchaseDocument.findMany({where:receiptWhere,include:{lines:true},orderBy:[{completedAt:'desc'},{id:'asc'}],...paging});if(receipts.length>limit)fail('REPORT_TOO_LARGE',422);
   const receiptIds=receipts.map(r=>r.id);
   const activity=await supplierActivity(tx,bid,q.view==='balances'?receiptIds:[]);
   const reductions=await invoiceDiscounts(tx,bid,receiptIds);
   for(const r of receipts){const total=r.lines.reduce((s,l)=>s+scaled(l.netAmount?.toFixed(4)??lineGross(l.baseQuantity.toFixed(4),l.unitCost.toFixed(4),currencyDigits(r.currency))),0n)-(reductions.get(r.id)??0n);
    if(q.view==='balances'){
     const {credits,paid,refunded,outstanding,refundDue}=activity(r.id,total);
     rows.push({...(q.export?{}:{documentId:r.id}),reference:purchaseReference(r),supplier:r.supplierId?r.supplierName:'',location:r.locationName,
      total:fixed(total),credit:fixed(credits),paid:fixed(paid),refundReceived:fixed(refunded),
      outstanding:fixed(outstanding),refundDue:fixed(refundDue),currency:r.currency});
    }else rows.push({reference:purchaseReference(r),supplier:r.supplierName,location:r.locationName,date:r.completedAt?.toISOString(),total:fixed(total),currency:r.currency});}
  }
  if(rows.length>limit)fail('REPORT_TOO_LARGE',422);
  const headers=Object.keys(rows[0]??{}).filter(name=>name!=='invoiceTimezone'&&name!=='documentId');
  if(q.export)return exportReport(tx,bid,ctx.user.id,q,base,headers,rows);
  return {...base,headers,page:q.page,pageSize:25,total:pagedTotal??rows.length,items:pagedTotal===undefined?rows.slice((q.page-1)*25,q.page*25):rows};
 });}
}

// These adjustments exist only in the journal. Ordinary expense payments
// (including manually entered bank fees) are already counted from money entries.
async function journalAdjustments(tx:Tx, businessId:string, {days,...range}:ReportRange,
  locations:string[]|null, asOf?:Date) {
  // Historical drawer variances and card settlements may use synthetic noon
  // in the ledger timezone. Keep their effective day separate from the
  // recording cutoff, even if the reporting timezone falls on another date.
  const ledgerDaySources = ['CASH_VARIANCE','SETTLEMENT'];
  const period: Prisma.JournalEntryWhereInput = days ? { OR:[
    {source:{in:ledgerDaySources},day:{gte:days.from,lte:days.to}},
    {source:{notIn:ledgerDaySources},postedAt:range},
  ] } : {postedAt:range};
  const lines = await tx.journalLine.findMany({
    where:{
      businessId,
      entry:{AND:period, locationId:locations ? {in:locations} : undefined,
        // Year-end transfers can include variance lines but never change operating results.
        source:{notIn:['YEAR_CLOSE','YEAR_REOPEN']},
        // Older entries predate the recording clock. New approvals cannot change an earlier snapshot.
        ...(asOf && {OR:[{recordedAt:null},{recordedAt:{lt:asOf}}]})},
      OR:[
        {purpose:{in:['cost','purchasediscount']}, entry:{source:'PURCHASE_DISCOUNT'}},
        {purpose:'cashvariance', entry:{source:'CASH_VARIANCE'}},
        {purpose:'fees', entry:{source:'SETTLEMENT'}},
        {purpose:'capital', entry:{source:'EXPENSE'}},
        {purpose:'other', entry:{source:'LOYALTY_GIFT'}},
        // Counts already use the amounts on adjustment lines.
        {purpose:'variance', entry:{source:{not:'COUNT'}}},
      ],
    },
    select:{purpose:true, amount:true, entry:{select:{currency:true,source:true,sourceId:true,recordedAt:true}}}, take:10001,
  });
  if(lines.length>10000) fail('REPORT_TOO_LARGE',422);
  // A queued request may straddle the recording-time migration. Keep historical
  // postings unless their audit shows they were recorded after the request.
  const legacy = asOf ? lines.filter(l=>!l.entry.recordedAt) : [];
  const variances = legacy.filter(l=>l.purpose==='cashvariance').map(l=>l.entry.sourceId);
  const lateApprovals = new Set(variances.length ? (await tx.authAudit.findMany({
    where:{businessId,action:'cash.variance.approved',targetId:{in:variances},createdAt:{gte:asOf}},
    select:{targetId:true},
  })).map(row=>row.targetId) : []);
  // SETTLEMENT points to the bank match. Its audit names the original card
  // entry number, not the settlement journal number or the match UUID.
  const settlements = legacy.filter(l=>l.purpose==='fees').map(l=>l.entry.sourceId);
  const lateSettlements = new Set(settlements.length ? (await tx.$queryRaw<{id:string}[]>`
    SELECT m.id FROM bank_matches m
    WHERE m.business_id=${businessId}::uuid AND m.id=ANY(${settlements}::uuid[])
      AND EXISTS (
        SELECT 1 FROM auth_audit a
        WHERE a.business_id=m.business_id AND a.action='books.match'
          AND a.created_at>=${asOf} AND a.changes->>'entry'=m.entry_number::text
      )`).map(row=>row.id) : []);
  // Use the expense side of the approved posting. A shortage is a debit
  // and a surplus is a credit. Both enter profit only through expenses.
  let purchaseDiscounts=0n,discountCost=0n,cashVarianceExpense=0n, additionalExpenses=0n, inventoryAdjustment=0n;
  const supplierReturns=new Map<string,bigint>();
  const capitalReversals=new Set<string>();
  const costCurrencies=new Set<string>();
  const currencies=new Set<string>();
  for(const line of lines){
    if(line.purpose==='fees' && lateSettlements.has(line.entry.sourceId))continue;
    const amount=scaled(line.amount.toFixed(4));
    if(line.purpose==='capital'){
      capitalReversals.add(line.entry.sourceId);
      continue;
    }
    if(line.purpose==='purchasediscount'){
      purchaseDiscounts-=amount;
      costCurrencies.add(line.entry.currency);
      continue;
    }
    if(line.purpose==='cost'){
      discountCost+=amount;
      costCurrencies.add(line.entry.currency);
      continue;
    }
    if(line.purpose==='variance'){
      costCurrencies.add(line.entry.currency);
      if(line.entry.source==='SUPPLIER_RETURN') supplierReturns.set(line.entry.sourceId,-amount);
      else inventoryAdjustment-=amount;
      continue;
    }
    if(line.purpose==='cashvariance'){
      if(lateApprovals.has(line.entry.sourceId))continue;
      cashVarianceExpense+=amount;
    }else additionalExpenses+=amount;
    currencies.add(line.entry.currency);
  }
  return {purchaseDiscounts,discountCost,cashVarianceExpense,additionalExpenses,currencies,inventoryAdjustment,supplierReturns,capitalReversals,costCurrencies};
}

// Product rankings consume exactly the same scoped sale and return lines as the statement.
export async function summaryTotals(tx:Tx,bid:string,{days,...range}:ReportRange,scope:{locationId?:string;location?:Prisma.LocationWhereInput},digits:number,recordMargin?:Margin,asOf?:Date){
   const scoped={...scope,businessId:bid},limit=10000;
   const locations=await reportLocations(tx,bid,scope);
   const sales=await saleTotals(tx,bid,{...range,days,asOf},locations,recordMargin);
   const {sold,collectedTax,saleCost,saleSubtotal,salesDiscounts,negotiated}=sales;
   const returns=await tx.adjustment.findMany({
     where:{...scoped,status:'COMPLETED',completedAt:range,kind:{in:['CUSTOMER_RETURN','SUPPLIER_RETURN','DAMAGE','COUNT']}},
     select:{id:true,kind:true,total:true,currency:true,currencyDigits:true,lines:{select:{
       id:true,productId:true,condition:true,costAmount:true,unitCost:true,sourceLineId:true,
       quantity:true,delta:true,amount:true,tax:true,
     }}},take:limit+1,
   });
   const losses=await tx.transferEvent.findMany({
     where:{businessId:bid,kind:'LOSS',createdAt:range,...(locations?{transfer:{sourceId:{in:locations}}}:{})},
     select:{lines:{select:{quantity:true,unitCost:true,costAmount:true}}},take:limit+1,
   });
   if(returns.length>limit||losses.length>limit)fail('REPORT_TOO_LARGE',422);
   const adjustments=await journalAdjustments(tx,bid,{...range,days},locations,asOf);
   if(recordMargin){
     // A rebate can raise one product's margin and lower another's even
     // when the net cost adjustment for the journal entry is zero.
     const changes=await tx.$queryRaw<{product:string;currency:string;delta:string}[]>`
       SELECT item.key AS product,e.currency,sum(item.value::numeric)::text AS delta
       FROM journal_entries e JOIN purchase_amendments a ON a.business_id=e.business_id
         AND a.corrected->>'eventId'=e.source_id::text
       CROSS JOIN LATERAL jsonb_each_text(a.corrected->'costs') item
       WHERE e.business_id=${bid}::uuid AND e.source='PURCHASE_DISCOUNT'
         AND e.posted_at>=${range.gte} AND e.posted_at<${range.lt}
         AND (${locations===null} OR e.location_id=ANY(${locations??[]}::uuid[]))
       GROUP BY item.key,e.currency`;
     for(const row of changes)if(scaled(row.delta))recordMargin(row.product,row.currency,-scaled(row.delta));
   }
   // Reversing an expense from before the books opened offsets opening capital.
   const expenseEntries=await tx.moneyEntry.groupBy({
     by:['currency'],where:{...scoped,kind:'EXPENSE',createdAt:range,
       ...(adjustments.capitalReversals.size?{id:{notIn:[...adjustments.capitalReversals]}}:{})},
     _sum:{amount:true},
   });
   const expenses=adjustments.cashVarianceExpense+adjustments.additionalExpenses+
     expenseEntries.reduce((sum,e)=>sum+scaled(e._sum.amount!.toFixed(4)),0n);
   let recoveredCost=0n;
   const refunds=returns.filter(d=>d.kind==='CUSTOMER_RETURN');
   const customerReturns=refunds.reduce((s,d)=>s+scaled(d.total.toFixed(4)),0n);
   const returnedTax=refunds.reduce((s,d)=>s+d.lines.reduce((a,l)=>a+scaled(l.tax.toFixed(4)),0n),0n);
   const recovered=await recoveredReturnCost(tx,bid,refunds.flatMap(d=>d.lines));
   for(const refund of refunds)for(const line of refund.lines){
    const cost=recovered.get(line.id)??0n;
    recoveredCost+=cost;
    recordMargin?.(line.productId,refund.currency,cost+scaled(line.tax.toFixed(4))-scaled(line.amount.toFixed(4)));
   }
   const damageCost=returns.filter(d=>d.kind==='DAMAGE').reduce((s,d)=>s+d.lines.reduce((a,l)=>a+scaled(l.costAmount?.toFixed(4)??lineGross(l.quantity.toFixed(4),l.unitCost.toFixed(4),d.currencyDigits)),0n),0n);
   // Prefer the posted variance, falling back to recorded FIFO costs for pre-journal returns.
   const supplierReturnAdjustment=returns.filter(d=>d.kind==='SUPPLIER_RETURN').reduce((sum,d)=>{
    const posted=adjustments.supplierReturns.get(d.id);
    if(posted!==undefined)return sum+posted;
    return sum+d.lines.reduce((value,l)=>l.costAmount===null?value:
      value+scaled(l.amount.toFixed(4))-scaled(l.costAmount.toFixed(4)),0n);
   },0n);
   const countAdjustmentValue=returns.filter(d=>d.kind==='COUNT').reduce((sum,d)=>sum+d.lines.reduce((value,l)=>{
    const delta=scaled(l.delta.toFixed(4));
    const amount=scaled(l.costAmount?.toFixed(4)??lineGross(fixed(delta<0n?-delta:delta),l.unitCost.toFixed(4),d.currencyDigits));
    return value+(delta<0n?-amount:amount);
   },0n),0n);
   const lossLines=losses.flatMap(event=>event.lines),unvaluedTransferLosses=lossLines.filter(line=>line.unitCost===null&&line.costAmount===null).length;
   const transferLossCost=lossLines.reduce((sum,line)=>sum+(line.costAmount!==null?scaled(line.costAmount.toFixed(4)):line.unitCost===null?0n:scaled(lineGross(line.quantity.toFixed(4),line.unitCost.toFixed(4),digits))),0n);
   const low=await tx.stockBalance.count({where:{...scoped,onHand:{lte:0}}});
 const netSalesExTax=sold-customerReturns-collectedTax+returnedTax;
 const adjustedCost=saleCost-recoveredCost+adjustments.discountCost;
 const grossProfit=netSalesExTax-adjustedCost;
 // Include each change once. Discounts allocated to COGS are already in adjustedCost.
 const stockProfitImpact=countAdjustmentValue+supplierReturnAdjustment+adjustments.inventoryAdjustment
   +adjustments.purchaseDiscounts-damageCost-transferLossCost;
 return {saleCount:sales.count,saleSubtotal:fixed(saleSubtotal),salesDiscounts:fixed(salesDiscounts),negotiatedDiscounts:fixed(negotiated),salesTax:fixed(collectedTax),
  sales:fixed(sold),customerReturns:fixed(customerReturns),netSales:fixed(sold-customerReturns),netTax:fixed(collectedTax-returnedTax),netSalesExTax:fixed(netSalesExTax),
  expenses:fixed(expenses),cashVarianceExpense:fixed(adjustments.cashVarianceExpense),zeroStockProducts:low,grossProfit:fixed(grossProfit),
  stockProfitImpact:unvaluedTransferLosses?null:fixed(stockProfitImpact),
  estimatedProfit:unvaluedTransferLosses?null:fixed(grossProfit-expenses+stockProfitImpact),
  transferLossCost:fixed(transferLossCost),unvaluedTransferLosses,estimatedCost:fixed(adjustedCost),damageCost:fixed(damageCost),
  supplierReturnAdjustment:fixed(supplierReturnAdjustment),inventoryAdjustment:fixed(adjustments.inventoryAdjustment),purchaseDiscounts:fixed(adjustments.purchaseDiscounts),countAdjustmentValue:fixed(countAdjustmentValue),
  salesCurrencies:new Set([...sales.currencies,...returns.filter(row=>row.kind==='CUSTOMER_RETURN').map(row=>row.currency)]),
  expenseCurrencies:new Set([...adjustments.currencies,...expenseEntries.map(row=>row.currency)]),
  costCurrencies:new Set([...adjustments.costCurrencies,...returns.filter(row=>row.kind!=='CUSTOMER_RETURN').map(row=>row.currency)]),hasTransferLosses:lossLines.length>0};
}


// Allocate the original rounded sale-line cost cumulatively, just like refund
// credits. Rounding every partial return independently invents or loses cents.
// Include earlier returns and damaged quantities so date-filtered reports remain
// additive and never recover more than the original cost.
async function recoveredReturnCost(tx:Tx,bid:string,current:Pick<Prisma.AdjustmentLineGetPayload<{}>,'id'|'condition'|'costAmount'|'sourceLineId'>[]){
 const recovered=new Map<string,bigint>();
 // Only reconstruct the cumulative allocation for historical returns without a saved value.
 const missing=current.filter(l=>l.condition==='RESTOCK'&&l.costAmount===null);
 for(const l of current)if(l.condition==='RESTOCK'&&l.costAmount!==null)recovered.set(l.id,scaled(l.costAmount.toFixed(4)));
 const sourceIds=[...new Set(missing.flatMap(l=>l.sourceLineId?[l.sourceLineId]:[]))];
 if(!sourceIds.length)return recovered;
 const sources=await tx.saleLine.findMany({where:{businessId:bid,id:{in:sourceIds}},include:{sale:{select:{currencyDigits:true}}}});
 const sourceById=new Map(sources.map(l=>[l.id,l]));
 const history=await tx.adjustmentLine.findMany({where:{businessId:bid,sourceLineId:{in:sourceIds},document:{kind:'CUSTOMER_RETURN',status:'COMPLETED'}},orderBy:[{document:{completedAt:'asc'}},{id:'asc'}],take:10001});
 if(history.length>10000)fail('REPORT_TOO_LARGE',422);
 const selected=new Set(missing.map(l=>l.id));
 const cumulative=new Map<string,{quantity:bigint;cost:bigint}>();
 for(const line of history){
  const source=sourceById.get(line.sourceLineId!);if(!source)fail('NOT_FOUND',404);
  const before=cumulative.get(source.id)??{quantity:0n,cost:0n},quantity=scaled(line.quantity.toFixed(4));
  const digits=source.sale.currencyDigits;
  const total=source.costAmount?.toFixed(4)??lineGross(source.baseQuantity.toFixed(4),source.unitCost.toFixed(4),digits);
  const amount=scaled(credit(total,source.baseQuantity.toFixed(4),before.quantity,before.cost,quantity,digits));
  cumulative.set(source.id,{quantity:before.quantity+quantity,cost:before.cost+amount});
  if(selected.has(line.id))recovered.set(line.id,amount);
 }
 return recovered;
}
