import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, afterAll, it, expect } from 'vitest';
import request from 'supertest';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService, type AuthContext } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { csrfFor, encrypt, passwordHash } from '../src/auth/crypto.js';
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated TEST_DATABASE_URL required');
const db = createDatabase(url),
  settings = readAuthSettings({
    AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    APP_ORIGIN: 'http://localhost:3000',
  }),
  auth = new AuthService(db, settings);
const app = createApp({ CORS_ORIGINS: [settings.appOrigin] }, pino({ level: 'silent' }), async () => {}, auth);
import { resetOperationalData } from '../src/businesses/reset.js';
import { post } from '../src/books/post.js';
const businessId = randomUUID(),
  locationId = randomUUID(),
  planId = randomUUID(),
  userId = randomUUID();
const password = 'Accounts test secure password 934!';
let owner: AuthContext;
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
beforeAll(async () => {
  const user = await db.authUser.create({
    data: {
      id: userId,
      name: 'Book tester',
      email: userId + '@example.test',
      passwordHash: await passwordHash(password),
      emailVerifiedAt: new Date(),
      mfaSecret: encrypt(settings.key, 'JBSWY3DPEHPK3PXP', 'mfa:' + userId),
    },
  });
  await db.business.create({
    data: {
      id: businessId,
      name: 'Books',
      booksStartedAt: new Date(Date.now() - 172800000),
      memberships: { create: { userId, role: 'OWNER' } },
    },
  });
  await db.location.create({ data: { id: locationId, businessId, code: 'SHOP', kind: 'SHOP', name: 'Shop' } });
  await db.billingPlan.create({
    data: {
      id: planId,
      code: 'books-' + planId,
      name: 'Book plan',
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
  await db.businessSubscription.create({
    data: { businessId, planId, trialStartedAt: new Date(), trialEndsAt: new Date(Date.now() + 86400000) },
  });
  owner = await auth.transaction((tx) => auth.makeSession(tx, user, true));
});
afterAll(async () => {
  await resetOperationalData(auth, owner, businessId, password);
  await db.location.deleteMany({ where: { businessId } });
  await db.authAudit.deleteMany({ where: { businessId } });
  await db.business.delete({ where: { id: businessId } });
  await db.authUser.delete({ where: { id: userId } });
  await db.billingPlan.delete({ where: { id: planId } });
  await db.$disconnect();
});
const chart = () => request(app).get('/api/businesses/' + businessId + '/accounts').set('Cookie','pl_session='+owner.token);
const read = (q = '', bid: string = businessId) =>
  request(app)
    .get('/api/businesses/' + bid + '/books' + q)
    .set('Cookie', 'pl_session=' + owner.token);
const write = (path: string, body: object) =>
  request(app)
    .post('/api/businesses/' + businessId + path)
    .set('Cookie', 'pl_session=' + owner.token)
    .set('Origin', settings.appOrigin)
    .set('X-CSRF-Token', csrfFor(settings.key, owner.token))
    .send(body);
async function save(path: string, body: object) {
  const r = await write(path, body);
  expect(r.status, r.text).toBeLessThan(300);
  return r.body;
}
const pay = (kind: string, amount: string, extra: object) =>
  save('/workflows/payments', {
    kind,
    amount,
    locationId,
    method: 'CASH',
    reason: 'Confirmed cash movement',
    clientKey: randomUUID(),
    confirm: true,
    ...extra,
  });

it('reconciles cash, inventory, taxes and profit through actual shop operations', async () => {
  const open = {
    action: 'open',
    currency: 'USD',
    cash: '1000',
    bank: '0',
    supplier: '0',
    refund: '0',
    inventory: '0',
    card: '0',
    tax: '0',
    confirm: true,
  };
  await save('/books', open);
  expect((await write('/books', open)).status).toBe(409);
  const supplier = await db.supplier.create({ data: { businessId, code: 'SUP', name: 'Supplier' } });
  const product = await db.product.create({
    data: { businessId, sku: 'ONE', name: 'Item', unit: 'PIECE', purchasePrice: '1.80', sellingPrice: '3' },
  });
  const productId = product.id;
  const spare = await db.product.create({
    data: { businessId, sku: 'TWO', name: 'Reserve', unit: 'PIECE', purchasePrice: '320', sellingPrice: '330' },
  });
  const receipt = await save('/operations/purchases', {
    kind: 'RECEIPT',
    supplierId: supplier.id,
    locationId,
    clientKey: randomUUID(),
    documentDate: yesterday,
    lines: [
      { productId, quantity: '100', unitCost: '1.80' },
      { productId: spare.id, quantity: '1', unitCost: '320' },
    ],
  });
  const path = '/operations/purchases/' + receipt.id + '/status';
  const submit = await save(path, { action: 'submit', revision: 0, confirm: true });
  await save(path, { action: 'confirm', revision: submit.revision, confirm: true });
  await pay('SUPPLIER_PAYMENT', '500', { sourceId: receipt.id });
  const sale = await save('/sales', { clientKey: randomUUID(), locationId, lines: [{ productId, quantity: '100' }] });
  const checkout = {
    clientKey: randomUUID(),
    revision: 0,
    expectedTotal: '300',
    payment: { method: 'CASH', received: '300' },
    confirm: true,
  };
  const paid = await save('/sales/' + sale.id + '/checkout', checkout);
  await save('/sales/' + sale.id + '/checkout', checkout);
  const expense = await pay('EXPENSE', '50', { expenseCategory: 'utilities' });
  const ret = await save('/workflows/adjustments', {
    kind: 'CUSTOMER_RETURN',
    sourceId: sale.id,
    locationId,
    clientKey: randomUUID(),
    reason: 'Returned in good condition',
    lines: [{ productId, sourceLineId: paid.lines[0].id, quantity: '10' }],
  });
  await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('654321') } });
  try {
    const denied = await write('/workflows/adjustments/' + ret.id + '/status', {
      revision: ret.revision, action: 'confirm', confirm: true,
    });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('OWNER_PIN_REQUIRED');
    expect(await db.moneyEntry.count({ where: { businessId, sourceId: ret.id } })).toBe(0);
    expect(await db.adjustment.findUniqueOrThrow({ where: { id: ret.id } })).toMatchObject({ status: 'DRAFT' });
  } finally {
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
  }
  await save('/workflows/adjustments/' + ret.id + '/status', {
    revision: ret.revision,
    action: 'confirm',
    confirm: true,
  });
  const r = await read();
  expect(r.status, r.text).toBe(200);
  expect(r.body.metrics).toMatchObject({
    sales: '270.0000',
    cost: '162.0000',
    gross: '108.0000',
    expenses: '50.0000',
    profit: '58.0000',
    assets: '1058.0000',
    equity: '1058.0000',
  });
  expect(r.body.metrics.debit).toBe(r.body.metrics.credit);
  expect(r.body.trial).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ purpose: 'cash', balance: '720.0000' }),
      expect.objectContaining({ purpose: 'inventory', balance: '338.0000' }),
    ]),
  );
  const snapshot=await chart();
  expect(snapshot.status,snapshot.text).toBe(200);
  const activity=snapshot.body.activity;
  expect(activity.ledger).toBe(true);
  expect(activity.records).toEqual(expect.arrayContaining([
    expect.objectContaining({purpose:'refund',source:'refundIssued',currency:'USD',amount:'30.0000'}),
    expect.objectContaining({purpose:'refund',source:'refundDue',currency:'USD',amount:'0.0000'}),
    expect.objectContaining({purpose:'supplier',source:'purchases',currency:'USD',amount:'500.0000'}),
    expect.objectContaining({purpose:'supplier',source:'supplierDue',currency:'USD',amount:'0.0000'}),
  ]));
  for(const line of r.body.trial)expect(activity.balances).toContainEqual({currency:'USD',purpose:line.purpose,amount:line.balance});
  expect(activity.records).toContainEqual({purpose:'utilities',source:'expense',currency:'USD',amount:'50.0000',count:1});
  expect(activity.records).toContainEqual({purpose:'sales',source:'gross',currency:'USD',amount:'300.0000',count:1});
  const ledger = await read('?account=cash&from=' + yesterday);
  expect(ledger.body.entries.at(-1).running).toBe('720.0000');
  await save('/workflows/payments/' + expense.id + '/reverse', {
    reason: 'Correct electricity amount',
    confirm: true,
    clientKey: randomUUID(),
  });
  expect((await read()).body.metrics.expenses).toBe('0.0000');
  expect((await chart()).body.activity.records).toContainEqual({purpose:'utilities',source:'expense',currency:'USD',amount:'0.0000',count:2});
});
it('limits reports to authorized businesses and plans and locks closed periods', async () => {
  expect((await read('', randomUUID())).status).toBe(403);
  await db.billingPlan.update({ where: { id: planId }, data: { tier: 'STARTER' } });
  expect((await read()).status).toBe(403);
  expect((await chart()).body.activity).toMatchObject({ledger:false,balances:[]});
  await db.billingPlan.update({ where: { id: planId }, data: { tier: 'GROWTH' } });
  const growth = await read();
  expect(growth.status).toBe(200);
  expect(growth.body.metrics).toHaveProperty('profit');
  for (const key of ['expenses', 'cost', 'adjustments']) expect(growth.body.metrics).not.toHaveProperty(key);
  await db.billingPlan.update({ where: { id: planId }, data: { tier: 'PRO' } });
  const earlier = new Date(Date.now() - 172800000).toISOString().slice(0,10);
  await save('/books', { action: 'close', day: earlier, confirm: true });
  await save('/books', { action: 'close', day: yesterday, confirm: true });
  await expect(
    auth.transaction((tx) =>
      post(
        tx,
        {
          businessId,
          source: 'TEST',
          sourceId: randomUUID(),
          actorId: userId,
          postedAt: new Date(yesterday),
          currency: 'USD',
          reference: '',
        },
        { bank: 1n, cash: -1n },
      ),
    ),
  ).rejects.toThrow('PERIOD_CLOSED');
  const reopen = async (day: string) => save('/books', {
    action: 'reopen', day, confirm: true, reason: 'Approved correction',
    reopenToken: (await read('?closing=1')).body.reopenToken,
  });
  await reopen(yesterday);
  expect((await read()).body.closedThrough).toBe(earlier);
  await reopen(earlier);
  expect((await read()).body.closedThrough).toBeNull();
});

