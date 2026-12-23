import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  setupRetail,
  db,
  businessId,
  shop,
  day,
  staff,
  api,
  ok,
  receive,
  adjust,
  books,
  balance,
  report,
  reconcile,
} from './retail-fixture.js';

setupRetail();

async function stock(unit: string, quantity: string, purchasePrice: string, sellingPrice: string) {
  const { id } = await ok('/products', { name: 'Measured ' + unit, sku: unit, unit, purchasePrice, sellingPrice });
  await receive(id, quantity, purchasePrice);
  return id as string;
}

const draft = (lines: object[]) => ok('/sales', { clientKey: randomUUID(), locationId: shop, lines });
const tender = (total: string, received = total) => ({
  clientKey: randomUUID(),
  confirm: true,
  revision: 0,
  expectedTotal: total,
  payment: { method: 'CASH', received },
});
const checkout = (id: string) => '/sales/' + id + '/checkout';
async function onHand(productId: string) {
  const b = await db.stockBalance.findFirstOrThrow({ where: { businessId, locationId: shop, productId } });
  return b.onHand.toString();
}

it.each(['unit', 'pack'])('refuses a stale %s at payment and permits a reviewed replacement', async (change) => {
  const productId = await stock('GRAM', '2000', '0.008', '0.012');
  const url = '/products/' + productId;
  const pack = await ok(url + '/packs', { name: 'Kilogram', baseQuantity: '1000' });
  const line =
    change === 'unit' ? { productId, quantity: '250' } : { productId, quantity: '0.25', packId: pack.id };
  const doc = await draft([line]);
  expect(doc.total).toBe('3');
  if (change === 'unit') await ok(url, { revision: 0, unit: 'KG' }, 'patch');
  else await ok(url + '/packs/' + pack.id + '/retire', { confirm: true });

  const pay = tender('3');
  const rejected = await api(checkout(doc.id), pay);
  expect(rejected.status, rejected.text).toBe(409);
  expect(rejected.body.error.code).toBe(change === 'unit' ? 'SALE_UNIT_CHANGED' : 'PACK_NOT_FOUND');
  expect(await onHand(productId)).toBe('2000');
  expect(await db.stockMovement.count({ where: { businessId, type: 'SALE' } })).toBe(0);
  expect(await db.journalEntry.count({ where: { businessId, source: 'SALE' } })).toBe(0);
  expect(await db.salePayment.count({ where: { businessId } })).toBe(0);
  expect(await ok('/sales/' + doc.id)).toMatchObject({ status: 'DRAFT', revision: 0 });
  if (change === 'unit') {
    const stale = { ...line, unit: 'GRAM' };
    const create = await api('/sales', { clientKey: randomUUID(), locationId: shop, lines: [stale] });
    expect(create.body.error.code).toBe('SALE_UNIT_CHANGED');
    for (const item of [line, stale]) {
      const edited = await api('/sales/' + doc.id, { revision: 0, lines: [item] }, 'patch');
      expect(edited.body.error.code).toBe('SALE_UNIT_CHANGED');
    }
  }
  const unit = change === 'unit' ? 'KG' : 'GRAM';
  const reviewed = await ok(
    '/sales/' + doc.id,
    { revision: 0, lines: [{ productId, unit, quantity: '1' }] },
    'patch',
  );
  const payment = { ...tender('0.01'), revision: reviewed.revision };
  const paid = await ok(checkout(doc.id), payment);
  expect(paid.lines[0]).toMatchObject({ unit, quantity: '1' });
  const movement = await db.stockMovement.findFirstOrThrow({ where: { businessId, sourceId: doc.id } });
  expect(movement.recordedUnit).toBe(unit);
  await ok(url, { revision: change === 'unit' ? 1 : 0, unit: 'LITRE' }, 'patch');
  expect((await ok(checkout(doc.id), payment)).lines[0].unit).toBe(unit);
  expect(await onHand(productId)).toBe('1999');
  await reconcile();
});

