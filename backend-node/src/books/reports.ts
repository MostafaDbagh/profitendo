import { receiptAliases } from '../operations/purchase-reference.js';
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client.js';

// Use identical eligibility for displaying and recording bank matches.
// Opening bank balances are already settled, but opening card funds are not.
export function pendingAt(to?: string) {
  const through = to ? { day: { lte: to } } : {};
  return {
    source: { not: 'SETTLEMENT' },
    matches: { none: through },
    reversedBy: { none: through },
    AND: [
      { OR: [{ reverses: null }, { original: { is: { matches: { some: through } } } }] },
      {
        OR: [
          { lines: { some: { purpose: 'card' } } },
          { source: { not: 'INITIAL' }, lines: { some: { purpose: 'bank' } } },
        ],
      },
    ],
  } satisfies Prisma.JournalEntryWhereInput;
}
export const pendingMatch = pendingAt();
import type { Tx } from '../auth/service.js';
import { fixed, scaled } from '../operations/decimal.js';
import { fail } from '../workflows/shared.js';

export const filters = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    account: z
      .string()
      .regex(/^[a-z]+$/)
      .optional(),
    locationId: z.uuid().optional(),
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    pending: z.literal('1').optional(),
    closing: z.literal('1').optional(),
  })
  .strict();
type Query = z.infer<typeof filters>;
type Row = { purpose: string; opening: string; debit: string; credit: string; operating?: string };

const expenseAccounts = [
  'rent',
  'utilities',
  'payroll',
  'marketing',
  'communications',
  'transport',
  'maintenance',
  'cashvariance',
  'fees',
  'other',
];

// The same accounts define unclosed earnings and the year-end transfer.
export const incomePurposes = [
  'sales', 'returns', 'cost', 'variance', 'damage', 'loss', 'purchasediscount', ...expenseAccounts,
];

export function summarize(rows: Row[], supplierDebits?: bigint) {
  const totals: Record<string, bigint> = {};
  const period: Record<string, bigint> = {};
  let debit = 0n,
    credit = 0n;
  const trial = rows.map(({ operating, ...row }) => {
    const d = scaled(row.debit),
      c = scaled(row.credit),
      balance = scaled(row.opening) + d - c;
    debit += d;
    credit += c;
    totals[row.purpose] = balance;
    // Closing and reopening entries affect the ledger but are not income or expense.
    period[row.purpose] = operating === undefined ? d - c : scaled(operating);
    return { ...row, balance: fixed(balance) };
  });
  const sum = (values: Record<string, bigint>, ...names: string[]) => names.reduce((s, k) => s + (values[k] ?? 0n), 0n);
  const sales = -sum(period, 'sales', 'returns'),
    cost = sum(period, 'cost');
  const expenses = sum(period, ...expenseAccounts);
  const adjustments = sum(period, 'variance', 'damage', 'loss');
  const purchaseDiscounts = -sum(period, 'purchasediscount');
  const profit = sales - cost - expenses - adjustments + purchaseDiscounts;
  // An overpaid supplier or overdrawn bank changes side on the balance sheet.
  const supplier = totals.supplier ?? 0n;
  const advances = supplierDebits ?? (supplier > 0n ? supplier : 0n);
  // Negative inventory indicates a valuation discrepancy, never a creditor.
  let assets = advances + (totals.inventory ?? 0n),
    liabilities = advances - supplier;
  for (const key of ['cash', 'bank', 'card', 'customers', 'refund', 'tax', 'interbranch']) {
    const balance = totals[key] ?? 0n;
    if (balance > 0n) assets += balance;
    else liabilities -= balance;
  }
  const retainedEarnings = -sum(totals, 'retained');
  const openEarnings = -sum(totals, ...incomePurposes);
  const earnings = retainedEarnings + openEarnings;
  const capital = -sum(totals, 'capital', 'drawings'),
    equity = capital + earnings;
  if (debit !== credit || assets !== liabilities + equity) fail('UNBALANCED_ENTRY');
  return {
    trial,
    metrics: Object.fromEntries(
      Object.entries({
        sales,
        cost,
        gross: sales - cost,
        expenses,
        adjustments,
        ...(purchaseDiscounts ? { purchaseDiscounts } : {}),
        profit,
        assets,
        liabilities,
        capital,
        earnings,
        ...(totals.retained !== undefined ? { retainedEarnings, openEarnings } : {}),
        equity,
        debit,
        credit,
      }).map(([k, v]) => [k, fixed(v)]),
    ),
  };
}