async function reportMetrics(view: string, day: string, location = '') {
  const res = await request(app)
    .get('/api/businesses/' + businessId + '/workflows/reports')
    .query({ view, from: day, to: day, ...(location && {locationId: location}) })
    .set('Cookie', 'pl_session=' + owner.token);
  expect(res.status, res.text).toBe(200);
  return res.body;
}

it('matches a terminal deposit once and separates fees from cash and sales', async () => {
  const item = await db.product.create({
    data: { businessId, sku: 'CARD', name: 'Card item', unit: 'PIECE', purchasePrice: '5', sellingPrice: '20' },
  });
  const lines = [{ productId: item.id, quantity: '1' }];
  const vendor = await db.supplier.create({ data: { businessId, code: 'CARD', name: 'Other vendor' } });
  const draft = await save('/operations/purchases', {
    kind: 'RECEIPT',
    supplierId: vendor.id,
    locationId,
    clientKey: randomUUID(),
    documentDate: yesterday,
    lines: [{ ...lines[0], unitCost: '5' }],
  });
  const path = '/operations/purchases/' + draft.id + '/status';
  const pending = await save(path, { action: 'submit', revision: 0, confirm: true });
  await save(path, { action: 'confirm', revision: pending.revision, confirm: true });
  const sale = await save('/sales', { locationId, lines, clientKey: randomUUID() });
  await save('/sales/' + sale.id + '/checkout', {
    clientKey: randomUUID(),
    revision: 0,
    expectedTotal: '20',
    payment: { method: 'CARD', received: '20', reference: 'Terminal receipt' },
    confirm: true,
  });
  const entry = (await read('?pending=1')).body.entries.find((e: { sourceId: string }) => e.sourceId === sale.id);
  const detail = await request(app)
    .get('/api/businesses/' + businessId + '/books/' + entry.number + '/source')
    .set('Cookie', 'pl_session=' + owner.token);
  expect(detail.body).toMatchObject({ method: 'CARD', items: [{ sku: 'CARD' }] });
  const match = {
    action: 'match',
    number: entry.number,
    amount: '19',
    fee: '1',
    reference: 'Deposit 101',
    confirm: true,
  };
  expect((await write('/books', { ...match, amount: '21' })).status).toBe(422);
  expect((await write('/books', {...match, day:yesterday})).status).toBe(422);
  const day = new Date().toISOString().slice(0, 10);
  const before = await reportMetrics('summary', day);
  const local = await reportMetrics('profit', day, locationId);
  await save('/books', match);
  expect((await write('/books', match)).status).toBe(409);
  for (const [prior, after] of [[before, await reportMetrics('summary', day)], [local, await reportMetrics('profit', day, locationId)]]) {
    expect(Number(after.expenses)).toBe(Number(prior.expenses) + 1);
    expect(Number(after.estimatedProfit)).toBe(Number(prior.estimatedProfit) - 1);
    expect(after.grossProfit).toBe(prior.grossProfit);
  }
  const result = await read();
  expect(result.body.trial).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ purpose: 'card', balance: '0.0000' }),
      expect.objectContaining({ purpose: 'bank', balance: '19.0000' }),
      expect.objectContaining({ purpose: 'fees', balance: '1.0000' }),
    ]),
  );
  expect((await read('?pending=1')).body.total).toBe(0);
  await expect(
    db.journalLine.updateMany({ where: { businessId, entryNumber: entry.number }, data: { amount: '99' } }),
  ).rejects.toThrow();
});