it.each([
  ['GRAM', '2000', '0.008', '0.012', '250', '1750', '100', '150'],
  ['KG', '2', '8', '12', '0.25', '1.75', '0.1', '0.15'],
  ['LITRE', '2', '8', '12', '0.25', '1.75', '0.1', '0.15'],
  ['METRE', '2', '8', '12', '0.25', '1.75', '0.1', '0.15'],
])(
  'reconciles %s sales, tax, cash change, retries and split refunds',
  async (unit, initial, cost, price, qty, remaining, first, last) => {
    await db.business.update({ where: { id: businessId }, data: { countryCode: 'US', salesTaxRate: '5' } });
    const productId = await stock(unit, initial, cost, price);
    const doc = await draft([{ productId, quantity: qty, discountPercent: '10' }]);
    expect(doc).toMatchObject({ subtotal: '3', discount: '0.3', tax: '0.14', total: '2.84' });
    expect(await onHand(productId)).toBe(initial);
    const payment = tender('2.84', '5');
    const sale = await ok(checkout(doc.id), payment);
    expect((await ok(checkout(doc.id), payment)).id).toBe(sale.id);
    expect(sale.payment).toMatchObject({ received: '5', change: '2.16', amount: '2.84' });
    expect(sale.lines[0]).toMatchObject({ unit, quantity: qty, baseQuantity: qty, unitPrice: price });
    expect(await onHand(productId)).toBe(remaining);
    const entry = await db.journalEntry.findFirstOrThrow({
      where: { businessId, source: 'SALE', sourceId: sale.id },
      include: { lines: true },
    });
    expect(Object.fromEntries(entry.lines.map((l) => [l.purpose, l.amount.toString()]))).toEqual({
      cash: '2.84',
      sales: '-3',
      returns: '0.3',
      tax: '-0.14',
      cost: '2',
      inventory: '-2',
    });
    expect(await db.authAudit.count({ where: { businessId, action: 'sale.completed', targetId: sale.id } })).toBe(
      1,
    );
    const after = await books();
    expect(after.metrics).toMatchObject({ sales: '2.7000', cost: '2.0000', gross: '0.7000', profit: '0.7000' });
    expect(balance(after, 'inventory')).toBe('14.0000');
    await reconcile();

    const sourceLineId = sale.lines[0].id;
    const refund = (quantity: string) => adjust('CUSTOMER_RETURN', { productId, sourceLineId, quantity }, doc.id);
    const part = await refund(first);
    expect(part).toMatchObject({ total: '1.14', lines: [{ tax: '0.06', costAmount: '0.8' }] });
    const partial = await books();
    expect(partial.metrics).toMatchObject({ sales: '1.6200', cost: '1.2000', gross: '0.4200' });
    expect(balance(partial, 'inventory')).toBe('14.8000');
    await reconcile();
    const final = await refund(last);
    expect(final).toMatchObject({ total: '1.7', lines: [{ tax: '0.08', costAmount: '1.2' }] });
    await ok('/workflows/adjustments/' + final.id + '/status', { action: 'confirm', revision: 0, confirm: true });
    const excess = await api('/workflows/adjustments', {
      kind: 'CUSTOMER_RETURN',
      sourceId: doc.id,
      locationId: shop,
      lines: [{ productId, sourceLineId, quantity: '0.0001' }],
      reason: 'Excess return',
      clientKey: randomUUID(),
    });
    expect(excess.body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
    expect(await db.moneyEntry.count({ where: { businessId, kind: 'CUSTOMER_REFUND' } })).toBe(2);
    expect((await ok('/sales/' + sale.id)).invoiceStatus).toBe('FULLY_RETURNED');
    expect(await onHand(productId)).toBe(initial);
    const closed = await books();
    for (const account of ['cash', 'refund', 'cost', 'tax']) expect(balance(closed, account)).toBe('0.0000');
    expect(balance(closed, 'inventory')).toBe('16.0000');
    expect(closed.metrics).toMatchObject({ sales: '0.0000', gross: '0.0000', profit: '0.0000' });
    await reconcile();
  },
);

it.each([
  ['KG', '2', '8', '12', 'Gram', '0.001', '250', '0.25', '1.5', '1.75'],
  ['GRAM', '2000', '0.008', '0.012', 'Kilogram', '1000', '0.25', '250', '1500', '1750'],
])(
  'sells the same %s SKU by both weights and takes the pack back in base units',
  async (unit, initial, cost, price, name, baseQuantity, packed, loose, remaining, restored) => {
    const productId = await stock(unit, initial, cost, price);
    const pack = await ok('/products/' + productId + '/packs', { name, baseQuantity });
    const doc = await draft([
      { productId, packId: pack.id, quantity: packed },
      { productId, quantity: loose },
    ]);
    const sale = await ok(checkout(doc.id), tender('6'));
    const converted = sale.lines.find((l: { packId: string | null }) => l.packId === pack.id);
    expect(converted).toMatchObject({ quantity: packed, packName: name, baseQuantity: loose, unit, total: '3' });
    const moves = await db.stockMovement.findMany({ where: { businessId, sourceId: doc.id } });
    expect(moves).toHaveLength(2);
    for (const m of moves) {
      expect(m.recordedUnit).toBe(unit);
      expect(m.quantity.toString()).toBe('-' + loose);
      expect(m.costAmount?.toString()).toBe('2');
    }
    expect(await onHand(productId)).toBe(remaining);
    const source = await ok('/workflows/adjustments/source/' + sale.id + '?kind=CUSTOMER_RETURN');
    expect(source.lines).toContainEqual(
      expect.objectContaining({ id: converted.id, unit, remaining: Number(loose).toFixed(4) }),
    );
    const credit = await adjust(
      'CUSTOMER_RETURN',
      { productId, sourceLineId: converted.id, quantity: loose },
      sale.id,
    );
    expect(credit.total).toBe('3');
    expect(await onHand(productId)).toBe(restored);
    expect((await ok('/sales/' + doc.id)).invoiceStatus).toBe('PARTIALLY_RETURNED');
    expect((await books()).metrics).toMatchObject({ sales: '3.0000', cost: '2.0000', gross: '1.0000' });
    await reconcile();
    const base = sale.lines.find((l: { packId: string | null }) => l.packId === null);
    await adjust('CUSTOMER_RETURN', { productId, sourceLineId: base.id, quantity: loose }, sale.id);
    expect((await ok('/sales/' + doc.id)).invoiceStatus).toBe('FULLY_RETURNED');
    expect(await onHand(productId)).toBe(initial);
    const final = await books();
    expect(balance(final, 'inventory')).toBe('16.0000');
    expect(balance(final, 'cash')).toBe('0.0000');
    expect(final.metrics).toMatchObject({ sales: '0.0000', cost: '0.0000', gross: '0.0000' });
    await reconcile();
  },
);

it('protects reserved stock when two cashiers race for the last 250 g via different units', async () => {
  const productId = await stock('KG', '0.35', '8', '12');
  const where = { businessId, locationId: shop, productId };
  await db.stockBalance.updateMany({ where, data: { reserved: '0.1' } });
  const pack = await ok('/products/' + productId + '/packs', { name: 'Gram', baseQuantity: '0.001' });
  const sales = [];
  for (const line of [
    { productId, packId: pack.id, quantity: '250' },
    { productId, quantity: '0.25' },
  ]) {
    const { session } = await staff('CASHIER');
    const doc = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines: [line] }, 'post', session);
    expect(doc.total).toBe('3');
    sales.push({ id: doc.id, session });
  }
  const results = await Promise.all(
    sales.map(({ id, session }) => api(checkout(id), tender('3'), 'post', session)),
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(results.find((r) => r.status === 409)?.body.error.code).toBe('INSUFFICIENT_STOCK');
  expect(await db.salePayment.count({ where: { businessId } })).toBe(1);
  expect(await db.stockMovement.count({ where: { ...where, type: 'SALE' } })).toBe(1);
  const remaining = await db.stockBalance.findFirstOrThrow({ where });
  expect([remaining.onHand.toString(), remaining.reserved.toString()]).toEqual(['0.1', '0.1']);
  expect((await ok('/sales/products?locationId=' + shop)).items[0].available).toBe('0.0000');
  expect(await report('summary')).toMatchObject({ saleCount: 1, estimatedCost: '2.0000', grossProfit: '1.0000' });
  await reconcile();
});

