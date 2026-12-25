import {invoiceTimeSql} from '../sales/invoice-time.js';
import { invoiceDiscountSql } from '../operations/invoice-discount.js';
import type { Tx } from '../auth/service.js';
import { Prisma } from '../generated/prisma/client.js';
import { scaled } from '../operations/decimal.js';
import { checked, currencyDigits } from '../sales/money.js';

export type ReportRange = { gte: Date; lt: Date; days?: {from:string; to:string} };
type Range = ReportRange & { asOf?: Date };
type Scope = { locationId?: string; location?: Prisma.LocationWhereInput };
export type Margin = (productId: string, currency: string, profit: bigint) => void;

// A restricted scope with no assigned locations must match no rows. Only
// unrestricted access to the whole business uses null.
export async function reportLocations(tx: Tx, businessId: string, scope: Scope) {
  if (!scope.location) return scope.locationId ? [scope.locationId] : null;
  const rows = await tx.location.findMany({
    where: { businessId, AND: [scope.location, { id: scope.locationId }] }, select: { id: true },
  });
  return rows.map(row => row.id);
}

const filterLocations = (locations: string[] | null) =>
  locations === null ? Prisma.empty : Prisma.sql`AND d.location_id = ANY(${locations}::uuid[])`;

// Match the invoice period before pagination. A queued snapshot must also exclude
// sales completed after its cutoff, including those backdated into the period.
function saleScope(businessId:string, range:Range, locations:string[]|null) {
  // A delivery queued before a correction keeps the invoice date that was
  // current when requested, even if the receipt has been corrected again.
  const timestamp = range.asOf ? Prisma.sql`COALESCE((
    SELECT c.previous_date FROM sale_date_corrections c
    WHERE c.business_id=d.business_id AND c.sale_id=d.id AND c.created_at >= ${range.asOf}
    ORDER BY c.revision LIMIT 1
  ), ${invoiceTimeSql})` : invoiceTimeSql;
  const day = range.asOf ? Prisma.sql`(${timestamp} AT TIME ZONE d.timezone)::date` : Prisma.sql`d.invoice_day`;
  const period=range.days
    ? Prisma.sql`${day} BETWEEN ${range.days.from}::date AND ${range.days.to}::date`
    : Prisma.sql`${timestamp} >= ${range.gte} AND ${timestamp} < ${range.lt}`;
  return Prisma.sql`d.business_id=${businessId}::uuid AND d.status='COMPLETED'
    AND ${period}
    ${range.asOf ? Prisma.sql`AND d.completed_at < ${range.asOf}` : Prisma.empty}
    ${filterLocations(locations)}`;
}

export async function salesPage(tx:Tx, businessId:string, range:Range, scope:Scope, page:{skip:number;take:number}) {
  const locations=await reportLocations(tx,businessId,scope);
  const filter=saleScope(businessId,range,locations);
  const rows=await tx.$queryRaw<{
    reference:string;location:string;date:Date;invoiceTimezone:string;customer:string;subtotal:Prisma.Decimal;
    discount:Prisma.Decimal;tax:Prisma.Decimal;total:Prisma.Decimal;currency:string;digits:number;
  }[]>`
    SELECT d.reference, d.location_name AS location, ${invoiceTimeSql} AS date, d.timezone AS "invoiceTimezone",
      d.customer_name AS customer, d.subtotal, d.discount, d.tax, d.total, d.currency, d.currency_digits AS digits
    FROM sales d WHERE ${filter}
    ORDER BY ${invoiceTimeSql} DESC, d.id LIMIT ${page.take} OFFSET ${page.skip}`;
  return rows.map(({digits,date,invoiceTimezone,subtotal,discount,tax,total,reference,location,customer,currency})=>({
    reference,location,date:date.toISOString(),invoiceTimezone,customer,subtotal:subtotal.toFixed(digits),
    discount:discount.toFixed(digits),tax:tax.toFixed(digits),total:total.toFixed(digits),currency,
  }));
}

