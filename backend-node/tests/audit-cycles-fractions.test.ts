import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { checkCycleLedger } from './cycle-ledger.js';
import {
  adjust, advanceTo, balance, businessId, db, ok, product, receive, sell, setupRetail, shop,
} from './retail-fixture.js';

setupRetail({ start: '2026-03-01T09:00:00Z', booksOffset: 0, unit: 'KG', trialDays: 120 });

const statement = (from: string, to: string) => ok('/books?from=' + from + '&to=' + to);
const moveTo = (date: string, hour = '09') => advanceTo(date + 'T' + hour + ':00:00Z');

async function settle(sourceId: string, amount: string) {
  await ok('/workflows/payments', {
    kind: 'SUPPLIER_PAYMENT', sourceId, amount, method: 'CASH', locationId: shop,
    clientKey: randomUUID(), reason: 'Pay for weighed goods', confirm: true,
  });
  expect((await ok('/workflows/balances/' + sourceId + '?kind=SUPPLIER')).outstanding).toBe('0.0000');
}

async function closeMonth(day: string, next: string, opening: string, cash: string, netTax: string) {
  await ok('/workflows/cash', { locationId: shop, day, opening, expected: cash, counted: cash, confirm: true });
  await moveTo(next);
  await ok('/books', { action: 'close', day, confirm: true });
  const from = day.slice(0, 8) + '01';
  const books = await statement(from, day);
  // Each month posts four entries. March has the opening, two receipts and a sale.
  // Later months have a credit, the refund, a supplier settlement and a new sale.
  expect(books).toMatchObject({ closedThrough: day, total: 4 });
  expect(balance(books, 'cash')).toBe(cash);
  expect(balance(books, 'refund')).toBe('0.0000');
  const summary = await ok('/workflows/reports?view=summary&from=' + from + '&to=' + day);
  expect(summary).toMatchObject({
    netTax, netSalesExTax: books.metrics.sales, estimatedCost: books.metrics.cost, estimatedProfit: books.metrics.profit,
  });
  return books;
}