it('rolls back incomplete entries and isolates currency totals and running balances across pages', async () => {
  const event = {
    source: 'TEST',
    sourceId: randomUUID(),
    currency: 'AED',
    businessId,
    actorId: userId,
    reference: 'Currency fixture',
    postedAt: new Date(),
  };
  await expect(
    auth.transaction(async (tx) => {
      const entry = await tx.journalEntry.create({ data: { ...event, day: yesterday } });
      await tx.journalLine.create({ data: { businessId, entryNumber: entry.number, purpose: 'cash', amount: '10' } });
    }),
  ).rejects.toThrow();
  expect(await db.journalEntry.count({ where: { businessId, currency: 'AED' } })).toBe(0);
  await auth.transaction(async (tx) => {
    for (let i = 0; i < 26; i++) {
      await post(tx, { ...event, sourceId: randomUUID() }, { cash: 10000n, capital: -10000n });
    }
  });
  const ledger = await read('?account=cash&currency=AED&page=2');
  expect(ledger.status, ledger.text).toBe(200);
  expect(ledger.body.entries).toHaveLength(1);
  expect(ledger.body.entries[0].running).toBe('26.0000');
  expect(ledger.body.metrics.assets).toBe('26.0000');
  expect((await read('?currency=USD')).body.entries.every((e: { currency: string }) => e.currency === 'USD')).toBe(
    true,
  );
});

