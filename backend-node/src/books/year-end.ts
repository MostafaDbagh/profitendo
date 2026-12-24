import { randomUUID } from 'node:crypto';
import type { Tx } from '../auth/service.js';
import { fixed, scaled } from '../operations/decimal.js';
import { fail, hash } from '../workflows/shared.js';
import { postYearEnd } from './post.js';
import { incomePurposes } from './reports.js';

type Balance = {
  day: string;
  currency: string;
  locationId: string | null;
  purpose: string;
  amount: string;
  last: number;
};

// A successful closing entry makes the signed balance of each temporary
// account zero for that year, site and currency. A reversal restores it.
// Old period locks may cover several years without any closing journal.
export async function yearEndPlan(tx: Tx, businessId: string, through: string | null, latestDay: string) {
  const year = Number(latestDay.slice(0, 4)) - (latestDay.endsWith('-12-31') ? 0 : 1);
  const cutoff = String(year).padStart(4, '0') + '-12-31';
  const rows = await tx.$queryRaw<Balance[]>`
    WITH balances AS (
      SELECT left(e.day,4) || '-12-31' AS day, e.currency, e.location_id AS "locationId",
             l.purpose, SUM(l.amount)::text AS amount, MAX(e.number) AS last
      FROM journal_entries e JOIN journal_lines l
        ON e.business_id=l.business_id AND e.number=l.entry_number
      WHERE e.business_id=${businessId}::uuid AND e.day<=${cutoff}
        AND l.purpose=ANY(${incomePurposes}::text[])
      GROUP BY left(e.day,4), e.currency, e.location_id, l.purpose
      HAVING SUM(l.amount)<>0
    )
    SELECT * FROM balances WHERE day=(SELECT MIN(day) FROM balances)
    ORDER BY currency, "locationId", purpose`;
  if (!rows.length) return null;
  const day = rows[0]!.day;
  const totals = new Map<string, bigint>();
  const groups = new Map<string, { currency: string; locationId?: string; amounts: Record<string, bigint> }>();
  for (const row of rows) {
    const { currency, locationId, purpose } = row;
    const key = currency + '/' + locationId;
    let group = groups.get(key);
    if (!group) {
      group = { currency, locationId: locationId ?? undefined, amounts: { retained: 0n } };
      groups.set(key, group);
    }
    const amount = scaled(row.amount);
    group.amounts[purpose] = -amount;
    group.amounts.retained = group.amounts.retained! + amount;
    totals.set(currency, (totals.get(currency) ?? 0n) - amount);
  }
  // Bind confirmation to the tenant and exact posting lines, including their
  // last entry numbers. A reopen invalidates even an otherwise identical plan.
  const token = hash({ businessId, through, rows });
  const results = Array.from(totals, ([currency, profit]) => ({ currency, profit: fixed(profit) }));
  return { preview: { day, token, results }, groups: Array.from(groups.values()) };
}

async function ensureRetainedEarnings(tx: Tx, businessId: string) {
  const accounts = await tx.chartAccount.findMany({ where: { businessId }, select: { purpose: true, code: true } });
  if (accounts.some(a => a.purpose === 'retained')) return;
  const taken = new Set(accounts.map(a => a.code));
  let code = '3030';
  for (let i = 1; taken.has(code); i++) code = 'PL-3030-' + i;
  await tx.chartAccount.create({ data: {
    businessId, code, purpose: 'retained', category: 'equity', nature: 'credit',
    name: 'Retained earnings', nameAr: 'الأرباح المحتجزة',
  } });
}

export async function closeYear(
  tx: Tx, businessId: string, actorId: string, postedAt: Date, plan: NonNullable<Awaited<ReturnType<typeof yearEndPlan>>>,
) {
  const { day } = plan.preview;
  await ensureRetainedEarnings(tx, businessId);
  const entries: number[] = [];
  for (const { currency, locationId, amounts } of plan.groups) {
    const entry = await postYearEnd(tx, {
      businessId, actorId, postedAt, currency, locationId, reference: day, source: 'YEAR_CLOSE', sourceId: randomUUID(),
    }, day, amounts);
    if (!entry) fail('UNBALANCED_ENTRY');
    entries.push(entry.number);
  }
  // Staff with audit access may not have access to the owner's financial statements.
  await tx.authAudit.create({ data: {
    businessId, userId: actorId, action: 'books.closeYear', changes: { day, entries },
  } });
  return { ok: true, entries };
}

export function activeClosings(businessId: string, through: string, previous: string | null) {
  return {
    businessId, source: 'YEAR_CLOSE', day: { gt: previous ?? '', lte: through }, reversedBy: { none: {} },
  };
}

// Only reverse annual closes crossed by this reopen. Never edit/delete the
// posted entry. Keep the original accounting day and an independent audit time.
export async function reverseYearEnds(
  tx: Tx, businessId: string, actorId: string, postedAt: Date, through: string, previous: string | null, reason: string,
) {
  const entries = await tx.journalEntry.findMany({
    where: activeClosings(businessId, through, previous), include: { lines: true }, orderBy: { number: 'desc' },
  });
  for (const entry of entries) {
    await postYearEnd(tx, {
      businessId, actorId, postedAt, currency: entry.currency, locationId: entry.locationId ?? undefined,
      source: 'YEAR_REOPEN', sourceId: randomUUID(), reference: reason, reverses: entry.number,
    }, entry.day, Object.fromEntries(entry.lines.map(l => [l.purpose, -scaled(l.amount.toFixed(4))])));
  }
}
