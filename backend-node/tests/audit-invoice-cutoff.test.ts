import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  advanceTo, api, balance, businessId, db, ok, product, receive, setupRetail, shop, supplierId,
} from './retail-fixture.js';

const october = '2026-10-31', november = '2026-11-01';
setupRetail({ start: october + 'T12:00:00Z' });
const ledger = (d: string) => ok('/books?from=' + d + '&to=' + d);
const summary = (d: string, end = d) => ok('/workflows/reports?view=summary&from=' + d + '&to=' + end);
const card = (id: string, d: string) =>
  ok('/products/' + id + '/movements?locationId=' + shop + '&date_from=' + d + '&date_to=' + d);
const close = { action: 'close', day: october, confirm: true };

it.each(['receive', 'confirm'])('protects a closed stock card on %s and allows correction of the pending receipt', async action => {
  const id = await product('4');
  const posted = await receive(id, '2', '4');
  const lines = [{ productId: id, quantity: '5', unitCost: '4' }];
  const path = '/operations/purchases';
  const draft = await ok(path, {
    kind: 'RECEIPT', clientKey: randomUUID(), supplierId, locationId: shop,
    documentDate: october, paymentTerms: 'CASH', lines,
  });
  const receipt = path + '/' + draft.id;
  const status = receipt + '/status';
  const pending = action === 'confirm'
    ? await ok(status, { revision: draft.revision, action: 'submit', confirm: true }) : draft;
  await advanceTo(november + 'T10:00:00Z');
  await ok('/books', close);
  const locked = await ledger(october);
  const replay = await ok(path + '/' + posted.id + '/status', { revision: 0, action: 'confirm', confirm: true });
  expect(replay.status).toBe('COMPLETED');
  const rejected = await api(status, { revision: pending.revision, action, confirm: true });
  expect(rejected.status).toBe(409);
  expect(rejected.body.error.code).toBe('PERIOD_CLOSED');
  expect(await ok(receipt)).toMatchObject({ status: pending.status, revision: pending.revision });
  expect(await db.moneyEntry.count({ where: { businessId, sourceId: draft.id } })).toBe(0);
  expect(await db.stockMovement.count({ where: { businessId, sourceId: draft.id } })).toBe(0);
  expect(await card(id, october)).toMatchObject({ closing_balance: '2.0000', onHand: '2.0000' });
  const editable = action === 'confirm'
    ? await ok(status, { revision: pending.revision, action: 'reopen', confirm: true }) : draft;
  const revised = await ok(receipt, {
    revision: editable.revision, documentDate: november, paymentTerms: 'CASH', lines,
  }, 'patch');
  await ok(status, { revision: revised.revision, action: 'receive', confirm: true });
  expect((await ledger(october)).metrics).toEqual(locked.metrics);
  expect(await card(id, october)).toMatchObject({ closing_balance: '2.0000', reconciliation: { matches: true } });
  expect(await card(id, november)).toMatchObject({
    opening_balance: '2.0000', closing_balance: '7.0000', onHand: '7.0000', reconciliation: { matches: true },
  });
  expect(await db.moneyEntry.count({ where: { businessId, sourceId: draft.id } })).toBe(1);
});

it.each([
  ['Asia/Tokyo', 'America/New_York', '-1', '1.0000', '-1.0000'],
  ['America/New_York', 'Asia/Tokyo', '1', '-1.0000', '1.0000'],
] as const)('uses the %s drawer day for approved variances reported in %s', async (timezone, reportingTimezone, variance, expense, profit) => {
  await db.business.update({ where: { id: businessId }, data: { timezone, reportingTimezone } });
  await advanceTo('2026-11-03T10:00:00Z');
  const drawer = await ok('/workflows/cash', {
    locationId: shop, day: november, opening: '10', counted: String(10 + Number(variance)), expected: '10',
    reason: 'Recount at close', confirm: true,
  });
  await ok('/books', close);
  const frozen = await summary(october);
  await ok('/workflows/cash/' + drawer.id + '/variance', {
    currency: 'USD', variance, reason: 'Recount approved', confirm: true,
  });
  expect(await summary(october)).toEqual(frozen);
  expect((await ledger(november)).metrics.profit).toBe(profit);
  const expected = { estimatedProfit: profit, cashVarianceExpense: expense };
  expect(await summary(november)).toMatchObject(expected);
  expect(await summary('2026-11-02')).toMatchObject({ estimatedProfit: '0.0000', cashVarianceExpense: '0.0000' });
  expect(await summary(october, '2026-11-02')).toMatchObject(expected);
  expect(await ok('/workflows/reports?view=profit&from=' + november + '&to=' + november + '&locationId=' + shop))
    .toMatchObject(expected);
});