it('includes the new shop expense categories in both statements and uses the proper ledger codes', async () => {
  const previous = (await read()).body.metrics;
  for (const expenseCategory of ['marketing', 'communications', 'transport', 'maintenance']) {
    await pay('EXPENSE', '1', { expenseCategory });
  }
  const current = (await read()).body;
  expect(Number(current.metrics.expenses)).toBe(Number(previous.expenses) + 4);
  expect(Number(current.metrics.equity)).toBe(Number(previous.equity) - 4);
  const posted = await db.journalLine.findMany({
    where: { businessId, purpose: { in: ['marketing', 'communications', 'transport', 'maintenance'] } },
    include: { account: true },
  });
  expect(posted.map((line) => line.account.code).sort()).toEqual(['6040', '6050', '6060', '6070']);
});

it('scopes journal sources, reporting and matching by tenant, owner role and unlocked PIN session', async () => {
  const other = await db.business.create({ data: { name: 'Separate shop' } });
  try {
    await db.businessSubscription.create({
      data: { businessId: other.id, planId, trialStartedAt: new Date(), trialEndsAt: new Date(Date.now() + 86400000) },
    });
    const privateReference = 'Private opening ' + randomUUID();
    const entry = await auth.transaction((tx) =>
      post(
        tx,
        {
          businessId: other.id,
          source: 'INITIAL',
          sourceId: other.id,
          actorId: userId,
          reference: privateReference,
          postedAt: new Date(),
          currency: 'USD',
        },
        { card: 250000n, capital: -250000n },
      ),
    );
    const sourcePath = '/' + entry!.number + '/source';
    const match = {
      action: 'match',
      number: entry!.number,
      amount: '25',
      fee: '0',
      reference: 'Tenant test',
      confirm: true,
    };
    const foreignSource = await read(sourcePath);
    expect(foreignSource.status).toBe(404);
    expect(foreignSource.text).not.toContain(privateReference);
    expect((await write('/books', match)).status).toBe(404);
    expect((await read('', other.id)).status).toBe(403);
    expect((await read(sourcePath, other.id)).status).toBe(403);

    const member = await db.membership.create({ data: { businessId: other.id, userId, role: 'OPERATIONS_MANAGER' } });
    expect((await read('', other.id)).status).toBe(403);
    expect((await read(sourcePath, other.id)).status).toBe(403);
    await db.membership.update({ where: { id: member.id }, data: { role: 'OWNER' } });
    expect((await read(sourcePath, other.id)).body.detail).toBe(privateReference);

    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('654321') } });
    for (const response of [await read('', other.id), await read(sourcePath, other.id), await write('/books', match)]) {
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('OWNER_PIN_REQUIRED');
    }
    await db.authSession.update({
      where: { id: owner.session.id },
      data: { ownerPinUnlockedUntil: new Date(Date.now() + 60000) },
    });
    expect((await read(sourcePath, other.id)).body.detail).toBe(privateReference);
    expect((await read(sourcePath)).status).toBe(404);
    expect(await db.bankMatch.count({ where: { entryNumber: entry!.number } })).toBe(0);
  } finally {
    await db.authSession.update({ where: { id: owner.session.id }, data: { ownerPinUnlockedUntil: null } });
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
    await db.business.delete({ where: { id: other.id } });
  }
});

