import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {saleTotals} from '../src/reports/aggregates.js';
import { passwordHash } from '../src/auth/crypto.js';
import { catalogueValue, catalogueChange } from '../src/operations/valuation.js';
import {
  setupRetail, db, day, userId, businessId, shop, warehouse, supplierId, staff,
  api, ok, product, receive, sell, adjust, report, books, balance, reconcile,
} from './retail-fixture.js';

setupRetail();

it('returns only the four owner setup flags and stays scoped to the current business', async () => {
  const path = '/setup-status';
  const empty = { shop: true, products: false, stock: false, sale: false };
  expect(await ok(path)).toEqual(empty);
  const manager = await staff('OPERATIONS_MANAGER');
  expect((await api(path, undefined, 'get', manager.session)).status).toBe(403);
  expect((await api(path, undefined, 'get', undefined, randomUUID())).status).toBe(403);
  await db.location.update({ where: { id: shop }, data: { archivedAt: new Date() } });
  expect(await ok(path)).toEqual({ ...empty, shop: false });
  await db.location.update({ where: { id: shop }, data: { archivedAt: null } });
  const id = await product('2');
  await ok('/operations/purchases', {
    kind: 'RECEIPT', clientKey: randomUUID(), supplierId, locationId: shop,
    documentDate: day(), lines: [{ productId: id, quantity: '1' }],
  });
  expect(await ok(path)).toEqual({ ...empty, products: true });
  await receive(id, '1', '2');
  expect(await ok(path)).toEqual({ ...empty, products: true, stock: true });
  await sell(id, '1');
  expect(await ok(path)).toEqual({ shop: true, products: true, stock: true, sale: true });
});

it('filters low stock before paging, including reservations and assigned locations', async () => {
  const manager = await staff('OPERATIONS_MANAGER', { 'locations.all': false });
  const products = Array.from({ length: 30 }, (_, n) => ({
    id: randomUUID(), businessId, sku: 'LOW-' + n, name: 'Test item ' + n,
    minimumStock: '3', purchasePrice: '2', sellingPrice: '5', unit: 'PIECE',
  }));
  await db.product.createMany({ data: products });
  await db.stockBalance.createMany({ data: [
    ...products.map(({ id }, n) => ({
      businessId, productId: id, locationId: shop, onHand: '4', reserved: n < 27 ? '1' : '0',
    })),
    { businessId, productId: products[0]!.id, locationId: warehouse, onHand: '1', reserved: '0' },
  ] });
  const base = '/workflows/reports?view=stock&lowStock=true&from=' + day() + '&to=' + day();
  const read = (suffix: string) => ok(base + suffix, undefined, 'get', manager.session);
  expect((await ok(base)).total).toBe(28);
  const first = await read('&page=1');
  const second = await read('&page=2');
  expect(first.total).toBe(27);
  expect(first.items).toHaveLength(25);
  expect(second.items).toHaveLength(2);
  expect(await read('&page=3')).toMatchObject({ total: 27, items: [] });
  const rows = await read('&export=true&format=rows');
  expect(rows.items).toEqual([...first.items, ...second.items]);
  expect(rows.items.every((r: { available: string }) => r.available === '3.0000')).toBe(true);
  expect((await api(base + '&locationId=' + warehouse, undefined, 'get', manager.session)).status).toBe(404);
});

it('shows a stable short receipt number across old postings without changing the audit trail', async () => {
  const productId = await product('2');
  const draft = await ok('/operations/purchases', {
    kind: 'RECEIPT', clientKey: randomUUID(), supplierId, locationId: shop,
    documentDate: day(), supplierReference: 'Vendor-12583',
    lines: [{ productId, quantity: '5', unitCost: '2' }],
  });
  const path = '/operations/purchases/' + draft.id;
  const original = 'RCV-' + draft.id;
  const where = { id: draft.id, businessId };
  // Recreate a pre-upgrade receipt, its posted movements and a supplier return.
  await db.purchaseDocument.update({ where, data: { reference: original } });
  const receipt = await ok(path + '/status', { action: 'receive', revision: 0, confirm: true });
  const returned = await adjust('SUPPLIER_RETURN', {
    productId, sourceLineId: receipt.lines[0].id, quantity: '1',
  }, draft.id);
  expect(returned.sourceReference).toBe(original);
  const short = 'RCV-0001';
  await db.purchaseDocument.update({ where, data: { shortReference: short } });

  expect(await ok(path)).toMatchObject({ reference: short, supplierReference: 'Vendor-12583' });
  expect((await ok('/operations/purchases?kind=RECEIPT')).items[0].reference).toBe(short);
  expect((await ok('/workflows/balances/' + draft.id + '?kind=SUPPLIER')).reference).toBe(short);
  expect((await ok('/workflows/adjustments/' + returned.id)).sourceReference).toBe(short);
  expect((await ok('/workflows/adjustments?kind=SUPPLIER_RETURN')).items[0].sourceReference).toBe(short);
  expect((await report('balances')).items[0].reference).toBe(short);
  expect((await report('purchases')).items[0].reference).toBe(short);
  expect((await report('returns')).items[0].source).toBe(short);
  const movements = await ok('/operations/inventory?view=movements&locationId=' + shop);
  expect(movements.items).toContainEqual(expect.objectContaining({ type: 'PURCHASE_RECEIPT', reference: short }));
  expect((await books()).entries).toContainEqual(expect.objectContaining({ source: 'RECEIPT', reference: short }));
  const source = { businessId, sourceId: draft.id };
  expect((await db.stockMovement.findFirstOrThrow({ where: source })).reference).toBe(original);
  expect((await db.journalEntry.findFirstOrThrow({ where: source })).reference).toBe(original);
  expect((await db.purchaseDocument.findUniqueOrThrow({ where })).reference).toBe(original);
  expect((await receive(productId, '1', '2')).reference).toBe('RCV-0002');
  await reconcile();
});

