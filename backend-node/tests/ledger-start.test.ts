import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { passwordHash } from '../src/auth/crypto.js';
import { resetOperationalData } from '../src/businesses/reset.js';
import {
  advanceTo, api, auth, balance, businessId, db, ok, owner, password, product, receive,
  sell, setupRetail, shop, staff, userId,
} from './retail-fixture.js';

const original = '2025-12-14', earlier = '2025-12-03', before = '2025-12-02';
setupRetail({ start: original + 'T09:00:00Z', booksOffset: 0 });
const confirm = (day = earlier, expectedStart = original) => ({
  action: 'confirmStart', day, expectedStart, confirm: true,
});
const opening = {
  action: 'open', currency: 'USD', cash: '100', bank: '0', inventory: '0', supplier: '0',
  refund: '0', card: '0', tax: '0', confirm: true,
};
const audit = () => db.authAudit.findMany({ where: { businessId, action: 'books.confirmStart' } });
async function checkStart(start: string, startConfirmed: boolean) {
  for (const path of ['/accounts', '/books?closing=1']) {
    expect(await ok(path)).toMatchObject({ start, startConfirmed });
  }
}

it('allows a previously blocked invoice correction without redating old postings, collection or stock', async () => {
  await ok('/books', opening);
  const id = await product('4', '10');
  await receive(id, '5', '4');
  const sale = await sell(id, '1');
  const path = '/sales/' + sale.id + '/invoice-date';
  const edit = {
    revision: sale.revision, invoiceDate: earlier + 'T13:16', reason: 'Original receipt date', confirm: true,
  };
  const payments = () => db.salePayment.findMany({ where: { businessId, saleId: sale.id } });
  const stock = () => db.stockMovement.findMany({ where: { businessId, sourceId: sale.id } });
  const journals = () => db.journalEntry.findMany({
    where: { businessId }, orderBy: { number: 'asc' }, include: { lines: { orderBy: { purpose: 'asc' } } },
  });
  const receipt = await payments(), movement = await stock(), entries = await journals();
  expect(receipt).toHaveLength(1);
  expect(movement).toHaveLength(1);
  await checkStart(original, false);
  expect((await api(path, edit, 'patch')).body.error.code).toBe('INVOICE_BEFORE_OPENING');

  await ok('/books', confirm());
  await checkStart(earlier, true);
  expect(await audit()).toMatchObject([{ userId, changes: { previous: original, day: earlier } }]);
  expect(await db.business.findUniqueOrThrow({ where: { id: businessId } })).toMatchObject({
    booksStartedAt: new Date(original),
  });
  expect(await journals()).toEqual(entries);
  expect((await ok('/books')).canOpen).toBe(false);
  expect((await api('/books', opening)).status).toBe(409);
  expect((await api(path, { ...edit, invoiceDate: before + 'T23:59' }, 'patch')).body.error.code)
    .toBe('INVOICE_BEFORE_OPENING');

  const saved = await ok(path, edit, 'patch');
  expect(saved).toMatchObject({ invoiceDate: earlier + 'T13:16:00.000Z', completedAt: sale.completedAt });
  expect((await journals()).slice(entries.length)).toMatchObject([
    { source: 'SALE_DATE_OUT', day: original }, { source: 'SALE_DATE_IN', day: earlier },
  ]);
  expect(await payments()).toEqual(receipt);
  expect(await stock()).toEqual(movement);
  const prior = await ok('/books?from=' + earlier + '&to=' + earlier);
  expect(prior.metrics.profit).toBe('6.0000');
  expect(balance(prior, 'cash')).toBe('0.0000');
  expect(balance(await ok('/books'), 'cash')).toBe('110.0000');
  // The old invoice day must also be compared to the newly confirmed boundary.
  await ok(path, { ...edit, revision: saved.revision, invoiceDate: earlier + 'T13:17' }, 'patch');
});

