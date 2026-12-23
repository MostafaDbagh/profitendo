import type { Tx } from '../auth/service.js';
import { businessDay } from '../finance/cash.js';

type BooksClock = { id: string; timezone: string; booksStartedAt: Date; booksClosedThrough: string | null };

// Find a missing drawer close, even when separate cash movements net to zero.
// Use the same two sources and local calendar as FinanceService.cashTotals.
// The caller supplies the exclusive end (today for preview, day after cutoff for close).
export async function firstOpenDrawer(tx: Tx, business: BooksClock, until: string) {
  const { id, timezone, booksClosedThrough } = business;
  const start = businessDay(business.booksStartedAt, timezone);
  const [missing] = await tx.$queryRaw<{ day: string; locationId: string }[]>`
    WITH bounds AS (
      SELECT (greatest(${start}::date, ${booksClosedThrough}::date + 1)::timestamp AT TIME ZONE ${timezone}) AS since,
             (${until}::date::timestamp AT TIME ZONE ${timezone}) AS until
    ), activity AS (
      SELECT s.location_id, p.created_at
      FROM sale_payments p JOIN sales s ON s.business_id=p.business_id AND s.id=p.sale_id
      CROSS JOIN bounds b
      WHERE p.business_id=${id}::uuid AND p.method='CASH' AND p.amount<>0
        AND p.created_at>=b.since AND p.created_at<b.until
      UNION ALL
      SELECT e.location_id, e.created_at
      FROM money_entries e CROSS JOIN bounds b
      WHERE e.business_id=${id}::uuid AND e.method='CASH' AND e.amount<>0
        AND e.created_at>=b.since AND e.created_at<b.until
    ), drawers AS (
      SELECT DISTINCT location_id, to_char(created_at AT TIME ZONE ${timezone},'YYYY-MM-DD') AS day
      FROM activity
    )
    SELECT d.day, d.location_id AS "locationId"
    FROM drawers d
    WHERE NOT EXISTS (
      SELECT 1 FROM cash_closes c WHERE c.business_id=${id}::uuid
        AND c.location_id=d.location_id AND c.day=d.day
    )
    ORDER BY d.day, d.location_id LIMIT 1`;
  return missing ?? null;
}