it.each([
  ['USD', '0.3333', '1.0000', '29.0000'],
  ['USD', '0.005', '0.0200', '29.9800'],
  ['JPY', '0.5', '2.0000', '28.0000'],
  ['KWD', '0.0005', '0.0020', '29.9980'],
])('leaves no phantom stock on a %s sellout at %s per unit', async (baseCurrency, price, cost, profit) => {
  await db.business.update({ where: { id: businessId }, data: { baseCurrency } });
  const id = await product(price);
  await receive(id, '3', price);
  for (let i = 0; i < 3; i++) await sell(id, '1');
  const result = await books();
  expect(balance(result, 'inventory')).toBe('0.0000');
  expect(result.metrics).toMatchObject({ cost, profit });
  await reconcile();
});

it('keeps each supplier invoice rounded separately while valuing the combined balance once', async () => {
  const id = await product('0.005');
  for (let i = 0; i < 3; i++) await receive(id, '1', '0.005');
  const statement = await books();
  expect(balance(statement, 'supplier')).toBe('-0.0300');
  expect(balance(statement, 'inventory')).toBe('0.0200');
  expect(statement.metrics.profit).toBe('-0.0100');
  await sell(id, '3');
  expect((await books()).metrics.profit).toBe('29.9700');
  await reconcile();
});

it('keeps catalogue revaluation, returns at original cost and final sellout in balance', async () => {
  const id = await product('2');
  await receive(id, '4', '2');
  const sale = await sell(id, '2');
  const change = { revision: 0, purchasePrice: '5' };
  await ok('/products/' + id, change, 'patch');
  expect((await api('/products/' + id, change, 'patch')).status).toBe(409);
  expect(balance(await books(), 'inventory')).toBe('10.0000');
  await adjust('CUSTOMER_RETURN', { productId: id, sourceLineId: sale.lines[0].id, quantity: '1' }, sale.id);
  const after = await books();
  expect(balance(after, 'inventory')).toBe('15.0000');
  expect(after.metrics.cost).toBe('2.0000');
  await sell(id, '3');
  expect((await books()).metrics.profit).toBe('32.0000');
  await reconcile();
});

it.each([false, true])(
  'reconciles the source, destination and whole business after partial transfer, loss and sale (FIFO %s)',
  async (fifo) => {
    if (fifo) {
      const review = await ok('/operations/fifo-review');
      await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
    }
    const id = await product('2');
    await receive(id, '6', '2', warehouse);
    let transfer = await ok('/transfers', {
      sourceId: warehouse,
      destinationId: shop,
      clientKey: randomUUID(),
      lines: [{ productId: id, quantity: '6' }],
    });
    const path = '/transfers/' + transfer.id;
    transfer = await ok(path + '/status', { revision: 0, action: 'dispatch', confirm: true });
    expect(balance(await books(), 'inventory')).toBe('12.0000');
    for (const [kind, quantity] of [
      ['RECEIVE', '3'],
      ['LOSS', '1'],
      ['RETURN', '2'],
    ]) {
      const payload = {
        revision: transfer.revision,
        kind,
        confirm: true,
        clientKey: randomUUID(),
        reason: 'Split delivery',
        lines: [{ lineId: transfer.lines[0].id, quantity }],
      };
      const saved = await ok(path + '/events', payload);
      expect((await ok(path + '/events', payload)).eventId).toBe(saved.eventId);
      transfer = saved.transfer;
    }
    await sell(id, '3');
    expect((await books()).metrics.profit).toBe('22.0000');
    expect(balance(await books(shop), 'inventory')).toBe('0.0000');
    expect(balance(await books(warehouse), 'inventory')).toBe('4.0000');
    await reconcile();
  },
);

