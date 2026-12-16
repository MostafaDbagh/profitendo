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

async function exportReport(tx:Tx, businessId:string, userId:string, q:ReportQuery,
 base:{currency:string;from:string;to:string}, headers:string[], rows:Record<string,unknown>[]) {
 await tx.authAudit.create({data:{businessId,userId,action:'report.exported',changes:{view:q.view,rowCount:rows.length}}});
 if(q.format==='rows')return {...base,headers,items:rows,total:rows.length};
 const csv=[headers.map(csvCell).join(','),...rows.map(row=>headers.map(key=>csvCell(row[key])).join(','))].join('\r\n');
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
  const bounds=await tx.$queryRaw<{start:Date;end:Date}[]>`SELECT (${q.from}::date)::timestamp AT TIME ZONE ${access.business.timezone} AS start,(${q.to}::date+1)::timestamp AT TIME ZONE ${access.business.timezone} AS end`;
  const range={gte:bounds[0]!.start,lt:bounds[0]!.end};
  const base={currency,currencyDigits:digits,from:q.from,to:q.to,timeBasis:access.business.timezone};
  const limit=10000;
  if (q.view === 'profit') {
   if (!cost || !access.permissions['payments.view']) fail('FORBIDDEN',403);
   if (!profitAllowed) fail('PLAN_FEATURE_REQUIRED',403);
   const totals = await summaryTotals(tx,bid,range,scoped,digits);
   const { saleSubtotal, salesDiscounts, salesTax, sales, customerReturns, netTax, netSales, netSalesExTax, expenses, grossProfit, estimatedProfit, estimatedCost,
     damageCost, transferLossCost, supplierReturnAdjustment, inventoryAdjustment, countAdjustmentValue, unvaluedTransferLosses } = totals;
   const metrics = {saleSubtotal, salesDiscounts, negotiatedDiscounts:totals.negotiatedDiscounts, salesTax, sales, customerReturns, netTax, netSales, netSalesExTax, grossProfit, estimatedProfit,
     ...(costAnalysis && {expenses, cashVarianceExpense:totals.cashVarianceExpense, estimatedCost, damageCost, transferLossCost, supplierReturnAdjustment, inventoryAdjustment, countAdjustmentValue})};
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
   const totals=await summaryTotals(tx,bid,range,{...(q.locationId?{locationId:q.locationId}:{}),...(where.location?{location:where.location}:{})},digits);
   const {expenses,cashVarianceExpense,estimatedProfit,grossProfit,transferLossCost,unvaluedTransferLosses,estimatedCost,damageCost,supplierReturnAdjustment,inventoryAdjustment,countAdjustmentValue,salesCurrencies,expenseCurrencies,costCurrencies,hasTransferLosses,...publicTotals}=totals;
   const received=purchase?await tx.purchaseDocument.findMany({where:{...scoped,kind:'RECEIPT',status:'COMPLETED',completedAt:range},include:{lines:true},take:limit+1}):null;
   if(received&&received.length>limit)fail('REPORT_TOO_LARGE',422);
   const canSeeExpenses=financeVisible&&access.permissions['payments.view'];
   const canSeeProfit=canSeeExpenses&&cost&&profitAllowed;
   const currencies=new Set([...salesCurrencies,...(received??[]).map(row=>row.currency),
    ...(canSeeExpenses?expenseCurrencies:[]),...(canSeeProfit?costCurrencies:[]),...(canSeeProfit&&hasTransferLosses?[currency]:[])]);
   if(currencies.size>1){
    if(q.export)fail('REPORT_MIXED_CURRENCY',422);
    return {...base,saleCount:totals.saleCount,zeroStockProducts:totals.zeroStockProducts,mixedCurrencies:true};
   }
   const reportCurrency=[...currencies][0]??currency;
   const metadata={...base,currency:reportCurrency,currencyDigits:currencyDigits(reportCurrency)};
   const metrics={...publicTotals,...(received?{purchases:fixed(received.reduce((sum,r)=>sum+r.lines.reduce((a,l)=>a+scaled(lineGross(l.baseQuantity.toFixed(4),l.unitCost.toFixed(4),currencyDigits(r.currency))),0n),0n))}:{}),
    ...(canSeeExpenses?{expenses,cashVarianceExpense}:{}),...(canSeeProfit?{estimatedProfit,grossProfit}:{}),...(canSeeProfit&&costAnalysis?{transferLossCost,estimatedCost,damageCost,supplierReturnAdjustment,inventoryAdjustment,countAdjustmentValue}:{})};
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
   if(!q.export&&!q.lowStock)pagedTotal=await tx.stockBalance.count({where:scoped});
   const data=await tx.stockBalance.findMany({where:scoped,include:{product:{include:{barcodes:{select:{value:true}}}},location:{select:{name:true}}},orderBy:[{locationId:'asc'},{productId:'asc'}],...(q.lowStock?{skip:0,take:limit+1}:paging)});if(data.length>limit)fail('REPORT_TOO_LARGE',422);
   // A stock balance spans many receipts. Use the same exact totals as the
   // inventory screen without the per-movement monetary limit.
   const fifoValues=new Map<string,{quantity:bigint;value:bigint}>();
   if(cost&&access.business.fifoStartedAt&&data.length){
    const layers=await tx.fifoLayer.findMany({
     where:{businessId:bid,remaining:{gt:0},OR:data.map(r=>({locationId:r.locationId,productId:r.productId}))},
     select:{locationId:true,productId:true,remaining:true,remainingCost:true},take:100001,
    });
    if(layers.length>100000)fail('REPORT_TOO_LARGE',422);
    for(const layer of layers){
     const key=`${layer.locationId}:${layer.productId}`;
     const group=fifoValues.get(key)??{quantity:0n,value:0n};
     group.quantity+=scaled(layer.remaining.toFixed(4));
     group.value+=scaled(layer.remainingCost.toFixed(4));
     fifoValues.set(key,group);
    }
    for(const r of data){
     const group=fifoValues.get(`${r.locationId}:${r.productId}`);
     if((group?.quantity??0n)!==scaled(r.onHand.toFixed(4)))fail('FIFO_REVIEW_REQUIRED');
    }
   }
   rows=data.filter(r=>!q.lowStock||r.onHand.minus(r.reserved).lte(r.product.minimumStock)).map(r=>({
    location:r.location.name,sku:r.product.sku,barcodes:r.product.barcodes.map(b=>b.value).join(' | '),
    product:r.product.name,unit:r.product.unit,onHand:r.onHand.toFixed(4),reserved:r.reserved.toFixed(4),
    available:fixed(scaled(r.onHand.toFixed(4))-scaled(r.reserved.toFixed(4))),minimum:r.product.minimumStock.toFixed(4),
    ...(cost?{estimatedValue:fixed(access.business.fifoStartedAt
     ? fifoValues.get(`${r.locationId}:${r.productId}`)?.value??0n
     : catalogueValue(scaled(r.onHand.toFixed(4)),scaled(r.product.purchasePrice.toFixed(4)),digits))}:{}),
   }));
  }else if(q.view==='sales'){
   const where={...scoped,status:'COMPLETED' as const,completedAt:range};
   if(!q.export)pagedTotal=await tx.sale.count({where});
   rows=(await tx.sale.findMany({where,orderBy:[{completedAt:'desc'},{id:'asc'}],...paging})).map(r=>({
    reference:r.reference,location:r.locationName,date:r.completedAt?.toISOString(),customer:r.customerName,
    subtotal:r.subtotal.toFixed(r.currencyDigits),discount:r.discount.toFixed(r.currencyDigits),
    tax:r.tax.toFixed(r.currencyDigits),total:r.total.toFixed(r.currencyDigits),currency:r.currency
   }));
  }else if(q.view==='returns'){
   const where={...scoped,status:'COMPLETED',completedAt:range,kind:{in:purchase?['CUSTOMER_RETURN','SUPPLIER_RETURN']:['CUSTOMER_RETURN']}};
   if(!q.export)pagedTotal=await tx.adjustment.count({where});
   rows=(await tx.adjustment.findMany({where,orderBy:[{completedAt:'desc'},{id:'asc'}],...paging})).map(r=>({reference:r.reference,location:r.locationName,kind:r.kind,source:r.sourceReference,date:r.completedAt?.toISOString(),credit:r.total.toFixed(currencyDigits(r.currency)),currency:r.currency}));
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
   const receiptIds=receipts.map(r=>r.id);const credits=q.view==='balances'?await tx.adjustment.groupBy({by:['sourceId'],where:{businessId:bid,sourceId:{in:receiptIds},status:'COMPLETED',kind:'SUPPLIER_RETURN'},_sum:{total:true}}):[],payments=q.view==='balances'?await tx.moneyEntry.groupBy({by:['sourceId','kind'],where:{businessId:bid,sourceId:{in:receiptIds},kind:{in:['SUPPLIER_PAYMENT','SUPPLIER_REFUND']}},_sum:{amount:true}}):[];
   const creditsBySource=new Map(credits.map(c=>[c.sourceId,c._sum.total?.toFixed(4)??'0'])),paymentsBySource=new Map(payments.map(p=>[`${p.sourceId}:${p.kind}`,p._sum.amount?.toFixed(4)??'0']));
   for(const r of receipts){const total=r.lines.reduce((s,l)=>s+scaled(lineGross(l.baseQuantity.toFixed(4),l.unitCost.toFixed(4),currencyDigits(r.currency))),0n);if(q.view==='balances'){const credit=scaled(creditsBySource.get(r.id)??'0'),paid=scaled(paymentsBySource.get(`${r.id}:SUPPLIER_PAYMENT`)??'0'),refunded=scaled(paymentsBySource.get(`${r.id}:SUPPLIER_REFUND`)??'0'),remaining=total-credit-paid+refunded;rows.push({reference:r.reference,supplier:r.supplierName,location:r.locationName,total:fixed(total),credit:fixed(credit),paid:fixed(paid),refundReceived:fixed(refunded),outstanding:fixed(remaining>0n?remaining:0n),refundDue:fixed(remaining<0n?-remaining:0n),currency:r.currency});}else rows.push({reference:r.reference,supplier:r.supplierName,location:r.locationName,date:r.completedAt?.toISOString(),total:fixed(total),currency:r.currency});}
  }
  if(rows.length>limit)fail('REPORT_TOO_LARGE',422);
  if(q.export)return exportReport(tx,bid,ctx.user.id,q,base,Object.keys(rows[0]??{}),rows);
  return {...base,headers:Object.keys(rows[0]??{}),page:q.page,pageSize:25,total:pagedTotal??rows.length,items:pagedTotal===undefined?rows.slice((q.page-1)*25,q.page*25):rows};
 });}
}

