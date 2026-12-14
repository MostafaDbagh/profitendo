import type {AuthService, AuthContext} from '../auth/service.js';
import {requireOwnerPin} from '../businesses/access.js';
import {billingState, planFeatures} from '../billing/entitlements.js';
import {businessDay} from '../finance/cash.js';
import {currencyDigits} from '../sales/money.js';
import {fail,locationScope} from '../workflows/shared.js';
import {summaryTotals} from './service.js';

export function aiConfigured() {
  return Boolean(process.env.OPENAI_API_KEY?.trim() && process.env.OPENAI_FINANCE_MODEL?.trim());
}

export async function planInsights(auth:AuthService, ctx:AuthContext, businessId:string, from:string, to:string, forAi=false) {
  return auth.transaction(async tx => {
    const {access,where} = await locationScope(auth,tx,ctx,businessId,'reports.view');
    if (!access.permissions['catalogue.cost'] || !access.permissions['payments.view']) fail('FORBIDDEN',403);
    requireOwnerPin(access);
    const state = await billingState(tx,businessId);
    const tier = state.subscription?.plan.tier;
    const features = planFeatures(tier,state.active && !!tier);
    if (!features.growth || (forAi && (!features.pro || access.membership.role!=='OWNER'))) fail('PLAN_FEATURE_REQUIRED',403);
    const days=(Date.parse(to)-Date.parse(from))/86400000+1;
    if (days<1 || days>31 || to>businessDay(new Date(),access.business.timezone)) fail('REPORT_RANGE',422);
    const [range] = await tx.$queryRaw<{gte:Date;lt:Date}[]>`
      SELECT (${from}::date)::timestamp AT TIME ZONE ${access.business.timezone} AS gte,
        (${to}::date+1)::timestamp AT TIME ZONE ${access.business.timezone} AS lt`;
    if (!range) fail('REPORT_RANGE',422);
    const locations = await tx.location.findMany({
      where:{businessId,kind:'SHOP',...(where.location??{})},orderBy:[{name:'asc'},{id:'asc'}],select:{id:true,name:true},take:51,
    });
    if (locations.length>50) fail('REPORT_TOO_LARGE',422);
    const currency = access.business.baseCurrency;
    const digits = currencyDigits(currency);
    async function summarize(scope:Parameters<typeof summaryTotals>[3]) {
      const totals = await summaryTotals(tx,businessId,range!,scope,digits);
      const currencies = new Set([...totals.salesCurrencies,...totals.expenseCurrencies,...totals.costCurrencies,
        ...(totals.hasTransferLosses?[currency]:[])]);
      if (currencies.size>1) return {mixedCurrencies:true};
      const margin = Number(totals.netSalesExTax)>0 && totals.estimatedProfit!==null
        ? (Number(totals.estimatedProfit)*100/Number(totals.netSalesExTax)).toFixed(2) : null;
      return {
        mixedCurrencies:false,currency:[...currencies][0]??currency,sales:totals.netSalesExTax,
        grossProfit:totals.grossProfit,profit:totals.estimatedProfit,margin,expenses:totals.expenses,cost:totals.estimatedCost,
        damage:totals.damageCost,transferLoss:totals.transferLossCost,
      };
    }
    const branches = [];
    if (!forAi) for (const location of locations) branches.push({id:location.id,name:location.name,...await summarize({locationId:location.id})});
    if (!features.pro) return {from,to,branches};
    const consolidated = await summarize(where.location?{location:where.location}:{});
    const products = forAi ? [] : await tx.$queryRaw<{id:string;name:string;currency:string;grossProfit:string;rankHigh:bigint;rankLow:bigint}[]>`
      WITH margin AS (
        SELECT p.id, p.name, s.currency, SUM(l.total-l.tax-COALESCE(l.cost_amount,ROUND(l.base_quantity*l.unit_cost,s.currency_digits))) AS profit
        FROM sale_lines l
        JOIN sales s ON s.id=l.sale_id AND s.business_id=l.business_id
        JOIN products p ON p.id=l.product_id AND p.business_id=l.business_id
        JOIN locations loc ON loc.id=s.location_id AND loc.business_id=s.business_id
        WHERE s.business_id=${businessId}::uuid AND s.status='COMPLETED' AND s.completed_at>=${range.gte} AND s.completed_at<${range.lt}
          AND (${access.permissions['locations.all']} OR EXISTS (SELECT 1 FROM location_assignments a
            WHERE a.business_id=s.business_id AND a.location_id=loc.id AND a.membership_id=${access.membership.id}::uuid))
        GROUP BY p.id,p.name,s.currency
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY currency ORDER BY profit DESC,id) AS high,
          ROW_NUMBER() OVER (PARTITION BY currency ORDER BY profit,id) AS low FROM margin
      )
      SELECT id,name,currency,profit::text AS "grossProfit",high AS "rankHigh",low AS "rankLow"
      FROM ranked WHERE high<=5 OR low<=5 ORDER BY currency,high`;
    return {from,to,branches,consolidated,aiAvailable:access.membership.role==='OWNER'&&aiConfigured(),
      products:products.map(({rankHigh,rankLow,...product})=>({...product,rankHigh:Number(rankHigh),rankLow:Number(rankLow)}))};
  });
}

export async function financeRecommendations(auth:AuthService, ctx:AuthContext, businessId:string, from:string, to:string, lang:'ar'|'en') {
  const report = await planInsights(auth,ctx,businessId,from,to,true);
  if (!report.consolidated || report.consolidated.mixedCurrencies) fail('REPORT_MIXED_CURRENCY',422);
  if (!aiConfigured()) fail('AI_UNAVAILABLE',503);
  await auth.limit('finance-ai-business',businessId,10,3600);
  // Send aggregates only, with no customer details, business identifiers or free-form content.
  const response = await fetch('https://api.openai.com/v1/responses',{
    method:'POST',signal:AbortSignal.timeout(20000),headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,'Content-Type':'application/json'},
    body:JSON.stringify({
      model:process.env.OPENAI_FINANCE_MODEL,store:false,max_output_tokens:1200,
      instructions:`Write in ${lang==='ar'?'Arabic':'English'}. Review the supplied business aggregates and give up to three short, actionable suggestions for improving sales and profitability. Explain when the data is insufficient. Use only supplied figures, never forecast results or claim a cause. Return plain text.`,
      input:JSON.stringify({from,to,metrics:report.consolidated}),
    }),
  }).catch(()=>null);
  if (!response?.ok) fail('AI_UNAVAILABLE',503);
  const result = await response.json().catch(()=>null) as {status?:string; output?:{type:string;content?:{type:string;text?:string}[]}[]} | null;
  if (!result) fail('AI_UNAVAILABLE',503);
  const text = result.output?.filter(item=>item.type==='message').flatMap(item=>item.content??[])
    .filter(item=>item.type==='output_text').map(item=>item.text).join('\n').trim();
  if (!text || result.status!=='completed') fail('AI_UNAVAILABLE',503);
  return {text};
}
