import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  setupRetail, db, businessId, shop, product, receive, sell, adjust, api, ok, books, balance, reconcile,
} from './retail-fixture.js';

setupRetail({ unit: 'KG' });

const confirm = { action: 'confirm', revision: 0, confirm: true };
const status = (id: string) => '/workflows/adjustments/' + id + '/status';
const cancel = (sourceId: string, lines: object[]) => ok('/workflows/adjustments', {
  kind: 'CUSTOMER_RETURN', sourceId, locationId: shop, invoiceCancellation: true,
  lines, reason: 'Undo completed weighted invoice', clientKey: randomUUID(),
});

async function enableFifo() {
  const { snapshot } = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot, confirmed: true, lines: [] });
}

it.each([false, true])('preserves tax and historical costs on a mixed gram/kg cancellation, FIFO=%s', async fifo => {
  await db.business.update({ where: { id: businessId }, data: { countryCode: 'US', salesTaxRate: '7.5' } });
  if (fifo) await enableFifo();
  const productId = await product('8', '12.50');
  await receive(productId, '0.25', '8');
  await receive(productId, '0.75', fifo ? '10' : '8');
  const { id: packId } = await ok('/products/' + productId + '/packs', { name: 'Gram', baseQuantity: '0.001' });
  const card = () => ok('/products/' + productId + '/movements?locationId=' + shop);
  // 250 g at 12.50/kg rounds to 3.13. Less 12.5% (0.39) plus 0.21 tax gives 2.95.
  // 125 g at the negotiated 10/kg costs 1.25 (0.31 off list) plus 0.09 tax.
  const sale = await sell(productId, '0.125', {
    lines: [
      { productId, packId, quantity: '250', discountPercent: '12.5' },
      { productId, quantity: '0.125', unitPriceOverride: '10' },
    ],
  });
  expect(sale).toMatchObject({ subtotal: '4.69', discount: '0.7', tax: '0.3', total: '4.29' });
  const packed = sale.lines.find((line: { packId: string | null }) => line.packId === packId);
  const loose = sale.lines.find((line: { packId: string | null }) => line.packId === null);
  expect(packed).toMatchObject({ baseQuantity: '0.25', total: '2.95', tax: '0.21' });
  expect(loose).toMatchObject({ baseQuantity: '0.125', total: '1.34', tax: '0.09' });
  const statement = await books();
  expect(statement.metrics).toMatchObject({ sales: '3.9900', cost: fifo ? '3.2500' : '3.0000' });
  expect(balance(statement, 'inventory')).toBe(fifo ? '6.2500' : '5.0000');
  expect(await card()).toMatchObject({ sales: [{ documents: 1, quantity: '0.3750' }], onHand: '0.6250' });
  const packedLine = { productId, sourceLineId: packed.id };
  const looseLine = { productId, sourceLineId: loose.id, quantity: '0.125' };
  const stale = await cancel(sale.id, [{ ...packedLine, quantity: '0.25' }, looseLine]);
  const part = await adjust('CUSTOMER_RETURN', { ...packedLine, quantity: '0.1' }, sale.id);
  expect(part).toMatchObject({ total: '1.18', lines: [{ tax: '0.08' }] });
  expect((await api(status(stale.id), confirm)).body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
  expect(await card()).toMatchObject({ onHand: '0.7250', saleCancellations: [] });
  expect(balance(await books(), 'cash')).toBe('3.1100');
  // The new tax setting must not reprice the historical refund.
  await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '19' } });
  const draft = await cancel(sale.id, [looseLine, { ...packedLine, quantity: '0.15' }]);
  const posted = await ok(status(draft.id), confirm);
  expect(posted.total).toBe('3.11');
  expect(posted.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ sourceLineId: packed.id, amount: '1.77', tax: '0.13' }),
    expect.objectContaining({ sourceLineId: loose.id, amount: '1.34', tax: '0.09' }),
  ]));
  await ok(status(draft.id), confirm);
  expect(await card()).toMatchObject({
    onHand: '1.0000', total_in: '1.3750', total_out: '0.3750', reconciliation: { matches: true },
    customerReturns: [{ documents: 1, quantity: '0.1000' }],
    saleCancellations: [{ documents: 1, quantity: '0.2750' }],
  });
  const final = await books();
  expect(balance(final, 'inventory')).toBe(fifo ? '9.5000' : '8.0000');
  for (const account of ['tax', 'cash', 'cost', 'refund']) expect(balance(final, account)).toBe('0.0000');
  expect(final.metrics).toMatchObject({ sales: '0.0000', profit: '0.0000' });
  await reconcile();
});

it('restores the remaining whole currency unit after a fractional return rounds to zero', async () => {
  await db.business.update({ where: { id: businessId }, data: {
    baseCurrency: 'SYP', countryCode: 'US', salesTaxRate: '25',
  } });
  await enableFifo();
  const productId = await product('11', '32');
  await receive(productId, '1', '11');
  // Synthetic zero-decimal currency. Gross 4 less 2, tax 0.5 rounds up to 1.
  const sale = await sell(productId, '0.125', { lines: [{ productId, quantity: '0.125', discountPercent: '50' }] });
  expect(sale).toMatchObject({ currencyDigits: 0, subtotal: '4', discount: '2', tax: '1', total: '3' });
  const origin = { productId, sourceLineId: sale.lines[0].id };
  const part = await adjust('CUSTOMER_RETURN', { ...origin, quantity: '0.01' }, sale.id);
  expect(part).toMatchObject({ total: '0', lines: [{ tax: '0', costAmount: '0' }] });
  const refunds = () => db.moneyEntry.count({ where: { businessId, kind: 'CUSTOMER_REFUND' } });
  expect(await refunds()).toBe(0);
  const draft = await cancel(sale.id, [{ ...origin, quantity: '0.115' }]);
  expect(await ok(status(draft.id), confirm)).toMatchObject({ total: '3', lines: [{ tax: '1', costAmount: '1' }] });
  expect(await refunds()).toBe(1);
  const statement = await books();
  expect(balance(statement, 'inventory')).toBe('11.0000');
  for (const account of ['cash', 'tax', 'cost']) expect(balance(statement, account)).toBe('0.0000');
  await reconcile();
});