it('recognizes a redeemed product reward once, without recording a cash expense', async () => {
  const id = await product('3');
  await receive(id, '2', '3');
  const { revision } = await db.business.findUniqueOrThrow({ where: { id: businessId } });
  await ok(
    '/sales/loyalty/program',
    {
      revision,
      program: { enabled: true, length: 1, repeat: false, stages: [{ step: 1, name: 'Free item', productId: id }] },
    },
    'put',
  );
  const { customer } = await ok('/sales/loyalty/customers', { phone: '+14155550101', name: 'Synthetic buyer' });
  await sell(id, '1', { customerId: customer.id });
  const { rewards } = await ok('/sales/loyalty/customers/' + customer.id);
  for (let i = 0; i < 2; i++) await ok('/sales/loyalty/rewards/' + rewards[0].id + '/redeem', { locationId: shop });
  expect((await books()).metrics).toMatchObject({ expenses: '3.0000', profit: '4.0000' });
  expect((await report('summary')).expenses).toBe('3.0000');
  expect(await db.moneyEntry.count({ where: { businessId } })).toBe(0);
  await reconcile();
});

it('keeps split stock and shipments balanced when the price changes in transit and 1210 is in use', async () => {
  await db.chartAccount.create({
    data: { businessId, code: '1210', name: 'Existing asset', category: 'assets', nature: 'debit' },
  });
  const productId = await product('0.005');
  await receive(productId, '4', '0.005', warehouse);
  let transfer = await ok('/transfers', {
    sourceId: warehouse,
    destinationId: shop,
    clientKey: randomUUID(),
    lines: [{ productId, quantity: '3' }],
  });
  const path = '/transfers/' + transfer.id;
  transfer = await ok(path + '/status', { revision: 0, action: 'dispatch', confirm: true });
  // 1 on hand at 0.005 and 3 in transit at 0.005 now round separately.
  expect(balance(await books(warehouse), 'inventory')).toBe('0.0300');
  const event = (kind: string, quantity: string) =>
    ok(path + '/events', {
      clientKey: randomUUID(),
      kind,
      revision: transfer.revision,
      confirm: true,
      reason: 'Delivery update',
      lines: [{ lineId: transfer.lines[0].id, quantity }],
    });
  transfer = (await event('RECEIVE', '1')).transfer;
  await ok('/products/' + productId, { revision: 0, purchasePrice: '1.005' }, 'patch');
  expect(balance(await books(warehouse), 'inventory')).toBe('3.0200');
  expect(balance(await books(shop), 'inventory')).toBe('1.0100');
  transfer = (await event('RECEIVE', '1')).transfer;
  await event('RETURN', '1');
  const chart = await db.chartAccount.findMany({
    where: { businessId, OR: [{ code: '1210' }, { purpose: 'interbranch' }] },
  });
  expect(chart).toHaveLength(2);
  expect(chart.find((a) => a.code === '1210')).toMatchObject({ purpose: null, name: 'Existing asset' });
  expect(balance(await books(), 'interbranch')).toBe('0.0000');
  expect(balance(await books(), 'inventory')).toBe('4.0200');
  await sell(productId, '2');
  expect((await books()).metrics.profit).toBe('21.9900');
  await reconcile();
});

it('includes customer returns and their recovered cost in product profit rankings', async () => {
  const id = await product('3');
  await receive(id, '3', '3');
  const sale = await sell(id, '3');
  for (const condition of ['RESTOCK', 'DAMAGED']) {
    await adjust(
      'CUSTOMER_RETURN',
      { productId: id, sourceLineId: sale.lines[0].id, quantity: '1', condition },
      sale.id,
    );
  }
  const insights = await ok('/workflows/reports/plan-insights?from=' + day(-1) + '&to=' + day());
  expect(insights.consolidated.grossProfit).toBe('4.0000');
  expect(insights.products).toHaveLength(1);
  expect(insights.products[0].grossProfit).toBe('4.0000');
  await reconcile();
});

it('matches purchase amounts, partial payment, supplier ledger and export for two half-cent lines', async () => {
  const products = [await product('1.005'), await product('1.005')];
  const draft = await ok('/operations/purchases', {
    kind: 'RECEIPT',
    clientKey: randomUUID(),
    locationId: shop,
    supplierId,
    documentDate: day(),
    lines: products.map((productId) => ({ productId, quantity: '1', unitCost: '1.005' })),
  });
  expect(draft).toMatchObject({ invoiceTotal: '2.0200', totalValue: '2.01000000' });
  await ok('/operations/purchases/' + draft.id + '/status', { revision: 0, action: 'receive', confirm: true });
  const history = await ok('/operations/purchases?includeValues=true');
  expect(history.items[0].invoiceTotal).toBe('2.0200');
  expect(history.invoiceTotals).toEqual([{ currency: 'USD', value: '2.0200' }]);
  await ok('/workflows/payments', {
    kind: 'SUPPLIER_PAYMENT',
    locationId: shop,
    sourceId: draft.id,
    amount: '1',
    clientKey: randomUUID(),
    method: 'TRANSFER',
    reason: 'Partial payment',
    confirm: true,
  });
  const due = await ok('/workflows/balances/' + draft.id + '?kind=SUPPLIER');
  expect(due).toMatchObject({ gross: '2.0200', paid: '1.0000', outstanding: '1.0200' });
  expect(balance(await books(), 'supplier')).toBe('-1.0200');
  const rows = await ok('/workflows/reports?view=balances&from=' + day() + '&to=' + day() + '&export=true&format=rows');
  expect(rows.items[0]).toMatchObject({ total: '2.0200', outstanding: '1.0200' });
  await reconcile();
});

