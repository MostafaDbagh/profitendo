import {reportTimezone} from '../businesses/date-range.js';
import type {AuthService, AuthContext} from '../auth/service.js';
import {requireOwnerPin} from '../businesses/access.js';
import {billingState, planFeatures} from '../billing/entitlements.js';
import {businessDay} from '../finance/cash.js';
import {fixed} from '../operations/decimal.js';
import {currencyDigits} from '../sales/money.js';
import {fail,locationScope} from '../workflows/shared.js';
import {summaryTotals} from './service.js';

export async function planInsights(auth:AuthService, ctx:AuthContext, businessId:string, from:string, to:string) {
  return auth.transaction(async tx => {
    const {access,where} = await locationScope(auth,tx,ctx,businessId,'reports.view');
    if (!access.permissions['catalogue.cost'] || !access.permissions['payments.view']) fail('FORBIDDEN',403);
    requireOwnerPin(access);
    const state = await billingState(tx,businessId);
    const tier = state.subscription?.plan.tier;
    const features = planFeatures(tier,state.active);
    if (!features.growth) fail('PLAN_FEATURE_REQUIRED',403);
    const days=(Date.parse(to)-Date.parse(from))/86400000+1;
    if (days<1 || days>31 || to>businessDay(new Date(),reportTimezone(access.business))) fail('REPORT_RANGE',422);
    const [range] = await tx.$queryRaw<{gte:Date;lt:Date}[]>`
      SELECT (${from}::date)::timestamp AT TIME ZONE ${reportTimezone(access.business)} AS gte,
        (${to}::date+1)::timestamp AT TIME ZONE ${reportTimezone(access.business)} AS lt`;
    if (!range) fail('REPORT_RANGE',422);
    const locations = await tx.location.findMany({
      where:{businessId,kind:'SHOP',...(where.location??{})},orderBy:[{name:'asc'},{id:'asc'}],select:{id:true,name:true},take:51,
    });
    if (locations.length>50) fail('REPORT_TOO_LARGE',422);
    const currency = access.business.baseCurrency;
    const digits = currencyDigits(currency);
    async function summarize(scope:Parameters<typeof summaryTotals>[3],recordMargin?:Parameters<typeof summaryTotals>[5]) {
      const totals = await summaryTotals(tx,businessId,{...range!,days:{from,to}},scope,digits,recordMargin);
      const currencies = new Set([...totals.salesCurrencies,...totals.expenseCurrencies,...totals.costCurrencies,
        ...(totals.hasTransferLosses?[currency]:[])]);
      if (currencies.size>1) return {mixedCurrencies:true};
      const margin = Number(totals.netSalesExTax)>0 && totals.estimatedProfit!==null
        ? (Number(totals.estimatedProfit)*100/Number(totals.netSalesExTax)).toFixed(2) : null;
      return {
        mixedCurrencies:false,currency:[...currencies][0]??currency,sales:totals.netSalesExTax,
        profit:totals.estimatedProfit,margin,
        ...(features.pro && {grossProfit:totals.grossProfit,expenses:totals.expenses,cost:totals.estimatedCost,
          damage:totals.damageCost,transferLoss:totals.transferLossCost}),
      };
    }
    const branches = [];
    for (const location of locations) branches.push({id:location.id,name:location.name,...await summarize({locationId:location.id})});
    if (!features.pro) return {from,to,branches};
    const margins=new Map<string,Map<string,bigint>>();
    const consolidated = await summarize(where.location?{location:where.location}:{},(id,currency,profit)=>{
      const group=margins.get(currency)??new Map<string,bigint>();
      group.set(id,(group.get(id)??0n)+profit);
      margins.set(currency,group);
    });
    const ranked=[];
    for(const currency of [...margins.keys()].sort()){
      const entries=[...margins.get(currency)!].sort(([a,x],[b,y])=>x===y?a.localeCompare(b):x>y?-1:1);
      // Within a tie, both rankings use the same stable product ID order.
      let start=0,end=0;
      for(const [i,[id,value]] of entries.entries()){
        if(i===end){
          start=i;
          while(end<entries.length&&entries[end]![1]===value)end++;
        }
        const rankHigh=i+1,rankLow=entries.length-end+1+i-start;
        if(rankHigh<=5||rankLow<=5)ranked.push({id,currency,grossProfit:fixed(value),rankHigh,rankLow});
      }
    }
    const names=new Map((await tx.product.findMany({
      where:{businessId,id:{in:ranked.map(row=>row.id)}},select:{id:true,name:true},
    })).map(p=>[p.id,p.name]));
    return {from,to,branches,consolidated,products:ranked.map(row=>({...row,name:names.get(row.id)}))};
  });
}