it('posts discounts and catalogue cost variances without inventory left after a sellout', async () => {
  const p = await db.product.create({
    data: { businessId, sku: 'VAR', name: 'Cost variance', unit: 'PIECE', purchasePrice: '10', sellingPrice: '17' },
  });
  const vendor = await db.supplier.create({ data: { businessId, code: 'VAR', name: 'Variance supplier' } });
  const day = new Date().toISOString().slice(0, 10);
  const prior = await reportMetrics('profit', day, locationId);
  const before = (await read()).body;
  const receipt = await save('/operations/purchases', {
    kind: 'RECEIPT',
    supplierId: vendor.id,
    locationId,
    documentDate: yesterday,
    clientKey: randomUUID(),
    lines: [{ productId: p.id, quantity: '10', unitCost: '12' }],
  });
  const path = '/operations/purchases/' + receipt.id + '/status';
  const pending = await save(path, { action: 'submit', revision: 0, confirm: true });
  await save(path, { action: 'confirm', revision: pending.revision, confirm: true });
  const draft = await save('/sales', {
    locationId,
    clientKey: randomUUID(),
    lines: [{ productId: p.id, quantity: '10', discount: '10' }],
  });
  await save('/sales/' + draft.id + '/checkout', {
    clientKey: randomUUID(),
    revision: 0,
    expectedTotal: '160',
    confirm: true,
    payment: { method: 'CASH', received: '160' },
  });
  const after = (await read()).body;
  const amount = (report: typeof after, key: string) =>
    Number(report.trial.find((row: { purpose: string }) => row.purpose === key)?.balance ?? 0);
  expect(amount(after, 'inventory')).toBe(amount(before, 'inventory'));
  expect(amount(after, 'returns') - amount(before, 'returns')).toBe(10);
  expect(Number(after.metrics.profit) - Number(before.metrics.profit)).toBe(40);
  const profit = await reportMetrics('profit', day, locationId);
  expect(Number(profit.estimatedProfit) - Number(prior.estimatedProfit)).toBe(40);
  expect(Number(profit.inventoryAdjustment) - Number(prior.inventoryAdjustment)).toBe(-20);
  expect(Number(profit.grossProfit) - Number(prior.grossProfit)).toBe(60);
});

it('prevents combining different currencies on a drawer close', async () => {
  const loc = await db.location.create({ data: { businessId, code: 'MIX', kind: 'SHOP', name: 'New till' } });
  const day = new Date().toISOString().slice(0, 10);
  try {
    await pay('CASH_IN', '10', { locationId: loc.id });
    await db.business.update({ where: { id: businessId }, data: { baseCurrency: 'AED' } });
    await pay('CASH_IN', '10', { locationId: loc.id });
    const result = await write('/workflows/cash', {
      locationId: loc.id,
      day,
      opening: '0',
      counted: '20',
      expected: '20',
      confirm: true,
    });
    expect(result.body.error.code).toBe('CASH_MIXED_CURRENCY');
    expect(await db.cashClose.count({ where: { businessId, locationId: loc.id } })).toBe(0);
  } finally {
    await db.business.update({ where: { id: businessId }, data: { baseCurrency: 'USD' } });
  }
});