it('keeps an oversized purchase draft readable while refusing to post it, with no partial stock or debt', async () => {
  const productId = await product('1');
  const draft = await ok('/operations/purchases', {
    kind: 'RECEIPT',
    clientKey: randomUUID(),
    supplierId,
    locationId: shop,
    documentDate: day(),
    lines: [{ productId, quantity: '99999999999999', unitCost: '2' }],
  });
  const path = '/operations/purchases/' + draft.id;
  expect((await ok(path)).invoiceTotal).toBe('199999999999998.0000');
  const result = await api(path + '/status', { revision: 0, action: 'receive', confirm: true });
  expect(result.status).toBe(422);
  expect(result.body.error.code).toBe('MONEY_OVERFLOW');
  expect((await ok(path)).status).toBe('DRAFT');
  expect(await db.stockMovement.count({ where: { businessId } })).toBe(0);
  expect(await db.journalEntry.count({ where: { businessId } })).toBe(0);
  await receive(productId, '99999999999999', '1');
  const edit = await api('/products/' + productId, { revision: 0, purchasePrice: '99999999999999' }, 'patch');
  expect(edit.status).toBe(422);
  expect(edit.body.error.code).toBe('MONEY_OVERFLOW');
  expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).purchasePrice.toFixed(4)).toBe('1.0000');
  expect(await db.journalEntry.count({ where: { businessId } })).toBe(1);
});

it('delivers the exact four-bottle profit example shown to owners, even after editing the product price', async () => {
  const id = await product('5', '9');
  await receive(id, '2', '5');
  const review = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', {
    snapshot: review.snapshot,
    confirmed: true,
    lines: [{ balanceId: review.lines[0].balanceId, unitCost: '5' }],
  });
  await receive(id, '2', '7');
  await ok('/products/' + id, { purchasePrice: '11', revision: 0 }, 'patch');
  for (const [inventory, profit] of [
    ['19.0000', '4.0000'],
    ['14.0000', '8.0000'],
    ['7.0000', '10.0000'],
    ['0.0000', '12.0000'],
  ]) {
    await sell(id, '1');
    const statement = await books();
    expect(balance(statement, 'inventory')).toBe(inventory);
    expect(statement.metrics.profit).toBe(profit);
  }
  await reconcile();
});

it('only confirms the winning opening costs when two tabs submit different prices', async () => {
  const productId = await product('3');
  await receive(productId, '2', '3');
  const review = await ok('/operations/fifo-review');
  const path = '/operations/fifo-activate';
  const submit = (unitCost: string) =>
    api(path, {
      snapshot: review.snapshot,
      confirmed: true,
      lines: [{ balanceId: review.lines[0].balanceId, unitCost }],
    });
  const result = await Promise.all([submit('5'), submit('7')]);
  expect(result.map((r) => r.status).sort()).toEqual([200, 409]);
  const winner = result[0]!.status === 200 ? '5' : '7';
  expect((await submit(winner + '.0000')).status).toBe(200);
  expect(await db.fifoLayer.count({ where: { businessId } })).toBe(1);
  const journal = await db.journalEntry.findMany({ where: { businessId, source: 'FIFO_ACTIVATION' } });
  expect(journal).toHaveLength(1);
  expect(balance(await books(), 'inventory')).toBe(winner === '5' ? '10.0000' : '14.0000');
  const detail = await ok('/books/' + journal[0]!.number + '/source');
  expect(detail.items).toMatchObject([{ quantity: '2.0000', previousCost: '3.0000', unitCost: winner }]);
  await reconcile();
});

it('blocks a locked owner or expired trial from changing the stock valuation', async () => {
  await receive(await product('3'), '2', '3');
  const review = await ok('/operations/fifo-review');
  const submit = () =>
    api('/operations/fifo-activate', {
      snapshot: review.snapshot,
      confirmed: true,
      lines: [{ balanceId: review.lines[0].balanceId, unitCost: '5' }],
    });
  await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('654321') } });
  try {
    expect((await api('/operations/fifo-review')).body.error?.code).toBe('OWNER_PIN_REQUIRED');
    expect((await submit()).body.error?.code).toBe('OWNER_PIN_REQUIRED');
  } finally {
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
  }
  await db.businessSubscription.update({
    where: { businessId },
    data: { trialStartedAt: new Date(day(-3)), trialEndsAt: new Date(day(-1)) },
  });
  expect((await submit()).body.error?.code).toBe('SUBSCRIPTION_REQUIRED');
  expect(await db.fifoLayer.count({ where: { businessId } })).toBe(0);
  expect(await db.journalEntry.count({ where: { businessId, source: 'FIFO_ACTIVATION' } })).toBe(0);
  expect((await db.business.findUniqueOrThrow({ where: { id: businessId } })).fifoStartedAt).toBeNull();
});