// These adjustments exist only in the journal. Ordinary expense payments
// (including manually entered bank fees) are already counted from money entries.
async function journalAdjustments(tx:Tx, businessId:string, range:{gte:Date;lt:Date},
  scope:{locationId?:string;location?:Prisma.LocationWhereInput}) {
  const locations = scope.location
    ? (await tx.location.findMany({
        where:{businessId, AND:[scope.location, {id:scope.locationId}]}, select:{id:true},
      })).map(l=>l.id)
    : null;
  const lines = await tx.journalLine.findMany({
    where:{
      businessId,
      entry:{postedAt:range, locationId:locations ? {in:locations} : scope.locationId},
      OR:[
        {purpose:'cashvariance', entry:{source:'CASH_VARIANCE'}},
        {purpose:'fees', entry:{source:'SETTLEMENT'}},
        {purpose:'capital', entry:{source:'EXPENSE'}},
        {purpose:'other', entry:{source:'LOYALTY_GIFT'}},
        // Counts already use the amounts on adjustment lines.
        {purpose:'variance', entry:{source:{not:'COUNT'}}},
      ],
    },
    select:{purpose:true, amount:true, entry:{select:{currency:true,source:true,sourceId:true}}}, take:10001,
  });
  if(lines.length>10000) fail('REPORT_TOO_LARGE',422);
  // Use the expense side of the approved posting. A shortage is a debit
  // and a surplus is a credit. Both enter profit only through expenses.
  let cashVarianceExpense=0n, additionalExpenses=0n, inventoryAdjustment=0n;
  const supplierReturns=new Map<string,bigint>();
  const capitalReversals=new Set<string>();
  const costCurrencies=new Set<string>();
  const currencies=new Set<string>();
  for(const line of lines){
    const amount=scaled(line.amount.toFixed(4));
    if(line.purpose==='capital'){
      capitalReversals.add(line.entry.sourceId);
      continue;
    }
    if(line.purpose==='variance'){
      costCurrencies.add(line.entry.currency);
      if(line.entry.source==='SUPPLIER_RETURN') supplierReturns.set(line.entry.sourceId,-amount);
      else inventoryAdjustment-=amount;
      continue;
    }
    if(line.purpose==='cashvariance') cashVarianceExpense+=amount;
    else additionalExpenses+=amount;
    currencies.add(line.entry.currency);
  }
  return {cashVarianceExpense,additionalExpenses,currencies,inventoryAdjustment,supplierReturns,capitalReversals,costCurrencies};
}

