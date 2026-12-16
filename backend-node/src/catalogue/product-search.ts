import type { Tx } from '../auth/service.js';
import type { Prisma } from '../generated/prisma/client.js';

// Resolve the one possible barcode match via (business_id, value) before the
// product query. An OR with a related-table EXISTS can scan every product.
// Both reads share the caller's serializable snapshot.
export async function productFilter(
  tx: Tx,
  businessId: string,
  query: { barcode?: string; search?: string },
): Promise<Prisma.ProductWhereInput> {
  const value = query.barcode || query.search;
  if (!value) return { businessId };
  const match = await tx.productBarcode.findUnique({
    where: { businessId_value: { businessId, value } },
    select: { productId: true },
  });
  // Another product's SKU may equal this barcode. Preserve both candidates
  // so the scanner can flag ambiguous codes and cashiers can choose manually.
  const terms: Prisma.ProductWhereInput[] = query.barcode
    ? [{ sku: value.toUpperCase() }]
    : [{ name: { contains: value, mode: 'insensitive' } }, { sku: { contains: value, mode: 'insensitive' } }];
  if (match) terms.push({ id: match.productId });
  return { businessId, OR: terms };
}

// Avoid repeating the search just to count a partial result page. A later
// empty page may be out of range, so its total still needs a count query.
export function pageTotal(page: number, length: number, count: () => Promise<number>) {
  return length < 25 && (page === 1 || length > 0) ? (page - 1) * 25 + length : count();
}
