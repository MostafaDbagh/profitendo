import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  adjust, api, balance, books, businessId, day, db, ok, product, receive, reconcile,
  setupRetail, shop, supplierId, warehouse,
} from './retail-fixture.js';

setupRetail();
const confirm = { revision: 0, confirm: true, action: 'confirm' };
const payments = '/workflows/payments';
const adjustments = '/workflows/adjustments';

async function dispatch(productId: string, sourceId: string, destinationId: string) {
  const transfer = await ok('/transfers', {
    sourceId, destinationId, clientKey: randomUUID(), lines: [{ productId, quantity: '1' }],
  });
  const path = '/transfers/' + transfer.id;
  const sent = await ok(path + '/status', { ...confirm, action: 'dispatch' });
  return (kind: 'RETURN' | 'RECEIVE' | 'LOSS') => ok(path + '/events', {
    kind, revision: sent.revision, clientKey: randomUUID(), confirm: true,
    reason: 'Check receipt origin', lines: [{ lineId: sent.lines[0].id, quantity: '1' }],
  });
}

async function discountedReceipt() {
  const review = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
  const productId = await product('4');
  const path = '/operations/purchases';
  const draft = await ok(path, {
    kind: 'RECEIPT', clientKey: randomUUID(), locationId: shop, supplierId, paymentTerms: 'CREDIT',
    documentDate: day(), discount: '2', lines: [{ productId, quantity: '3', unitCost: '4' }],
  });
  const receipt = await ok(path + '/' + draft.id + '/status', { ...confirm, action: 'receive' });
  const discount = (amount: string) => ok(path + '/' + draft.id + '/discounts', {
    revision: receipt.revision, amount, confirm: true, reason: 'Final supplier settlement',
  });
  const payable = () => ok('/workflows/balances/' + draft.id + '?kind=SUPPLIER');
  const source = () => ok(adjustments + '/source/' + draft.id + '?kind=SUPPLIER_RETURN');
  const reversal = (remainingToken: string) => ({
    locationId: shop, kind: 'SUPPLIER_RETURN', clientKey: randomUUID(), sourceId: draft.id,
    invoiceCancellation: true, remainingToken, reason: 'Void receipt after stock check',
  });
  return { productId, receipt, discount, payable, source, reversal };
}

it.each(['RETURN', 'RECEIVE'] as const)(
  'preserves the last cent of the receipt through %s, a late credit and cancellation after a partial payment',
  async (route) => {
    await ok('/books', { action: 'open', currency: 'USD', cash: '20', bank: '0', card: '0',
      supplier: '0', refund: '0', tax: '0', inventory: '0', confirm: true });
    const { productId, receipt, discount, payable, source, reversal } = await discountedReceipt();
    const payment = (kind: string) => ok(payments, {
      sourceId: receipt.id, locationId: shop, kind, amount: '7.25', method: 'CASH',
      clientKey: randomUUID(), reason: 'Supplier settlement', confirm: true,
    });
    await payment('SUPPLIER_PAYMENT');
    const stale = await source();
    // 3 * 4 - 2 = 10.00. One unit leaves for 3.33, the other two hold 6.67.
    const arrive = await dispatch(productId, shop, warehouse);
    const replacement = await receive(productId, '1', '20');
    if (route === 'RECEIVE') await arrive(route);
    expect(await discount('0.67')).toMatchObject({ invoiceTotal: '9.3300', outstanding: '2.0800' });
    expect((await api(adjustments, reversal(stale.remainingToken))).body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
    const cancel = await ok(adjustments, reversal((await source()).remainingToken));
    const status = adjustments + '/' + cancel.id + '/status';
    expect((await api(status, confirm)).body.error.code).toBe('FIFO_REVIEW_REQUIRED');
    expect(await db.journalEntry.count({ where: { businessId, sourceId: cancel.id } })).toBe(0);
    expect(await payable()).toMatchObject({ paid: '7.2500', credit: '0.0000', outstanding: '2.0800' });
    if (route === 'RETURN') await arrive(route);
    else await (await dispatch(productId, warehouse, shop))('RECEIVE');
    expect(balance(await books(shop), 'inventory')).toBe('30.0000');
    await ok(status, confirm);
    await ok(status, confirm);
    const row = await db.stockMovement.findFirstOrThrow({ where: { businessId, sourceId: cancel.id } });
    expect(row.costAmount?.toFixed(4)).toBe('10.0000');
    expect(row.quantity.toFixed(4)).toBe('-3.0000');
    const layers = await db.fifoLayer.findMany({ where: { businessId, productId, remaining: { gt: 0 } } });
    expect(layers.map(l => [l.originId, l.remainingCost.toFixed(4)])).toEqual([[replacement.lines[0].id, '20.0000']]);
    expect(await payable()).toMatchObject({ credit: '9.3300', refundDue: '7.2500', outstanding: '0.0000' });
    await payment('SUPPLIER_REFUND');
    expect((await payable()).refundDue).toBe('0.0000');
    const final = await books();
    expect(balance(final, 'cash')).toBe('20.0000');
    expect(balance(final, 'supplier')).toBe('-20.0000');
    expect(balance(final, 'inventory')).toBe('20.0000');
    expect(balance(final, 'variance')).toBe('0.6700');
    expect(final.metrics.profit).toBe('0.0000');
    await reconcile();
  },
);

it('balances a fully rebated receipt after losing one unit in transit and returning two with zero credit', async () => {
  const { productId, receipt, discount, payable } = await discountedReceipt();
  await (await dispatch(productId, shop, warehouse))('LOSS');
  await discount('10');
  const returned = await adjust('SUPPLIER_RETURN', {
    productId, sourceLineId: receipt.lines[0].id, quantity: '2',
  }, receipt.id);
  expect(returned.total).toBe('0');
  expect(await payable()).toMatchObject({ gross: '0.0000', credit: '0.0000', refundDue: '0.0000' });
  const final = await books();
  expect(balance(final, 'loss')).toBe('3.3300');
  expect(balance(final, 'variance')).toBe('6.6700');
  expect(balance(final, 'purchasediscount')).toBe('-10.0000');
  expect(final.metrics.profit).toBe('0.0000');
  expect(await ok('/products/' + productId + '/movements')).toMatchObject({
    total_in: '3.0000', total_out: '3.0000', closing_balance: '0.0000',
    reconciliation: { matches: true }, supplierReturns: [{ documents: 1, quantity: '2.0000' }],
  });
  await reconcile();
});