it('settles only the opening card line, preserves as-of history and rejects duplicate matches', async () => {
  const shop = await db.business.create({
    data: {
      name: 'Opening test',
      booksStartedAt: new Date(Date.now() - 172800000),
      memberships: { create: { userId, role: 'OWNER' } },
    },
  });
  const postToShop = (body: object) =>
    request(app)
      .post('/api/businesses/' + shop.id + '/books')
      .set('Cookie', 'pl_session=' + owner.token)
      .set('Origin', settings.appOrigin)
      .set('X-CSRF-Token', csrfFor(settings.key, owner.token))
      .send(body);
  try {
    await db.businessSubscription.create({
      data: { businessId: shop.id, planId, trialStartedAt: new Date(), trialEndsAt: new Date(Date.now() + 86400000) },
    });
    const opened = await postToShop({
      action: 'open',
      currency: 'USD',
      bank: '200',
      cash: '1000',
      card: '150',
      inventory: '0',
      tax: '0',
      supplier: '0',
      refund: '0',
      confirm: true,
    });
    expect(opened.status, opened.text).toBe(200);
    const entry = (await read('?pending=1', shop.id)).body.entries[0];
    const match = {
      action: 'match',
      number: entry.number,
      fee: '2',
      amount: '148',
      reference: 'Opening payout',
      confirm: true,
    };
    expect((await postToShop(match)).status).toBe(200);
    expect((await postToShop(match)).status).toBe(409);
    const historical = (await read('?to=' + yesterday, shop.id)).body;
    expect(historical.entries[0].matches).toHaveLength(0);
    const prior = (await read('?pending=1&to=' + yesterday, shop.id)).body;
    expect(prior.total).toBe(1);
    expect(prior.entries[0].resolvedLater).toBe(true);
    expect(historical.metrics.assets).toBe('1350.0000');
    expect((await read('', shop.id)).body.metrics.assets).toBe('1348.0000');
    expect((await read('?pending=1', shop.id)).body.total).toBe(0);
  } finally {
    await db.authAudit.deleteMany({ where: { businessId: shop.id } });
    await db.business.delete({ where: { id: shop.id } });
  }
});

it('removes both sides of a cancelled unmatched payment from the pending list', async () => {
  const entry = await pay('EXPENSE', '15', { method: 'TRANSFER', reference: 'Cancelled bank payment' });
  const original = await db.journalEntry.findFirstOrThrow({ where: { businessId, sourceId: entry.id } });
  await save('/workflows/payments/' + entry.id + '/reverse', {
    clientKey: randomUUID(),
    confirm: true,
    reason: 'Cancelled before clearing',
  });
  const match = {
    action: 'match',
    number: original.number,
    fee: '0',
    amount: '15',
    reference: 'Cancelled entry',
    confirm: true,
  };
  expect((await write('/books', match)).status).toBe(409);
  const outstanding = (await read('?pending=1')).body.entries;
  expect(
    outstanding.some(
      (e: { number: number; reverses: number }) => e.number === original.number || e.reverses === original.number,
    ),
  ).toBe(false);
});

it('keeps unrelated supplier credits and payables on opposite sides of the balance sheet', async () => {
  const start = (await read()).body.metrics;
  const supplier = await db.supplier.create({ data: { businessId, name: 'Credit supplier', code: 'ADV' } });
  const product = await db.product.create({
    data: { businessId, sku: 'ADV', name: 'Returned stock', unit: 'PIECE', purchasePrice: '4', sellingPrice: '9' },
  });
  const receipt = await save('/operations/purchases', {
    kind: 'RECEIPT',
    locationId,
    supplierId: supplier.id,
    documentDate: yesterday,
    clientKey: randomUUID(),
    lines: [{ productId: product.id, quantity: '10', unitCost: '4' }],
  });
  const path = '/operations/purchases/' + receipt.id + '/status';
  const pending = await save(path, { action: 'submit', revision: 0, confirm: true });
  const completed = await save(path, { action: 'confirm', revision: pending.revision, confirm: true });
  await pay('SUPPLIER_PAYMENT', '40', { sourceId: receipt.id });
  const ret = await save('/workflows/adjustments', {
    kind: 'SUPPLIER_RETURN',
    sourceId: receipt.id,
    locationId,
    clientKey: randomUUID(),
    reason: 'Supplier return after payment',
    lines: [{ productId: product.id, sourceLineId: completed.lines[0].id, quantity: '10' }],
  });
  await save('/workflows/adjustments/' + ret.id + '/status', {
    revision: ret.revision,
    action: 'confirm',
    confirm: true,
  });
  const end = (await read()).body.metrics;
  expect((await chart()).body.activity.records).toContainEqual(expect.objectContaining({
    purpose:'supplier',source:'advance',currency:'USD',amount:'40.0000',
  }));
  expect(end.assets).toEqual(start.assets);
  expect(end.liabilities).toEqual(start.liabilities);
});