it('reconciles a taxed trading day through cash close with concurrent checkout and bank retries', async () => {
  await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '5' } });
  await ok('/books', {
    action: 'open',
    currency: 'USD',
    cash: '100',
    bank: '0',
    card: '0',
    tax: '0',
    refund: '0',
    inventory: '0',
    supplier: '0',
    confirm: true,
  });
  const id = await product('2');
  const receipt = await receive(id, '10', '2');
  const payment = (kind: string, amount: string, extra = {}) => ({
    kind,
    amount,
    locationId: shop,
    method: 'CASH',
    reason: 'Shop operations',
    clientKey: randomUUID(),
    confirm: true,
    ...extra,
  });
  await ok('/workflows/payments', payment('SUPPLIER_PAYMENT', '20', { sourceId: receipt.id }));
  const sale = await sell(id, '4');
  expect(Number(sale.total)).toBe(42);
  await adjust('CUSTOMER_RETURN', { productId: id, sourceLineId: sale.lines[0].id, quantity: '1' }, sale.id);
  const card = await ok('/sales', {
    locationId: shop,
    clientKey: randomUUID(),
    lines: [{ productId: id, quantity: '2', discount: '2' }],
  });
  const checkout = {
    clientKey: randomUUID(),
    revision: 0,
    confirm: true,
    expectedTotal: '18.90',
    payment: { method: 'CARD', received: '18.90', reference: 'Terminal receipt' },
  };
  const paid = await Promise.all([1, 2].map(() => ok('/sales/' + card.id + '/checkout', checkout)));
  expect(paid.map((s) => s.id)).toEqual([card.id, card.id]);
  const pending = (await ok('/books?pending=1')).entries.filter((e: { sourceId: string }) => e.sourceId === card.id);
  expect(pending).toHaveLength(1);
  const match = {
    action: 'match',
    number: pending[0].number,
    amount: '18.40',
    fee: '0.50',
    reference: 'Batch settlement',
    confirm: true,
  };
  const matches = await Promise.all([api('/books', match), api('/books', match)]);
  expect(matches.map((r) => r.status).sort()).toEqual([200, 409]);
  const expense = await ok('/workflows/payments', payment('EXPENSE', '7'));
  await ok('/workflows/payments/' + expense.id + '/reverse', {
    reason: 'Correct the amount',
    confirm: true,
    clientKey: randomUUID(),
  });
  await ok('/workflows/payments', payment('EXPENSE', '5'));
  const close = { locationId: shop, day: day(), opening: '100', expected: '106.50', counted: '106.50', confirm: true };
  expect((await api('/workflows/cash', { ...close, expected: '106.49' })).body.error.code).toBe('CASH_TOTAL_CHANGED');
  const saved = await ok('/workflows/cash', close);
  expect((await ok('/workflows/cash', close)).id).toBe(saved.id);
  const journals = await db.journalEntry.count({ where: { businessId } });
  expect((await api('/workflows/payments', payment('EXPENSE', '5'))).body.error.code).toBe('CASH_DAY_CLOSED');
  expect(await db.journalEntry.count({ where: { businessId } })).toBe(journals);
  const statement = await books();
  for (const [purpose, value] of Object.entries({
    cash: '106.5000',
    bank: '18.4000',
    card: '0.0000',
    inventory: '10.0000',
    supplier: '0.0000',
    refund: '0.0000',
    tax: '-2.4000',
  }))
    expect(balance(statement, purpose), purpose).toBe(value);
  expect(statement.metrics).toMatchObject({
    sales: '48.0000',
    cost: '10.0000',
    gross: '38.0000',
    expenses: '5.5000',
    profit: '32.5000',
    assets: '134.9000',
    liabilities: '2.4000',
    equity: '132.5000',
  });
  await reconcile();
});

