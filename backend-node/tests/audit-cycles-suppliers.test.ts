import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { checkCycleLedger } from './cycle-ledger.js';
import {
  advanceTo, api, balance, businessId, day, db, ok, product, receive, sell, setupRetail, shop,
} from './retail-fixture.js';

setupRetail({ start: '2026-07-01T09:00:00Z', booksOffset: 0, trialDays: 80 });

const payment = (sourceId: string, amount: string, kind = 'SUPPLIER_PAYMENT') => ({
  sourceId, amount, kind, method: 'CASH', locationId: shop, clientKey: randomUUID(),
  reason: 'Supplier reconciliation', confirm: true,
});
const due = (id: string) => ok('/workflows/balances/' + id + '?kind=SUPPLIER');
const cashClose = (opening: string, cash: string) => ok('/workflows/cash', {
  day: day(), locationId: shop, opening, expected: cash, counted: cash, confirm: true,
});
const first = () => ok('/books?from=2026-07-01&to=2026-07-31');

it('carries a late discount receivable separately from a second supplier payable until both settle', async () => {
  await db.business.update({ where: { id: businessId }, data: { timezone: 'UTC', salesTaxRate: '0' } });
  await ok('/books', {
    action: 'open', currency: 'USD', cash: '500', bank: '0', card: '0', inventory: '0',
    supplier: '0', tax: '0', refund: '0', confirm: true,
  });
  const productId = await product('10', '18');
  const inspect = async (from: string, to: string, opening: number, received: number, sold: number) => {
    const remaining = (opening + received - sold).toFixed(4);
    expect(await ok('/products/' + productId + '/movements?locationId=' + shop +
      '&date_from=' + from + '&date_to=' + to)).toMatchObject({
      opening_balance: opening.toFixed(4), total_in: received.toFixed(4), total_out: sold.toFixed(4),
      closing_balance: remaining, onHand: remaining, reconciliation: { matches: true, inventory_at_end: remaining },
    });
    expect((await ok('/operations/inventory?locationId=' + shop)).items).toMatchObject([{ productId, onHand: remaining }]);
  };
  const a = await receive(productId, '12', '10');
  await ok('/workflows/payments', payment(a.id, '120'));
  const supplier = await ok('/operations/suppliers', { name: 'Secondary supplier' });
  const b = await ok('/operations/purchases', {
    kind: 'RECEIPT', locationId: shop, supplierId: supplier.id, paymentTerms: 'CREDIT', documentDate: day(),
    clientKey: randomUUID(), lines: [{ productId, quantity: '8', unitCost: '10' }],
  });
  await ok('/operations/purchases/' + b.id + '/status', { action: 'receive', revision: 0, confirm: true });
  await sell(productId, '5');
  await cashClose('500', '470');
  await advanceTo('2026-07-31T10:00:00Z');
  const path = '/operations/purchases/' + a.id + '/discounts';
  const rebate = { revision: a.revision, amount: '15.25', reason: 'Month-end rebate', confirm: true };
  const credit = await ok(path, rebate);
  expect(await due(a.id)).toMatchObject({ gross: '104.7500', refundDue: '15.2500', outstanding: '0.0000' });
  expect(await due(b.id)).toMatchObject({ refundDue: '0.0000', outstanding: '80.0000' });
  await advanceTo('2026-08-01T09:00:00Z');
  await ok('/books', { action: 'close', day: '2026-07-31', confirm: true });
  const july = await first();
  checkCycleLedger(july);
  // Cash 470 + inventory 150 + receivable 15.25. The full 80 remains payable.
  expect(july).toMatchObject({ total: 6, closedThrough: '2026-07-31', metrics: {
    debit: '975.2500', credit: '975.2500', sales: '90.0000', cost: '50.0000', purchaseDiscounts: '15.2500',
    profit: '55.2500', assets: '635.2500', liabilities: '80.0000', equity: '555.2500',
  } });
  expect(balance(july, 'cash')).toBe('470.0000');
  expect(balance(july, 'inventory')).toBe('150.0000');
  expect(balance(july, 'supplier')).toBe('-64.7500');
  await inspect('2026-07-01', '2026-07-31', 0, 20, 5);
  expect((await api(path, { ...rebate, revision: credit.revision })).body.error.code).toBe('PERIOD_CLOSED');

  const refund = payment(a.id, '15.25', 'SUPPLIER_REFUND');
  const settled = await ok('/workflows/payments', refund);
  expect((await ok('/workflows/payments', refund)).id).toBe(settled.id);
  expect((await due(b.id)).outstanding).toBe('80.0000');
  await ok('/workflows/payments', payment(b.id, '80'));
  for (const id of [a.id, b.id]) expect(await due(id)).toMatchObject({ refundDue: '0.0000', outstanding: '0.0000' });
  await sell(productId, '3');
  await cashClose('470', '459.25');
  await advanceTo('2026-09-01T09:00:00Z');
  await ok('/books', { action: 'close', day: '2026-08-31', confirm: true });
  const august = await ok('/books?from=2026-08-01&to=2026-08-31');
  checkCycleLedger(august, july);
  expect(august).toMatchObject({ total: 3, closedThrough: '2026-08-31', metrics: {
    debit: '179.2500', credit: '179.2500', sales: '54.0000', cost: '30.0000', profit: '24.0000',
    assets: '579.2500', liabilities: '0.0000', equity: '579.2500', earnings: '79.2500',
  } });
  expect(august.trial).toContainEqual({
    purpose: 'supplier', opening: '-64.7500', debit: '80.0000', credit: '15.2500', balance: '0.0000',
  });
  expect(balance(august, 'cash')).toBe('459.2500');
  expect(balance(august, 'inventory')).toBe('120.0000');
  await inspect('2026-08-01', '2026-08-31', 15, 0, 3);
  expect(await first()).toMatchObject({ metrics: july.metrics, trial: july.trial, entries: july.entries });
  const september = await ok('/books?from=2026-09-01&to=2026-09-01');
  checkCycleLedger(september, august);
  expect(september).toMatchObject({ total: 0, metrics: { profit: '0.0000', earnings: '79.2500', assets: '579.2500' } });
}, 30000);
