import type { Tx } from '../auth/service.js';
import { ApiError } from '../errors.js';
import type { Prisma, SaleLine } from '../generated/prisma/client.js';
import { fixed, scaled } from '../operations/decimal.js';
import { costOf, takeLayerBatch } from '../operations/fifo.js';
import { catalogueChange, withdrawalCost } from '../operations/valuation.js';
import { checked, currencyDigits, lineGross } from './money.js';

type Line = Pick<SaleLine, 'id' | 'productId' | 'baseQuantity' | 'unitCost'>;
type Checkout = {
  id: string;
  businessId: string;
  locationId: string;
  reference: string;
  currencyDigits: number;
  lines: Line[];
};
type Balance = { productId: string; onHand: string; reserved: string; price: string; held: string|null; basisValue: string|null; basisQuantity: string|null };

// Called only for an authorized, locked draft in its checkout transaction.
// A product may occur on several lines (packs and singles). Lock each balance
// once and value each line in the same deterministic order as its movement.
export async function postSaleStock(
  tx: Tx,
  doc: Checkout,
  actorId: string,
  notes: string,
) {
  const { businessId, locationId, reference } = doc;
  const lines = [...doc.lines].sort((a, b) => a.productId.localeCompare(b.productId) || a.id.localeCompare(b.id));
  const [business] = await tx.$queryRaw<{ fifo: boolean; currency: string }[]>`
    SELECT fifo_started_at IS NOT NULL AS fifo, base_currency AS currency
    FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
  if (!business) throw new ApiError(404, 'NOT_FOUND', 'Business not found');
  const digits = currencyDigits(business.currency);

  const prior = await tx.stockMovement.findMany({
    where: { businessId, type: 'SALE', sourceLineId: { in: lines.map(l => l.id) } },
    select: { sourceLineId: true, sourceId: true, productId: true, locationId: true, quantity: true, costAmount: true },
  });
  const posted = new Map(prior.map(m => [m.sourceLineId, m]));
  const products = [...new Set(lines.filter(l => !posted.has(l.id)).map(l => l.productId))];
  const rows = await tx.$queryRaw<Balance[]>`
    SELECT b.product_id AS "productId", b.on_hand::text AS "onHand", b.reserved::text,
           p.purchase_price::text AS price,b.carrying_value::text AS held,
           COALESCE(b.cost_basis_value,b.carrying_value)::text AS "basisValue",
           COALESCE(b.cost_basis_quantity,b.on_hand)::text AS "basisQuantity"
    FROM stock_balances b JOIN products p ON p.business_id=b.business_id AND p.id=b.product_id
    WHERE b.business_id=${businessId}::uuid AND b.location_id=${locationId}::uuid
      AND b.product_id=ANY(${products}::uuid[])
    ORDER BY b.product_id FOR UPDATE OF b`;
  const balances = new Map(rows.map(b => [b.productId, b]));
  const moves: Prisma.StockMovementCreateManyInput[] = [];
  const withdrawals: { productId: string; amount: bigint }[] = [];
  let cost = 0n;
  for (const line of lines) {
    const { productId } = line;
    const sold = scaled(line.baseQuantity.toFixed(4));
    if (sold <= 0n) throw new ApiError(422, 'INVALID_QUANTITY', 'Invalid stock quantity');
    const priorMove = posted.get(line.id);
    if (priorMove) {
      if (priorMove.sourceId !== doc.id || priorMove.locationId !== locationId ||
          priorMove.productId !== productId || scaled(priorMove.quantity.toFixed(4)) !== -sold) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Posting key was used for different stock');
      }
      cost += scaled(priorMove.costAmount?.toFixed(4) ??
        lineGross(line.baseQuantity.toFixed(4), line.unitCost.toFixed(4), doc.currencyDigits));
      continue;
    }
    const balance = balances.get(productId);
    if (!balance || scaled(balance.onHand) - sold < scaled(balance.reserved)) {
      throw new ApiError(409, 'INSUFFICIENT_STOCK', 'Insufficient available stock');
    }
    const before = scaled(balance.onHand), after = before - sold;
    const move: Prisma.StockMovementCreateManyInput = {
      businessId, locationId, productId, type: 'SALE', quantity: fixed(-sold), sourceId: doc.id,
      sourceLineId: line.id, reference, actorId, notes,
    };
    if (business.fifo) withdrawals.push({ productId, amount: sold });
    else {
      const amount = checked(balance.held===null
        ? -catalogueChange(before, after, scaled(balance.price), digits)
        : withdrawalCost(scaled(balance.held),before,sold,digits,scaled(balance.basisValue!),scaled(balance.basisQuantity!)));
      if(balance.held!==null){
        balance.held=after?fixed(scaled(balance.held)-scaled(amount)):null;
        move.costLayers=[{quantity:fixed(sold),unitCost:fixed((scaled(amount)*10000n+sold/2n)/sold),
          amount,originId:line.id,acquiredAt:new Date().toISOString()}];
      }
      move.costAmount = amount;
      cost += scaled(amount);
    }
    balance.onHand = fixed(after);
    moves.push(move);
  }
  if (withdrawals.length) {
    const allocations = await takeLayerBatch(tx, { businessId, locationId }, withdrawals, digits);
    for (const [index, layers] of allocations.entries()) {
      const amount = costOf(layers, digits);
      moves[index]!.costLayers = layers;
      moves[index]!.costAmount = amount;
      cost += scaled(amount);
    }
  }
  if (moves.length) {
    const updated = await tx.$executeRaw`
      UPDATE stock_balances b SET on_hand=r."onHand", carrying_value=r.held, updated_at=now(),
        cost_basis_quantity=CASE WHEN r.held IS NOT NULL THEN r."basisQuantity" END,
        cost_basis_value=CASE WHEN r.held IS NOT NULL THEN r."basisValue" END
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r("productId" uuid,"onHand" numeric,held numeric,"basisValue" numeric,"basisQuantity" numeric)
      WHERE b.business_id=${businessId}::uuid AND b.location_id=${locationId}::uuid
        AND b.product_id=r."productId" AND r."onHand">=b.reserved`;
    if (updated !== rows.length) throw new ApiError(409, 'INSUFFICIENT_STOCK', 'Insufficient available stock');
    await tx.stockMovement.createMany({ data: moves });
  }
  await tx.$executeRaw`
    UPDATE sale_lines l SET cost_amount=m.cost_amount FROM stock_movements m
    WHERE l.business_id=${businessId}::uuid AND l.sale_id=${doc.id}::uuid
      AND m.business_id=l.business_id AND m.location_id=${locationId}::uuid
      AND m.type='SALE' AND m.source_id=l.sale_id AND m.source_line_id=l.id AND m.cost_amount IS NOT NULL`;
  return cost;
}