it('rejects bad weight, unrepresentable conversions, underpayment, excess stock and unauthorized access without posting', async () => {
  const productId = await stock('KG', '1', '8', '12');
  const { id: packId } = await ok('/products/' + productId + '/packs', { name: 'Gram', baseQuantity: '0.001' });
  const basket = (lines: object[]) => ({ clientKey: randomUUID(), locationId: shop, lines });
  for (const quantity of ['0', '-1', '1e-3', '0.00001', '1,000', 'NaN']) {
    const bad = await api('/sales', basket([{ productId, quantity }]));
    expect(bad.status, quantity).toBe(422);
  }
  const tiny = await api('/sales', basket([{ productId, packId, quantity: '0.01' }]));
  expect(tiny.body.error.code).toBe('QUANTITY_PRECISION');
  const over = await api(
    '/sales',
    basket([
      { productId, packId, quantity: '750' },
      { productId, quantity: '0.2501' },
    ]),
  );
  expect(over.body.error.code).toBe('INSUFFICIENT_STOCK');
  expect(await db.sale.count({ where: { businessId } })).toBe(0);
  const doc = await draft([{ productId, packId, quantity: '1000' }]);
  expect((await api(checkout(doc.id), tender('12', '11.99'))).body.error.code).toBe('PAYMENT_INVALID');
  expect((await api(checkout(doc.id), tender('12'), 'post', undefined, randomUUID())).status).toBe(403);
  expect(await db.salePayment.count({ where: { businessId } })).toBe(0);
  expect(await onHand(productId)).toBe('1');
  await ok('/sales/' + doc.id + '/cancel', { revision: 0, confirm: true });
  expect((await api(checkout(doc.id), tender('12'))).body.error.code).toBe('SALE_STATE');
  expect(await db.stockMovement.count({ where: { businessId, type: 'SALE' } })).toBe(0);
  await reconcile();
});

