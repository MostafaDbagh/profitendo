import { z } from 'zod';
import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import { requirePlanFeature } from '../billing/entitlements.js';
import { ownerPinStatus, requireBusiness } from '../businesses/access.js';
import { dateRangeFields, orderedDateRange, reportTimezone } from '../businesses/date-range.js';
import { requireAssignedLocation } from '../locations/access.js';
import { ApiError } from '../errors.js';
import { Prisma } from '../generated/prisma/client.js';
import { fixed, scaled } from '../operations/decimal.js';
import { receiptAliases } from '../operations/purchase-reference.js';
import { currencyDigits, lineGross } from '../sales/money.js';
import { pageTotal, productFilter } from './product-search.js';

const page = z.coerce.number().int().min(1).max(10000).default(1);
export const mismatchQuery = z.object({ page, locationId: z.uuid() }).strict();
export const movementSearchQuery = z.object({
  page, search: z.string().trim().max(160).default(''), state: z.enum(['all','deleted']).default('all'),
}).strict();
export const movementQuery = z.object({
  page,
  locationId: z.uuid().optional(),
  type: z.enum(['OPENING_BALANCE', 'PURCHASE', 'SALE_RETURN', 'SALE_CANCEL', 'ADJUSTMENT_IN',
    'TRANSFER_IN', 'SALE', 'PURCHASE_RETURN', 'PURCHASE_CANCEL', 'ADJUSTMENT_OUT',
    'COUNT', 'DAMAGE', 'TRANSFER_OUT', 'TRANSFER_RETURN', 'TRANSFER_LOSS',
    'LOYALTY_GIFT', 'PRODUCT_DELETED']).optional(),
  ...dateRangeFields,
  date_from: dateRangeFields.from, date_to: dateRangeFields.to,
}).strict().refine(q => !(q.from && q.date_from || q.to && q.date_to))
  .transform(({date_from, date_to, ...q}) => ({...q, from: date_from ?? q.from, to: date_to ?? q.to}))
  .refine(orderedDateRange);

type Query = z.infer<typeof movementQuery>;
type Access = Awaited<ReturnType<typeof requireBusiness>>;
const pageSize = 25;

type Movement = {
  id: string; locationId: string; type: string; sourceId: string; lineId: string;
  reference: string; createdAt: Date; notes: string; unit: string;
  quantity: string; change: string; balance: string; document_date: string; running_balance: string;
};
type Summary = {
  type: string; unit: string; documents: number; quantity: string;
  first: Date | null; rows: number; locationId: string | null;
  opening: string; incoming: string; outgoing: string; later: string;
};

async function movementAccess(auth: AuthService, tx: Tx, ctx: AuthContext, businessId: string) {
  const access = await requireBusiness(auth, tx, ctx, businessId, 'catalogue.view');
  if (!access.permissions['inventory.view'] || !access.permissions['locations.view'])
    throw new ApiError(403, 'FORBIDDEN', 'Stock access required');
  await requirePlanFeature(tx, businessId, 'growth');
  return access;
}

const documents = Prisma.sql`
  LEFT JOIN sales s ON m.type='SALE' AND s.business_id=m.business_id AND s.location_id=m.location_id
    AND s.id=m.source_id AND s.status='COMPLETED'
  LEFT JOIN purchase_documents p ON m.type='PURCHASE_RECEIPT' AND p.business_id=m.business_id
    AND p.location_id=m.location_id AND p.id=m.source_id AND p.kind='RECEIPT' AND p.status='COMPLETED'`;
const posted = Prisma.sql`(m.type<>'SALE' OR s.id IS NOT NULL)
  AND (m.type<>'PURCHASE_RECEIPT' OR p.id IS NOT NULL)`;

// A movement lookup never needs catalogue pricing or supplier details, even
// when the current reader would normally be allowed to edit those fields.
export function movementSearch(auth: AuthService, ctx: AuthContext, businessId: string,
  { page, state, search }: z.infer<typeof movementSearchQuery>) {
  return auth.transaction(async tx => {
    await movementAccess(auth, tx, ctx, businessId);
    const where = { ...await productFilter(tx, businessId, {search}), deletedAt: state==='deleted' ? {not:null} : null };
    const items = await tx.product.findMany({
      where, select: { id:true, name:true, sku:true, unit:true, active:true },
      orderBy: [{name:'asc'}, {id:'asc'}], skip:(page-1)*pageSize, take:pageSize,
    });
    return {page, pageSize, items, total: await pageTotal(page, items.length, () => tx.product.count({where}))};
  });
}