it('posts new opening balances on the chosen local day and excludes opening events from a previous reset', async () => {
  await db.business.update({ where: { id: businessId }, data: {
    timezone: 'America/New_York', booksNeedsOpening: true,
  } });
  await db.authAudit.create({ data: {
    businessId, userId, action: 'books.open', createdAt: new Date('2025-12-10T12:00:00Z'),
  } });
  const localStart = '2025-12-13'; // UTC midnight on the 14th is still the 13th in New York.
  await checkStart(localStart, false);
  await ok('/books', confirm(earlier, localStart));
  expect(await ok('/books')).toMatchObject({ start: earlier, canOpen: true, needsOpening: true });
  for (const stale of [opening, { ...opening, expectedStart: localStart }]) {
    expect((await api('/books', stale)).body.error.code).toBe('REVISION_CONFLICT');
  }
  await ok('/books', { ...opening, expectedStart: earlier });
  expect(await db.journalEntry.findMany({ where: { businessId } })).toMatchObject([
    { day: earlier, source: 'INITIAL' },
  ]);
  expect(balance(await ok('/books?to=' + earlier), 'cash')).toBe('100.0000');
  expect(await ok('/books')).toMatchObject({ canOpen: false, needsOpening: false });
});

it('rejects invalid, unconfirmed, stale, future and history-hiding changes without consuming the confirmation', async () => {
  await ok('/books', opening);
  await advanceTo('2025-12-17T09:00:00Z');
  for (const invalid of [
    { ...confirm(), confirm: false }, { ...confirm(), confirm: undefined }, { ...confirm(), expectedStart: undefined },
    confirm(earlier, before), confirm('0000-01-01'), confirm('2025-02-29'), confirm('2025-12-18'), confirm('2025-12-15'),
  ]) {
    const response = await api('/books', invalid);
    expect([409, 422], JSON.stringify(invalid)).toContain(response.status);
  }
  await checkStart(original, false);
  expect(await audit()).toHaveLength(0);
  await ok('/books', confirm(original));
  await checkStart(original, true);
  for (const day of [earlier, original]) {
    expect((await api('/books', confirm(day))).body.error.code).toBe('BOOKS_START_LOCKED');
  }
  for (const booksStartDay of [earlier, null]) {
    await expect(db.business.update({ where: { id: businessId }, data: { booksStartDay } })).rejects.toThrow();
  }
  await checkStart(original, true);
  expect(await audit()).toHaveLength(1);
});

it('uses the earlier clock when moving forward and keeps a new sale possible after midnight', async () => {
  await advanceTo('2025-12-16T21:30:00Z');
  await db.business.update({
    where: { id: businessId }, data: { timezone: 'Asia/Dubai', reportingTimezone: 'UTC' },
  });
  expect(await ok('/accounts')).toMatchObject({ start: original, latestStart: '2025-12-16' });
  expect((await api('/books', confirm('2025-12-17'))).status).toBe(422);
  await ok('/books', confirm('2025-12-16'));
  await checkStart('2025-12-16', true);
  await ok('/books', { ...opening, expectedStart: '2025-12-16' });
  expect(await db.journalEntry.findFirst({ where: { businessId, source: 'INITIAL' } }))
    .toMatchObject({ day: '2025-12-16' });
  const item = await product('3', '9');
  await receive(item, '2', '3');
  expect((await sell(item, '1')).invoiceDay).toContain('2025-12-16');
  const { revision } = await db.business.findUniqueOrThrow({ where: { id: businessId } });
  await ok('', { revision, reportingTimezone: 'America/New_York' }, 'patch');
  await checkStart('2025-12-16', true);
});

it('does not let a clock change put today before the confirmed day', async () => {
  const { revision } = await db.business.findUniqueOrThrow({ where: { id: businessId } });
  await ok('/books', confirm(original));
  for (const field of ['timezone', 'reportingTimezone']) {
    expect((await api('', { revision, [field]: 'Pacific/Honolulu' }, 'patch')).body.error.code)
      .toBe('TIMEZONE_BEFORE_LEDGER_START');
  }
  await checkStart(original, true);
});

