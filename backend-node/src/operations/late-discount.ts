import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from '../auth/service.js';
import { post } from '../books/post.js';
import { supplierBalance } from '../finance/service.js';
import { currencyDigits, exactMoney, checked, lineGross } from '../sales/money.js';
import { fail } from '../workflows/shared.js';
import { positive } from './contracts.js';
import { fixed, scaled } from './decimal.js';
import { costOf, correctedSales, type CostSlice } from './fifo.js';
import { purchaseReference } from './purchase-reference.js';
import { discountLines } from './receipt-discount.js';
import { catalogueValue, withdrawalCost } from './valuation.js';

export const lateDiscountSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    amount: positive,
    reason: z.string().trim().min(1).max(500),
    confirm: z.literal(true),
  })
  .strict();

const review = (): never => fail('DISCOUNT_STOCK_REVIEW');
const units = (n: { toFixed: (places: number) => string }) => scaled(n.toFixed(4));

export async function postDiscount(
  tx: Tx,
  businessId: string,
  id: string,
  user: { id: string; name: string },
  input: z.infer<typeof lateDiscountSchema>,
) {
  const { doc, gross, paid, refunded } = await supplierBalance(tx, businessId, id);
  if (doc.revision !== input.revision) fail('REVISION_CONFLICT');
  const { currency, locationId } = doc;
  const business = await tx.business.findUniqueOrThrow({ where: { id: businessId } });
  if (currency !== business.baseCurrency) fail('PAYMENT_CURRENCY_MISMATCH');
  const digits = currencyDigits(currency),
    reduction = exactMoney(input.amount, digits);
  if (!reduction || reduction > gross) fail('RECEIPT_DISCOUNT_INVALID', 422);
  if (
    await tx.adjustment.count({
      where: { businessId, kind: 'SUPPLIER_RETURN', sourceId: id, status: { in: ['COMPLETED', 'DRAFT'] } },
    })
  )
    fail('DISCOUNT_RETURN_EXISTS');
  const changed = await tx.purchaseDocument.updateMany({
    where: { id, businessId, status: 'COMPLETED', revision: input.revision },
    data: { revision: { increment: 1 } },
  });
  if (!changed.count) fail('REVISION_CONFLICT');
  const eventId = randomUUID(),
    postedAt = new Date();
  const previous = doc.lines.map((l) => ({
    id: l.id,
    productId: l.productId,
    baseQuantity: l.baseQuantity.toFixed(4),
    unitCost: l.unitCost.toFixed(4),
    originalUnitCost: (l.originalUnitCost ?? l.unitCost).toFixed(4),
    netAmount: l.netAmount?.toFixed(4) ?? lineGross(l.baseQuantity.toFixed(4), l.unitCost.toFixed(4), digits),
  }));
  // Allocate against the current net amounts, preserving earlier discounts and residual cents.
  const next = discountLines(previous, input.amount, currency, true);
  const sales: Record<string, CostSlice[]> = {},
    costs: Record<string, string> = {};
  const fifo = !!business.fifoStartedAt;
  const receipts = await tx.stockMovement.findMany({
    where: { businessId, locationId, type: 'PURCHASE_RECEIPT', sourceId: id },
  });
  const byLine = new Map(receipts.map((m) => [m.sourceLineId, m]));
  if (!receipts.length) return review();
  const since = new Date(Math.min(...receipts.map((m) => m.createdAt.getTime())));
  const scope = { businessId, locationId, productId: { in: previous.map((l) => l.productId) } };
  const later = await tx.stockMovement.findMany({
    where: { ...scope, createdAt: { gte: since }, NOT: { sourceId: id, type: 'PURCHASE_RECEIPT' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const historyByProduct = new Map<string, typeof later>();
  for (const move of later) {
    const list = historyByProduct.get(move.productId) ?? [];
    list.push(move);
    historyByProduct.set(move.productId, list);
  }
  const corrected = await correctedSales(
    tx,
    businessId,
    later.filter((m) => m.type === 'SALE').map((m) => m.sourceLineId),
  );
  const incoming = fifo
    ? []
    : await tx.purchaseLine.findMany({
        where: {
          businessId,
          id: { in: later.filter((m) => m.type === 'PURCHASE_RECEIPT').map((m) => m.sourceLineId) },
        },
        select: { id: true, netAmount: true },
      });
  const received = new Map(incoming.map((r) => [r.id, r.netAmount]));
  const balances = fifo
    ? []
    : await tx.stockBalance.findMany({
        where: scope,
        include: { product: { select: { purchasePrice: true } } },
      });
  const byProduct = new Map(balances.map((b) => [b.productId, b]));
  const fifoLayers = fifo
    ? await tx.fifoLayer.findMany({ where: { ...scope, originId: { in: previous.map((l) => l.id) } } })
    : [];
  // A catalogue revaluation can reset pooled costs without changing stock quantities.
  if (
    !fifo &&
    (await tx.authAudit.count({
      where: {
        businessId,
        action: 'product.updated',
        createdAt: { gte: since },
        targetId: { in: scope.productId.in },
        changes: { path: ['fields'], array_contains: ['purchasePrice'] },
      },
    }))
  )
    return review();
  let inventory = 0n,
    cost = 0n;
  for (const [i, l] of next.entries()) {
    const old = previous[i]!,
      productId = l.productId;
    if (old.netAmount === l.netAmount && doc.lines[i]!.netAmount !== null) continue;
    const receipt = byLine.get(l.id);
    if (
      !receipt?.costAmount ||
      receipt.productId !== productId ||
      units(receipt.quantity) !== scaled(l.baseQuantity)
    )
      return review();
    const moves = (historyByProduct.get(productId) ?? []).filter((m) => m.createdAt >= receipt.createdAt);
    // Do not guess the destination of a transferred, counted, returned or written-off unit.
    if (
      moves.some(
        (m) =>
          m.createdAt.getTime() === receipt.createdAt.getTime() ||
          !m.costAmount ||
          (m.type !== 'SALE' && m.type !== 'PURCHASE_RECEIPT'),
      )
    )
      return review();
    const net = scaled(l.netAmount),
      qty = scaled(l.baseQuantity);
    let delta = 0n;
    if (fifo) {
      const layers = fifoLayers.filter((layer) => layer.originId === l.id && layer.productId === productId);
      const layer = layers[0];
      if (
        layers.length !== 1 ||
        !layer ||
        units(layer.quantity) !== qty ||
        units(layer.totalCost) !== scaled(old.netAmount)
      )
        return review();
      let left = qty,
        value = net;
      for (const m of moves) {
        if (m.type !== 'SALE') continue;
        const slices = corrected.get(m.sourceLineId) ?? (m.costLayers as CostSlice[] | null);
        if (!slices) return review();
        if (!slices.some((s) => s.originId === l.id)) continue;
        const updated = slices.map((s) => {
          if (s.originId !== l.id) return s;
          const take = scaled(s.quantity);
          if (take > left) return review();
          const amount = withdrawalCost(value, left, take, digits, net, qty);
          left -= take;
          value -= amount;
          return { ...s, amount: checked(amount), unitCost: l.unitCost };
        });
        sales[m.sourceLineId] = updated;
        delta += scaled(costOf(updated, digits)) - scaled(costOf(slices, digits));
      }
      if (
        left !== units(layer.remaining) ||
        delta + value - units(layer.remainingCost) !== net - units(layer.totalCost)
      )
        return review();
      inventory += value - units(layer.remainingCost);
      await tx.fifoLayer.update({
        where: { id: layer.id },
        data: { totalCost: l.netAmount, remainingCost: checked(value), unitCost: l.unitCost },
      });
    } else {
      const b = byProduct.get(productId);
      if (!b) return review();
      const onHand = units(b.onHand);
      const held = b.carryingValue
        ? units(b.carryingValue)
        : catalogueValue(onHand, units(b.product.purchasePrice), digits);
      // Reconstruct this location's pool immediately after receipt, then replay
      // withdrawals at the corrected value. Never change catalogue prices or sale rows.
      const history = moves.map((m) => {
        const prior = corrected.get(m.sourceLineId);
        const amount = prior
          ? scaled(costOf(prior, digits))
          : units(received.get(m.sourceLineId) ?? m.costAmount!);
        return { m, amount, quantity: units(m.quantity) };
      });
      let left = onHand,
        value = held;
      for (const h of history) {
        left -= h.quantity;
        value += h.m.type === 'SALE' ? h.amount : -h.amount;
      }
      const posted = doc.lines[i]!.netAmount ? scaled(old.netAmount) : units(receipt.costAmount);
      if (left < qty || value < posted || (left === qty && value !== posted)) return review();
      value += net - posted;
      let basis = value,
        base = left;
      for (const { m, amount, quantity } of history) {
        // Once the pool sells out, later purchases have an independent cost basis.
        if (!left) break;
        if (m.type === 'PURCHASE_RECEIPT') {
          left += quantity;
          value += amount;
          basis = value;
          base = left;
          continue;
        }
        const take = -quantity;
        if (take <= 0n || take > left) return review();
        const adjusted = withdrawalCost(value, left, take, digits, basis, base);
        if (adjusted !== amount) {
          sales[m.sourceLineId] = [
            {
              originId: m.sourceLineId,
              acquiredAt: m.createdAt.toISOString(),
              amount: checked(adjusted),
              unitCost: fixed((adjusted * 10000n + take / 2n) / take),
              quantity: fixed(take),
            },
          ];
        }
        delta += adjusted - amount;
        left -= take;
        value -= adjusted;
      }
      if (!left) {
        if (value !== 0n || delta !== net - posted) return review();
      } else {
        if (left !== onHand || value < 0n || value - held + delta !== net - posted) return review();
        inventory += value - held;
        await tx.stockBalance.update({
          where: { id: b.id },
          data: {
            carryingValue: fixed(value),
            costBasisQuantity: fixed(base),
            costBasisValue: fixed(basis),
          },
        });
      }
    }
    cost += delta;
    costs[productId] = fixed(delta);
    await tx.purchaseLine.update({
      where: { id: l.id },
      data: { unitCost: l.unitCost, netAmount: l.netAmount, originalUnitCost: old.originalUnitCost },
    });
  }
  const variance = -reduction - inventory - cost;
  const entry = await post(
    tx,
    {
      businessId,
      actorId: user.id,
      source: 'PURCHASE_DISCOUNT',
      sourceId: eventId,
      reference: purchaseReference(doc),
      locationId,
      currency,
      postedAt,
    },
    { supplier: reduction, inventory, cost, variance },
  );
  const revision = doc.revision + 1,
    total = gross - reduction,
    due = total - paid + refunded;
  const result = {
    revision,
    invoiceTotal: checked(total),
    outstanding: fixed(due > 0n ? due : 0n),
    refundDue: fixed(due < 0n ? -due : 0n),
  };
  await tx.purchaseAmendment.create({
    data: {
      businessId,
      documentId: id,
      actorId: user.id,
      actorName: user.name,
      revision,
      reason: input.reason,
      previous: { invoiceTotal: fixed(gross), lines: previous },
      corrected: {
        ...result,
        eventId,
        entry: entry!.number,
        currency,
        discount: fixed(reduction),
        sales,
        costs,
        lines: next.map((l) => ({ id: l.id, unitCost: l.unitCost, netAmount: l.netAmount })),
      },
    },
  });
  await tx.authAudit.create({
    data: {
      businessId,
      userId: user.id,
      action: 'purchase.discounted',
      targetId: id,
      changes: { revision, eventId },
    },
  });
  return result;
}