// Stock movements are append-only and already in base units. Also show approved
// events that deliberately don't post stock, without deducting a transfer twice.
function eventsSql(access: Access, productId: string, locationIds: string[], fallbackUnit: string) {
  const { business: { id: bid }, permissions } = access;
  const zone = reportTimezone(access.business);
  return Prisma.sql`
    SELECT m.id, m.location_id,
      CASE m.type
        WHEN 'OPENING' THEN 'OPENING_BALANCE'
        WHEN 'PURCHASE_RECEIPT' THEN 'PURCHASE'
        WHEN 'CUSTOMER_RETURN' THEN 'SALE_RETURN'
        WHEN 'SUPPLIER_RETURN' THEN 'PURCHASE_RETURN'
        WHEN 'COUNT' THEN CASE WHEN m.quantity>0 THEN 'ADJUSTMENT_IN' ELSE 'ADJUSTMENT_OUT' END
        ELSE m.type END AS type,
      m.source_id, m.source_line_id, m.reference,
      m.created_at, m.notes, COALESCE(m.recorded_unit, ${fallbackUnit}) AS unit,
      ABS(m.quantity) AS quantity, m.quantity AS delta,
      COALESCE(s.invoice_day, p.document_date,
        (COALESCE(a.completed_at,m.created_at) AT TIME ZONE ${zone})::date) AS document_date
    FROM stock_movements m ${documents}
    -- All lines of one adjustment use its approval day, including mixed
    -- damaged and restocked returns completed just after local midnight.
    LEFT JOIN adjustments a ON m.type IN ('OPENING','CUSTOMER_RETURN','SUPPLIER_RETURN',
      'SALE_CANCEL','PURCHASE_CANCEL','DAMAGE','COUNT')
      AND a.business_id=m.business_id AND a.location_id=m.location_id
      AND a.id=m.source_id AND a.status='COMPLETED'
    WHERE m.business_id=${bid}::uuid AND m.product_id=${productId}::uuid
      AND m.location_id=ANY(${locationIds}::uuid[]) AND ${posted}
    UNION ALL
    SELECT l.id, d.location_id, CASE WHEN d.kind='CUSTOMER_RETURN' THEN 'SALE_RETURN' ELSE d.kind END,
      d.id, l.id, d.reference, d.completed_at,
      d.reason, l.unit, l.quantity, l.delta, (d.completed_at AT TIME ZONE ${zone})::date
    FROM adjustment_lines l JOIN adjustments d ON d.business_id=l.business_id AND d.id=l.document_id
    WHERE l.business_id=${bid}::uuid AND l.product_id=${productId}::uuid AND l.delta=0
      AND d.location_id=ANY(${locationIds}::uuid[]) AND d.status='COMPLETED'
      AND ((${permissions['returns.view']} AND d.kind='CUSTOMER_RETURN' AND l.condition='DAMAGED')
        OR (${permissions['counts.view']} AND d.kind='COUNT'))
    UNION ALL
    SELECT el.id, t.source_id, 'TRANSFER_LOSS', t.id, el.id, t.reference, e.created_at,
      e.reason, l.unit, el.quantity, 0, (e.created_at AT TIME ZONE ${zone})::date
    FROM transfer_lines l
    JOIN stock_transfers t ON t.business_id=l.business_id AND t.id=l.transfer_id
    JOIN transfer_event_lines el ON el.business_id=l.business_id AND el.transfer_id=t.id AND el.transfer_line_id=l.id
    JOIN transfer_events e ON e.business_id=el.business_id AND e.transfer_id=t.id AND e.id=el.event_id
    WHERE ${permissions['transfers.view']} AND l.business_id=${bid}::uuid AND l.product_id=${productId}::uuid
      AND t.source_id=ANY(${locationIds}::uuid[]) AND e.kind='LOSS'`;
}

