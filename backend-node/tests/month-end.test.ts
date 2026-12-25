import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  advanceTo,
  api,
  balance,
  businessId,
  db,
  ok,
  product,
  receive,
  sell,
  setupRetail,
  shop,
  warehouse,
} from './retail-fixture.js';

const november = '2026-11-30',
  december = '2026-12-01';
setupRetail({ start: november + 'T22:30:00Z' });
const midnight = () => advanceTo(december + 'T00:10:00Z');
const statement = (day: string) => ok('/books?from=' + day + '&to=' + day);
const profit = (day: string) => ok('/workflows/reports?view=profit&from=' + day + '&to=' + day);
const lock = (day = november) => api('/books', { action: 'close', day, confirm: true });
const reopen = async (day: string, reason: string) => ok('/books', {
  action: 'reopen', day, confirm: true, reason, reopenToken: (await ok('/books?closing=1')).reopenToken,
});
const drawer = (locationId: string, day: string, amount: string) =>
  ok('/workflows/cash', {
    locationId,
    day,
    opening: '0',
    expected: amount,
    counted: amount,
    confirm: true,
  });
const preview = async () => (await ok('/books?closing=1')).pendingCashClose;
async function stock() {
  const id = await product('2');
  await receive(id, '2', '2');
  return id;
}
async function setZone(zone: string | null) {
  const { business } = await ok('');
  return api('', { revision: business.revision, reportingTimezone: zone }, 'patch');
}

it.each([
  ['CASH', 'cash'],
  ['CARD', 'card'],
  ['TRANSFER', 'bank'],
])('recognizes a backdated sale in November and settles once in December by %s', async (method, account) => {
  const productId = await stock();
  await midnight();
  const draft = await ok('/sales', {
    clientKey: randomUUID(),
    locationId: shop,
    lines: [{ productId, quantity: '1' }],
  });
  const url = '/sales/' + draft.id;
  const edit = await ok(url + '/invoice-date', { revision: 0, invoiceDate: november + 'T23:00' }, 'patch');
  const request = {
    revision: edit.revision,
    clientKey: randomUUID(),
    confirm: true,
    expectedTotal: draft.total,
    payment: { method, received: draft.total, reference: 'Collected after month end' },
  };
  const sale = await ok(url + '/checkout', request);
  expect((await ok(url + '/checkout', request)).id).toBe(sale.id);
  expect(sale.payment.createdAt).toBe(december + 'T00:10:00.000Z');
  const entries = await db.journalEntry.findMany({
    where: { businessId, sourceId: sale.id },
    orderBy: { day: 'asc' },
    include: { lines: true },
  });
  expect(entries.map((e) => [e.source, e.day])).toEqual([
    ['SALE', november],
    ['SALE_PAYMENT', december],
  ]);
  expect(entries.map((e) => Object.fromEntries(e.lines.map((l) => [l.purpose, l.amount.toString()])))).toEqual([
    { customers: '10', sales: '-10', cost: '2', inventory: '-2' },
    { [account]: '10', customers: '-10' },
  ]);
  expect((await ok('/books/' + entries[1]!.number + '/source')).method).toBe(method);
  expect(await db.salePayment.count({ where: { businessId, saleId: sale.id } })).toBe(1);
  expect(await db.stockMovement.count({ where: { businessId, sourceId: sale.id } })).toBe(1);
  const before = await statement(november),
    after = await statement(december);
  expect(before.metrics).toMatchObject({ sales: '10.0000', cost: '2.0000', profit: '8.0000' });
  expect(after.metrics).toMatchObject({ sales: '0.0000', cost: '0.0000', profit: '0.0000' });
  expect(balance(before, 'customers')).toBe('10.0000');
  expect(balance(after, 'customers')).toBe('0.0000');
  expect(balance(before, account)).toBe('0.0000');
  expect(balance(after, account)).toBe('10.0000');
  expect((await profit(november)).estimatedProfit).toBe(before.metrics.profit);
  expect((await profit(december)).estimatedProfit).toBe(after.metrics.profit);
  expect((await lock()).status).toBe(200);
  if (method === 'CASH') await drawer(shop, december, '10');
  else {
    const pending = await ok('/books?pending=1');
    expect(pending.entries.map((e: { number: number }) => e.number)).toEqual([entries[1]!.number]);
  }
});

