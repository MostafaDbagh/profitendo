import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import {
  adjust, api, balance, books, businessId, db, ok, product, receive, reconcile, sell, setupRetail, shop,
} from './retail-fixture.js';

setupRetail({ unit: 'LITRE' });
beforeEach(async () => {
  const review = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
});

const card = (id: string) => ok('/products/' + id + '/movements?locationId=' + shop);
const payable = (id: string) => ok('/workflows/balances/' + id + '?kind=SUPPLIER');
const status = (id: string) => '/workflows/adjustments/' + id + '/status';
const confirm = { action: 'confirm', revision: 0, confirm: true };

async function cancelReceipt(sourceId: string) {
  const kind = 'SUPPLIER_RETURN';
  const source = await ok('/workflows/adjustments/source/' + sourceId + '?kind=' + kind);
  return ok('/workflows/adjustments', {
    clientKey: randomUUID(), locationId: shop, kind, sourceId, invoiceCancellation: true,
    reason: 'Reverse the remaining receipt', remainingToken: source.remainingToken,
  });
}

// Check the specific receipt still held as well as the sum carried in the ledger.
async function liveLayers(productId: string) {
  const layers = await db.fifoLayer.findMany({
    where: { businessId, locationId: shop, productId, remaining: { gt: 0 } },
    orderBy: [{ acquiredAt: 'asc' }, { originOrder: 'asc' }, { id: 'asc' }],
  });
  return layers.map((l) => [l.originId, l.remaining.toFixed(4), l.remainingCost.toFixed(4)]);
}

async function movement(sourceId: string, type: string) {
  const rows = await db.stockMovement.findMany({ where: { businessId, locationId: shop, sourceId, type } });
  expect(rows).toHaveLength(1);
  const [row] = rows;
  return { delta: row!.quantity.toFixed(4), value: row!.costAmount?.toFixed(4), layers: row!.costLayers };
}

async function journal(sourceId: string) {
  const entries = await db.journalEntry.findMany({ where: { businessId, sourceId }, include: { lines: true } });
  expect(entries).toHaveLength(1);
  return Object.fromEntries(entries[0]!.lines.map((l) => [l.purpose, l.amount.toFixed(4)]));
}

it('reverses the actual higher-cost receipt and preserves the earlier FIFO cost for the next sale', async () => {
  const id = await product('5', '12');
  const first = await receive(id, '10', '5');
  const second = await receive(id, '3', '10');
  const draft = await cancelReceipt(second.id);
  await ok(status(draft.id), confirm);
  await ok(status(draft.id), confirm);
  expect(await movement(draft.id, 'PURCHASE_CANCEL')).toMatchObject({
    delta: '-3.0000', value: '30.0000',
    layers: [{ originId: second.lines[0].id, quantity: '3.0000', amount: '30.0000' }],
  });
  expect(await journal(second.id)).toEqual({ inventory: '30.0000', supplier: '-30.0000' });
  expect(await journal(draft.id)).toEqual({ inventory: '-30.0000', supplier: '30.0000' });
  expect(await payable(second.id)).toMatchObject({ outstanding: '0.0000', refundDue: '0.0000' });
  expect(await liveLayers(id)).toEqual([[first.lines[0].id, '10.0000', '50.0000']]);
  expect(balance(await books(shop), 'inventory')).toBe('50.0000');
  expect(await card(id)).toMatchObject({
    total: 3, total_in: '13.0000', total_out: '3.0000', closing_balance: '10.0000', onHand: '10.0000',
    reconciliation: { matches: true },
  });

  // Taking three from the oldest layer on cancellation would leave $65 of COGS.
  const sale = await sell(id, '10');
  expect(await movement(sale.id, 'SALE')).toMatchObject({
    delta: '-10.0000', value: '50.0000',
    layers: [{ originId: first.lines[0].id, quantity: '10.0000', amount: '50.0000' }],
  });
  expect(await journal(sale.id)).toMatchObject({ cost: '50.0000', inventory: '-50.0000' });
  expect(await liveLayers(id)).toEqual([]);
  expect(await card(id)).toMatchObject({ closing_balance: '0.0000', onHand: '0.0000' });
  await reconcile();
});