it('uses both FIFO costs for 1.25 kg, settles a card once and sells the remaining 750 g by transfer', async () => {
  const review = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
  const productId = await stock('KG', '1', '8', '12');
  await receive(productId, '1', '10');
  const { id: packId } = await ok('/products/' + productId + '/packs', { name: 'Gram', baseQuantity: '0.001' });
  const sale = await draft([{ productId, quantity: '1.25' }]);
  const payment = {
    ...tender('15'),
    payment: { method: 'CARD', received: '15', reference: 'Synthetic terminal' },
  };
  await Promise.all([ok(checkout(sale.id), payment), ok(checkout(sale.id), payment)]);
  const entry = await db.journalEntry.findFirstOrThrow({ where: { businessId, sourceId: sale.id } });
  expect(await db.salePayment.count({ where: { businessId } })).toBe(1);
  const first = await books();
  expect(first.metrics).toMatchObject({ sales: '15.0000', cost: '10.5000', gross: '4.5000' });
  expect(balance(first, 'inventory')).toBe('7.5000');
  expect(balance(first, 'card')).toBe('15.0000');
  expect(await onHand(productId)).toBe('0.75');
  await reconcile();
  const match = {
    action: 'match',
    number: entry.number,
    amount: '14.75',
    fee: '0.25',
    reference: 'Terminal settlement',
    confirm: true,
  };
  await ok('/books', match);
  expect((await api('/books', match)).status).toBe(409);
  const rest = await draft([{ productId, quantity: '750', packId }]);
  await ok(checkout(rest.id), {
    ...tender('9'),
    payment: { method: 'TRANSFER', received: '9', reference: 'Wire' },
  });
  const final = await books();
  expect(await onHand(productId)).toBe('0');
  expect(balance(final, 'inventory')).toBe('0.0000');
  expect(balance(final, 'card')).toBe('0.0000');
  expect(balance(final, 'bank')).toBe('23.7500');
  expect(final.metrics).toMatchObject({ sales: '24.0000', cost: '18.0000', gross: '6.0000', profit: '5.7500' });
  await reconcile();
});

