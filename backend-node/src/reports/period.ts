import type { Tx } from '../auth/service.js';
import { businessDateRange, reportTimezone } from '../businesses/date-range.js';
import { businessDay } from '../finance/cash.js';

type Clocks = { timezone: string; reportingTimezone?: string | null };

export function deliveryZone(business: Clocks, types: readonly string[]) {
  return types.length === 1 && types[0] === 'CASH' ? business.timezone : reportTimezone(business);
}

function previousDay(day: string) {
  const previous = new Date(day);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

export function earlierBusinessDay(business: Clocks, now: Date) {
  const reporting = businessDay(now, reportTimezone(business));
  const ledger = businessDay(now, business.timezone);
  return ledger < reporting ? ledger : reporting;
}

// Period locks and mixed reports must wait for the day to end on both clocks.
export function latestCloseDay(business: Clocks, now: Date) {
  return previousDay(earlierBusinessDay(business, now));
}

export function latestCompleteDay(business: Clocks, types: readonly string[], now: Date) {
  if (types.length > 1 && types.includes('CASH')) return latestCloseDay(business, now);
  return previousDay(businessDay(now, deliveryZone(business, types)));
}

export async function deliveryPeriod(
  tx: Tx,
  business: Clocks,
  types: readonly string[],
  from: string,
  to: string,
  atClose = false,
) {
  const timezone = atClose ? business.timezone : deliveryZone(business, types);
  const range = await businessDateRange(tx, timezone, { from, to });
  return { timezone, cashTimezone: business.timezone, periodStart: range!.gte!, periodEnd: range!.lt! };
}