it.each([false, true])(
  'closes a day with supplier credit, good and damaged returns, a write-off and a retried expense (FIFO %s)',
  async (fifo) => {
    if (fifo) {
      const review = await ok('/operations/fifo-review');
      await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
    }
    await ok('/books', {
      action: 'open',
      currency: 'USD',
      cash: '100',
      bank: '0',
      card: '0',
      tax: '0',
      refund: '0',
      inventory: '0',
      supplier: '0',
      confirm: true,
    });
    const id = await product('5', '12');
    const receipt = await receive(id, '10', '5');
    await ok('/workflows/payments', {
      kind: 'SUPPLIER_PAYMENT',
      locationId: shop,
      sourceId: receipt.id,
      amount: '20',
      clientKey: randomUUID(),
      method: 'CASH',
      reason: 'Partial payment',
      confirm: true,
    });
    const sale = await sell(id, '6');
    for (const condition of ['RESTOCK', 'DAMAGED']) {
      await adjust(
        'CUSTOMER_RETURN',
        { productId: id, sourceLineId: sale.lines[0].id, quantity: '1', condition },
        sale.id,
      );
    }
    // Only the sellable return puts a unit back on the shelf.
    expect((await report('stock')).items[0].onHand).toBe('5.0000');
    await adjust('DAMAGE', { productId: id, quantity: '1' });
    await adjust('SUPPLIER_RETURN', { productId: id, sourceLineId: receipt.lines[0].id, quantity: '1' }, receipt.id);
    const expense = {
      kind: 'EXPENSE',
      expenseCategory: 'transport',
      locationId: shop,
      amount: '4',
      clientKey: randomUUID(),
      method: 'CASH',
      reason: 'Delivery charge',
      confirm: true,
    };
    const payment = await ok('/workflows/payments', expense);
    expect((await ok('/workflows/payments', expense)).id).toBe(payment.id);
    expect((await report('expenses')).total).toBe(1);

    // Cash = 100 opening - 20 paid + 72 sold - 24 refunded - 4 delivery.
    await ok('/workflows/cash', {
      locationId: shop,
      day: day(),
      opening: '100',
      expected: '124',
      counted: '124',
      confirm: true,
    });
    expect(await ok('/workflows/balances/' + receipt.id + '?kind=SUPPLIER')).toMatchObject({
      gross: '50.0000',
      paid: '20.0000',
      outstanding: '25.0000',
    });
    expect((await report('stock')).items).toMatchObject([{ onHand: '3.0000', estimatedValue: '15.0000' }]);
    expect(await report('summary')).toMatchObject({
      sales: '72.0000',
      customerReturns: '24.0000',
      damageCost: '5.0000',
      expenses: '4.0000',
    });
    const statement = await books();
    expect(balance(statement, 'cash')).toBe('124.0000');
    expect(balance(statement, 'supplier')).toBe('-25.0000');
    expect(balance(statement, 'refund')).toBe('0.0000');
    expect(balance(statement, 'transport')).toBe('4.0000');
    expect(statement.metrics).toMatchObject({
      sales: '48.0000',
      cost: '25.0000',
      gross: '23.0000',
      profit: '14.0000',
      assets: '139.0000',
      liabilities: '25.0000',
      equity: '114.0000',
    });
    await reconcile();
  },
);

it('agrees with exact PostgreSQL rounding and exhausts stock on 5,000 deterministic fractional splits', async () => {
  let seed = 231219;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const samples = Array.from({ length: 5000 }, (_, id) => ({
    id,
    qty: (next() % 100000000) + 1,
    price: (next() % 100000000) + 1,
    digits: id % 5,
    fraction: next() % 10000,
  }));
  const oracle = await db.$queryRaw<{ id: number; amount: string }[]>`
    SELECT x.id, (round(x.qty*x.price*0.00000001, x.digits)*10000)::numeric(38,0)::text AS amount
    FROM jsonb_to_recordset(${JSON.stringify(samples)}::jsonb) x(id int, qty numeric, price numeric, digits int)`;
  expect(oracle).toHaveLength(samples.length);
  for (const { id, amount } of oracle) {
    const { qty, price, digits, fraction } = samples[id]!;
    const q = BigInt(qty),
      p = BigInt(price),
      split = (q * BigInt(fraction)) / 10000n;
    expect(catalogueValue(q, p, digits)).toBe(BigInt(amount));
    expect(catalogueChange(q, split, p, digits) + catalogueChange(split, 0n, p, digits)).toBe(-BigInt(amount));
  }
});

