import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { checkCycleLedger } from './cycle-ledger.js';
import { advanceTo, api, balance, businessId, db, ok, product, receive, setupRetail, shop } from './retail-fixture.js';

setupRetail({ start: '2026-08-01T09:00:00Z', booksOffset: 0, trialDays: 100 });
const august = '2026-08-31', september = '2026-09-30', october = '2026-10-31';
const month = (day: string, prefix = '') => `?${prefix}from=${day.slice(0, 8)}01&${prefix}to=${day}`;
const ledger = (day: string) => ok('/books' + month(day));
const pending = () => ok('/books?pending=1');

async function close(day: string) {
  await ok('/books', { action: 'close', day, confirm: true });
  const books = await ledger(day);
  expect(books.closedThrough).toBe(day);
  expect(balance(books, 'inventory')).toBe('32.0000');
  expect(balance(books, 'tax')).toBe('-6.0000');
  const summary = await ok('/workflows/reports' + month(day) + '&view=summary');
  expect(summary).toMatchObject({
    netSalesExTax: books.metrics.sales, estimatedCost: books.metrics.cost, estimatedProfit: books.metrics.profit,
  });
  return books;
}

it('separates an August invoice, September card collection and October net deposit across three closes', async () => {
  await db.business.update({ where: { id: businessId }, data: { timezone: 'UTC', countryCode: 'US', salesTaxRate: '5' } });
  await ok('/books', {
    action: 'open', currency: 'USD', bank: '200', cash: '0', inventory: '0', supplier: '0',
    card: '0', tax: '0', refund: '0', confirm: true,
  });
  const productId = await product('8', '20');
  const receipt = await receive(productId, '10', '8');
  const stock = (day: string) => ok('/products/' + productId + '/movements' + month(day, 'date_') + '&locationId=' + shop);

  // A prior-dated invoice debits customers on its invoice day. Only the collection belongs to September.
  await advanceTo('2026-09-01T09:00:00Z');
  const draft = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines: [{ productId, quantity: '6' }] });
  const path = '/sales/' + draft.id;
  const edit = await ok(path + '/invoice-date', { revision: draft.revision, invoiceDate: august + 'T16:00' }, 'patch');
  await ok(path + '/checkout', {
    revision: edit.revision, clientKey: randomUUID(), expectedTotal: '126', confirm: true,
    payment: { method: 'CARD', received: '126', reference: 'Terminal batch 1' },
  });
  const invoice = await close(august);
  checkCycleLedger(invoice);
  expect(invoice).toMatchObject({ total: 3, metrics: {
    debit: '454.0000', sales: '120.0000', cost: '48.0000', profit: '72.0000',
    assets: '358.0000', liabilities: '86.0000', equity: '272.0000',
  } });
  expect(balance(invoice, 'customers')).toBe('126.0000');
  expect(balance(invoice, 'card')).toBe('0.0000');
  expect(balance(invoice, 'supplier')).toBe('-80.0000');
  expect((await ok('/books?pending=1&to=' + august)).total).toBe(0);

  const transfer = await ok('/workflows/payments', {
    kind: 'SUPPLIER_PAYMENT', amount: '80', method: 'TRANSFER', sourceId: receipt.id, locationId: shop,
    clientKey: randomUUID(), reason: 'Pay receipt in full', reference: 'Wire 1', confirm: true,
  });
  const outstanding = await pending();
  expect(outstanding.total).toBe(2);
  const wire = outstanding.entries.find((entry: { sourceId: string }) => entry.sourceId === transfer.id);
  await ok('/books', { action: 'match', number: wire.number, amount: '80', fee: '0', reference: 'Wire 1', confirm: true });
  expect((await ok('/workflows/balances/' + receipt.id + '?kind=SUPPLIER')).outstanding).toBe('0.0000');
  await advanceTo('2026-10-01T09:00:00Z');
  const collected = await close(september);
  checkCycleLedger(collected, invoice);
  expect(collected).toMatchObject({ total: 2, metrics: {
    debit: '206.0000', sales: '0.0000', cost: '0.0000', profit: '0.0000',
    assets: '278.0000', liabilities: '6.0000', equity: '272.0000',
  } });
  expect(balance(collected, 'bank')).toBe('120.0000');
  expect(balance(collected, 'card')).toBe('126.0000');
  for (const purpose of ['customers', 'supplier']) expect(balance(collected, purpose)).toBe('0.0000');

  const batch = await pending();
  expect(batch).toMatchObject({ total: 1, entries: [{ source: 'SALE_PAYMENT', sourceId: draft.id, day: '2026-09-01' }] });
  const deposit = {
    action: 'match', number: batch.entries[0].number, amount: '122.85', fee: '3.15', reference: 'Bank 1', confirm: true,
  };
  expect((await api('/books', { ...deposit, day: september })).body.error.code).toBe('PERIOD_CLOSED');
  expect((await api('/books', { ...deposit, amount: '122.84' })).body.error.code).toBe('MATCH_AMOUNT');
  await ok('/books', deposit);
  expect((await api('/books', deposit)).body.error.code).toBe('REVISION_CONFLICT');
  expect((await pending()).total).toBe(0);
  expect(await ok('/books?pending=1&to=' + september)).toMatchObject({
    total: 1, entries: [{ number: deposit.number, resolvedLater: true }],
  });
  await advanceTo('2026-11-01T09:00:00Z');
  const cleared = await close(october);
  checkCycleLedger(cleared, collected);
  expect(cleared).toMatchObject({ total: 1, entries: [{ source: 'SETTLEMENT' }], metrics: {
    debit: '126.0000', sales: '0.0000', cost: '0.0000', expenses: '3.1500', profit: '-3.1500',
    earnings: '68.8500', assets: '274.8500', liabilities: '6.0000', equity: '268.8500',
  } });
  expect(balance(cleared, 'card')).toBe('0.0000');
  expect(balance(cleared, 'bank')).toBe('242.8500');
  expect(await stock(august)).toMatchObject({
    opening_balance: '0.0000', closing_balance: '4.0000', reconciliation: { matches: true },
    items: [{ type: 'PURCHASE', running_balance: '10.0000' }, { type: 'SALE', document_date: august, running_balance: '4.0000' }],
  });
  for (const day of [september, october]) expect(await stock(day)).toMatchObject({
    opening_balance: '4.0000', closing_balance: '4.0000', onHand: '4.0000', reconciliation: { matches: true }, items: [],
  });
  for (const [day, locked] of [[august, invoice], [september, collected]] as const) {
    const prior = await ledger(day);
    expect(prior.metrics).toEqual(locked.metrics);
    expect(prior.trial).toEqual(locked.trial);
  }
  const next = await ledger('2026-11-01');
  expect(next).toMatchObject({ total: 0, metrics: { profit: '0.0000', earnings: '68.8500' } });
  checkCycleLedger(next, cleared);
}, 30000);
