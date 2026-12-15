import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import request from 'supertest';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService, type AuthContext } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { csrfFor, encrypt, passwordHash } from '../src/auth/crypto.js';
import { resetOperationalData } from '../src/businesses/reset.js';
import { catalogueValue, catalogueChange } from '../src/operations/valuation.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated TEST_DATABASE_URL required');
const db = createDatabase(url);
const settings = readAuthSettings({
  AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  APP_ORIGIN: 'http://localhost:3000',
});
const auth = new AuthService(db, settings);
const app = createApp({ CORS_ORIGINS: [settings.appOrigin] }, pino({ level: 'silent' }), async () => {}, auth);
const password = 'Synthetic accounting cycle 843!';
let userId: string;
const planId = randomUUID();
const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
let owner: AuthContext;
let businessId: string, shop: string, warehouse: string, supplierId: string;

beforeAll(async () => {
  await db.billingPlan.create({
    data: {
      id: planId,
      code: 'cycle-' + planId,
      name: 'Cycle',
      nameAr: 'خطة',
      priceMinor: 999,
      currency: 'USD',
      interval: 'MONTH',
      archivedAt: new Date(),
      tier: 'PRO',
      trialDays: 14,
      maxMembers: 10,
      maxWarehouses: 2,
      maxShops: 2,
    },
  });
});

beforeEach(async () => {
  userId = randomUUID();
  const user = await db.authUser.create({
    data: {
      id: userId,
      name: 'Cycle tester',
      email: userId + '@example.test',
      passwordHash: await passwordHash(password),
      emailVerifiedAt: new Date(),
      mfaSecret: encrypt(settings.key, 'JBSWY3DPEHPK3PXP', 'mfa:' + userId),
    },
  });
  owner = await auth.transaction((tx) => auth.makeSession(tx, user, true));
  businessId = randomUUID();
  shop = randomUUID();
  warehouse = randomUUID();
  supplierId = randomUUID();
  await db.business.create({
    data: {
      id: businessId,
      name: 'Cycle',
      booksStartedAt: new Date(day(-4)),
      memberships: { create: { userId, role: 'OWNER' } },
    },
  });
  await db.location.createMany({
    data: [
      { id: shop, businessId, code: 'SHOP', kind: 'SHOP', name: 'Shop' },
      { id: warehouse, businessId, code: 'WH', kind: 'WAREHOUSE', name: 'Warehouse' },
    ],
  });
  await db.supplier.create({ data: { id: supplierId, businessId, code: 'VEN', name: 'Vendor' } });
  await db.businessSubscription.create({
    data: {
      businessId,
      planId,
      trialStartedAt: new Date(),
      trialEndsAt: new Date(day(2)),
    },
  });
});

afterEach(async () => {
  await resetOperationalData(auth, owner, businessId, password);
  await db.location.deleteMany({ where: { businessId } });
  await db.authAudit.deleteMany({ where: { businessId } });
  await db.business.delete({ where: { id: businessId } });
  await db.authUser.delete({ where: { id: userId } });
});
afterAll(async () => {
  await db.billingPlan.delete({ where: { id: planId } });
  await db.$disconnect();
});

function api(
  path: string,
  body?: object,
  method: 'get' | 'post' | 'put' | 'patch' = body ? 'post' : 'get',
  who = owner,
) {
  const r = request(app)
    [method]('/api/businesses/' + businessId + path)
    .set('Cookie', 'pl_session=' + who.token)
    .set('Origin', settings.appOrigin)
    .set('X-CSRF-Token', csrfFor(settings.key, who.token));
  return body ? r.send(body) : r;
}
async function ok(...args: Parameters<typeof api>) {
  const r = await api(...args);
  expect(r.status, args[0] + ' ' + r.text).toBeLessThan(300);
  return r.body;
}
const product = async (purchasePrice: string, sellingPrice = '10') =>
  (
    await ok('/products', {
      sku: randomUUID(),
      name: 'Cycle item',
      unit: 'PIECE',
      purchasePrice,
      sellingPrice,
    })
  ).id as string;
