import { z } from 'zod';
import type { Tx } from '../auth/service.js';

type Offer = {id:string; priceMinor:number|null; currency:string; interval:string};
type PaidTerm = {id:string; plan:Offer; endsAt:Date};

export const upgradeSchema = z.object({
  paymentId:z.uuid(), endsAt:z.iso.datetime(),
  creditMinor:z.number().int().positive(), amountMinor:z.number().int().positive(),
});

export async function latestTerm(tx:Tx, businessId:string) {
  return tx.manualSubscriptionPayment.findFirst({
    where:{businessId,supersededAt:null}, orderBy:{endsAt:'desc'},
    select:{id:true,planId:true,endsAt:true,plan:{select:{id:true,priceMinor:true,currency:true,interval:true}}},
  });
}

// Credit the paid plan's full value, even if its last payment was itself an upgrade.
export function upgradeQuote(term:PaidTerm|null, target:Offer, now:Date) {
  if (!term || term.endsAt<=now || term.plan.id===target.id || !target.priceMinor) return null;
  const {priceMinor:creditMinor,currency,interval}=term.plan;
  if (!creditMinor || currency!==target.currency || interval!==target.interval || target.priceMinor<=creditMinor) return null;
  return {paymentId:term.id, endsAt:term.endsAt.toISOString(), creditMinor, amountMinor:target.priceMinor-creditMinor};
}

export function withUpgradeQuotes<T extends Offer>(plans:T[], term:PaidTerm|null, now=new Date()) {
  return plans.map(plan=>{
    const upgrade=upgradeQuote(term,plan,now);
    return upgrade ? {...plan,upgrade} : plan;
  });
}
