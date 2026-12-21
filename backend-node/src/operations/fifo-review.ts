import { post } from '../books/post.js';
import { fixed, scaled } from './decimal.js';
import { currencyDigits, lineGross } from '../sales/money.js';
import { z } from 'zod';
import type { AuthService, AuthContext, Tx } from '../auth/service.js';
import { requireBusiness, requireOwnerPin } from '../businesses/access.js';
import { hash, fail, entitled } from '../workflows/shared.js';
import { addLayers } from './fifo.js';
const openingCost = z.string().regex(/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/);
export const fifoActivation = z
  .object({
    snapshot: z.string().length(64),
    confirmed: z.literal(true),
    lines: z.array(z.object({ balanceId: z.uuid(), unitCost: openingCost }).strict()).max(1000),
  })
  .strict();
const openingRecord = z.object({
  snapshot: z.string(),
  openingLayers: z.array(
    z.object({
      balanceId: z.string(),
      locationId: z.string(),
      name: z.string(),
      sku: z.string(),
      quantity: z.string(),
      suggestedCost: z.string(),
      unitCost: openingCost,
    }),
  ),
});

// The original approval is immutable. Live layers may have moved, sold out
// or been split by the time a request is retried or a journal is inspected.
export async function approvedOpening(tx: Tx, businessId: string, at: Date) {
  const audit = await tx.authAudit.findFirst({
    where: {
      businessId,
      targetId: businessId,
      action: 'inventory.fifo_activated',
      changes: { path: ['activatedAt'], equals: at.toISOString() },
    },
    select: { changes: true },
  });
  const record = openingRecord.safeParse(audit?.changes);
  return record.success ? record.data : null;
}
async function review(tx: Tx, bid: string) {
  const business = await tx.business.findUniqueOrThrow({ where: { id: bid } });
  const inTransit = await tx.stockTransfer.count({
    where: { businessId: bid, status: { in: ['IN_TRANSIT', 'PARTIAL'] } },
  });
  // Activated businesses need status, not a new opening-stock review.
  if (business.fifoStartedAt)
    return {
      activeSince: business.fifoStartedAt,
      currency: business.baseCurrency,
      inTransit,
      snapshot: hash({ activatedAt: business.fifoStartedAt }),
      lines: [],
    };
  const rows = await tx.stockBalance.findMany({
    where: { businessId: bid, onHand: { gt: 0 } },
    include: {
      product: { select: { name: true, sku: true, purchasePrice: true } },
      location: { select: { name: true } },
    },
    orderBy: [{ locationId: 'asc' }, { productId: 'asc' }],
    take: 1001,
  });
  if (rows.length > 1000) fail('FIFO_REVIEW_TOO_LARGE', 422);
  const movements = await tx.stockMovement.count({ where: { businessId: bid } });
  return {
    activeSince: business.fifoStartedAt,
    currency: business.baseCurrency,
    inTransit,
    snapshot: hash({
      revision: business.revision,
      movements,
      rows: rows.map((r) => [r.id, r.onHand.toFixed(4), r.product.purchasePrice.toFixed(4),r.carryingValue?.toFixed(4)]),
    }),
    lines: rows.map((r) => ({
      balanceId: r.id,
      locationId: r.locationId,
      productId: r.productId,
      location: r.location.name,
      name: r.product.name,
      sku: r.product.sku,
      quantity: r.onHand.toFixed(4),
      ...(r.carryingValue!==null?{carryingValue:r.carryingValue.toFixed(4)}:{}),
      suggestedCost: r.carryingValue===null?r.product.purchasePrice.toFixed(4):
        fixed((scaled(r.carryingValue.toFixed(4))*10000n+scaled(r.onHand.toFixed(4))/2n)/scaled(r.onHand.toFixed(4))),
    })),
  };
}
export async function reviewFifo(auth: AuthService, ctx: AuthContext, bid: string) {
  return auth.transaction(async (tx) => {
    requireOwnerPin(await requireBusiness(auth, tx, ctx, bid, 'migration.manage'));
    return review(tx, bid);
  });
}
export async function activateFifo(
  auth: AuthService,
  ctx: AuthContext,
  bid: string,
  input: z.infer<typeof fifoActivation>,
) {
  return auth.transaction(async (tx) => {
    const access = await requireBusiness(auth, tx, ctx, bid, 'migration.manage');
    requireOwnerPin(access);
    await tx.$queryRaw`SELECT id FROM businesses WHERE id=${bid}::uuid FOR UPDATE`;
    const current = await review(tx, bid);
    const costs = new Map(input.lines.map((l) => [l.balanceId, l.unitCost]));
    if (current.activeSince) {
      const original = await approvedOpening(tx, bid, current.activeSince);
      if (
        !original ||
        original.snapshot !== input.snapshot ||
        costs.size !== input.lines.length ||
        costs.size !== original.openingLayers.length ||
        original.openingLayers.some(
          (l) => !costs.has(l.balanceId) || scaled(costs.get(l.balanceId)!) !== scaled(l.unitCost),
        )
      )
        fail('FIFO_ALREADY_ACTIVE');
      return { activeSince: current.activeSince, revision: access.business.revision };
    }
    await entitled(tx, bid);
    if (current.inTransit) fail('FIFO_TRANSFERS_OPEN');
    if (current.snapshot !== input.snapshot) fail('REVISION_CONFLICT');
    if (
      costs.size !== input.lines.length ||
      costs.size !== current.lines.length ||
      current.lines.some((l) => !costs.has(l.balanceId))
    )
      fail('FIFO_REVIEW_REQUIRED', 422);
    const at = new Date();
    const digits = currencyDigits(current.currency);
    const changes = new Map<string, bigint>();
    for (const line of current.lines) {
      const { locationId, productId, quantity, balanceId, suggestedCost } = line;
      const unitCost = costs.get(balanceId)!;
      const previous=line.carryingValue??lineGross(quantity,suggestedCost,digits);
      const amount=scaled(unitCost)===scaled(suggestedCost)?previous:lineGross(quantity,unitCost,digits);
      await addLayers(
        tx,
        { businessId: bid, locationId, productId },
        [{ quantity, unitCost, amount, acquiredAt: at.toISOString(), originId: `opening:${balanceId}` }],
        digits,
      );
      // Only post the owner's change from the reviewed catalogue valuation.
      // Unrelated historical discrepancies must remain visible for review.
      const change = scaled(amount) - scaled(previous);
      changes.set(locationId, (changes.get(locationId) ?? 0n) + change);
    }
    for (const [locationId, inventory] of changes) {
      if (!inventory) continue;
      await post(
        tx,
        {
          businessId: bid,
          locationId,
          actorId: ctx.user.id,
          postedAt: at,
          currency: current.currency,
          source: 'FIFO_ACTIVATION',
          sourceId: locationId,
          reference: '',
        },
        { inventory, variance: -inventory },
      );
    }
    await tx.stockBalance.updateMany({where:{businessId:bid,carryingValue:{not:null}},data:{carryingValue:null,costBasisQuantity:null,costBasisValue:null}});
    const updated = await tx.business.update({
      where: { id: bid },
      data: { fifoStartedAt: at, currencyLockedAt: access.business.currencyLockedAt ?? at, revision: { increment: 1 } },
    });
    await tx.authAudit.create({
      data: {
        businessId: bid,
        userId: ctx.user.id,
        action: 'inventory.fifo_activated',
        targetId: bid,
        changes: {
          snapshot: input.snapshot,
          openingLayers: current.lines.map((l) => ({ ...l, unitCost: costs.get(l.balanceId) })),
          activatedAt: at.toISOString(),
        },
      },
    });
    return { activeSince: at, revision: updated.revision };
  });
}