async function receive(productId: string, quantity: string, unitCost: string, locationId = shop) {
  const doc = await ok('/operations/purchases', {
    kind: 'RECEIPT',
    clientKey: randomUUID(),
    supplierId,
    locationId,
    documentDate: day(),
    lines: [{ productId, quantity, unitCost }],
  });
  const path = '/operations/purchases/' + doc.id + '/status';
  const pending = await ok(path, { revision: 0, action: 'submit', confirm: true });
  return ok(path, { revision: pending.revision, action: 'confirm', confirm: true });
}
async function sell(productId: string, quantity: string, extra = {}) {
  const sale = await ok('/sales', {
    locationId: shop,
    clientKey: randomUUID(),
    lines: [{ productId, quantity }],
    ...extra,
  });
  return ok('/sales/' + sale.id + '/checkout', {
    clientKey: randomUUID(),
    revision: 0,
    confirm: true,
    expectedTotal: sale.total,
    payment: { method: 'CASH', received: sale.total },
  });
}
async function adjust(kind: string, line: object, sourceId?: string) {
  const draft = await ok('/workflows/adjustments', {
    kind,
    locationId: shop,
    sourceId,
    lines: [line],
    reason: 'Cycle reconciliation',
    clientKey: randomUUID(),
  });
  return ok('/workflows/adjustments/' + draft.id + '/status', { action: 'confirm', revision: 0, confirm: true });
}
const report = (view: string, locationId?: string) =>
  ok(
    '/workflows/reports?from=' +
      day(-1) +
      '&to=' +
      day() +
      '&view=' +
      view +
      (locationId ? '&locationId=' + locationId : ''),
  );
const books = (locationId?: string) => ok('/books' + (locationId ? '?locationId=' + locationId : ''));
type Statement = { trial: { purpose: string; balance: string }[] };
function balance(statement: Statement, purpose: string) {
  return statement.trial.find((row) => row.purpose === purpose)?.balance ?? '0.0000';
}

// No production pricing or posting helpers here. Reconcile the customer-facing
// results to exact SQL sums over raw quantities, layers and signed journal rows.
async function reconcile() {
  const [invalid] = await db.$queryRaw<{ entries: bigint; quantities: bigint; layers: bigint }[]>`
    SELECT
      (SELECT count(*) FROM (
        SELECT j.number FROM journal_entries j LEFT JOIN journal_lines l
          ON l.business_id=j.business_id AND l.entry_number=j.number
        WHERE j.business_id=${businessId}::uuid GROUP BY j.number
        HAVING count(l.amount)<2 OR sum(l.amount)<>0 OR bool_or(l.amount=0)
      ) unbalanced) AS entries,
      (SELECT count(*) FROM stock_balances b WHERE b.business_id=${businessId}::uuid
        AND (b.on_hand<b.reserved OR b.on_hand<>COALESCE((SELECT sum(m.quantity) FROM stock_movements m
          WHERE m.business_id=b.business_id AND m.location_id=b.location_id AND m.product_id=b.product_id),0))) AS quantities,
      (SELECT count(*) FROM stock_balances b JOIN businesses t ON t.id=b.business_id
        WHERE b.business_id=${businessId}::uuid AND t.fifo_started_at IS NOT NULL AND b.on_hand<>
          COALESCE((SELECT sum(f.remaining) FROM fifo_layers f WHERE f.business_id=b.business_id
            AND f.location_id=b.location_id AND f.product_id=b.product_id),0)) AS layers`;
  expect(invalid).toEqual({ entries: 0n, quantities: 0n, layers: 0n });
  for (const locationId of [undefined, shop, warehouse]) {
    const statement = await books(locationId);
    const summary = await report('summary', locationId);
    const totals = statement.metrics;
    expect(totals.debit).toBe(totals.credit);
    const units = (s: string) => BigInt(s.replace('.', ''));
    expect(units(totals.assets)).toBe(units(totals.equity) + units(totals.liabilities));
    expect(summary.estimatedProfit).toBe(totals.profit);
    expect(summary.expenses).toBe(totals.expenses);
    expect(summary.grossProfit).toBe(totals.gross);
    expect(summary.netSalesExTax).toBe(totals.sales);
    const stock = await report('stock', locationId);
    expect(stock.total).toBe(stock.items.length);
    const value = stock.items.reduce(
      (sum: bigint, item: { estimatedValue: string }) => sum + units(item.estimatedValue),
      0n,
    );
    expect(units(balance(statement, 'inventory')), locationId ?? 'consolidated').toBe(value);
  }
}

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
