import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from '../auth/service.js';
import { post } from '../books/post.js';
import { checkSupplierBalance, supplierBalance } from '../finance/service.js';
import { currencyDigits, exactMoney, checked } from '../sales/money.js';
import { fail } from '../workflows/shared.js';
import { positive, receiptDetailsSchema } from './contracts.js';
import { fixed } from './decimal.js';
import { purchaseReference } from './purchase-reference.js';

export const lateDiscountSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    amount: positive,
    details: receiptDetailsSchema.optional(),
    supplierId: z.uuid().optional(),
    reason: z.string().trim().min(1).max(500),
    confirm: z.literal(true),
  })
  .strict();

// The supplier credit is independent of stock valuation. Keep it out of
// inventory variances, sales revenue and the cost of goods sold.
async function ensureDiscountAccount(tx: Tx, businessId: string) {
  const purpose = 'purchasediscount';
  if (await tx.chartAccount.findFirst({ where: { businessId, purpose } })) return;
  const accounts = await tx.chartAccount.findMany({ where: { businessId }, select: { code: true } });
  const used = new Set(accounts.map(row => row.code));
  let code = '4080';
  for (let i = 1; used.has(code); i++) code = 'PL-4080-' + i;
  await tx.chartAccount.create({
    data: {
      businessId, code, purpose, name: 'Supplier invoice discounts', nameAr: 'خصومات فواتير المشتريات',
      category: 'revenue', nature: 'credit',
    },
  });
}

export async function postDiscount(
  tx: Tx,
  businessId: string,
  id: string,
  user: { id: string; name: string },
  input: z.infer<typeof lateDiscountSchema>,
  link: { supplierId: string; supplierName: string; supplierCode: string } | null,
) {
  const balance = await supplierBalance(tx, businessId, id);
  const { doc, gross, paid, refunded } = balance;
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
  if (!link) checkSupplierBalance(balance, -reduction);
  const changed = await tx.purchaseDocument.updateMany({
    where: { id, businessId, status: 'COMPLETED', revision: input.revision },
    data: {
      revision: { increment: 1 },
      ...(link && {supplierId:link.supplierId, supplierName:link.supplierName}),
      ...(input.details && { ...input.details, documentDate: new Date(input.details.documentDate) }),
    },
  });
  if (!changed.count) fail('REVISION_CONFLICT');
  const eventId = randomUUID(),
    postedAt = new Date();
  await ensureDiscountAccount(tx, businessId);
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
    { supplier: reduction, purchasediscount: -reduction },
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
      previous: {
        invoiceTotal: fixed(gross),
        ...(link && { supplierId: doc.supplierId, supplierName: doc.supplierName }),
        ...(input.details && {
          documentDate: doc.documentDate.toISOString().slice(0, 10),
          supplierReference: doc.supplierReference,
          notes: doc.notes,
        }),
      },
      corrected: {
        ...result,
        ...input.details,
        ...link,
        eventId,
        entry: entry!.number,
        currency,
        discount: fixed(reduction),
        scope: 'INVOICE',
      },
    },
  });
  await tx.authAudit.create({
    data: {
      businessId,
      userId: user.id,
      action: 'purchase.discounted',
      targetId: id,
      changes: { revision, eventId, ...(link && { supplierId: link.supplierId }) },
    },
  });
  return result;
}