// Aggregate headers separately. Joining before summing them multiplies a
// receipt or sale total by the number of lines in that document.
export async function saleTotals(
  tx: Tx, businessId: string, range: Range, locations: string[] | null, recordMargin?: Margin,
) {
  const filter=saleScope(businessId,range,locations);
  const headers = await tx.$queryRaw<{
    currency:string; count:number; total:string; tax:string; subtotal:string; discount:string;
  }[]>`
    SELECT d.currency, count(*)::int AS count, sum(d.total)::text AS total, sum(d.tax)::text AS tax,
      sum(d.subtotal)::text AS subtotal, sum(d.discount)::text AS discount
    FROM sales d WHERE ${filter} GROUP BY d.currency`;
  let count = 0, sold = 0n, collectedTax = 0n, subtotal = 0n, discounts = 0n;
  for (const header of headers) {
    count += header.count;
    sold += scaled(header.total);
    collectedTax += scaled(header.tax);
    subtotal += scaled(header.subtotal);
    discounts += scaled(header.discount);
  }

  // NUMERIC round on each line matches lineGross, including on old sales
  // without a recorded cost. Only product rankings need per-product results.
  // OFFSET 0 keeps these lateral lookups keyed by the full document or stock
  // key. With stale statistics PostgreSQL can otherwise flatten the join and
  // rescan all of a new business's lines for every document.
  const rows = count === 0 ? [] : await tx.$queryRaw<{
    currency: string; product: string | null; cost: string; margin: string;
    negotiated: string; excluded: string; largest: string;
  }[]>`
    WITH line_values AS (
      SELECT d.currency, ${recordMargin ? Prisma.sql`l.product_id` : Prisma.sql`NULL::uuid`} AS product,
        l.total, l.tax, l.gross,
        coalesce(l.cost_amount, round(l.base_quantity * l.unit_cost, d.currency_digits)) AS cost,
        CASE WHEN l.catalogue_unit_price > l.unit_price
          THEN round(l.base_quantity * l.catalogue_unit_price, d.currency_digits) END AS list_price,
        CASE WHEN l.catalogue_unit_price > l.unit_price
          THEN round(l.base_quantity * l.unit_price, d.currency_digits) END AS agreed_price
      FROM sales d CROSS JOIN LATERAL (
        SELECT product_id, total, tax, gross, cost_amount, base_quantity, unit_cost, catalogue_unit_price, unit_price
        FROM sale_lines WHERE business_id = d.business_id AND sale_id = d.id OFFSET 0
      ) l
      WHERE ${filter}
    )
    SELECT currency, product, sum(cost)::text AS cost, sum(total - tax - cost)::text AS margin,
      coalesce(sum(list_price - agreed_price), 0)::text AS negotiated,
      coalesce(sum(list_price - gross), 0)::text AS excluded,
      max(greatest(cost, list_price))::text AS largest
    FROM line_values GROUP BY currency, product`;
  let saleCost = 0n, negotiated = 0n;
  for (const row of rows) {
    checked(scaled(row.largest));
    saleCost += scaled(row.cost);
    negotiated += scaled(row.negotiated);
    // Legacy manual discounts were recorded against the agreed price.
    subtotal += scaled(row.excluded);
    discounts += scaled(row.excluded);
    if (row.product) recordMargin?.(row.product, row.currency, scaled(row.margin));
  }
  return { count, sold, collectedTax, saleSubtotal: subtotal, salesDiscounts: discounts, negotiated, saleCost,
    currencies: headers.map(header => header.currency) };
}

export async function receiptTotals(tx: Tx, businessId: string, range: Range, scope: Scope) {
  const currencies = await tx.purchaseDocument.groupBy({
    by: ['currency'], where: { ...scope, businessId, kind: 'RECEIPT', status: 'COMPLETED', completedAt: range },
  });
  if (!currencies.length) return { currencies: [], amount: 0n };
  const locations = await reportLocations(tx, businessId, scope);
  const precision = Prisma.join(currencies.map(({ currency }) =>
    Prisma.sql`WHEN ${currency} THEN ${currencyDigits(currency)}::int`), ' ');
  const [result] = await tx.$queryRaw<{ amount: string; largest: string }[]>`
    WITH amounts AS (
      SELECT sum(l.amount) - ${invoiceDiscountSql} AS amount, max(l.amount) AS largest
      FROM purchase_documents d CROSS JOIN LATERAL (
        SELECT coalesce(net_amount,round(base_quantity * unit_cost, CASE d.currency ${precision} END)) AS amount
        FROM purchase_lines WHERE business_id = d.business_id AND document_id = d.id OFFSET 0
      ) l
      WHERE d.business_id = ${businessId}::uuid AND d.kind = 'RECEIPT' AND d.status = 'COMPLETED'
        AND d.completed_at >= ${range.gte} AND d.completed_at < ${range.lt}
        ${filterLocations(locations)}
      GROUP BY d.business_id,d.id
    )
    SELECT coalesce(sum(amount),0)::text AS amount, coalesce(max(largest),0)::text AS largest FROM amounts`;
  checked(scaled(result!.largest));
  return { currencies: currencies.map(row => row.currency), amount: scaled(result!.amount) };
}

// Apply the available-stock threshold and the location scope before counting
// or paging. A small result can come from a catalogue larger than the export cap.
export async function lowStockPage(
  tx: Tx, businessId: string, scope: Scope, page: { skip: number; take: number },
) {
  const locations = await reportLocations(tx, businessId, scope);
  const [result] = await tx.$queryRaw<{ total: number; ids: string[] }[]>`
    WITH matches AS (
      SELECT d.id, d.location_id, d.product_id
      FROM stock_balances d JOIN products p ON p.business_id = d.business_id AND p.id = d.product_id
      WHERE d.business_id = ${businessId}::uuid ${filterLocations(locations)}
        AND d.on_hand - d.reserved <= p.minimum_stock
    )
    SELECT (SELECT count(*)::int FROM matches) AS total,
           ARRAY(SELECT id FROM matches ORDER BY location_id, product_id LIMIT ${page.take} OFFSET ${page.skip}) AS ids`;
  return result!;
}

// Only group layers for the already authorized balance IDs. Keep all
// remaining cost precision, including the last fractional unit of a batch.
export async function layerTotals(tx: Tx, businessId: string, balanceIds: string[]) {
  const rows = await tx.$queryRaw<{ id: string; quantity: string; amount: string }[]>`
    SELECT b.id, sum(f.remaining)::text AS quantity, sum(f.remaining_cost)::text AS amount
    FROM stock_balances b CROSS JOIN LATERAL (
      SELECT remaining, remaining_cost FROM fifo_layers
      WHERE business_id = b.business_id AND location_id = b.location_id AND product_id = b.product_id
        AND remaining > 0 OFFSET 0
    ) f
    WHERE b.business_id = ${businessId}::uuid AND b.id = ANY(${balanceIds}::uuid[])
    GROUP BY b.id`;
  return new Map(rows.map(row => [row.id, { quantity: scaled(row.quantity), value: scaled(row.amount) }]));
}
