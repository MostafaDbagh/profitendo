import type { Tx } from '../auth/service.js';
import { Prisma } from '../generated/prisma/client.js';
import { scaled } from './decimal.js';

// Older discounts are already included in purchase_lines.net_amount. Only
// invoice-only amendments reduce the sum of lines, once per approval.
const reductions = Prisma.sql`SUM((a.corrected->>'discount')::numeric)
  FILTER (WHERE a.corrected->>'scope' = 'INVOICE')`;

// Used by receipt queries with purchase_documents aliased as d. The composite
// amendment key also scopes each lookup to the business that owns the receipt.
export const invoiceDiscountSql = Prisma.sql`COALESCE((
  SELECT ${reductions} FROM purchase_amendments a
  WHERE a.business_id = d.business_id AND a.document_id = d.id
), 0)`;

export async function invoiceDiscounts(tx: Tx, businessId: string, ids: string[]) {
  const rows = ids.length ? await tx.$queryRaw<{ id: string; amount: string }[]>`
    SELECT a.document_id AS id, COALESCE(${reductions}, 0)::text AS amount
    FROM purchase_amendments a
    WHERE a.business_id = ${businessId}::uuid AND a.document_id = ANY(${ids}::uuid[])
    GROUP BY a.document_id` : [];
  return new Map(rows.map(row => [row.id, scaled(row.amount)]));
}

export async function invoiceDiscount(tx: Tx, businessId: string, id: string) {
  return (await invoiceDiscounts(tx, businessId, [id])).get(id) ?? 0n;
}
