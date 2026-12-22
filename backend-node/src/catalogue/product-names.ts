import type { Tx } from '../auth/service.js';

// Use the same indexed comparison as the database write guard, even for
// duplicate rows within one upload. Inactive and deleted names stay reserved.
export async function productNameChecks(tx: Tx, businessId: string, names: string[]) {
  const checks = await tx.$queryRaw<{ name: string; key: string; taken: boolean }[]>`
    SELECT incoming.name, product_name_key(incoming.name) AS key,
      EXISTS (SELECT FROM products p WHERE p.business_id = ${businessId}::uuid
        AND product_name_key(p.name) = product_name_key(incoming.name)) AS taken
    FROM unnest(${[...new Set(names)]}::text[]) AS incoming(name)`;
  return new Map(checks.map(check => [check.name, check]));
}

export function duplicateName(error: unknown) {
  const e = error as { code?: string; meta?: { driverAdapterError?: {
    cause?: { constraint?: { index?: string } }
  } } };
  return e.code === 'P2002' && e.meta?.driverAdapterError?.cause?.constraint?.index === 'products_business_name_key_idx';
}
