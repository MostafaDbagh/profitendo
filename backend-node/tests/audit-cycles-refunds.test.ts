import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { checkCycleLedger, type CycleStatement } from './cycle-ledger.js';
import {
  advanceTo, adjust, balance, businessId, db, ok, product, receive, sell, setupRetail, shop,
} from './retail-fixture.js';

setupRetail({ start: '2026-04-01T09:00:00Z', booksOffset: 0, trialDays: 100 });

// Independent USD amounts in cents. Positive cost is an expense, negative cost is a recovery.
const periods = [
  { from: '2026-04-01', to: '2026-04-30', next: '2026-05-01', cash: 33560, taxDue: 360,
    sales: 7200, tax: 360, refunds: 0, cost: 3200, expense: 0, profit: 4000, earnings: 4000,
    debit: 49560, entries: 4, incoming: 10, outgoing: 8, stock: 2 },
  { from: '2026-05-01', to: '2026-05-31', next: '2026-06-01', cash: 27290, taxDue: 90,
    sales: -5400, tax: -270, refunds: 5670, cost: -1600, expense: 600, profit: -4400, earnings: -400,
    debit: 13540, entries: 5, incoming: 4, outgoing: 0, stock: 6 },
  { from: '2026-06-01', to: '2026-06-30', next: '2026-07-01', cash: 33890, taxDue: 690,
    sales: 6000, tax: 600, refunds: 0, cost: 2400, expense: 0, profit: 3600, earnings: 3200,
    debit: 9000, entries: 1, incoming: 0, outgoing: 6, stock: 0 },
] as const;

type Period = typeof periods[number];
const amount = (cents: number) => (cents / 100).toFixed(4);
const books = (from: string, to: string) => ok('/books?from=' + from + '&to=' + to);

async function closePeriod(productId: string, p: Period, openingCash: number, openingStock: number, prior?: CycleStatement) {
  await ok('/workflows/cash', {
    day: p.to, locationId: shop, opening: amount(openingCash),
    expected: amount(p.cash), counted: amount(p.cash), confirm: true,
  });
  await advanceTo(p.next + 'T09:00:00Z');
  await ok('/books', { action: 'close', day: p.to, confirm: true });
  const statement = await books(p.from, p.to);
  expect(statement, p.to).toMatchObject({
    closedThrough: p.to, total: p.entries,
    metrics: {
      debit: amount(p.debit), credit: amount(p.debit), sales: amount(p.sales), cost: amount(p.cost),
      expenses: amount(p.expense), profit: amount(p.profit), earnings: amount(p.earnings),
      assets: amount(p.cash + p.stock * 400), liabilities: amount(p.taxDue), equity: amount(30000 + p.earnings),
    },
  });
  checkCycleLedger(statement, prior);
  expect(balance(statement, 'cash')).toBe(amount(p.cash));
  expect(balance(statement, 'inventory')).toBe(amount(p.stock * 400));
  expect(balance(statement, 'tax')).toBe(amount(-p.taxDue));
  for (const purpose of ['refund', 'supplier']) expect(balance(statement, purpose)).toBe('0.0000');
  const report = await ok('/workflows/reports?view=summary&from=' + p.from + '&to=' + p.to);
  expect(report).toMatchObject({
    netSalesExTax: amount(p.sales), customerReturns: amount(p.refunds), netTax: amount(p.tax),
    estimatedCost: amount(p.cost), expenses: amount(p.expense), estimatedProfit: amount(p.profit),
  });
  const card = await ok('/products/' + productId + '/movements?locationId=' + shop +
    '&date_from=' + p.from + '&date_to=' + p.to);
  expect(card).toMatchObject({
    opening_balance: openingStock.toFixed(4), total_in: p.incoming.toFixed(4), total_out: p.outgoing.toFixed(4),
    closing_balance: p.stock.toFixed(4), onHand: p.stock.toFixed(4),
    reconciliation: { matches: true, inventory_at_end: p.stock.toFixed(4), difference: '0.0000' },
  });
  const inventory = await ok('/operations/inventory?locationId=' + shop);
  expect(inventory.items).toMatchObject([{ productId, onHand: p.stock.toFixed(4) }]);
  const next = await books(p.next, p.next);
  expect(next).toMatchObject({ total: 0, metrics: { profit: '0.0000', earnings: amount(p.earnings) } });
  checkCycleLedger(next, statement);
  return statement;
}

it('closes a profit, a loss from prior-month returns and a recovery after a tax change', async () => {
  await db.business.update({ where: { id: businessId }, data: { timezone: 'UTC', countryCode: 'US', salesTaxRate: '5' } });
  const { snapshot } = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot, confirmed: true, lines: [] });
  await ok('/books', {
    action: 'open', currency: 'USD', cash: '300', bank: '0', card: '0', inventory: '0',
    supplier: '0', tax: '0', refund: '0', confirm: true,
  });
  const productId = await product('4', '10');
  await advanceTo('2026-04-30T09:00:00Z');
  const receipt = await receive(productId, '10', '4');
  await ok('/workflows/payments', {
    kind: 'SUPPLIER_PAYMENT', sourceId: receipt.id, amount: '40', locationId: shop, method: 'CASH',
    clientKey: randomUUID(), reason: 'Settle entire delivery', confirm: true,
  });
  await advanceTo('2026-04-30T11:00:00Z');
  const sale = await sell(productId, '8', { lines: [{ productId, quantity: '8', discount: '8' }] });
  expect(sale).toMatchObject({ total: '75.6', tax: '3.6' });
  const [april, may, june] = periods;
  const first = await closePeriod(productId, april, 30000, 0);

  // Both credits use April's discounted price and 5% tax. Only the four
  // sellable units return to inventory and reverse their cost of sale.
  await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '10' } });
  await advanceTo('2026-05-31T09:00:00Z');
  const line = { productId, sourceLineId: sale.lines[0].id };
  const good = await adjust('CUSTOMER_RETURN', { ...line, condition: 'RESTOCK', quantity: '4' }, sale.id);
  const damaged = await adjust('CUSTOMER_RETURN', { ...line, condition: 'DAMAGED', quantity: '2' }, sale.id);
  expect(good).toMatchObject({ total: '37.8', lines: [{ tax: '1.8' }] });
  expect(damaged).toMatchObject({ total: '18.9', lines: [{ tax: '0.9' }] });
  await ok('/workflows/payments', {
    kind: 'EXPENSE', expenseCategory: 'transport', amount: '6', method: 'CASH', locationId: shop,
    clientKey: randomUUID(), reason: 'Return shipping', confirm: true,
  });
  const second = await closePeriod(productId, may, april.cash, april.stock, first);

  await advanceTo('2026-06-30T09:00:00Z');
  expect(await sell(productId, '6')).toMatchObject({ total: '66', tax: '6' });
  await closePeriod(productId, june, may.cash, may.stock, second);
  for (const [period, closed] of [[april, first], [may, second]] as const) {
    const { metrics, trial, entries } = closed;
    expect(await books(period.from, period.to)).toMatchObject({ metrics, trial, entries });
  }
  expect(await books(april.from, june.to)).toMatchObject({
    total: 10, metrics: {
      debit: '721.0000', credit: '721.0000', sales: '78.0000', cost: '40.0000',
      profit: '32.0000', assets: '338.9000', liabilities: '6.9000', equity: '332.0000',
    },
  });
}, 30000);