// Product rankings consume exactly the same scoped sale and return lines as the statement.
type Margin = (productId:string, currency:string, profit:bigint) => void;
export async function summaryTotals(tx:Tx,bid:string,range:{gte:Date;lt:Date},scope:{locationId?:string;location?:Prisma.LocationWhereInput},digits:number,recordMargin?:Margin){
 const scoped={businessId:bid,...scope},limit=10000;
   // A transaction uses one connection; finish each query before starting the next.
   const sales=await tx.sale.findMany({where:{...scoped,status:'COMPLETED',completedAt:range},include:{lines:true},take:limit+1});
   const returns=await tx.adjustment.findMany({where:{...scoped,status:'COMPLETED',completedAt:range,kind:{in:['CUSTOMER_RETURN','SUPPLIER_RETURN','DAMAGE','COUNT']}},include:{lines:true},take:limit+1});
   const entries=await tx.moneyEntry.findMany({where:{...scoped,createdAt:range},take:limit+1});
   const losses=await tx.transferEvent.findMany({where:{businessId:bid,kind:'LOSS',createdAt:range,transfer:{...(scope.locationId?{sourceId:scope.locationId}:{}),...(scope.location?{source:scope.location}:{})}},include:{lines:true},take:limit+1});
   if([sales,returns,entries,losses].some(r=>r.length>limit))fail('REPORT_TOO_LARGE',422);
   const sold=sales.reduce((s,d)=>s+scaled(d.total.toFixed(4)),0n),customerReturns=returns.filter(d=>d.kind==='CUSTOMER_RETURN').reduce((s,d)=>s+scaled(d.total.toFixed(4)),0n);
   const adjustments=await journalAdjustments(tx,bid,range,scope);
   // Reversing an expense from before the books opened offsets opening capital.
   const expenseEntries=entries.filter(e=>e.kind==='EXPENSE'&&!adjustments.capitalReversals.has(e.id));
   const expenses=adjustments.cashVarianceExpense+adjustments.additionalExpenses+expenseEntries.reduce((s,e)=>s+scaled(e.amount.toFixed(4)),0n);
   const collectedTax=sales.reduce((s,d)=>s+scaled(d.tax.toFixed(4)),0n),returnedTax=returns.filter(d=>d.kind==='CUSTOMER_RETURN').reduce((s,d)=>s+d.lines.reduce((a,l)=>a+scaled(l.tax.toFixed(4)),0n),0n);
   // Show reductions against list price even on older lines where a manual
   // discount was calculated on the negotiated subtotal. Never change receipts.
   let negotiated=0n, excluded=0n;
   for(const sale of sales)for(const line of sale.lines){
    if(!line.catalogueUnitPrice || !line.catalogueUnitPrice.gt(line.unitPrice))continue;
    const grossAt=(price:string)=>scaled(lineGross(line.baseQuantity.toFixed(4),price,sale.currencyDigits));
    const list=grossAt(line.catalogueUnitPrice.toFixed(4));
    negotiated+=list-grossAt(line.unitPrice.toFixed(4));
    excluded+=list-scaled(line.gross.toFixed(4));
   }
   const saleSubtotal=excluded+sales.reduce((sum,sale)=>sum+scaled(sale.subtotal.toFixed(4)),0n);
   const salesDiscounts=excluded+sales.reduce((sum,sale)=>sum+scaled(sale.discount.toFixed(4)),0n);
   let saleCost=0n, recoveredCost=0n;
   for(const sale of sales)for(const line of sale.lines){
    const cost=scaled(line.costAmount?.toFixed(4)??lineGross(line.baseQuantity.toFixed(4),line.unitCost.toFixed(4),sale.currencyDigits));
    saleCost+=cost;
    recordMargin?.(line.productId,sale.currency,scaled(line.total.toFixed(4))-scaled(line.tax.toFixed(4))-cost);
   }
   const refunds=returns.filter(d=>d.kind==='CUSTOMER_RETURN');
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
 const grossProfit=netSalesExTax-saleCost+recoveredCost;
 return {saleCount:sales.length,saleSubtotal:fixed(saleSubtotal),salesDiscounts:fixed(salesDiscounts),negotiatedDiscounts:fixed(negotiated),salesTax:fixed(collectedTax),
  sales:fixed(sold),customerReturns:fixed(customerReturns),netSales:fixed(sold-customerReturns),netTax:fixed(collectedTax-returnedTax),netSalesExTax:fixed(netSalesExTax),
  expenses:fixed(expenses),cashVarianceExpense:fixed(adjustments.cashVarianceExpense),zeroStockProducts:low,grossProfit:fixed(grossProfit),
  estimatedProfit:unvaluedTransferLosses?null:fixed(grossProfit-damageCost-transferLossCost-expenses+countAdjustmentValue+supplierReturnAdjustment+adjustments.inventoryAdjustment),
  transferLossCost:fixed(transferLossCost),unvaluedTransferLosses,estimatedCost:fixed(saleCost-recoveredCost),damageCost:fixed(damageCost),
  supplierReturnAdjustment:fixed(supplierReturnAdjustment),inventoryAdjustment:fixed(adjustments.inventoryAdjustment),countAdjustmentValue:fixed(countAdjustmentValue),
  salesCurrencies:new Set([...sales.map(row=>row.currency),...returns.filter(row=>row.kind==='CUSTOMER_RETURN').map(row=>row.currency)]),
  expenseCurrencies:new Set([...adjustments.currencies,...expenseEntries.map(row=>row.currency)]),
  costCurrencies:new Set([...adjustments.costCurrencies,...returns.filter(row=>row.kind!=='CUSTOMER_RETURN').map(row=>row.currency)]),hasTransferLosses:lossLines.length>0};
}


// Allocate the original rounded sale-line cost cumulatively, just like refund
// credits. Rounding every partial return independently invents or loses cents.
// Include earlier returns and damaged quantities so date-filtered reports remain
// additive and never recover more than the original cost.
async function recoveredReturnCost(tx:Tx,bid:string,current:Prisma.AdjustmentLineGetPayload<{}>[]){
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