describe('retail audit', () => {
  it('applies supplier payment visibility to the balance report, row export and CSV', async () => {
    const receipt = await receive(await product('10'), '4', '10');
    await ok('/workflows/payments', {
      kind: 'SUPPLIER_PAYMENT',
      locationId: shop,
      sourceId: receipt.id,
      amount: '18',
      clientKey: randomUUID(),
      method: 'CASH',
      reason: 'Partial payment',
      confirm: true,
    });
    const where = { businessId_userId: { businessId, userId } };
    const permissionOverrides = {
      'payments.view': false,
      'payments.manage': false,
      'payments.reverse': false,
    };
    await db.membership.update({ where, data: { role: 'OPERATIONS_MANAGER', permissionOverrides } });
    try {
      expect((await api('/workflows/balances/' + receipt.id + '?kind=SUPPLIER')).status).toBe(403);
      expect((await report('purchases')).total).toBe(1);
      expect((await api('/workflows/cash?locationId=' + shop + '&day=' + day())).status).toBe(403);
      expect((await api('/workflows/cash/history?locationId=' + shop)).status).toBe(403);
      const close = { locationId: shop, day: day(), opening: '18', counted: '0', expected: '0', confirm: true };
      expect((await api('/workflows/cash', close)).status).toBe(403);
      const path = '/workflows/reports?view=balances&from=' + day(-1) + '&to=' + day();
      for (const suffix of ['', '&export=true&format=rows', '&export=true']) {
        const result = await api(path + suffix);
        expect.soft(result.status, path + suffix).toBe(403);
      }
    } finally {
      await db.membership.update({ where, data: { role: 'OWNER', permissionOverrides: {} } });
    }
  });

  it('finds a sale by the displayed invoice date and books the payment on the checkout date', async () => {
    const productId = await product('2');
    await receive(productId, '1', '2');
    const draft = await ok('/sales', {
      locationId: shop,
      clientKey: randomUUID(),
      lines: [{ productId, quantity: '1' }],
    });
    const invoiceDate = day(-1) + 'T12:00:00.000Z';
    const path = '/sales/' + draft.id;
    const edited = await ok(path + '/invoice-date', { revision: draft.revision, invoiceDate }, 'patch');
    const sale = await ok(path + '/checkout', {
      revision: edited.revision,
      confirm: true,
      clientKey: randomUUID(),
      expectedTotal: '10',
      payment: { method: 'CASH', received: '10' },
    });
    expect(sale.invoiceDate).toBe(invoiceDate);
    const journal = await db.journalEntry.findFirstOrThrow({ where: { businessId, source: 'SALE' } });
    expect(journal.day).toBe(day(-1));
    const collection = await db.journalEntry.findFirstOrThrow({where:{businessId,source:'SALE_PAYMENT',sourceId:sale.id}});
    expect(collection.day).toBe(day());
    const on = (date: string) => ok('/sales?from=' + date + '&to=' + date + '&status=COMPLETED');
    expect.soft(await on(day(-1))).toMatchObject({ items: [{ id: sale.id }], salesTotals: [{ value: '10' }] });
    expect.soft(await on(day())).toMatchObject({ items: [], salesTotals: [{ value: '0' }] });
    const period = (date:string, view:string) => ok('/workflows/reports?from='+date+'&to='+date+'&view='+view);
    // An earlier queued report must not pick up a sale completed after its cutoff.
    const asOf=new Date(sale.completedAt);
    const snapshot=await db.$transaction(tx=>saleTotals(tx,businessId,{
      gte:new Date(day(-1)),lt:new Date(day()),asOf,
    },[shop]));
    expect(snapshot).toMatchObject({count:0,saleCost:0n,sold:0n});
    const item = {reference:sale.reference,date:invoiceDate};
    expect(await period(day(-1),'sales')).toMatchObject({total:1,items:[item]});
    expect(await period(day(-1),'sales&export=true&format=rows')).toMatchObject({items:[item]});
    expect((await period(day(-1),'sales&export=true')).csv).toContain(day(-1));
    expect(await period(day(),'sales')).toMatchObject({total:0,items:[]});
    for(const view of ['profit','summary']){
      expect(await period(day(-1),view)).toMatchObject({sales:'10.0000',estimatedCost:'2.0000',grossProfit:'8.0000'});
      expect(await period(day(),view)).toMatchObject({sales:'0.0000',estimatedCost:'0.0000',grossProfit:'0.0000'});
    }
  });

  it('rejects an oversized sum of valid lines before posting stock or supplier debt', async () => {
    const products = [await product('1'), await product('1')];
    const draft = await ok('/operations/purchases', {
      kind: 'RECEIPT',
      clientKey: randomUUID(),
      supplierId,
      locationId: shop,
      documentDate: day(),
      lines: products.map((productId) => ({ productId, quantity: '50000000000000', unitCost: '1' })),
    });
    const result = await api('/operations/purchases/' + draft.id + '/status', {
      revision: 0,
      action: 'receive',
      confirm: true,
    });
    expect.soft(result.status).toBe(422);
    expect.soft(result.body.error?.code).toBe('MONEY_OVERFLOW');
    expect.soft(await db.stockMovement.count({ where: { businessId } })).toBe(0);
    expect.soft(balance(await books(), 'supplier')).toBe('0.0000');
  });

  it.each([false, true])('reports the combined value of two valid receipts (FIFO %s)', async (fifo) => {
    if (fifo) {
      const review = await ok('/operations/fifo-review');
      await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
    }
    const id = await product('100000');
    await receive(id, '600000000', '100000');
    await receive(id, '600000000', '100000');
    expect(balance(await books(), 'inventory')).toBe('120000000000000.0000');
    expect((await report('stock')).items[0].estimatedValue).toBe('120000000000000.0000');
    const path = '/workflows/reports?view=stock&from=' + day() + '&to=' + day() + '&export=true';
    expect((await ok(path + '&format=rows')).items[0].estimatedValue).toBe('120000000000000.0000');
    expect((await ok(path)).csv).toContain('"120000000000000.0000"');
  });

  it('reads and closes a zero drawer after two large expenses and their reversals', async () => {
    for (let i = 0; i < 2; i++) {
      const payment = await ok('/workflows/payments', {
        kind: 'EXPENSE',
        expenseCategory: 'rent',
        amount: '50000000000000',
        locationId: shop,
        method: 'CASH',
        reason: 'Rent payment',
        clientKey: randomUUID(),
        confirm: true,
      });
      await ok('/workflows/payments/' + payment.id + '/reverse', {
        reason: 'Wrong amount',
        clientKey: randomUUID(),
        confirm: true,
      });
    }
    expect((await report('summary')).expenses).toBe('0.0000');
    expect(balance(await books(), 'cash')).toBe('0.0000');
    const drawer = await api('/workflows/cash?locationId=' + shop + '&day=' + day());
    const close = await api('/workflows/cash', {
      locationId: shop,
      day: day(),
      opening: '0',
      counted: '0',
      expected: '0',
      confirm: true,
    });
    expect.soft(drawer.status, drawer.body.error?.code).toBe(200);
    expect.soft(close.status, close.body.error?.code).toBeLessThan(300);
  });
});