function adjustmentKind(type: string, permissions: Access['permissions']) {
  switch (type) {
    case 'SALE_RETURN':
    case 'SALE_CANCEL':
      return permissions['returns.view'] && permissions['sales.view'] && 'CUSTOMER_RETURN';
    case 'PURCHASE_RETURN':
    case 'PURCHASE_CANCEL':
      return permissions['returns.view'] && permissions['purchasing.view'] && 'SUPPLIER_RETURN';
    case 'ADJUSTMENT_IN':
    case 'ADJUSTMENT_OUT':
    case 'COUNT':
      return permissions['counts.view'] && 'COUNT';
    case 'DAMAGE':
      return permissions['damage.view'] && 'DAMAGE';
    case 'OPENING_BALANCE':
      return permissions['migration.manage'] && 'OPENING';
  }
}

// Fetch document details only for the visible page. Stock access alone does
// not grant access to invoice amounts, customer names or purchase costs.
async function describePage(tx: Tx, access: Access, productId: string, rows: Movement[], names: Map<string,string>) {
  const { business: { id: businessId }, permissions } = access;
  const pin = ownerPinStatus(access);
  const unlocked = !pin.enabled || (pin.unlockedUntil?.getTime() ?? 0) > Date.now();
  const showCost = unlocked && permissions['catalogue.cost'];
  const locationId = { in: [...names.keys()] };
  // An adjustment has its own document. Verify its original invoice separately,
  // even when only the reversal is visible on this page.
  const adjustmentIds = rows.filter(r => adjustmentKind(r.type, permissions)).map(r => r.lineId);
  const adjustments = adjustmentIds.length ? await tx.adjustmentLine.findMany({
    where: { businessId, productId, id: { in: adjustmentIds }, document: { locationId, status: 'COMPLETED' } },
    select: { id: true, sourceLineId: true, document: { select: {
      id: true, locationId: true, kind: true, sourceId: true, sourceReference: true, completedName: true,
    } } },
  }) : [];
  const ids = (type: string, kind: string) => [
    ...rows.filter(r => r.type === type).map(r => r.lineId),
    ...adjustments.flatMap(l => l.document.kind === kind && l.sourceLineId ? [l.sourceLineId] : []),
  ];
  const sales = permissions['sales.view'] ? await tx.saleLine.findMany({
    where: { businessId, productId, id: { in: ids('SALE', 'CUSTOMER_RETURN') }, sale: { locationId, status: 'COMPLETED' } },
    select: { id: true, saleId: true, total: unlocked, unitPrice: unlocked, packName: true, quantity: true,
      sale: { select: { locationId: true, invoiceDay: true, currency: true, currencyDigits: true, completedName: true,
        customerName: permissions['customers.view'] } } },
  }) : [];
  const purchases = permissions['purchasing.view'] ? await tx.purchaseLine.findMany({
    where: { businessId, productId, id: { in: ids('PURCHASE', 'SUPPLIER_RETURN') }, document: { locationId, status: 'COMPLETED', kind: 'RECEIPT' } },
    select: { id: true, documentId: true, quantity: true, packName: true, baseQuantity: true, unitCost: showCost, netAmount: showCost,
      document: { select: { locationId: true, documentDate: true, currency: true, completedName: true,
        supplierName: permissions['suppliers.view'] } } },
  }) : [];
  const transfers = permissions['transfers.view'] ? await tx.stockTransfer.findMany({
    where: { businessId, id: { in: rows.filter(r => r.type.startsWith('TRANSFER_')).map(r => r.sourceId) },
      lines: { some: { productId } },
      OR: [{sourceId: locationId}, {destinationId: locationId}] },
    select: { id: true, sourceId: true, destinationId: true },
  }) : [];
  const rewardIds = rows.filter(r => r.type === 'LOYALTY_GIFT').map(r => r.sourceId);
  const rewards = rewardIds.length && unlocked && permissions['customers.view'] && permissions['loyalty.redeem']
    ? await tx.loyaltyReward.findMany({
      where: { businessId, productId, id: { in: rewardIds }, redeemedAt: { not: null } },
      select: { id: true, customerId: true },
    }) : [];
  const aliases = await receiptAliases(tx, businessId, [
    ...rows.filter(r => r.type === 'PURCHASE').map(r => r.reference), ...adjustments.map(l => l.document.sourceReference),
  ]);
  // The full invoice screens include the counterparty. Do not offer a link
  // from a redacted stock card to data that the reader may not inspect.
  const linkSale = unlocked && permissions['customers.view'];
  const linkPurchase = unlocked && permissions['suppliers.view'];
  return rows.map(({ lineId, sourceId, locationId, notes, ...row }) => {
    const item = { ...row, location: names.get(locationId), quantity_delta: row.change, created_at: row.createdAt };
    const sale = row.type === 'SALE' && sales.find(l => l.id === lineId && l.saleId === sourceId && l.sale.locationId === locationId);
    if (sale) {
      const doc = sale.sale;
      return { ...item, ...(linkSale && { sourceId }), notes, party: doc.customerName, confirmedBy: doc.completedName,
        invoiceDay: doc.invoiceDay?.toISOString().slice(0,10),
        ...(sale.packName && { pack: sale.packName, packs: sale.quantity.toFixed(4) }),
        ...(unlocked && { amount: sale.total.toFixed(4), price: sale.unitPrice.toFixed(4), currency: doc.currency, digits: doc.currencyDigits }) };
    }
    if (row.type === 'PURCHASE') {
      const receipt = { ...item, reference: aliases.get(row.reference) ?? row.reference };
      const line = purchases.find(l => l.id === lineId && l.documentId === sourceId && l.document.locationId === locationId);
      if (!line) return receipt;
      const doc = line.document, digits = currencyDigits(doc.currency);
      return { ...receipt, ...(linkPurchase && { sourceId }), notes, party: doc.supplierName, confirmedBy: doc.completedName,
        invoiceDay: doc.documentDate.toISOString().slice(0,10),
        ...(line.packName && { pack: line.packName, packs: line.quantity.toFixed(4) }),
        ...(showCost && { currency: doc.currency, digits, price: line.unitCost.toFixed(4),
          amount: line.netAmount?.toFixed(4) ?? lineGross(line.baseQuantity.toFixed(4), line.unitCost.toFixed(4), digits) }) };
    }
    const transfer = row.type.startsWith('TRANSFER_') && transfers.find(t => t.id === sourceId &&
      (row.type === 'TRANSFER_IN' ? t.destinationId : t.sourceId) === locationId);
    if (transfer) return { ...item, ...(unlocked && { sourceId }), notes,
      otherLocation: names.get(transfer.sourceId === locationId ? transfer.destinationId : transfer.sourceId) };
    const reward = row.type === 'LOYALTY_GIFT' && rewards.find(r => r.id === sourceId);
    if (reward) return { ...item, sourceId, customerId: reward.customerId };
    const kind = adjustmentKind(row.type, permissions);
    const adjustment = kind && adjustments.find(l => l.id === lineId && l.document.id === sourceId &&
      l.document.locationId === locationId && l.document.kind === kind);
    if (!adjustment) {
      // Some legacy postings keep notes but have no document to open.
      return kind === 'OPENING' || kind === 'COUNT' || kind === 'DAMAGE' ? { ...item, notes } : item;
    }
    const { document: doc, sourceLineId } = adjustment;
    const invoice = kind === 'CUSTOMER_RETURN'
      ? linkSale && sales.some(l => l.id === sourceLineId && l.saleId === doc.sourceId && l.sale.locationId === locationId)
      : kind === 'SUPPLIER_RETURN' && linkPurchase && purchases.some(l => l.id === sourceLineId &&
          l.documentId === doc.sourceId && l.document.locationId === locationId);
    return { ...item, notes, ...(unlocked && { sourceId }), ...(invoice && { invoiceId: doc.sourceId }),
      ...(doc.sourceReference && { sourceReference: aliases.get(doc.sourceReference) ?? doc.sourceReference }),
      confirmedBy: doc.completedName };
  });
}