it('honors period locks and applies the new boundary to drawer variances and period closes', async () => {
  await advanceTo('2025-12-17T09:00:00Z');
  const close = (day: string) => ({ action: 'close', day, confirm: true });
  await ok('/books', close(original));
  expect([409, 422]).toContain((await api('/books', confirm())).status);
  const { closedThrough, reopenToken, startConfirmed } = await ok('/books?closing=1');
  expect({ closedThrough, startConfirmed }).toEqual({ closedThrough: original, startConfirmed: false });
  await ok('/books', {
    action: 'reopen', day: original, reopenToken, reason: 'Review starting date', confirm: true,
  });
  const drawer = '/workflows/cash?locationId=' + shop + '&day=' + earlier;
  expect((await ok(drawer)).varianceLocked).toBe(true);
  await ok('/books', confirm());
  expect((await ok(drawer)).varianceLocked).toBe(false);
  const { id } = await ok('/workflows/cash', {
    locationId: shop, day: earlier, opening: '10', counted: '9', expected: '10',
    reason: 'One short after recount', confirm: true,
  });
  expect((await api('/books', close(earlier))).body.error.code).toBe('CASH_VARIANCE_PENDING');
  await ok('/workflows/cash/' + id + '/variance', {
    currency: 'USD', variance: '-1', reason: 'Reviewed drawer shortage', confirm: true,
  });
  expect((await api('/books', close(before))).body.error.code).toBe('INVALID_PERIOD');
  await ok('/books', close(earlier));
  expect((await ok(drawer)).varianceLocked).toBe(true);
});

it('commits only one concurrent owner request and retains the lock across operational reset', async () => {
  const days = [earlier, before];
  const results = await Promise.all(days.map(day => api('/books', confirm(day))));
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  expect(results.find(r => r.status === 409)!.body.error.code).toBe('BOOKS_START_LOCKED');
  const winner = days[results.findIndex(r => r.status === 200)]!;
  await checkStart(winner, true);
  await advanceTo('2025-12-15T09:00:00Z');
  await resetOperationalData(auth, owner, businessId, password);
  await checkStart(winner, true);
  expect((await api('/books', confirm(original, winner))).body.error.code).toBe('BOOKS_START_LOCKED');
  expect(await audit()).toMatchObject([{ userId, changes: { day: winner } }]);
});

it('does not expose or consume the choice on Starter, and honors it on Growth and Pro', async () => {
  const { planId } = await db.businessSubscription.findUniqueOrThrow({ where: { businessId } });
  const tier = (value: string) => db.billingPlan.update({ where: { id: planId }, data: { tier: value } });
  try {
    await tier('STARTER');
    expect(await ok('/accounts')).not.toHaveProperty('latestStart');
    expect((await api('/books', confirm())).body.error.code).toBe('PLAN_FEATURE_REQUIRED');
    expect(await audit()).toHaveLength(0);
    await tier('GROWTH');
    await checkStart(original, false);
    await ok('/books', confirm());
  } finally {
    await tier('PRO');
  }
  await checkStart(earlier, true);
  expect((await api('/books', confirm(before, earlier))).body.error.code).toBe('BOOKS_START_LOCKED');
});

it('requires tenant ownership, an active subscription and the owner PIN before consuming the choice', async () => {
  const manager = await staff('OPERATIONS_MANAGER', {
    'reports.view': true, 'payments.view': true, 'catalogue.cost': true, 'locations.all': true,
  });
  expect((await api('/books', confirm(), 'post', manager.session)).status).toBe(403);
  expect((await api('/books', confirm(), 'post', owner, randomUUID())).status).toBe(403);
  const where = { businessId };
  const { trialStartedAt, trialEndsAt } = await db.businessSubscription.findUniqueOrThrow({ where });
  try {
    await db.businessSubscription.update({ where, data: {
      trialStartedAt: new Date(Date.now() - 86400000), trialEndsAt: new Date(Date.now() - 1000),
    } });
    expect((await api('/books', confirm())).body.error.code).toBe('SUBSCRIPTION_REQUIRED');
    await db.businessSubscription.update({ where, data: { trialStartedAt, trialEndsAt } });
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('789456') } });
    expect((await api('/books', confirm())).body.error.code).toBe('OWNER_PIN_REQUIRED');
    expect(await audit()).toHaveLength(0);
  } finally {
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
    await db.businessSubscription.update({ where, data: { trialStartedAt, trialEndsAt } });
  }
  await ok('/books', confirm());
});
