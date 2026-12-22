import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthContext, AuthService } from '../auth/service.js';
import { post } from '../books/post.js';
import { requireBusiness } from '../businesses/access.js';
import { requireAssignedLocation } from '../locations/access.js';
import { scaled } from '../operations/decimal.js';
import { postStock } from '../operations/inventory.js';
import { entitled, fail } from '../workflows/shared.js';

export const deleteProductSchema = z.object({
  confirm: z.literal(true),
  revision: z.number().int().nonnegative(),
  // Sum of the locations shown in the confirmation, possibly larger than one balance.
  onHand: z.string().regex(/^(0|[1-9]\d{0,23})(\.\d{1,4})?$/),
}).strict();

export function deleteProduct(auth: AuthService, ctx: AuthContext, businessId: string,
  productId: string, input: z.infer<typeof deleteProductSchema>) {
  return auth.postingTransaction(businessId, async tx => {
    const access = await requireBusiness(auth, tx, ctx, businessId, 'catalogue.delete');
    const { permissions, business, user } = access;
    if (!permissions['catalogue.view'] || !permissions['locations.all'] ||
        !permissions['locations.view'] || !permissions['inventory.view']) fail('FORBIDDEN', 403);

    await tx.$queryRaw`SELECT id FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
    const product = await tx.product.findFirst({ where: { businessId, id: productId } });
    if (!product) fail('PRODUCT_NOT_FOUND', 404);
    if (product.deletedAt) return { id: productId, deletedAt: product.deletedAt };
    if (product.revision !== input.revision) fail('REVISION_CONFLICT');
    await entitled(tx, businessId);

    const where = { businessId, productId };
    const balances = await tx.stockBalance.findMany({ where, orderBy: { locationId: 'asc' } });
    const total = balances.reduce((sum, b) => sum + scaled(b.onHand.toFixed(4)), 0n);
    if (total !== scaled(input.onHand)) fail('REVISION_CONFLICT');
    if (total && !permissions['counts.approve']) fail('FORBIDDEN', 403);
    const moving = await tx.transferLine.findMany({
      where: { ...where, transfer: { status: { in: ['IN_TRANSIT', 'PARTIAL'] } } },
      select: { quantity: true, received: true, returned: true, lost: true },
    });
    if (balances.some(b => !b.reserved.isZero()) ||
        moving.some(l => l.quantity.gt(l.received.plus(l.returned).plus(l.lost)))) {
      fail('PRODUCT_STOCK_COMMITTED');
    }

    // Retain a balanced, dated write-off at each location, using the stock
    // engine's actual carrying value or FIFO layers. Never erase past movements.
    const deletedAt = new Date();
    for (const balance of balances) {
      if (balance.onHand.isZero()) continue;
      const { locationId } = balance;
      await requireAssignedLocation(tx, access, locationId);
      const sourceId = randomUUID();
      const event = { businessId, locationId, actorId: user.id, sourceId, reference: product.name };
      const movement = await postStock(tx, {
        ...event, productId, type: 'PRODUCT_DELETED', sourceLineId: balance.id,
        delta: balance.onHand.negated().toFixed(4), notes: '',
      });
      const cost = scaled(movement.costAmount!.toFixed(4));
      await post(tx, { ...event, source: 'PRODUCT_DELETED', postedAt: deletedAt, currency: business.baseCurrency },
        { inventory: -cost, variance: cost });
    }
    if (business.fifoStartedAt && await tx.fifoLayer.findFirst({
      where: { ...where, OR: [{ remaining: { gt: 0 } }, { remainingCost: { gt: 0 } }] },
    })) fail('FIFO_REVIEW_REQUIRED');
    await tx.stockBalance.deleteMany({ where });
    const changed = await tx.product.updateMany({
      where: { businessId, id: productId, revision: input.revision, deletedAt: null },
      data: { active: false, deletedAt, revision: { increment: 1 } },
    });
    if (!changed.count) fail('REVISION_CONFLICT');
    await tx.authAudit.create({ data: {
      businessId, userId: user.id, action: 'product.deleted', targetId: productId, changes: { sku: product.sku },
    } });
    return { id: productId, deletedAt };
  });
}
