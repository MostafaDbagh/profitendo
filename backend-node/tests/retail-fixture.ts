import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';
import request from 'supertest';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService, type AuthContext } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { csrfFor, encrypt, passwordHash } from '../src/auth/crypto.js';
import { resetOperationalData } from '../src/businesses/reset.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated TEST_DATABASE_URL required');
const db = createDatabase(url);
const settings = readAuthSettings({
  AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  APP_ORIGIN: 'http://localhost:3000',
});
const auth = new AuthService(db, settings);
let server: Server;
let agent: ReturnType<typeof request.agent>;
const employees: string[] = [];
let unit = 'PIECE';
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

// Each describe block can choose a different starting day. Only the application
// Date is controlled. PostgreSQL and all I/O timers continue to run normally.
export function setupRetail(
  options: { start?: string; unit?: 'LITRE' | 'PIECE' | 'KG'; trialDays?: number; booksOffset?: number } = {},
) {
  beforeEach(async () => {
    // Keep the real request budget for each simulation. An unrelated test may
    // start on an earlier date, so it needs its own server and rate window.
    const app = createApp({ CORS_ORIGINS: [settings.appOrigin] }, pino({ level: 'silent' }), async () => {}, auth);
    server = app.listen(0, '127.0.0.1');
    agent = request.agent(server);
    if (options.start) {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(options.start));
    }
    unit = options.unit ?? 'PIECE';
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
        booksStartedAt: new Date(day(options.booksOffset ?? -4)),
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
        trialEndsAt: new Date(day(options.trialDays ?? (options.start ? 40 : 2))),
      },
    });
  });

  afterEach(async () => {
    server.close();
    await resetOperationalData(auth, owner, businessId, password);
    await db.locationAssignment.deleteMany({ where: { businessId } });
    await db.location.deleteMany({ where: { businessId } });
    await db.authAudit.deleteMany({ where: { businessId } });
    await db.business.delete({ where: { id: businessId } });
    await db.authUser.deleteMany({ where: { id: { in: [userId, ...employees.splice(0)] } } });
    if (options.start) vi.useRealTimers();
  });
}
export async function advanceTo(timestamp: string) {
  vi.setSystemTime(new Date(timestamp));
  owner = await auth.transaction((tx) => auth.makeSession(tx, owner.user, true));
  await db.authSession.update({ where: { id: owner.session.id }, data: { lastSeenAt: new Date() } });
}

export async function staff(role: 'CASHIER' | 'OPERATIONS_MANAGER', permissionOverrides: Record<string, boolean> = {}) {
  const id = randomUUID();
  employees.push(id);
  const user = await db.authUser.create({
    data: {
      id,
      name: 'Retail operator',
      email: id + '@example.test',
      passwordHash: await passwordHash(password),
      emailVerifiedAt: new Date(),
      mfaSecret: encrypt(settings.key, 'JBSWY3DPEHPK3PXP', 'mfa:' + id),
    },
  });
  const { id: member } = await db.membership.create({ data: { businessId, userId: id, role, permissionOverrides } });
  await db.locationAssignment.create({ data: { businessId, membershipId: member, locationId: shop } });
  const session = await auth.transaction((tx) => auth.makeSession(tx, user, true));
  const restrict = (permissions: Record<string, boolean>) =>
    db.membership.update({ where: { id: member }, data: { permissionOverrides: permissions } });
  return { session, member, restrict };
}

afterAll(async () => {
  await db.billingPlan.delete({ where: { id: planId } });
  await db.$disconnect();
});

function api(
  path: string,
  body?: object,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete' = body ? 'post' : 'get',
  who = owner,
  tenantId = businessId,
) {
  const r = agent[method]('/api/businesses/' + tenantId + path)
    .set('Cookie', 'pl_session=' + who.token)
    .set('Origin', settings.appOrigin)
    .set('X-CSRF-Token', csrfFor(settings.key, who.token));
  return body ? r.send(body) : r;
}
async function ok(...args: Parameters<typeof api>) {
  const r = await api(...args);
  expect(r.status, day() + ' ' + args[0] + ' ' + (r.status >= 300 ? r.text : '')).toBeLessThan(300);
  return r.body;
}
const product = async (purchasePrice: string, sellingPrice = '10') =>
  (
    await ok('/products', {
      sku: randomUUID(),
      name: 'Cycle item ' + randomUUID(),
      unit,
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
const report = (view: string, locationId?: string, page = 1) =>
  ok(
    '/workflows/reports?from=' +
      day(-5) +
      '&to=' +
      day() +
      '&view=' +
      view + '&page=' + page +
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
    for (let page = 2; page <= Math.ceil(stock.total / stock.pageSize); page++) {
      const next = await report('stock', locationId, page);
      expect(next.total).toBe(stock.total);
      stock.items.push(...next.items);
    }
    expect(stock.total).toBe(stock.items.length);
    const value = stock.items.reduce(
      (sum: bigint, item: { estimatedValue: string }) => sum + units(item.estimatedValue),
      0n,
    );
    expect(units(balance(statement, 'inventory')), locationId ?? 'consolidated').toBe(value);
  }
}

export {
  db,
  day,
  userId,
  owner,
  auth,
  password,
  businessId,
  shop,
  warehouse,
  supplierId,
  api,
  ok,
  product,
  receive,
  sell,
  adjust,
  report,
  books,
  balance,
  reconcile,
};