it('uses the effective bank day for the match and the fee journal', async () => {
  const sourceId = randomUUID();
  const postedAt = new Date(Date.now() - 86400000);
  const card = await auth.transaction(tx => post(tx, {
    businessId, locationId, sourceId, source: 'TEST', actorId: userId, currency: 'USD', postedAt, reference: 'Terminal',
  }, { card: 150000n, cash: -150000n }));
  const match = { action:'match', number:card!.number, fee:'1', amount:'14', reference:'Bank', confirm:true, day:yesterday };
  await save('/books', match);
  const stored = await db.bankMatch.findFirstOrThrow({where:{businessId,entryNumber:card!.number}});
  expect(stored.day).toBe(yesterday);
  const entry = await db.journalEntry.findFirstOrThrow({where:{businessId,source:'SETTLEMENT',sourceId:stored.id}});
  expect(entry.day).toBe(yesterday);
  const other = await db.location.create({data:{businessId, kind:'SHOP', name:'Other shop', code:'OTHER-FEE'}});
  const today = new Date().toISOString().slice(0,10);
  expect((await reportMetrics('summary', yesterday, locationId)).expenses).toBe('1.0000');
  expect((await reportMetrics('summary', yesterday, other.id)).expenses).toBe('0.0000');
  const current = await reportMetrics('summary', today, locationId);
  await pay('EXPENSE', '2', {expenseCategory:'fees'});
  const updated = await reportMetrics('summary', today, locationId);
  expect(Number(updated.expenses) - Number(current.expenses)).toBeCloseTo(2);
  expect((await reportMetrics('summary', yesterday, locationId)).expenses).toBe('1.0000');
});

it('blocks period close until the owner posts the pending drawer shortage', async () => {
  const close = await save('/workflows/cash', {
    locationId, day: yesterday, opening: '100', expected: '100', counted: '90',
    reason: 'Ten missing after recount', confirm: true,
  });
  const command = { action: 'close', day: yesterday, confirm: true };
  expect((await write('/books', command)).body.error.code).toBe('CASH_VARIANCE_PENDING');
  const before = (await read('?to=' + yesterday)).body.metrics;
  await save('/workflows/cash/' + close.id + '/variance', {
    currency: 'USD', variance: '-10', reason: 'Reviewed shortage after recount', confirm: true,
  });
  await save('/books', command);
  const after = (await read('?to=' + yesterday)).body.metrics;
  expect(Number(after.profit)).toBe(Number(before.profit) - 10);
  expect(Number(after.assets)).toBe(Number(before.assets) - 10);
  expect(after.debit).toBe(after.credit);
});

it('reverses a pre-journal expense against capital without inflating current profit', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const legacy = await db.moneyEntry.create({ data: {
    businessId, locationId, actorId: userId, actorName: 'Book tester', kind: 'EXPENSE',
    expenseCategory: 'rent', amount: '100', currency: 'USD', method: 'TRANSFER',
    clientKey: randomUUID(), requestHash: randomBytes(32).toString('hex'),
    reason: 'Pre-opening rent', reference: 'Legacy rent', createdAt: new Date(Date.now() - 5 * 86400000),
  } });
  const before = await reportMetrics('summary', day, locationId);
  const ledger = (await read()).body.metrics;
  await save('/workflows/payments/' + legacy.id + '/reverse', {
    clientKey: randomUUID(), confirm: true, reason: 'Correct pre-opening rent',
  });
  const after = await reportMetrics('summary', day, locationId);
  expect(after.expenses).toBe(before.expenses);
  expect(after.estimatedProfit).toBe(before.estimatedProfit);
  const current = (await read()).body.metrics;
  expect(current.profit).toBe(ledger.profit);
  expect(Number(current.capital) - Number(ledger.capital)).toBe(100);
});