it('waits for the slower reporting clock and keeps subsequent sales and expenses out of November', async () => {
  const id = await stock();
  expect((await setZone('America/New_York')).status).toBe(200);
  await midnight();
  expect(await ok('/books?closing=1')).toMatchObject({ today: december, latestCloseDay: '2026-11-29' });
  expect((await lock()).body.error.code).toBe('INVALID_PERIOD');
  await sell(id, '1');
  await advanceTo(december + 'T05:10:00Z');
  expect((await ok('/books?closing=1')).latestCloseDay).toBe(november);
  expect((await lock()).status).toBe(200);
  await sell(id, '1');
  await ok('/workflows/payments', {
    kind: 'EXPENSE', expenseCategory: 'transport', amount: '5', clientKey: randomUUID(), locationId: shop,
    method: 'CASH', reason: 'Delivery charge', confirm: true,
  });
  expect((await profit(november)).estimatedProfit).toBe('8.0000');
  expect((await statement(november)).metrics.profit).toBe('8.0000');
  expect((await profit(december)).estimatedProfit).toBe('3.0000');
});

it('preserves a paid invoice day across a reporting zone change in an open month', async () => {
  const id = await stock();
  const sale = await sell(id, '1');
  expect((await setZone('Asia/Dubai')).status).toBe(200);
  expect(await ok('/sales/' + sale.id)).toMatchObject({ timezone: 'UTC', completedAt: sale.completedAt });
  await midnight();
  await drawer(shop, november, '10');
  expect((await lock()).status).toBe(200);
  const period = '?from=' + november + '&to=' + november;
  expect(await ok('/sales' + period)).toMatchObject({ total: 1, items: [{ id: sale.id }] });
  const url = '/workflows/reports' + period + '&view=sales';
  const report = await ok(url);
  expect(report).toMatchObject({ total: 1, items: [{ invoiceTimezone: 'UTC', date: sale.completedAt }] });
  expect(report.headers).not.toContain('invoiceTimezone');
  expect((await ok(url + '&export=true')).csv).toContain(november);
  expect((await statement(november)).metrics.profit).toBe('8.0000');
  expect((await profit(november)).estimatedProfit).toBe('8.0000');
  expect((await profit(december)).estimatedProfit).toBe('0.0000');
});

it('freezes the checkout timezone even if a draft began in a different zone', async () => {
  const productId = await stock();
  const draft = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines: [{ productId, quantity: '1' }] });
  expect(draft.timezone).toBe('UTC');
  expect((await setZone('Asia/Dubai')).status).toBe(200);
  const sale = await ok('/sales/' + draft.id + '/checkout', {
    revision: 0, confirm: true, clientKey: randomUUID(), expectedTotal: draft.total,
    payment: { method: 'CARD', received: draft.total, reference: 'Card payment' },
  });
  expect(sale.timezone).toBe('Asia/Dubai');
  expect((await setZone(null)).status).toBe(200);
  expect((await ok('/sales/' + draft.id)).timezone).toBe('Asia/Dubai');
  expect((await profit(november)).sales).toBe('0.0000');
  expect((await profit(december)).sales).toBe('10.0000');
  expect((await statement(december)).metrics.sales).toBe('10.0000');
});

it('blocks a negative closing inventory account until the receipt is included', async () => {
  await midnight();
  const productId = await stock();
  const draft = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines: [{ productId, quantity: '1' }] });
  const path = '/sales/' + draft.id;
  const edit = await ok(path + '/invoice-date', { revision: 0, invoiceDate: november + 'T15:30' }, 'patch');
  await ok(path + '/checkout', {
    revision: edit.revision, clientKey: randomUUID(), confirm: true, expectedTotal: draft.total,
    payment: { method: 'CARD', received: draft.total, reference: 'Card payment' },
  });
  const books = await statement(november);
  expect(balance(books, 'inventory')).toBe('-2.0000');
  expect(books.stockReview).toBe(true);
  expect((await lock()).body.error.code).toBe('NEGATIVE_INVENTORY');
  expect((await statement(november)).closedThrough).toBeNull();
  await advanceTo('2026-12-02T08:00:00Z');
  expect((await lock(december)).status).toBe(200);
});

it('preserves a closed month across timezone edits and allows unrelated changes and a full reopen', async () => {
  const id = await stock();
  await sell(id, '1');
  expect(await db.journalEntry.count({ where: { businessId, source: 'SALE_PAYMENT' } })).toBe(0);
  await midnight();
  await drawer(shop, november, '10');
  expect((await lock()).status).toBe(200);
  const before = await profit(november);
  expect(before.sales).toBe('10.0000');
  const denied = await setZone('Asia/Dubai');
  expect(denied.status).toBe(409);
  expect(denied.body.error.code).toBe('REPORT_TIMEZONE_LOCKED');
  const { business } = await ok('');
  await ok('', { revision: business.revision, name: 'Renamed shop' }, 'patch');
  expect((await profit(november)).sales).toBe(before.sales);
  expect((await profit(december)).sales).toBe('0.0000');
  await reopen(november, 'Authorized correction');
  expect((await setZone('Asia/Dubai')).status).toBe(200);
});

