import { receiptAliases } from '../operations/purchase-reference.js';
import type { Tx } from '../auth/service.js';
import { fail } from '../workflows/shared.js';
import { approvedOpening } from '../operations/fifo-review.js';

// Select only the information needed to identify the source, including the
// original item names even when the catalogue has subsequently changed.
export async function journalSource(tx: Tx, businessId: string, number: number) {
  const entry = await tx.journalEntry.findFirst({ where: { businessId, number } });
  if (!entry) fail('NOT_FOUND', 404);
  const where = { businessId, id: entry.sourceId };
  const lines = { select: { sku: true, name: true, quantity: true, unit: true } };
  switch (entry.source) {
    case 'SALE_DATE_OUT':
    case 'SALE_DATE_IN': {
      const correction = await tx.saleDateCorrection.findFirstOrThrow({
        where, select: { actorName: true, reason: true, sale: { select: { lines } } },
      });
      return { actor: correction.actorName, items: correction.sale.lines, detail: correction.reason };
    }
    case 'YEAR_CLOSE':
    case 'YEAR_REOPEN':
      return { detail: entry.reference, currency: entry.currency };
    case 'SALE_PAYMENT':
    case 'SALE': {
      const sale = await tx.sale.findFirstOrThrow({
        where,
        select: { completedName: true, lines, payment: { select: { method: true, reference: true } } },
      });
      return {
        actor: sale.completedName,
        items: sale.lines,
        method: sale.payment?.method,
        detail: sale.payment?.reference,
      };
    }
    case 'PURCHASE_DISCOUNT': {
      const change=await tx.purchaseAmendment.findFirstOrThrow({where:{businessId,corrected:{path:['eventId'],equals:entry.sourceId}}});
      return {actor:change.actorName,detail:[entry.reference,change.reason].join(' · ')};
    }
    case 'RECEIPT': {
      const doc = await tx.purchaseDocument.findFirstOrThrow({
        where,
        select: { completedName: true, lines, supplierName: true, supplierReference: true },
      });
      return {
        actor: doc.completedName,
        items: doc.lines,
        detail: [doc.supplierName, doc.supplierReference].filter(Boolean).join(' · '),
      };
    }
    case 'CUSTOMER_RETURN':
    case 'SUPPLIER_RETURN':
    case 'COUNT':
    case 'DAMAGE':
    case 'OPENING': {
      const doc = await tx.adjustment.findFirstOrThrow({
        where,
        select: { completedName: true, lines, sourceReference: true, reason: true },
      });
      const aliases = await receiptAliases(tx, businessId, [doc.sourceReference]);
      return {
        actor: doc.completedName,
        items: doc.lines,
        detail: [aliases.get(doc.sourceReference) ?? doc.sourceReference, doc.reason].filter(Boolean).join(' · '),
      };
    }
    case 'TRANSFER_IN':
    case 'TRANSFER_OUT':
    case 'TRANSFER_RETURN':
    case 'LOSS': {
      const loss = await tx.transferEvent.findFirstOrThrow({
        where,
        select: {
          actorName: true,
          reason: true,
          lines: { select: { quantity: true, line: { select: { sku: true, name: true, unit: true } } } },
        },
      });
      return {
        actor: loss.actorName,
        detail: loss.reason,
        items: loss.lines.map((l) => ({ ...l.line, quantity: l.quantity })),
      };
    }
    case 'CASH_VARIANCE': {
      const close = await tx.cashClose.findFirstOrThrow({where,select:{actorName:true,reason:true,day:true}});
      return {actor:close.actorName,detail:[close.day,close.reason,entry.reference].join(' · ')};
    }
    case 'FIFO_ACTIVATION': {
      const opening = await approvedOpening(tx, businessId, entry.postedAt);
      return {
        detail: entry.day,
        currency: entry.currency,
        items: opening?.openingLayers.filter(l => l.locationId === entry.locationId)
          .map(({name, sku, quantity, suggestedCost, unitCost}) => ({ name, sku, quantity, previousCost: suggestedCost, unitCost })),
      };
    }
    case 'LOYALTY_GIFT':
    case 'PRODUCT_DELETED':
    case 'CATALOGUE_COST':
    case 'TRANSFER_DISPATCH':
    case 'INITIAL':
    case 'SETTLEMENT':
      return { detail: entry.reference };
    default: {
      const payment = await tx.moneyEntry.findFirstOrThrow({
        where,
        select: { actorName: true, method: true, reason: true },
      });
      return { actor: payment.actorName, method: payment.method, detail: payment.reason };
    }
  }
}
