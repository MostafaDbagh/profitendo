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

// Non-FIFO inventory is carried at the current catalogue cost. A cost change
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
    select: { locationId: true, onHand: true },
  });
  const deltas = new Map(balances.map((b) => [b.locationId, change(scaled(b.onHand.toFixed(4)))]));
  // Each shipment remains on the source's books until receipt or recognized loss.
  const moving = await tx.transferLine.findMany({
    where: { businessId, productId, transfer: { status: { in: ['IN_TRANSIT', 'PARTIAL'] } } },
    select: { quantity: true, received: true, returned: true, lost: true, transfer: { select: { sourceId: true } } },
  });
  for (const line of moving) {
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
        reference: `${sku} · ${oldPrice} → ${newPrice}`,
      },
      { inventory, variance: -inventory },
    );
  }
}