function reconcile(ids: string[], names: Map<string,string>, summary: Summary[],
  stock: { locationId: string; onHand: Prisma.Decimal; reserved: Prisma.Decimal }[]) {
  const byLocation = new Map(summary.map(row => [row.locationId, row]));
  const inventory = new Map(stock.map(row => [row.locationId, row]));
  const mismatches = [];
  let opening = 0n, incoming = 0n, outgoing = 0n, later = 0n, onHand = 0n, reserved = 0n;
  for (const locationId of ids) {
    const row = byLocation.get(locationId), balance = inventory.get(locationId);
    const start = scaled(row?.opening ?? '0'), received = scaled(row?.incoming ?? '0');
    const issued = scaled(row?.outgoing ?? '0'), subsequent = scaled(row?.later ?? '0');
    const current = scaled(balance?.onHand.toFixed(4) ?? '0');
    // Inventory is a live snapshot. Undo later document deltas to compare
    // like dates, without altering either the stock or the movement ledger.
    const closing = start + received - issued;
    const difference = current - subsequent - closing;
    if (difference !== 0n) mismatches.push({
      locationId, location: names.get(locationId), closing_balance: fixed(closing),
      inventory_at_end: fixed(current - subsequent), difference: fixed(difference),
    });
    opening += start;
    incoming += received;
    outgoing += issued;
    later += subsequent;
    onHand += current;
    reserved += scaled(balance?.reserved.toFixed(4) ?? '0');
  }
  const closing = opening + incoming - outgoing;
  return {
    onHand: fixed(onHand), reserved: fixed(reserved), available: fixed(onHand - reserved),
    opening_balance: fixed(opening), total_in: fixed(incoming), total_out: fixed(outgoing),
    closing_balance: fixed(closing),
    reconciliation: {
      matches: ids.length ? mismatches.length === 0 : null, inventory_at_end: fixed(onHand - later),
      net_after_period: fixed(later), difference: fixed(onHand - later - closing), mismatches,
    },
  };
}