it.each([
  ['Asia/Tokyo', 'America/New_York'],
  ['America/New_York', 'Asia/Tokyo'],
] as const)('keeps %s settlement fees on the bank day in %s reports', async (timezone, reportingTimezone) => {
  await db.business.update({ where: { id: businessId }, data: { timezone, reportingTimezone } });
  const id = await product('4', '10');
  await receive(id, '1', '4');
  const draft = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines: [{ productId: id, quantity: '1' }] });
  await ok('/sales/' + draft.id + '/checkout', {
    revision: draft.revision, clientKey: randomUUID(), confirm: true, expectedTotal: '10',
    payment: { method: 'CARD', received: '10', reference: 'Terminal 1' },
  });
  const number = (await ok('/books?pending=1')).entries[0].number;
  await advanceTo('2026-11-03T10:00:00Z');
  await ok('/books', close);
  const frozen = await summary(october);
  expect(frozen).toMatchObject({ expenses: '0.0000', estimatedProfit: '6.0000' });
  await ok('/books', { action: 'match', number, day: november, amount: '9.25', fee: '0.75', reference: 'Bank 1', confirm: true });
  expect(await summary(october)).toEqual(frozen);
  expect((await ledger(november)).metrics).toMatchObject({ expenses: '0.7500', profit: '-0.7500' });
  const expected = { expenses: '0.7500', estimatedProfit: '-0.7500' };
  expect(await summary(november)).toMatchObject(expected);
  expect(await ok('/workflows/reports?view=profit&from=' + november + '&to=' + november + '&locationId=' + shop))
    .toMatchObject(expected);
  expect(await summary('2026-11-02')).toMatchObject({ expenses: '0.0000', estimatedProfit: '0.0000' });
  expect(await summary(october, '2026-11-02')).toMatchObject({ expenses: '0.7500', estimatedProfit: '5.2500' });
});

async function prepare(zone: string) {
  await db.business.update({
    where: { id: businessId }, data: { timezone: 'UTC', reportingTimezone: zone, salesTaxRate: '5' },
  });
  const id = await product('3.25', '10');
  await receive(id, '4', '3.25');
  return id;
}

async function invoice(id: string, wallTime: string) {
  const draft = await ok('/sales', {
    clientKey: randomUUID(), locationId: shop, lines: [{ productId: id, quantity: '2', discount: '2' }],
  });
  const path = '/sales/' + draft.id;
  const edit = await ok(path + '/invoice-date', { revision: draft.revision, invoiceDate: wallTime }, 'patch');
  // 20 less 2 discount, plus 0.90 tax. Cost 2 x 3.25. Net profit 11.50.
  return ok(path + '/checkout', {
    clientKey: randomUUID(), revision: edit.revision, confirm: true, expectedTotal: '18.90',
    payment: { method: 'CASH', received: '20' },
  });
}

