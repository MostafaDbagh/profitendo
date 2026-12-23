import { randomUUID } from 'node:crypto';
import type { Tx } from '../auth/service.js';
import { post } from '../books/post.js';
import { currencyDigits, roundedLineValue } from '../sales/money.js';
import { scaled } from './decimal.js';

// Match the stock screen's round-once value for one product at one location.
// Subtract the rounded endpoints, not a separately rounded movement. The
// difference telescopes to zero on sellout, even when a unit costs half a cent.
export const catalogueValue = roundedLineValue;

export function catalogueChange(before: bigint, after: bigint, price: bigint, digits: number) {
  return catalogueValue(after, price, digits) - catalogueValue(before, price, digits);
}

// An explicit catalogue revaluation resets any local carrying value. A cost change
// must be dated and posted, never applied retroactively to completed sales.
export async function revalueProduct(
  tx: Tx,
  event: {
    businessId: string;
    actorId: string;
    productId: string;
    sku: string;
    currency: string;
    oldPrice: string;
    newPrice: string;
  },
) {
  const { businessId, actorId, productId, sku, currency, oldPrice, newPrice } = event;
  const digits = currencyDigits(currency);
  const change = (qty: bigint) =>
    catalogueValue(qty, scaled(newPrice), digits) - catalogueValue(qty, scaled(oldPrice), digits);
  const balances = await tx.stockBalance.findMany({
    where: { businessId, productId, onHand: { gt: 0 } },
    select: { locationId: true, onHand: true, carryingValue: true },
  });
  const priorCosts = new Map(balances.map(b => [b.locationId, b.carryingValue?.div(b.onHand).toFixed(4) ?? oldPrice]));
  const deltas = new Map(balances.map((b) => {
    const qty=scaled(b.onHand.toFixed(4));
    return [b.locationId, b.carryingValue===null ? change(qty)
      : catalogueValue(qty,scaled(newPrice),digits)-scaled(b.carryingValue.toFixed(4))];
  }));
  if(balances.some(b=>b.carryingValue!==null)){
    await tx.stockBalance.updateMany({where:{businessId,productId,carryingValue:{not:null}},data:{carryingValue:null,costBasisQuantity:null,costBasisValue:null}});
  }
  // Each shipment remains on the source's books until receipt or recognized loss.
  const moving = await tx.transferLine.findMany({
    where: { businessId, productId, transfer: { status: { in: ['IN_TRANSIT', 'PARTIAL'] } } },
    select: { id:true, quantity: true, received: true, returned: true, lost: true, transfer: { select: { sourceId: true } } },
  });
  // Shipments taken from a locally valued balance carry their frozen amount.
  const frozen=new Set(moving.length?(await tx.stockMovement.findMany({
    where:{businessId,productId,type:'TRANSFER_OUT',sourceLineId:{in:moving.map(l=>l.id)}},
    select:{sourceLineId:true,costLayers:true},
  })).filter(m=>m.costLayers!==null).map(m=>m.sourceLineId):[]);
  for (const line of moving) {
    if(frozen.has(line.id))continue;
    const location = line.transfer.sourceId;
    const remaining = line.quantity.minus(line.received).minus(line.returned).minus(line.lost);
    deltas.set(location, (deltas.get(location) ?? 0n) + change(scaled(remaining.toFixed(4))));
  }
  const postedAt = new Date();
  for (const [locationId, inventory] of deltas) {
    if (!inventory) continue;
    await post(
      tx,
      {
        businessId,
        actorId,
        locationId,
        currency,
        postedAt,
        source: 'CATALOGUE_COST',
        sourceId: randomUUID(),
        reference: `${sku} · ${priorCosts.get(locationId) ?? oldPrice} → ${newPrice}`,
      },
      { inventory, variance: -inventory },
    );
  }
}

// Round cumulative consumption from the last addition. Rounding each tiny
// withdrawal against the remaining balance can defer all cost until sellout.
export function withdrawalCost(
  remainingValue: bigint, remainingQuantity: bigint, taken: bigint, digits: number,
  basisValue: bigint, basisQuantity: bigint,
){
  if(taken===remainingQuantity)return remainingValue;
  let step=10n**BigInt(4-digits);
  while(basisValue%step!==0n)step/=10n;
  const consumed=basisQuantity-remainingQuantity+taken;
  const cumulative=((basisValue/step*consumed+basisQuantity/2n)/basisQuantity)*step;
  const due=cumulative-(basisValue-remainingValue);
  // A currency precision change must never post a negative withdrawal.
  return due<0n?0n:due>remainingValue?remainingValue:due;
}
