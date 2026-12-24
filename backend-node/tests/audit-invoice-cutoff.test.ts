import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  advanceTo, api, balance, businessId, db, ok, product, receive, setupRetail, shop,
} from './retail-fixture.js';

const october = '2026-10-31', november = '2026-11-01';
setupRetail({ start: october + 'T12:00:00Z' });
const ledger = (d: string) => ok('/books?from=' + d + '&to=' + d);
const summary = (d: string, end = d) => ok('/workflows/reports?view=summary&from=' + d + '&to=' + end);
const card = (id: string, d: string) =>
  ok('/products/' + id + '/movements?locationId=' + shop + '&date_from=' + d + '&date_to=' + d);
const close = { action: 'close', day: october, confirm: true };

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