export function productMovements(auth: AuthService, ctx: AuthContext, businessId: string, productId: string, query: Query) {
  return auth.transaction(async tx => {
    const access = await movementAccess(auth, tx, ctx, businessId);
    const { permissions } = access;
    const product = await tx.product.findFirst({
      where: { businessId, id: productId },
      select: { id: true, name: true, sku: true, unit: true, createdAt: true, deletedAt: true,
        legacyStockUnit: { select: { unit: true } } },
    });
    if (!product) throw new ApiError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    const locations = await tx.location.findMany({
      where: { businessId, ...(permissions['locations.all'] ? {} : { assignments: { some: { businessId, membershipId: access.membership.id } } }) },
      select: { id: true, name: true, archivedAt: true }, orderBy: [{name:'asc'}, {id:'asc'}],
    });
    const names = new Map(locations.map(l => [l.id, l.name]));
    const selected = query.locationId?.toLowerCase();
    if (selected && !names.has(selected)) throw new ApiError(404, 'NOT_FOUND', 'Location not found');
    const locationIds = selected ? [selected] : [...names.keys()];
    const stock = await tx.stockBalance.findMany({
      where: { businessId, productId, locationId: { in: locationIds } },
      select: { locationId: true, onHand: true, reserved: true },
    });
    const { legacyStockUnit, ...info } = product;
    const events = eventsSql(access, productId, locationIds, legacyStockUnit?.unit ?? product.unit);
    const before = query.from ? Prisma.sql`document_date < ${query.from}::date` : Prisma.sql`FALSE`;
    const after = query.to ? Prisma.sql`document_date > ${query.to}::date` : Prisma.sql`FALSE`;
    const period = Prisma.sql`NOT (${before} OR ${after})`;
    const match = query.type ? Prisma.sql`type = ${query.type}` : Prisma.sql`TRUE`;
    // One pass over the history. Group invoices by recorded unit, but reconcile
    // each location independently, including locations with no period rows.
    const summary = await tx.$queryRaw<Summary[]>`
      WITH events AS (${events})
      SELECT location_id AS "locationId", COALESCE(type,'') AS type, COALESCE(unit,'') AS unit,
        COUNT(DISTINCT source_id) FILTER (WHERE ${period})::int AS documents,
        COALESCE(SUM(quantity) FILTER (WHERE ${period}),0)::text AS quantity,
        MIN(created_at) FILTER (WHERE delta > 0) AS first,
        COUNT(*) FILTER (WHERE ${period} AND ${match})::int AS rows,
        COALESCE(SUM(delta) FILTER (WHERE ${before}),0)::text AS opening,
        COALESCE(SUM(delta) FILTER (WHERE ${period} AND delta>0),0)::text AS incoming,
        COALESCE(-SUM(delta) FILTER (WHERE ${period} AND delta<0),0)::text AS outgoing,
        COALESCE(SUM(delta) FILTER (WHERE ${after}),0)::text AS later
      FROM events GROUP BY GROUPING SETS ((type,unit),(location_id)) ORDER BY type,unit`;
    const totals = summary.filter(row => row.locationId === null);
    const total = totals.reduce((sum, r) => sum + r.rows, 0);
    const firstStockAt = totals.flatMap(r => r.first ? [r.first] : []).sort((a,b) => a.getTime()-b.getTime())[0] ?? null;
    // The window includes all earlier days, other types and preceding pages.
    // ROWS and the unique id tie-breaker give each line its own balance.
    const order = Prisma.sql`document_date ASC, created_at ASC, id ASC`;
    const rows = total ? await tx.$queryRaw<Movement[]>`
      WITH events AS (${events}), history AS (
        SELECT *, SUM(delta) OVER (ORDER BY ${order} ROWS UNBOUNDED PRECEDING) AS running_balance,
          SUM(delta) OVER (PARTITION BY location_id ORDER BY ${order} ROWS UNBOUNDED PRECEDING) AS balance
        FROM events WHERE NOT (${after})
      )
      SELECT id, location_id AS "locationId", type, source_id AS "sourceId", source_line_id AS "lineId",
        reference, created_at AS "createdAt", to_char(document_date,'YYYY-MM-DD') AS document_date,
        notes, unit, quantity::text, delta::text AS change, balance::text, running_balance::text
      FROM history WHERE ${period} AND ${match}
      ORDER BY history.document_date ASC, created_at ASC, id ASC LIMIT ${pageSize} OFFSET ${(query.page-1)*pageSize}` : [];
    const metrics = (type: string) => totals.filter(r => r.type === type && r.documents)
      .map(({unit, documents, quantity}) => ({unit, documents, quantity}));
    return {
      product: info, locations, firstStockAt, ...reconcile(locationIds, names, summary, stock),
      ...(permissions['sales.view'] && { sales: metrics('SALE') }),
      ...(permissions['purchasing.view'] && { purchases: metrics('PURCHASE') }),
      ...(permissions['returns.view'] && {
        customerReturns: metrics('SALE_RETURN'), supplierReturns: metrics('PURCHASE_RETURN'),
        saleCancellations: metrics('SALE_CANCEL'), purchaseCancellations: metrics('PURCHASE_CANCEL'),
      }),
      page: query.page, pageSize, total, items: await describePage(tx, access, productId, rows, names),
    };
  });
}

