import { z } from 'zod';
import type { Tx } from '../auth/service.js';
import { ApiError } from '../errors.js';

type Offer = {id:string; priceMinor:number|null; currency:string; interval:string};
type PaidTerm = {id:string; plan:Offer; endsAt:Date; periodEnds:Date[]};

export const upgradeSchema = z.object({
  paymentId:z.uuid(), endsAt:z.iso.datetime(),
  periods:z.number().int().positive().optional(), validUntil:z.iso.datetime().optional(),
  creditMinor:z.number().int().positive(), amountMinor:z.number().int().positive(),
});

export async function latestTerm(tx:Tx, businessId:string, asOf=new Date()) {
  const latest=await tx.manualSubscriptionPayment.findFirst({
    where:{businessId,supersededAt:null}, orderBy:{endsAt:'desc'},
    select:{id:true,planId:true,endsAt:true,plan:{select:{id:true,priceMinor:true,currency:true,interval:true}}},
  });
  if (!latest) return null;
  // A prior upgrade merges several paid terms into one receipt. Follow only
  // replacements preserving the original expiry, so a full-price switch
  // that discarded a different term cannot contribute extra periods.
  const rows=await tx.manualSubscriptionPayment.findMany({
    where:{businessId,endsAt:{gt:asOf}},
    select:{startsAt:true,endsAt:true,supersededAt:true},
  });
  const replaced=new Map<number,typeof rows>();
  const active=rows.filter(row=>!row.supersededAt);
  for(const row of rows){
    if(!row.supersededAt)continue;
    const key=row.supersededAt.getTime();
    if(!replaced.has(key))replaced.set(key,[]);
    replaced.get(key)!.push(row);
  }
  const ends=new Set<number>([latest.endsAt.getTime()]);
  for(const row of active){
    ends.add(row.endsAt.getTime());
    const prior=replaced.get(row.startsAt.getTime());
    if(prior?.some(item=>item.endsAt.getTime()===row.endsAt.getTime())){
      replaced.delete(row.startsAt.getTime());
      active.push(...prior);
    }
  }
  return {...latest,periodEnds:Array.from(ends,ms=>new Date(ms)).sort((a,b)=>a.getTime()-b.getTime())};
}

// Credit the paid plan's full value, even if its last payment was itself an upgrade.
export function upgradeQuote(term:PaidTerm|null, target:Offer, now:Date) {
  if (!term || term.endsAt<=now || term.plan.id===target.id || !target.priceMinor) return null;
  const {priceMinor,currency,interval}=term.plan;
  if (!priceMinor || currency!==target.currency || interval!==target.interval || target.priceMinor<=priceMinor) return null;
  const remaining=term.periodEnds.filter(end=>end>now);
  const periods=remaining.length;
  const amountMinor=(target.priceMinor-priceMinor)*periods;
  return {paymentId:term.id, endsAt:term.endsAt.toISOString(), creditMinor:priceMinor*periods, amountMinor,
    ...(periods>1 && {periods,validUntil:remaining[0]!.toISOString()})};
}

export function requirePaymentAmount(amountMinor:number){
  if(amountMinor>2147483647)throw new ApiError(409,'PAYMENT_LIMIT_EXCEEDED','Upgrade amount exceeds the payment limit');
}

export function withUpgradeQuotes<T extends Offer>(plans:T[], term:PaidTerm|null, now=new Date()) {
  return plans.map(plan=>{
    const upgrade=upgradeQuote(term,plan,now);
    return upgrade ? {...plan,upgrade} : plan;
  });
}