it('keeps closed cash days on their original clock while sales and reports share the selected day', async () => {
  const productId=await product('2');
  await receive(productId,'2','2');
  const {business}=await ok('');
  expect(business.timezoneLocked).toBe(true);
  const zone='Asia/Dubai';
  const saved=await ok('',{revision:business.revision,reportingTimezone:zone},'patch');
  expect(saved).toMatchObject({timezone:'UTC',reportingTimezone:zone,timezoneLocked:true});
  const draft=await ok('/sales',{locationId:shop,clientKey:randomUUID(),lines:[{productId,quantity:'1'}]});
  const path='/sales/'+draft.id;
  const edit=await ok(path+'/invoice-date',{revision:draft.revision,invoiceDate:day(-1)+'T00:10'},'patch');
  expect(edit.invoiceDate).toBe(day(-2)+'T20:10:00.000Z');
  await ok(path+'/checkout',{revision:edit.revision,confirm:true,clientKey:randomUUID(),expectedTotal:'10',payment:{method:'CASH',received:'10'}});
  const range='from='+day(-1)+'&to='+day(-1);
  expect(await ok('/sales?'+range)).toMatchObject({total:1});
  expect(await ok('/workflows/reports?view=sales&'+range)).toMatchObject({timeBasis:zone,items:[{date:edit.invoiceDate}]});
  const csv=await ok('/workflows/reports?view=sales&export=true&'+range);
  expect(csv.csv).toContain(day(-1));
  expect(csv.csv).not.toContain(day(-2));
  expect(await ok('/workflows/reports?view=summary&'+range)).toMatchObject({timeBasis:zone,saleCount:1,grossProfit:'8.0000'});
  expect(await ok('/workflows/reports?view=cash&'+range)).toMatchObject({timeBasis:'UTC'});
});

it('requires an explicit all-location revaluation grant and posts the signed adjustment', async () => {
  const productId=await product('2');
  await receive(productId,'2','2');
  const manager=await staff('OPERATIONS_MANAGER');
  const patch=()=>api('/products/'+productId,{revision:0,purchasePrice:'1.42'},'patch',manager.session);
  expect((await patch()).status).toBe(403);
  await manager.restrict({'inventory.revalue':true,'locations.all':false});
  expect((await patch()).status).toBe(403);
  const where={businessId,source:'CATALOGUE_COST'};
  expect(await db.journalEntry.count({where})).toBe(0);
  await manager.restrict({'inventory.revalue':true});
  const response=await patch();
  expect(response.status,response.text).toBe(200);
  const entry=await db.journalEntry.findFirstOrThrow({where,include:{lines:true}});
  expect(Object.fromEntries(entry.lines.map(l=>[l.purpose,l.amount.toFixed(2)]))).toEqual({inventory:'-1.16',variance:'1.16'});
  for(const view of ['summary','profit']){
    expect(await report(view)).toMatchObject({stockProfitImpact:'-1.1600',estimatedProfit:'-1.1600',estimatedCost:'0.0000'});
  }
  const restricted=await staff('CASHIER',{'reports.view':true});
  const publicSummary=await ok('/workflows/reports?view=summary&from='+day()+'&to='+day(),undefined,'get',restricted.session);
  for(const key of ['stockProfitImpact','estimatedProfit','estimatedCost'])expect(publicSummary).not.toHaveProperty(key);
});

it('rejects a date inside a closed period even if the day closes after the draft was dated',async()=>{
  const productId=await product('2');
  await receive(productId,'1','2');
  const sale=await ok('/sales',{locationId:shop,clientKey:randomUUID(),lines:[{productId,quantity:'1'}]});
  const path='/sales/'+sale.id;
  const invoiceDate=day(-1)+'T12:00';
  const edited=await ok(path+'/invoice-date',{revision:0,invoiceDate},'patch');
  await db.business.update({where:{id:businessId},data:{booksClosedThrough:day(-1)}});
  const revision=edited.revision;
  const patch=await api(path+'/invoice-date',{revision,invoiceDate},'patch');
  expect(patch.body.error.code).toBe('PERIOD_CLOSED');
  const checkout=await api(path+'/checkout',{revision,confirm:true,clientKey:randomUUID(),expectedTotal:'10',payment:{method:'CASH',received:'10'}});
  expect(checkout.body.error.code).toBe('PERIOD_CLOSED');
  expect(await db.salePayment.count({where:{businessId}})).toBe(0);
});