// Check the entire selected inventory, even if the affected item is on another
// page or missing from stock_balances. The regular inventory search stays cheap.
export function movementMismatches(auth: AuthService, ctx: AuthContext, businessId: string,
  { locationId, page }: z.infer<typeof mismatchQuery>) {
  return auth.transaction(async tx => {
    const access = await movementAccess(auth, tx, ctx, businessId);
    await requireAssignedLocation(tx, access, locationId, false);
    const rows = await tx.$queryRaw<{
      id: string; name: string; sku: string; unit: string; difference: string; total: number;
    }[]>`
      WITH ledger AS (
        SELECT m.product_id, SUM(m.quantity) AS closing
        FROM stock_movements m ${documents}
        WHERE m.business_id=${businessId}::uuid AND m.location_id=${locationId}::uuid AND ${posted}
        GROUP BY m.product_id
      ), inventory AS (
        SELECT product_id, on_hand FROM stock_balances
        WHERE business_id=${businessId}::uuid AND location_id=${locationId}::uuid
      ), differences AS (
        SELECT p.id, p.name, p.sku, p.unit, (COALESCE(i.on_hand,0)-COALESCE(l.closing,0))::text AS difference
        FROM ledger l FULL JOIN inventory i USING(product_id)
        JOIN products p ON p.business_id=${businessId}::uuid AND p.id=COALESCE(i.product_id,l.product_id)
        WHERE COALESCE(i.on_hand,0)<>COALESCE(l.closing,0)
      )
      SELECT *, COUNT(*) OVER ()::int AS total FROM differences ORDER BY name, id
      LIMIT ${pageSize} OFFSET LEAST(${(page-1)*pageSize},
        (SELECT GREATEST(COUNT(*)-1,0) / ${pageSize} * ${pageSize} FROM differences))`;
    // A repair can remove the page being viewed. Keep the remaining alerts visible.
    const total = rows[0]?.total ?? 0;
    return {page: Math.min(page, Math.ceil(total/pageSize) || 1), pageSize, total, items: rows.map(({total,...item}) => item)};
  });
}
