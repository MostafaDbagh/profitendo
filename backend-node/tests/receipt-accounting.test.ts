import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import {
  setupRetail,
  product,
  day,
  shop,
  supplierId,
  ok,
  api,
  sell,
  staff,
  db,
  businessId,
  warehouse,
  receive,
  reconcile,
  adjust,
} from './retail-fixture.js';
setupRetail();
const path = '/operations/purchases';
const body = (lines: object[], discount: string) => ({
  lines,
  discount,
  kind: 'RECEIPT',
  locationId: shop,
  supplierId,
  documentDate: day(),
  clientKey: randomUUID(),
  paymentTerms: 'CREDIT',
});
const post = { action: 'receive', revision: 0, confirm: true };
for (const [quantity, unitCost, discount] of [
  ['250', '0.06', '3'],
  ['10000', '0.0001', '0.60'],
  ['1000', '0.05', '0.01'],
] as const) {
  it('sellout ' + quantity, async () => {
    const productId = await product(unitCost);
    const d = await ok(path, body([{ quantity, unitCost, productId }], discount));
    await ok(path + '/' + d.id + '/status', post);
    await sell(productId, quantity);
    const sale = await db.saleLine.findFirstOrThrow({ where: { businessId, productId } });

    await reconcile();
    expect(sale.costAmount?.toFixed(4)).toBe(d.invoiceTotal);
  });
}
it('discount only update retains unit', async () => {
  const productId = await product('1');
  const lines = [{ productId, quantity: '250', unitCost: '1' }];
  const d = await ok(path, body(lines, '0'));
  await ok('/products/' + productId, { revision: 0, unit: 'KG' }, 'patch');
  const changed = await ok(path + '/' + d.id, { revision: 0, documentDate: day(), discount: '1', lines }, 'patch');
  expect(changed.lines[0].unit).toBe(d.lines[0].unit);
});
it('restricted receiver cannot reprice another location', async () => {
  const productId = await product('10');
  await receive(productId, '10', '10', warehouse);
  const { session } = await staff('OPERATIONS_MANAGER', {
    'locations.all': false,
    'catalogue.edit': false,
    'catalogue.manage': false,
    'catalogue.cost': true,
  });
  expect(
    (await api('/products/' + productId, { revision: 0, purchasePrice: '15' }, 'patch', session)).status,
  ).toBe(403);
  const d = await ok(path, body([{ productId, quantity: '10', unitCost: '20' }], '1'), 'post', session);
  const r = await api(path + '/' + d.id + '/status', post, 'post', session);
  const item = await db.product.findUniqueOrThrow({ where: { id: productId } });
  expect(r.status).toBe(200);
  const other = await ok('/operations/inventory?view=balances&locationId=' + warehouse);
  expect(Number(other.stockValuation.total)).toBe(100);
  const here = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(here.stockValuation.total)).toBe(199);
  await reconcile();
  expect(item.purchasePrice.toFixed(4)).toBe('10.0000');
});
it('discounted export total agrees with amount payable', async () => {
  const lines = [];
  for (let i = 0; i < 3; i++) lines.push({ productId: await product('0.005'), unitCost: '0.005', quantity: '1' });
  const d = await ok(path, body(lines, '0.01'));
  expect(Number(d.totalValue)).toBe(Number(d.invoiceTotal));
});
it('matching products receive matching valuation except allocated cent', async () => {
  const lines = [];
  for (let i = 0; i < 2; i++) {
    const productId = await product('10');
    await receive(productId, '10', '10');
    lines.push({ productId, quantity: '10', unitCost: '20' });
  }
  const d = await ok(path, body(lines, '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const inventory = await ok('/operations/inventory?view=balances&locationId=' + shop);
  const costs = inventory.items.map((row: { unitCost: string }) => Number(row.unitCost));
  expect(costs.sort()).toEqual([14.9995, 15]);
  expect(Number(inventory.stockValuation.total)).toBe(599.99);
  await reconcile();
  expect(Math.max(...costs) - Math.min(...costs)).toBeLessThan(0.001);
});
it('posted movement retains recorded unit', async () => {
  const id = await product('1');
  const d = await receive(id, '250', '1');
  await ok('/products/' + id, { revision: 0, unit: 'KG' }, 'patch');
  const movement = (await ok('/operations/inventory?view=movements&locationId=' + shop)).items[0];
  const invoice = await ok(path + '/' + d.id);
  expect(invoice.lines[0].unit).toBe('PIECE');
  expect(movement.product.unit).toBe(invoice.lines[0].unit);
});
it('full discounted supplier return credits exact amount', async () => {
  const productId = await product('0.05');
  const d = await ok(path, body([{ quantity: '1000', unitCost: '0.05', productId }], '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const result = await adjust(
    'SUPPLIER_RETURN',
    { productId, sourceLineId: d.lines[0].id, quantity: '1000' },
    d.id,
  );
  expect(Number(result.total)).toBe(49.99);
  await reconcile();
});
it('cash retry posts once at net amount', async () => {
  const productId = await product('0.06');
  const request = { ...body([{ productId, quantity: '250', unitCost: '0.06' }], '3'), paymentTerms: 'CASH' };
  const d = await ok(path, request);
  await ok(path + '/' + d.id + '/status', post);
  await ok(path + '/' + d.id + '/status', post);
  const payments = await db.moneyEntry.findMany({ where: { businessId, sourceId: d.id } });
  expect(payments.map((p) => p.amount.toFixed(2))).toEqual(['12.00']);
  await reconcile();
});

it('split sales, a partial return and resale preserve exact location cost', async () => {
  const productId = await product('0.05');
  const d = await ok(path, body([{ productId, quantity: '1000', unitCost: '0.05' }], '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const sale = await sell(productId, '700');
  await adjust('CUSTOMER_RETURN', { productId, sourceLineId: sale.lines[0].id, quantity: '200' }, sale.id);
  await reconcile();
  await sell(productId, '500');
  const inventory = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(inventory.stockValuation.total)).toBe(0);
  await reconcile();
});

it('retains the residual cent on activating FIFO', async () => {
  const productId = await product('0.05');
  const d = await ok(path, body([{ productId, quantity: '1000', unitCost: '0.05' }], '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const review = await ok('/operations/fifo-review');
  const line = review.lines[0];
  expect(line.carryingValue).toBe('49.9900');
  await ok('/operations/fifo-activate', {
    snapshot: review.snapshot,
    confirmed: true,
    lines: [{ balanceId: line.balanceId, unitCost: line.suggestedCost }],
  });
  await reconcile();
  await sell(productId, '1000');
  const sale = await db.saleLine.findFirstOrThrow({ where: { businessId, productId } });
  expect(sale.costAmount?.toFixed(4)).toBe('49.9900');
  await reconcile();
});

it('preserves net cost through a partial transfer, loss and return', async () => {
  const productId = await product('2');
  const d = await ok(path, { ...body([{ productId, quantity: '6', unitCost: '2' }], '3'), locationId: warehouse });
  await ok(path + '/' + d.id + '/status', post);
  const draft = await ok('/transfers', {
    sourceId: warehouse,
    destinationId: shop,
    clientKey: randomUUID(),
    lines: [{ productId, quantity: '6' }],
  });
  const target = '/transfers/' + draft.id;
  let transfer = await ok(target + '/status', { revision: 0, action: 'dispatch', confirm: true });
  for (const [kind, quantity] of [
    ['RECEIVE', '3'],
    ['LOSS', '1'],
    ['RETURN', '2'],
  ]) {
    const result = await ok(target + '/events', {
      revision: transfer.revision,
      kind,
      confirm: true,
      clientKey: randomUUID(),
      reason: 'Split delivery',
      lines: [{ lineId: transfer.lines[0].id, quantity }],
    });
    transfer = result.transfer;
  }
  await reconcile();
  await sell(productId, '3');
  expect((await db.saleLine.findFirstOrThrow({ where: { businessId, productId } })).costAmount?.toFixed(4)).toBe(
    '4.5000',
  );
  await reconcile();
});

it('accepts a discounted invoice once and rejects reuse of the same key without the discount', async () => {
  const productId = await product('2');
  const request = body([{ productId, quantity: '3', unitCost: '2' }], '1');
  const receipt = await ok(path, request);
  expect(receipt.invoiceTotal).toBe('5.0000');
  expect((await ok(path, request)).id).toBe(receipt.id);
  const { discount, ...different } = request;
  expect((await api(path, different)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
});

it('blends later purchases at the same location without discounting the next quote again', async () => {
  const productId = await product('100');
  const request = () => body([{ productId, quantity: '1' }], '10');
  for (let i = 0; i < 2; i++) {
    const receipt = await ok(path, request());
    expect(receipt.invoiceTotal).toBe('90.0000');
    await ok(path + '/' + receipt.id + '/status', post);
  }
  await receive(productId, '1', '120');
  const stock = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(stock.stockValuation.total)).toBe(300);
  const { session } = await staff('CASHIER', { 'inventory.view': true, 'catalogue.cost': false });
  const hidden = await ok('/operations/inventory?view=balances&locationId=' + shop, undefined, 'get', session);
  expect(hidden.items[0]).not.toHaveProperty('carryingValue');
  expect(hidden.items[0]).not.toHaveProperty('unitCost');
  expect(hidden.items[0]).not.toHaveProperty('stockValue');
  await ok('/products/' + productId, { revision: 0, purchasePrice: '110' }, 'patch');
  expect(Number((await ok('/operations/inventory?view=balances&locationId=' + shop)).stockValuation.total)).toBe(
    330,
  );
  await reconcile();
});

it('a location-limited editor cannot change shared purchase costs, but can correct a name', async () => {
  const productId = await product('10');
  await receive(productId, '10', '10', warehouse);
  const { session } = await staff('OPERATIONS_MANAGER', {
    'locations.all': false,
    'catalogue.edit': true,
    'catalogue.cost': true,
  });
  const url = '/products/' + productId;
  expect((await api(url, { revision: 0, purchasePrice: '20' }, 'patch', session)).status).toBe(403);
  await ok(url, { revision: 0, name: 'Coffee', purchasePrice: '10.0000' }, 'patch', session);
  const other = await ok('/operations/inventory?view=balances&locationId=' + warehouse);
  expect(Number(other.stockValuation.total)).toBe(100);
  await reconcile();
});

it('tiny sales accumulate fractional cost before sellout and agree with one combined sale', async () => {
  const productId = await product('0.01');
  const receipt = await ok(path, body([{ productId, quantity: '100', unitCost: '0.01' }], '0.60'));
  await ok(path + '/' + receipt.id + '/status', post);
  for (let i = 0; i < 10; i++) await sell(productId, '1');
  const sales = await db.saleLine.aggregate({ where: { businessId, productId }, _sum: { costAmount: true } });
  expect(sales._sum.costAmount?.toFixed(4)).toBe('0.0400');
  const inventory = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(inventory.stockValuation.total)).toBe(0.36);
  await sell(productId, '90');
  await reconcile();
});
