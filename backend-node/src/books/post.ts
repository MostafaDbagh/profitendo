import type { Tx } from '../auth/service.js';
import type { MoneyEntry } from '../generated/prisma/client.js';
import { businessDay } from '../finance/cash.js';
import { scaled, fixed } from '../operations/decimal.js';
import { fail } from '../workflows/shared.js';

type Event = {
  businessId: string;
  actorId: string;
  locationId?: string;
  source: string;
  sourceId: string;
  reference: string;
  currency: string;
  postedAt: Date;
  reverses?: number;
};
export const settlementAccount = (method: string) => (method === 'CASH' ? 'cash' : method === 'CARD' ? 'card' : 'bank');

// Signed amounts in 1/10,000 units. The caller owns the source transaction.
export async function post(tx: Tx, event: Event, amounts: Record<string, bigint>) {
  const { businessId, postedAt } = event;
  const business = await tx.business.findUniqueOrThrow({
    where: { id: businessId },
    select: { timezone: true, booksClosedThrough: true },
  });
  const day = businessDay(postedAt, business.timezone);
  if (business.booksClosedThrough && day <= business.booksClosedThrough) fail('PERIOD_CLOSED');
  return writeEntry(tx, event, day, amounts);
}

// Keep postedAt as the audit timestamp. A sale can affect two accounting days,
// but both entries and the single stock withdrawal commit in the same checkout.
export async function postSale(
  tx: Tx,
  event: Omit<Event, 'source' | 'reverses'>,
  invoiceDay: string,
  method: string,
  total: bigint,
  amounts: { sales: bigint; returns: bigint; tax: bigint; cost: bigint; inventory: bigint },
) {
  const business = await tx.business.findUniqueOrThrow({
    where: { id: event.businessId },
    select: { timezone: true, booksClosedThrough: true },
  });
  const collectionDay = businessDay(event.postedAt, business.timezone);
  const through = business.booksClosedThrough;
  if (through && (invoiceDay <= through || collectionDay <= through)) fail('PERIOD_CLOSED');
  const account = settlementAccount(method);
  const split = invoiceDay !== collectionDay;
  await writeEntry(tx, { ...event, source: 'SALE' }, invoiceDay, {
    [split ? 'customers' : account]: total, ...amounts,
  });
  if (split && total !== 0n) {
    await writeEntry(tx, { ...event, source: 'SALE_PAYMENT' }, collectionDay, {
      [account]: total, customers: -total,
    });
  }
}

// Shift only the invoice side. On receipts originally posted as one entry,
// customers bridges the two dates the same way as a split checkout. Cash,
// card, bank, stock movements and bank matches retain their actual dates.
export async function moveSaleRecognition(
  tx: Tx, event: Omit<Event, 'source' | 'reverses'>, saleId: string,
  previousDay: string, day: string, firstCorrection: boolean,
) {
  const { businessId } = event;
  const original = await tx.journalEntry.findFirst({
    where: { businessId, source: 'SALE', sourceId: saleId },
    include: { lines: true },
  });
  // Pre-ledger and zero-value sales may have no financial posting.
  if (!original) return;
  // Before invoice-day posting was introduced, the original entry may
  // have been posted on the checkout day instead of the invoice day.
  const from = firstCorrection ? original.day : previousDay;
  if (from === day) return;
  const { booksClosedThrough } = await tx.business.findUniqueOrThrow({
    where: { id: businessId }, select: { booksClosedThrough: true },
  });
  if (booksClosedThrough && (from <= booksClosedThrough || day <= booksClosedThrough)) fail('PERIOD_CLOSED');
  const amounts: Record<string, bigint> = {};
  let customer = 0n;
  for (const line of original.lines) {
    if (['cash','card','bank','customers'].includes(line.purpose)) continue;
    const amount = scaled(line.amount.toFixed(4));
    amounts[line.purpose] = amount;
    customer -= amount;
  }
  amounts.customers = customer;
  await writeEntry(tx, { ...event, source: 'SALE_DATE_OUT' }, from,
    Object.fromEntries(Object.entries(amounts).map(([k, value]) => [k, -value])));
  await writeEntry(tx, { ...event, source: 'SALE_DATE_IN' }, day, amounts);
}

// An owner can finalize a year that was already locked with an ordinary
// period close. Only year-end entries may use that day without unlocking it.
export function postYearEnd(
  tx: Tx, event: Event & { source: 'YEAR_CLOSE' | 'YEAR_REOPEN' }, day: string, amounts: Record<string, bigint>,
) {
  if (!day.endsWith('-12-31')) fail('INVALID_PERIOD', 422);
  return writeEntry(tx, event, day, amounts);
}

async function writeEntry(tx: Tx, event: Event, day: string, amounts: Record<string, bigint>) {
  const { businessId } = event;
  const lines = Object.entries(amounts).filter(([, value]) => value !== 0n);
  if (!lines.length) return; // e.g. a count without a stock difference
  if (lines.some(([, value]) => value <= -(10n ** 26n) || value >= 10n ** 26n)) fail('MONEY_OVERFLOW', 422);
  if (lines.length < 2 || lines.reduce((s, [, value]) => s + value, 0n) !== 0n) fail('UNBALANCED_ENTRY');
  const entry = await tx.journalEntry.create({ data: { ...event, day } });
  await tx.journalLine.createMany({
    data: lines.map(([purpose, value]) => ({
      businessId,
      entryNumber: entry.number,
      purpose,
      amount: fixed(value),
    })),
  });
  return entry;
}

export async function postPayment(tx: Tx, e: MoneyEntry) {
  const original = e.reversalOfId
    ? await tx.journalEntry.findFirst({
        where: { businessId: e.businessId, source: e.kind, sourceId: e.reversalOfId },
        include: { lines: true },
      })
    : null;
  const event = {
    businessId: e.businessId,
    locationId: e.locationId,
    source: e.kind,
    sourceId: e.id,
    reference: e.reference || e.reason,
    actorId: e.actorId,
    currency: e.currency,
    postedAt: e.createdAt,
  };
  if (original) {
    await post(
      tx,
      { ...event, reverses: original.number },
      Object.fromEntries(original.lines.map((l) => [l.purpose, -scaled(l.amount.toFixed(4))])),
    );
    return;
  }
  // A pre-cutover payment has no journal to reverse. Offset its opening balance.
  const amount = scaled(e.amount.toFixed(4));
  const incoming = e.kind === 'SUPPLIER_REFUND' || e.kind === 'CASH_IN';
  const offset =
    e.reversalOfId && e.kind === 'EXPENSE'
      ? 'capital'
      : e.kind === 'EXPENSE'
        ? (e.expenseCategory ?? 'other')
        : e.kind === 'CUSTOMER_REFUND'
          ? 'refund'
          : e.kind.startsWith('SUPPLIER')
            ? 'supplier'
            : e.expenseCategory === 'bank'
              ? 'bank'
              : incoming
                ? 'capital'
                : 'drawings';
  const account = e.method === 'CARD' && e.kind !== 'CUSTOMER_REFUND' ? 'bank' : settlementAccount(e.method);
  await post(tx, event, { [account]: incoming ? amount : -amount, [offset]: incoming ? -amount : amount });
}