it('refunds damaged weight without restoring it to saleable inventory', async () => {
  const productId = await stock('KG', '1', '8', '12');
  const doc = await draft([{ productId, quantity: '0.25' }]);
  const sale = await ok(checkout(doc.id), tender('3'));
  const returned = await adjust(
    'CUSTOMER_RETURN',
    { productId, sourceLineId: sale.lines[0].id, quantity: '0.25', condition: 'DAMAGED' },
    sale.id,
  );
  expect(returned.total).toBe('3');
  expect(await onHand(productId)).toBe('0.75');
  const final = await books();
  expect(balance(final, 'cash')).toBe('0.0000');
  expect(balance(final, 'inventory')).toBe('6.0000');
  expect(final.metrics).toMatchObject({ sales: '0.0000', profit: '-2.0000' });
  await reconcile();
});

it('accounts for a 1 g line that rounds below one cent, including a zero-refund return', async () => {
  const productId = await stock('GRAM', '2', '0.003', '0.004');
  const doc = await draft([{ productId, quantity: '1' }]);
  expect(doc.total).toBe('0');
  const sale = await ok(checkout(doc.id), tender('0'));
  expect(await onHand(productId)).toBe('1');
  expect((await books()).metrics.sales).toBe('0.0000');
  await reconcile();
  await adjust('CUSTOMER_RETURN', { productId, sourceLineId: sale.lines[0].id, quantity: '1' }, sale.id);
  expect(await onHand(productId)).toBe('2');
  expect(await db.moneyEntry.count({ where: { businessId, kind: 'CUSTOMER_REFUND' } })).toBe(0);
  expect(balance(await books(), 'inventory')).toBe('0.0100');
  await reconcile();
});

it.each([
  ['USD', '0.0125', '250', '3.13', '2.0000'],
  ['KWD', '0.0125', '1', '0.013', '0.0080'],
  ['SYP', '0.5', '251', '126', '2.0000'],
])(
  'rounds %s at the extended gram line and closes the drawer at the net amount',
  async (currency, price, quantity, total, cost) => {
    await db.business.update({ where: { id: businessId }, data: { baseCurrency: currency } });
    const productId = await stock('GRAM', quantity, '0.008', price);
    const sale = await draft([{ productId, quantity }]);
    expect(sale.total).toBe(total);
    await ok(checkout(sale.id), tender(total));
    expect(await onHand(productId)).toBe('0');
    expect((await books()).metrics.cost).toBe(cost);
    await ok('/workflows/cash', {
      locationId: shop,
      day: day(),
      opening: '0',
      expected: total,
      counted: total,
      confirm: true,
    });
    await reconcile();
  },
);

it.each([false, true])(
  'fully allocates cost over four-decimal KG sales with a final fractional sellout (FIFO %s)',
  async (fifo) => {
    if (fifo) {
      const review = await ok('/operations/fifo-review');
      await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
    }
    const productId = await stock('KG', '1', '7.33', '100');
    for (const qty of ['0.0001', '0.3333', '0.3333', '0.3333']) {
      const doc = await draft([{ productId, quantity: qty }]);
      await ok(checkout(doc.id), tender(qty === '0.0001' ? '0.01' : '33.33'));
      await reconcile();
    }
    const final = await books();
    expect(await onHand(productId)).toBe('0');
    expect(balance(final, 'inventory')).toBe('0.0000');
    expect(final.metrics).toMatchObject({ sales: '100.0000', cost: '7.3300', gross: '92.6700' });
  },
);