it('closes three months of weighed FIFO sales and split refunds of a prior 625 g sale', async () => {
  await db.business.update({ where: { id: businessId }, data: { timezone: 'UTC', countryCode: 'US', salesTaxRate: '7.5' } });
  const { snapshot } = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot, confirmed: true, lines: [] });
  await ok('/books', {
    action: 'open', currency: 'USD', cash: '100', bank: '0', card: '0', inventory: '0',
    supplier: '0', tax: '0', refund: '0', confirm: true,
  });
  const productId = await product('8', '12.50');
  const { id: packId } = await ok('/products/' + productId + '/packs', { name: 'Gram', baseQuantity: '0.001' });
  const card = (from: string, to: string) =>
    ok('/products/' + productId + '/movements?locationId=' + shop + '&date_from=' + from + '&date_to=' + to);
  async function checkInventory(quantity: string, value: string) {
    const layers = await db.fifoLayer.aggregate({
      where: { businessId, productId, locationId: shop }, _sum: { remaining: true, remainingCost: true },
    });
    expect(layers._sum.remaining?.toFixed(4)).toBe(quantity);
    expect(layers._sum.remainingCost?.toFixed(4)).toBe(value);
    const stock = await ok('/operations/inventory?locationId=' + shop);
    expect(stock.items).toMatchObject([{ productId, onHand: quantity }]);
  }

  // First sale uses the entire $3 lot and $2.50 from the $8.75 lot.
  const first = await receive(productId, '0.375', '8');
  await moveTo('2026-03-02');
  const second = await receive(productId, '0.875', '10');
  await moveTo('2026-03-31');
  const sale = await sell(productId, '0.625', { lines: [{ productId, packId, quantity: '625' }] });
  expect(sale).toMatchObject({ subtotal: '7.81', tax: '0.59', total: '8.4', lines: [{ baseQuantity: '0.625' }] });
  const refund = (quantity: string) =>
    adjust('CUSTOMER_RETURN', { productId, quantity, sourceLineId: sale.lines[0].id }, sale.id);
  const march = await closeMonth('2026-03-31', '2026-04-01', '100', '108.4000', '0.5900');
  checkCycleLedger(march);
  expect(march.metrics).toMatchObject({
    debit: '125.6500', sales: '7.8100', cost: '5.5000', profit: '2.3100', earnings: '2.3100',
    assets: '114.6500', liabilities: '12.3400', equity: '102.3100',
  });
  expect(balance(march, 'inventory')).toBe('6.2500');
  expect(balance(march, 'tax')).toBe('-0.5900');
  await checkInventory('0.6250', '6.2500');

  // Restock 125 g at the original $8/kg before selling that lot and 375 g at $10/kg.
  await moveTo('2026-04-30');
  expect(await refund('0.125')).toMatchObject({ total: '1.68', lines: [{ tax: '0.12', costAmount: '1' }] });
  await settle(first.id, '3');
  await moveTo('2026-04-30', '12');
  expect(await sell(productId, '0.5')).toMatchObject({ subtotal: '6.25', tax: '0.47', total: '6.72' });
  const april = await closeMonth('2026-04-30', '2026-05-01', '108.40', '110.4400', '0.3500');
  checkCycleLedger(april, march);
  expect(april.metrics).toMatchObject({
    debit: '18.8300', sales: '4.6900', cost: '3.7500', profit: '0.9400', earnings: '3.2500',
    assets: '112.9400', liabilities: '9.6900', equity: '103.2500',
  });
  expect(balance(april, 'inventory')).toBe('2.5000');
  expect(balance(april, 'tax')).toBe('-0.9400');
  await checkInventory('0.2500', '2.5000');

  // The remaining refund spans both original lots and exhausts the original 59 cents of tax.
  await moveTo('2026-05-31');
  expect(await refund('0.5')).toMatchObject({ total: '6.72', lines: [{ tax: '0.47', costAmount: '4.5' }] });
  expect((await ok('/sales/' + sale.id)).invoiceStatus).toBe('FULLY_RETURNED');
  await settle(second.id, '8.75');
  await moveTo('2026-05-31', '12');
  expect(await sell(productId, '0.75')).toMatchObject({ subtotal: '9.38', tax: '0.7', total: '10.08' });
  const may = await closeMonth('2026-05-31', '2026-06-01', '110.44', '105.0500', '0.2300');
  checkCycleLedger(may, april);
  expect(may.metrics).toMatchObject({
    debit: '43.7700', sales: '3.1300', cost: '2.5000', profit: '0.6300', earnings: '3.8800',
    assets: '105.0500', liabilities: '1.1700', equity: '103.8800',
  });
  for (const account of ['inventory', 'supplier']) expect(balance(may, account)).toBe('0.0000');
  expect(balance(may, 'tax')).toBe('-1.1700');
  await checkInventory('0.0000', '0.0000');

  // Read historical cards after stock has reached zero. Each month must keep its own ending balance.
  expect(await card('2026-03-01', '2026-03-31')).toMatchObject({
    opening_balance: '0.0000', total_in: '1.2500', total_out: '0.6250', closing_balance: '0.6250',
    reconciliation: { matches: true, inventory_at_end: '0.6250' },
    items: [{ running_balance: '0.3750' }, { running_balance: '1.2500' }, { running_balance: '0.6250' }],
  });
  expect(await card('2026-04-01', '2026-04-30')).toMatchObject({
    opening_balance: '0.6250', total_in: '0.1250', total_out: '0.5000', closing_balance: '0.2500',
    reconciliation: { matches: true, inventory_at_end: '0.2500' },
    items: [{ type: 'SALE_RETURN', running_balance: '0.7500' }, { type: 'SALE', running_balance: '0.2500' }],
  });
  expect(await card('2026-05-01', '2026-05-31')).toMatchObject({
    opening_balance: '0.2500', total_in: '0.5000', total_out: '0.7500', closing_balance: '0.0000',
    reconciliation: { matches: true, inventory_at_end: '0.0000' },
    items: [{ type: 'SALE_RETURN', running_balance: '0.7500' }, { type: 'SALE', running_balance: '0.0000' }],
  });
  expect((await statement('2026-03-01', '2026-03-31')).trial).toEqual(march.trial);
  const june = await statement('2026-06-01', '2026-06-01');
  checkCycleLedger(june, may);
  expect(june).toMatchObject({ total: 0, metrics: { profit: '0.0000', earnings: '3.8800', assets: '105.0500' } });
}, 30000);
