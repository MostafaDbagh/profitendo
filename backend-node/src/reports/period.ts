import type { Tx } from '../auth/service.js';
import { businessDateRange, reportTimezone } from '../businesses/date-range.js';
import { businessDay } from '../finance/cash.js';

type Clocks = { timezone: string; reportingTimezone?: string | null };

export function deliveryZone(business: Clocks, types: readonly string[]) {
  return types.length === 1 && types[0] === 'CASH' ? business.timezone : reportTimezone(business);
}

// Mixed reports must wait until the date has finished on both clocks.
export function latestCompleteDay(business: Clocks, types: readonly string[], now: Date) {
  const today = businessDay(now, deliveryZone(business, types));
  const ledgerDay = types.includes('CASH') ? businessDay(now, business.timezone) : today;
  const previous = new Date(ledgerDay < today ? ledgerDay : today);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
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