it('rejects a cancellation of consumed goods even when replacement inventory covers the quantity', async () => {
  const id = await product('5');
  const first = await receive(id, '2', '5');
  await sell(id, '1');
  const replacement = await receive(id, '5', '9');
  const draft = await cancelReceipt(first.id);
  const result = await api(status(draft.id), confirm);
  expect(result.status).toBe(409);
  expect(result.body.error.code).toBe('FIFO_REVIEW_REQUIRED');
  expect(await db.adjustment.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({
    status: 'DRAFT', revision: 0, completedAt: null,
  });
  const where = { businessId, sourceId: draft.id };
  expect(await db.stockMovement.count({ where })).toBe(0);
  expect(await db.journalEntry.count({ where })).toBe(0);
  expect(await payable(first.id)).toMatchObject({ outstanding: '10.0000' });
  expect(await liveLayers(id)).toEqual([
    [first.lines[0].id, '1.0000', '5.0000'],
    [replacement.lines[0].id, '5.0000', '45.0000'],
  ]);
  expect(balance(await books(shop), 'inventory')).toBe('50.0000');
  expect(await card(id)).toMatchObject({
    total: 3, total_in: '7.0000', total_out: '1.0000', closing_balance: '6.0000', onHand: '6.0000',
    reconciliation: { matches: true },
  });
  await reconcile();
});

it('credits the last cent exactly once when a fractional supplier return precedes cancellation', async () => {
  const id = await product('1');
  const receipt = await receive(id, '1.5', '0.6667');
  const later = await receive(id, '3', '2.22');
  const sourceLineId = receipt.lines[0].id;
  const part = await adjust('SUPPLIER_RETURN', { productId: id, sourceLineId, quantity: '0.5' }, receipt.id);
  expect(await journal(part.id)).toEqual({ inventory: '-0.3300', supplier: '0.3300' });
  expect(await payable(receipt.id)).toMatchObject({ gross: '1.0000', outstanding: '0.6700' });
  const draft = await cancelReceipt(receipt.id);
  await ok(status(draft.id), confirm);
  expect(await movement(draft.id, 'PURCHASE_CANCEL')).toMatchObject({
    delta: '-1.0000', value: '0.6700',
    layers: [{ originId: sourceLineId, quantity: '1.0000', amount: '0.6700' }],
  });
  expect(await journal(draft.id)).toEqual({ inventory: '-0.6700', supplier: '0.6700' });
  expect(await payable(receipt.id)).toMatchObject({ outstanding: '0.0000', refundDue: '0.0000' });
  expect(await liveLayers(id)).toEqual([[later.lines[0].id, '3.0000', '6.6600']]);
  expect(await card(id)).toMatchObject({
    total: 4, total_in: '4.5000', total_out: '1.5000', closing_balance: '3.0000',
    items: expect.arrayContaining([
      expect.objectContaining({ type: 'PURCHASE_RETURN', quantity_delta: '-0.5000' }),
      expect.objectContaining({ type: 'PURCHASE_CANCEL', quantity_delta: '-1.0000' }),
    ]),
  });
  await reconcile();
});

it('reverses the full stock value but only the net payable after a late invoice discount', async () => {
  const id = await product('5');
  const first = await receive(id, '2', '5');
  const receipt = await receive(id, '3', '10');
  await ok('/operations/purchases/' + receipt.id + '/discounts', {
    revision: receipt.revision, amount: '3', reason: 'Supplier credit after receipt', confirm: true,
  });
  expect(await payable(receipt.id)).toMatchObject({ gross: '27.0000', outstanding: '27.0000' });
  expect(await card(id)).toMatchObject({ total: 2, closing_balance: '5.0000' });
  expect(balance(await books(shop), 'inventory')).toBe('40.0000');
  const draft = await cancelReceipt(receipt.id);
  await ok(status(draft.id), confirm);
  expect(await journal(draft.id)).toEqual({
    supplier: '27.0000', inventory: '-30.0000', variance: '3.0000',
  });
  expect(await payable(receipt.id)).toMatchObject({ credit: '27.0000', outstanding: '0.0000', refundDue: '0.0000' });
  expect(await liveLayers(id)).toEqual([[first.lines[0].id, '2.0000', '10.0000']]);
  expect(await card(id)).toMatchObject({
    total: 3, total_in: '5.0000', total_out: '3.0000', closing_balance: '2.0000', onHand: '2.0000',
  });
  const statement = await books(shop);
  expect(balance(statement, 'inventory')).toBe('10.0000');
  expect(statement.metrics.profit).toBe('0.0000');
  await reconcile();
});

it('restores only the remaining FIFO slices, sales tax and cash after a partial customer refund', async () => {
  await db.business.update({ where: { id: businessId }, data: { countryCode: 'US', salesTaxRate: '5' } });
  const productId = await product('2', '10');
  const first = await receive(productId, '1', '2');
  const second = await receive(productId, '1', '4');
  const sale = await sell(productId, '1.5');
  const sourceLineId = sale.lines[0].id;
  expect(await journal(sale.id)).toMatchObject({ cash: '15.7500', tax: '-0.7500', cost: '4.0000' });
  const part = await adjust('CUSTOMER_RETURN', { productId, sourceLineId, quantity: '0.5' }, sale.id);
  expect(await journal(part.id)).toMatchObject({ refund: '-5.2500', cost: '-1.0000', tax: '0.2500' });
  const draft = await ok('/workflows/adjustments', {
    kind: 'CUSTOMER_RETURN', clientKey: randomUUID(), locationId: shop, sourceId: sale.id,
    invoiceCancellation: true, reason: 'Reverse the remainder of the sale',
    lines: [{ productId, sourceLineId, quantity: '1' }],
  });
  await ok(status(draft.id), confirm);
  await ok(status(draft.id), confirm);
  expect(await movement(draft.id, 'SALE_CANCEL')).toMatchObject({
    delta: '1.0000', value: '3.0000',
    layers: [
      { originId: first.lines[0].id, quantity: '0.5000', amount: '1.0000' },
      { originId: second.lines[0].id, quantity: '0.5000', amount: '2.0000' },
    ],
  });
  expect(await journal(draft.id)).toEqual({
    inventory: '3.0000', returns: '10.0000', tax: '0.5000', refund: '-10.5000', cost: '-3.0000',
  });
  const refunds = await db.moneyEntry.findMany({ where: { businessId, sourceId: draft.id, kind: 'CUSTOMER_REFUND' } });
  expect(refunds.map((f) => f.amount.toFixed(4))).toEqual(['10.5000']);
  const statement = await books(shop);
  expect(balance(statement, 'inventory')).toBe('6.0000');
  for (const account of ['cash', 'refund', 'cost', 'tax']) expect(balance(statement, account)).toBe('0.0000');
  expect(statement.metrics).toMatchObject({ sales: '0.0000', gross: '0.0000', profit: '0.0000' });
  expect(await card(productId)).toMatchObject({
    total: 5, total_in: '3.5000', total_out: '1.5000', closing_balance: '2.0000', onHand: '2.0000',
    reconciliation: { matches: true },
  });
  await reconcile();
});