export async function report(tx: Tx, businessId: string, q: Query, currency: string, to: string) {
  const from = q.from ?? '0001-01-01';
  if (from > to) fail('VALIDATION_ERROR', 422);
  const location = q.locationId ?? null;
  const rows = await tx.$queryRaw<Row[]>`
    SELECT l.purpose,
      coalesce(sum(amount) FILTER(WHERE e.day < ${from}),0)::numeric(38,4)::text AS opening,
      coalesce(sum(amount) FILTER(WHERE e.day >= ${from} AND amount>0),0)::numeric(38,4)::text AS debit,
      coalesce(-sum(amount) FILTER(WHERE e.day >= ${from} AND amount<0),0)::numeric(38,4)::text AS credit,
      coalesce(sum(amount) FILTER(WHERE e.day >= ${from}
        AND e.source NOT IN ('YEAR_CLOSE','YEAR_REOPEN')),0)::numeric(38,4)::text AS operating
    FROM journal_entries e JOIN journal_lines l ON e.business_id=l.business_id AND e.number=l.entry_number
    WHERE e.business_id=${businessId}::uuid AND e.currency=${currency} AND e.day<=${to}
      AND (${location}::uuid IS NULL OR e.location_id=${location}::uuid)
    GROUP BY l.purpose ORDER BY l.purpose`;
  // Separate advances recoverable from one supplier from debts to another.
  // Unallocated opening totals and payments on pre-cutover receipts share one bucket.
  let advances: bigint | undefined;
  if (rows.some((row) => row.purpose === 'supplier')) {
    const [result] = await tx.$queryRaw<{ advances: string }[]>`
      SELECT COALESCE(sum(greatest(balance,0)),0)::numeric(38,4)::text AS advances FROM (
        SELECT sum(l.amount) AS balance FROM journal_entries e
        JOIN journal_lines l ON e.business_id=l.business_id AND e.number=l.entry_number
        LEFT JOIN money_entries m ON m.business_id=e.business_id AND m.id=e.source_id AND e.source IN ('SUPPLIER_PAYMENT','SUPPLIER_REFUND')
        LEFT JOIN adjustments a ON a.business_id=e.business_id AND a.id=e.source_id AND e.source='SUPPLIER_RETURN'
        LEFT JOIN purchase_amendments discount ON discount.business_id=e.business_id AND e.source='PURCHASE_DISCOUNT'
          AND discount.corrected->>'eventId'=e.source_id::text
        LEFT JOIN journal_entries receipt ON receipt.business_id=e.business_id AND receipt.source='RECEIPT'
          AND receipt.source_id=coalesce(m.source_id,a.source_id,discount.document_id,e.source_id)
        LEFT JOIN purchase_documents d ON d.business_id=e.business_id AND d.id=receipt.source_id
        WHERE e.business_id=${businessId}::uuid AND e.currency=${currency} AND e.day<=${to} AND l.purpose='supplier'
          AND (${location}::uuid IS NULL OR e.location_id=${location}::uuid)
        GROUP BY coalesce(d.supplier_id,d.id)
      ) supplier_balances`;
    advances = scaled(result!.advances);
  }
  const pageSize = 25,
    skip = (q.page - 1) * pageSize;
  const where = {
    businessId,
    currency,
    locationId: q.locationId,
    day: { gte: from, lte: to },
    ...(q.account ? { lines: { some: { purpose: q.account } } } : {}),
    ...(q.pending ? pendingAt(to) : {}),
  };
  const total = await tx.journalEntry.count({ where });
  const entries = await tx.journalEntry.findMany({
    where,
    orderBy: [{ day: 'asc' }, { postedAt: 'asc' }, { number: 'asc' }],
    skip,
    take: pageSize,
    include: {
      lines: true,
      ...(q.pending && { _count: { select: { matches: true, reversedBy: true } } }),
      matches: { where: { day: { lte: to } } },
      reversedBy: { where: { day: { lte: to } }, select: { number: true } },
    },
  });
  const aliases = await receiptAliases(tx, businessId, entries.filter(e => e.source === 'RECEIPT').map(e => e.reference));
  let running = scaled(rows.find((r) => r.purpose === q.account)?.opening ?? '0');
  const first = entries[0];
  if (q.account && first && skip) {
    const before = await tx.journalLine.aggregate({
      where: {
        businessId,
        purpose: q.account,
        entry: {
          ...where,
          OR: [
            { day: { gte: from, lt: first.day } },
            { day: first.day, postedAt: { lt: first.postedAt } },
            { day: first.day, postedAt: first.postedAt, number: { lt: first.number } },
          ],
        },
      },
      _sum: { amount: true },
    });
    running += scaled(before._sum.amount?.toFixed(4) ?? '0');
  }
  return {
    ...summarize(rows, advances),
    currency,
    to,
    page: q.page,
    total,
    pageSize,
    entries: entries.map((e) => {
      const change = e.lines.find((l) => l.purpose === q.account);
      if (change) running += scaled(change.amount.toFixed(4));
      return {
        ...e,
        reference: e.source === 'RECEIPT' ? aliases.get(e.reference) ?? e.reference : e.reference,
        _count: undefined,
        ...(q.pending && { resolvedLater: Boolean(e._count?.matches || e._count?.reversedBy) }),
        running: q.account ? fixed(running) : undefined,
        lines: e.lines.map((l) => ({ purpose: l.purpose, amount: l.amount.toFixed(4) })),
      };
    }),
  };
}
