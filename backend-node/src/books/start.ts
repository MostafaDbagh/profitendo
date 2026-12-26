import type { Tx } from '../auth/service.js';
import { businessDateRange } from '../businesses/date-range.js';
import { businessDay } from '../finance/cash.js';
import { fail } from '../workflows/shared.js';

export type LedgerClock = { timezone: string; booksStartedAt: Date; booksStartDay: string | null };
type Ledger = LedgerClock & { id: string; booksClosedThrough: string | null };

// The immutable cutover timestamp still scopes opening/closing audit events.
// A confirmed calendar day must never move with the viewer's timezone.
export function ledgerStartDay(b: LedgerClock) {
  return b.booksStartDay ?? businessDay(b.booksStartedAt, b.timezone);
}

export function ledgerStartState(b: LedgerClock) {
  return { start: ledgerStartDay(b), startConfirmed: b.booksStartDay != null };
}

async function startInstant(tx: Tx, timezone: string, day: string) {
  const at = (await businessDateRange(tx, timezone, { from: day }))?.gte;
  if (!at || businessDay(at, timezone) !== day) fail('INVALID_PERIOD', 422);
  return at;
}

export async function openingInstant(tx: Tx, b: LedgerClock) {
  if (!b.booksStartDay || b.booksStartDay === businessDay(b.booksStartedAt, b.timezone)) return b.booksStartedAt;
  return startInstant(tx, b.timezone, b.booksStartDay);
}

// Moving forward cannot exclude a posting, an invoice, or drawer activity.
// Older pre-ledger records may already precede the original cutover.
export async function latestStartDay(tx: Tx, b: Ledger, today: string) {
  const [first] = await tx.$queryRaw<[{ day: string }]>`
    SELECT LEAST(${today}::text,
      (SELECT min(day) FROM journal_entries WHERE business_id=${b.id}::uuid),
      (SELECT min(day) FROM cash_closes WHERE business_id=${b.id}::uuid),
      (SELECT to_char(min(invoice_day),'YYYY-MM-DD') FROM sales WHERE business_id=${b.id}::uuid),
      (SELECT to_char(min(created_at) AT TIME ZONE ${b.timezone},'YYYY-MM-DD') FROM money_entries WHERE business_id=${b.id}::uuid),
      (SELECT to_char(min(created_at) AT TIME ZONE ${b.timezone},'YYYY-MM-DD') FROM sale_payments WHERE business_id=${b.id}::uuid)
    ) AS day`;
  const current = ledgerStartDay(b);
  if (current > today) return today;
  return first.day < current ? current : first.day;
}

export async function confirmLedgerStart(
  tx: Tx, b: Ledger, userId: string, today: string, input: { day: string; expectedStart: string },
) {
  const previous = ledgerStartDay(b);
  if (b.booksStartDay != null) fail('BOOKS_START_LOCKED');
  if (previous !== input.expectedStart) fail('REVISION_CONFLICT');
  if (b.booksClosedThrough) fail('PERIOD_CLOSED');
  const { day } = input;
  if (day > today) fail('INVALID_PERIOD', 422);
  if (day > previous && day > await latestStartDay(tx, b, today)) fail('BOOKS_START_ACTIVITY', 422);
  await startInstant(tx, b.timezone, day);
  const result = await tx.business.updateMany({
    where: { id: b.id, booksStartDay: null, booksClosedThrough: null },
    data: { booksStartDay: day },
  });
  if (result.count !== 1) fail('BOOKS_START_LOCKED');
  await tx.authAudit.create({ data: {
    businessId: b.id, userId, targetId: b.id, action: 'books.confirmStart',
    changes: { previous, day, timezone: b.timezone },
  } });
  return { ok: true, start: day, startConfirmed: true };
}