it('keeps New York October revenue, tax and stock fixed after a November cash sale reversal on DST weekend', async () => {
  const id = await prepare('America/New_York');
  await advanceTo(november + 'T08:00:00Z');
  const sale = await invoice(id, october + 'T23:30');
  expect(sale.invoiceDate).toBe(november + 'T03:30:00.000Z');
  await ok('/books', close);
  const locked = await ledger(october);
  expect(locked.metrics).toMatchObject({ sales: '18.0000', cost: '6.5000', profit: '11.5000' });
  expect(balance(locked, 'cash')).toBe('0.0000');
  expect(balance(locked, 'customers')).toBe('18.9000');
  expect(balance(locked, 'inventory')).toBe('6.5000');
  expect(balance(locked, 'tax')).toBe('-0.9000');
  const reversal = await ok('/workflows/adjustments', {
    clientKey: randomUUID(), locationId: shop, kind: 'CUSTOMER_RETURN', sourceId: sale.id,
    invoiceCancellation: true, reason: 'Reverse October invoice',
    lines: [{ productId: id, sourceLineId: sale.lines[0].id, quantity: '2' }],
  });
  await ok('/workflows/adjustments/' + reversal.id + '/status', { action: 'confirm', revision: 0, confirm: true });
  expect((await ledger(october)).metrics).toEqual(locked.metrics);
  expect(await summary(october)).toMatchObject({ netSalesExTax: '18.0000', netTax: '0.9000', estimatedProfit: '11.5000' });
  expect(await card(id, october)).toMatchObject({ closing_balance: '2.0000', reconciliation: { matches: true } });
  expect(await card(id, november)).toMatchObject({ opening_balance: '2.0000', closing_balance: '4.0000',
    items: [{ type: 'SALE_CANCEL', quantity_delta: '2.0000' }] });
  const next = await ledger(november);
  expect(next.metrics).toMatchObject({ sales: '-18.0000', cost: '-6.5000', profit: '-11.5000' });
  expect(await summary(november)).toMatchObject({ netTax: '-0.9000', estimatedProfit: '-11.5000' });
  for (const purpose of ['cash', 'customers', 'tax', 'refund']) expect(balance(next, purpose)).toBe('0.0000');
  expect(balance(next, 'inventory')).toBe('13.0000');
});

it('classifies a Kathmandu November invoice as a customer advance on the UTC October trial balance', async () => {
  const id = await prepare('Asia/Kathmandu');
  await advanceTo(october + 'T18:20:00Z');
  const sale = await invoice(id, november + 'T00:01');
  expect(sale.invoiceDate).toBe(october + 'T18:16:00.000Z');
  expect((await api('/books', close)).body.error.code).toBe('INVALID_PERIOD');
  await advanceTo(november + 'T00:10:00Z');
  expect((await api('/books', close)).body.error.code).toBe('CASH_CLOSE_REQUIRED');
  await ok('/workflows/cash', {
    locationId: shop, day: october, opening: '0', counted: '18.90', expected: '18.90', confirm: true,
  });
  await ok('/books', close);
  const prior = await ledger(october);
  expect(balance(prior, 'cash')).toBe('18.9000');
  expect(balance(prior, 'customers')).toBe('-18.9000');
  expect(prior.metrics).toMatchObject({ assets: '31.9000', liabilities: '31.9000', profit: '0.0000' });
  expect(await summary(october)).toMatchObject({ saleCount: 0, estimatedProfit: '0.0000' });
  const next = await ledger(november);
  expect(balance(next, 'customers')).toBe('0.0000');
  expect(next.metrics).toMatchObject({ assets: '25.4000', liabilities: '13.9000', profit: '11.5000' });
  expect(await summary(november)).toMatchObject({ saleCount: 1, estimatedProfit: '11.5000' });
  expect(await card(id, october)).toMatchObject({ closing_balance: '4.0000', onHand: '2.0000' });
  expect(await card(id, november)).toMatchObject({ opening_balance: '4.0000', closing_balance: '2.0000' });
});

it('quantifies the reporting and accounting month difference for a UTC expense before New York midnight', async () => {
  await prepare('America/New_York');
  await advanceTo(november + 'T03:55:00Z');
  await ok('/workflows/payments', {
    clientKey: randomUUID(), locationId: shop, kind: 'EXPENSE', expenseCategory: 'transport',
    amount: '4.25', method: 'CASH', reason: 'Driver reimbursement', confirm: true,
  });
  expect((await api('/books', close)).body.error.code).toBe('INVALID_PERIOD');
  await advanceTo(november + 'T04:05:00Z');
  await ok('/books', close);
  // Expense filters follow the operational clock. The journal follows the drawer clock.
  expect((await summary(october)).estimatedProfit).toBe('-4.2500');
  expect((await ledger(october)).metrics.profit).toBe('0.0000');
  expect((await summary(november)).estimatedProfit).toBe('0.0000');
  expect((await ledger(november)).metrics.profit).toBe('-4.2500');
  expect((await summary(october, november)).estimatedProfit).toBe('-4.2500');
  expect((await ok('/books?from=' + october + '&to=' + november)).metrics.profit).toBe('-4.2500');
});