it('uses the reporting day for revenue even if checkout occurs on the prior ledger day', async () => {
  const id = await stock();
  expect((await setZone('Asia/Dubai')).status).toBe(200);
  await sell(id, '1');
  await midnight();
  expect((await statement(november)).metrics.sales).toBe('0.0000');
  expect((await statement(december)).metrics.sales).toBe('10.0000');
  expect((await preview()).day).toBe(november);
  await drawer(shop, november, '10');
  expect((await lock()).status).toBe(200);
  expect((await setZone(null)).body.error.code).toBe('REPORT_TIMEZONE_LOCKED');
});

it('checks every location and nonzero cash flow even if the drawer nets to zero', async () => {
  const id = await stock();
  await sell(id, '1');
  for (const kind of ['CASH_IN', 'CASH_OUT'])
    await ok('/workflows/payments', {
      clientKey: randomUUID(),
      locationId: warehouse,
      kind,
      method: 'CASH',
      amount: '5',
      reason: 'Cash movement',
      confirm: true,
    });
  await midnight();
  expect((await lock('2026-11-29')).status).toBe(200);
  expect((await lock()).body.error.code).toBe('CASH_CLOSE_REQUIRED');
  expect((await ok('/books')).closedThrough).toBe('2026-11-29');
  await drawer(shop, november, '10');
  expect(await preview()).toEqual({ locationId: warehouse, day: november });
  expect((await lock()).body.error.code).toBe('CASH_CLOSE_REQUIRED');
  await drawer(warehouse, november, '0');
  expect(await preview()).toBeNull();
  expect((await lock()).status).toBe(200);
});

it('prevents locking an active cash day before drawer reconciliation', async () => {
  const id = await stock();
  await sell(id, '1');
  await midnight();
  expect(await preview()).toEqual({ locationId: shop, day: november });
  expect((await lock()).body.error.code).toBe('CASH_CLOSE_REQUIRED');
  await drawer(shop, november, '10');
  expect((await lock()).status).toBe(200);
});

it('keeps invoice tax and discount with the sale while collecting only the net amount', async () => {
  await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '5' } });
  const productId = await stock();
  await midnight();
  const draft = await ok('/sales', {
    clientKey: randomUUID(),
    locationId: shop,
    lines: [{ productId, quantity: '1', discount: '2' }],
  });
  const url = '/sales/' + draft.id;
  const edit = await ok(url + '/invoice-date', { revision: 0, invoiceDate: november + 'T23:45' }, 'patch');
  await ok(url + '/checkout', {
    revision: edit.revision,
    clientKey: randomUUID(),
    confirm: true,
    expectedTotal: '8.40',
    payment: { method: 'CASH', received: '10' },
  });
  const before = await statement(november),
    after = await statement(december);
  expect(before.metrics).toMatchObject({ sales: '8.0000', cost: '2.0000', profit: '6.0000' });
  expect(balance(before, 'tax')).toBe('-0.4000');
  expect(balance(before, 'customers')).toBe('8.4000');
  expect(balance(after, 'customers')).toBe('0.0000');
  expect(balance(after, 'cash')).toBe('8.4000');
  await drawer(shop, december, '8.40');
});

it('checks the location and day on the original drawer clock, including a later reversal', async () => {
  await db.business.update({ where: { id: businessId }, data: { timezone: 'Asia/Dubai', reportingTimezone: 'UTC' } });
  const payment = await ok('/workflows/payments', {
    clientKey: randomUUID(),
    locationId: shop,
    kind: 'CASH_IN',
    method: 'CASH',
    amount: '2',
    reason: 'Initial cash deposit',
    confirm: true,
  });
  await midnight();
  expect(await preview()).toBeNull();
  expect((await lock()).status).toBe(200);
  await drawer(shop, december, '2');
  await advanceTo('2026-12-02T02:00:00Z');
  await ok('/workflows/payments/' + payment.id + '/reverse', {
    clientKey: randomUUID(),
    reason: 'Cash entry corrected',
    confirm: true,
  });
  expect((await lock(december)).status).toBe(200);
  await advanceTo('2026-12-03T02:00:00Z');
  expect(await preview()).toEqual({ locationId: shop, day: '2026-12-02' });
  expect((await lock('2026-12-02')).body.error.code).toBe('CASH_CLOSE_REQUIRED');
});

it('keeps reporting time locked after partially reopening a sequence of closes', async () => {
  expect((await lock('2026-11-28')).status).toBe(200);
  expect((await lock('2026-11-29')).status).toBe(200);
  await reopen('2026-11-29', 'Correct later month');
  expect((await setZone('Asia/Dubai')).body.error.code).toBe('REPORT_TIMEZONE_LOCKED');
  expect((await setZone('UTC')).status).toBe(200);
});
