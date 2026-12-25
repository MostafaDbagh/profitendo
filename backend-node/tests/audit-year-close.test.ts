import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { post } from '../src/books/post.js';
import { checkCycleLedger } from './cycle-ledger.js';
import {
  adjust, advanceTo, api, auth, balance, businessId, db, ok, owner, product, receive, sell,
  setupRetail, shop, staff, userId, warehouse,
} from './retail-fixture.js';

const end = '2025-12-31';
const january = '2026-01-01';
setupRetail({ start: '2025-12-30T09:00:00Z', booksOffset: 0, trialDays: 450 });

const at = (day: string) => advanceTo(day + 'T10:00:00Z');
const preview = () => ok('/books?closing=1');
const year = (suffix = '') => ok('/books?from=2025-12-30&to=' + end + suffix);
const lock = (day: string) => ok('/books', { action: 'close', day, confirm: true });
const reopen = (day: string, reopenToken?: string) =>
  ({ action: 'reopen', day, reason: 'Review outstanding invoices', confirm: true, reopenToken });
const closeCount = () => db.journalEntry.count({ where: { businessId, source: 'YEAR_CLOSE' } });
const annual = async (profit: string, day = end) => {
  const { yearEnd } = await preview();
  expect(yearEnd).toMatchObject({ day, results: [{ currency: 'USD', profit }], token: expect.any(String) });
  return { action: 'closeYear', day, token: yearEnd.token as string, confirm: true };
};
const expense = (amount: string) => ok('/workflows/payments', {
  clientKey: randomUUID(), kind: 'EXPENSE', amount, method: 'TRANSFER', locationId: shop,
  expenseCategory: 'utilities', reason: 'Electricity bill', reference: 'Power company', confirm: true,
});
type Entry = { source: string; number: number; lines: { purpose: string; amount: string }[] };
const amounts = (e: Entry) => Object.fromEntries(e.lines.map(l => [l.purpose, l.amount]));

it('clears trading accounts into equity without changing tax, stock, income or the next year’s profit', async () => {
  await db.business.update({ where: { id: businessId }, data: { countryCode: 'US', salesTaxRate: '5' } });
  await ok('/books', {
    action: 'open', currency: 'USD', cash: '100', bank: '0', card: '0', inventory: '0',
    supplier: '0', tax: '0', refund: '0', confirm: true,
  });
  const id = await product('4', '15');
  // Catalogue value $40 on a $50 receipt. The $2 late credit is separate income.
  const receipt = await receive(id, '10', '5');
  await ok('/operations/purchases/' + receipt.id + '/discounts', {
    revision: receipt.revision, amount: '2', reason: 'Year-end rebate', confirm: true,
  });
  await at(end);
  await sell(id, '6', { lines: [{ productId: id, quantity: '6', discount: '3' }] });
  await adjust('DAMAGE', { productId: id, quantity: '1' });
  for (const [kind, amount, expenseCategory] of [['EXPENSE', '5', 'rent'], ['CASH_OUT', '2']]) {
    await ok('/workflows/payments', {
      kind, amount, expenseCategory, method: 'CASH', locationId: shop, clientKey: randomUUID(),
      reason: 'End of year payment', confirm: true,
    });
  }
  expect((await preview()).yearEnd).toBeNull();
  await at(january);
  const unclosed = await annual('46.0000');
  expect((await api('/books', unclosed)).body.error.code).toBe('CASH_CLOSE_REQUIRED');
  expect(await closeCount()).toBe(0);
  await ok('/workflows/cash', {
    locationId: shop, day: end, opening: '100', counted: '184.35', expected: '184.35', confirm: true,
  });
  const summary = () => ok('/workflows/reports?view=summary&from=2025-12-30&to=' + end);
  const prior = await summary();
  expect(prior).toMatchObject({ estimatedProfit: '46.0000', netTax: '4.3500' });
  const command = await annual('46.0000');
  await ok('/books', command);
  const after = await year();
  checkCycleLedger(after);
  expect(after).toMatchObject({ closedThrough: end, metrics: {
    sales: '87.0000', cost: '24.0000', expenses: '5.0000', adjustments: '14.0000',
    purchaseDiscounts: '2.0000', profit: '46.0000', earnings: '46.0000', openEarnings: '0.0000',
    retainedEarnings: '46.0000', assets: '196.3500', liabilities: '52.3500', equity: '144.0000',
  } });
  const closing = after.entries.find((e: Entry) => e.source === 'YEAR_CLOSE');
  expect(closing).toMatchObject({ day: end, locationId: shop, currency: 'USD' });
  expect(amounts(closing)).toEqual({
    sales: '90.0000', returns: '-3.0000', cost: '-24.0000', damage: '-4.0000', variance: '-10.0000',
    rent: '-5.0000', purchasediscount: '2.0000', retained: '-46.0000',
  });
  for (const purpose of ['sales', 'returns', 'cost', 'damage', 'variance', 'rent', 'purchasediscount'])
    expect(balance(after, purpose), purpose).toBe('0.0000');
  for (const [purpose, amount] of Object.entries({
    cash: '184.3500', inventory: '12.0000', supplier: '-48.0000', tax: '-4.3500',
    capital: '-100.0000', drawings: '2.0000', retained: '-46.0000',
  })) expect(balance(after, purpose), purpose).toBe(amount);
  expect((await year('&account=retained')).entries).toMatchObject([{ number: closing.number, running: '-46.0000' }]);
  expect((await year('&account=sales')).entries.at(-1).running).toBe('0.0000');
  await ok('/books/' + closing.number + '/source');
  expect(await db.chartAccount.findFirst({ where: { businessId, purpose: 'retained' } }))
    .toMatchObject({ category: 'equity', nature: 'credit' });
  expect(await summary()).toEqual(prior);
  expect((await preview()).yearEnd).toBeNull();
  expect((await api('/books', command)).body.error.code).toBe('YEAR_CLOSE_CHANGED');
  expect(await closeCount()).toBe(1);
  const next = () => ok('/books?from=' + january + '&to=' + january);
  checkCycleLedger(await next(), after);
  await sell(id, '1');
  const trading = await next();
  checkCycleLedger(trading, after);
  expect(trading.metrics).toMatchObject({
    profit: '11.0000', openEarnings: '11.0000', retainedEarnings: '46.0000', earnings: '57.0000',
  });
  expect((await year()).trial).toEqual(after.trial);
  expect((await ok('/books')).metrics.profit).toBe('57.0000');
}, 20000);

it('closes a break-even sale even though there is no amount to post to retained earnings', async () => {
  const id = await product('5', '5');
  await receive(id, '1', '5');
  await at(end);
  await sell(id, '1');
  await ok('/workflows/cash', { locationId: shop, day: end, opening: '0', expected: '5', counted: '5', confirm: true });
  await at(january);
  await lock(end);
  expect(await closeCount()).toBe(0);
  await ok('/books', await annual('0.0000'));
  const statement = await year();
  checkCycleLedger(statement);
  const closing = statement.entries.filter((e: Entry) => e.source === 'YEAR_CLOSE');
  expect(closing).toHaveLength(1);
  expect(amounts(closing[0])).toEqual({ sales: '5.0000', cost: '-5.0000' });
  expect(statement.metrics).toMatchObject({ sales: '5.0000', cost: '5.0000', profit: '0.0000' });
  expect((await preview()).yearEnd).toBeNull();
});

it('posts opposite branch results and a separate foreign currency loss without netting their lines', async () => {
  // A legacy ledger may contain several currencies, even after the base currency is locked.
  await auth.transaction(async tx => {
    for (const [locationId, currency, values] of [
      [shop, 'USD', { cash: 150000n, sales: -150000n }],
      [warehouse, 'USD', { cash: -150000n, transport: 150000n }],
      [warehouse, 'KWD', { cash: -120n, fees: 120n }],
    ] as const) {
      await post(tx, { businessId, actorId: userId, currency, locationId, sourceId: randomUUID(),
        reference: 'Legacy balance', source: 'TEST', postedAt: new Date() }, values);
    }
  });
  await at(january);
  const { yearEnd } = await preview();
  expect(yearEnd.results).toHaveLength(2);
  expect(yearEnd.results).toEqual(expect.arrayContaining([
    { currency: 'KWD', profit: '-0.0120' }, { currency: 'USD', profit: '0.0000' },
  ]));
  await ok('/books', { action: 'closeYear', day: end, token: yearEnd.token, confirm: true });
  expect(await closeCount()).toBe(3);
  for (const [currency, locationId, profit, retained] of [
    ['USD', shop, '15.0000', '-15.0000'], ['USD', warehouse, '-15.0000', '15.0000'],
    ['KWD', warehouse, '-0.0120', '0.0120'],
  ] as const) {
    const branch = await year('&currency=' + currency + '&locationId=' + locationId);
    checkCycleLedger(branch);
    expect(branch.metrics).toMatchObject({ profit, retainedEarnings: profit, openEarnings: '0.0000', equity: profit });
    expect(balance(branch, 'retained')).toBe(retained);
    expect(branch.entries.filter((e: Entry) => e.source === 'YEAR_CLOSE')).toHaveLength(1);
  }
  expect((await year()).metrics.equity).toBe('0.0000');
  expect((await preview()).yearEnd).toBeNull();
});

it('backfills two years behind a later lock, reverses each original exactly once and permits reclose', async () => {
  await expense('10');
  await at(january);
  await expense('25');
  await at('2027-02-01');
  const second = '2026-12-31', last = '2027-01-31';
  await lock(last);
  await ok('/books', await annual('-10.0000'));
  expect((await preview()).closedThrough).toBe(last);
  expect((await ok('/books')).metrics).toMatchObject({
    retainedEarnings: '-10.0000', openEarnings: '-25.0000', earnings: '-35.0000',
  });
  await ok('/books', await annual('-25.0000', second));
  const status = await preview();
  expect(status.closedThrough).toBe(last);
  expect(status.yearEnd).toBeNull();
  expect(status.reopenYearEnds.sort()).toEqual([end, second]);
  expect((await year()).metrics.retainedEarnings).toBe('-10.0000');
  expect((await ok('/books?from=' + january + '&to=' + second)).metrics).toMatchObject({
    profit: '-25.0000', retainedEarnings: '-35.0000', openEarnings: '0.0000',
  });
  await ok('/books', reopen(last, status.reopenToken));
  const restored = await ok('/books');
  checkCycleLedger(restored);
  expect(restored.closedThrough).toBeNull();
  expect(restored.metrics).toMatchObject({ profit: '-35.0000', earnings: '-35.0000' });
  expect(balance(restored, 'retained')).toBe('0.0000');
  expect(balance(restored, 'utilities')).toBe('35.0000');
  const originals = restored.entries.filter((e: Entry) => e.source === 'YEAR_CLOSE');
  expect(originals).toHaveLength(2);
  for (const original of originals) {
    const inverse = restored.entries.filter((e: { reverses: number }) => e.reverses === original.number);
    expect(inverse).toMatchObject([{ source: 'YEAR_REOPEN', day: original.day, locationId: original.locationId }]);
    expect(amounts(inverse[0])).toEqual({ retained: '-' + amounts(original).retained, utilities: amounts(original).retained });
    await ok('/books/' + inverse[0].number + '/source');
  }
  await ok('/books', await annual('-10.0000'));
  await ok('/books', await annual('-25.0000', second));
  expect((await ok('/books')).metrics).toMatchObject({
    retainedEarnings: '-35.0000', openEarnings: '0.0000', profit: '-35.0000', equity: '-35.0000',
  });
  const latest = await preview();
  expect(latest.reopenYearEnds).toEqual([second]);
  await ok('/books', reopen(second, latest.reopenToken));
  expect((await preview()).closedThrough).toBe(end);
  expect((await year()).metrics.retainedEarnings).toBe('-10.0000');
});

it('rechecks the exact closing entries before reopening and preserves a custom equity code', async () => {
  await db.chartAccount.create({ data: {
    businessId, code: '3030', name: 'Owner reserve', category: 'equity', nature: 'credit',
  } });
  await expense('9.50');
  await at('2026-02-01');
  await lock(end);
  const ordinary = await preview();
  expect(ordinary).toMatchObject({ reopenToken: expect.any(String), reopenYearEnds: [] });
  await ok('/books', await annual('-9.5000'));
  const old = await preview();
  expect(old.reopenToken).toEqual(expect.any(String));
  expect((await api('/books', reopen(end, ordinary.reopenToken))).body.error.code).toBe('YEAR_CLOSE_CHANGED');
  expect((await api('/books', reopen(end))).body.error.code).toBe('YEAR_CLOSE_CHANGED');
  await ok('/books', reopen(end, old.reopenToken));
  await ok('/books', await annual('-9.5000'));
  const fresh = await preview();
  expect(fresh.reopenToken).not.toBe(old.reopenToken);
  expect((await api('/books', reopen(end, old.reopenToken))).body.error.code).toBe('YEAR_CLOSE_CHANGED');
  // A subsequent ordinary lock can be reopened without undoing the preceding annual close.
  await lock('2026-01-31');
  const next = await preview();
  expect(next).toMatchObject({ reopenToken: expect.any(String), reopenYearEnds: [] });
  await ok('/books', reopen('2026-01-31', next.reopenToken));
  expect(await preview()).toMatchObject({ closedThrough: end, reopenYearEnds: [end], yearEnd: null });
  expect(await db.journalEntry.count({ where: { businessId, source: 'YEAR_REOPEN' } })).toBe(1);
  expect(balance(await year(), 'retained')).toBe('9.5000');
  expect(await db.chartAccount.findFirst({ where: { businessId, code: '3030' } }))
    .toMatchObject({ name: 'Owner reserve', purpose: null });
  expect(await db.chartAccount.count({ where: { businessId, purpose: 'retained' } })).toBe(1);
});

it('binds each ordinary reopening to one lock even with identical dates and tied audit timestamps', async () => {
  const jan = '2026-01-31';
  await expense('7.05');
  await at('2026-02-02');
  const history = { businessId, action: { in: ['books.close', 'books.reopen'] } };
  const tieTimestamps = () => db.authAudit.updateMany({ where: history, data: { createdAt: new Date() } });
  await ok('/books', await annual('-7.0500'));
  await lock(jan);
  await tieTimestamps();
  const initial = await preview();
  expect(initial).toMatchObject({ closedThrough: jan, reopenToken: expect.any(String), reopenYearEnds: [] });
  const old = reopen(jan, initial.reopenToken);
  expect((await api('/books', reopen(jan))).status).toBe(409);
  expect((await api('/books', { ...old, reopenToken: null })).status).toBe(409);
  await ok('/books', old);
  expect((await preview()).closedThrough).toBe(end);

  // The same boundaries and annual entries still describe a different lock.
  await lock(jan);
  await tieTimestamps();
  const replacement = await preview();
  expect(replacement.reopenToken).not.toBe(initial.reopenToken);
  expect((await api('/books', old)).status).toBe(409);
  expect((await preview()).closedThrough).toBe(jan);
  await ok('/books', reopen(jan, replacement.reopenToken));
  const december = await preview();
  expect(december.closedThrough).toBe(end);
  await ok('/books', reopen(end, december.reopenToken));

  // A January-only approval must not remove a new December–January lock.
  await lock(jan);
  await tieTimestamps();
  const widened = await preview();
  expect((await api('/books', old)).status).toBe(409);
  expect((await preview()).closedThrough).toBe(jan);
  const request = reopen(jan, widened.reopenToken);
  const attempts = await Promise.all([api('/books', request), api('/books', request)]);
  expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await preview()).toMatchObject({ closedThrough: null, reopenToken: null });
  const events = await db.authAudit.findMany({ where: history });
  const ids = events.filter(event => event.action === 'books.close').map(event => event.id);
  const targets = events.filter(event => event.action === 'books.reopen').map(event => event.targetId);
  expect(ids).toHaveLength(4);
  expect(targets.sort()).toEqual(ids.sort());
});

it('accepts only one of a catch-up year close and a concurrent reopening of the same period', async () => {
  await expense('7.05');
  await at('2026-02-02');
  await lock('2025-12-30');
  await lock('2026-01-31');
  const { yearEnd, reopenToken } = await preview();
  const [closing, reopening] = await Promise.all([
    api('/books', { action: 'closeYear', day: end, token: yearEnd.token, confirm: true }),
    api('/books', reopen('2026-01-31', reopenToken)),
  ]);
  expect([closing.status, reopening.status].sort()).toEqual([200, 409]);
  const closed = closing.status === 200;
  expect(await preview()).toMatchObject({
    closedThrough: closed ? '2026-01-31' : '2025-12-30',
    reopenYearEnds: closed ? [end] : [],
    metrics: { earnings: '-7.0500' },
  });
  expect(await closeCount()).toBe(closed ? 1 : 0);
});

it('uses a fresh preview, checks access at posting and rejects the losing simultaneous confirmation', async () => {
  await expense('4');
  await at(january);
  const stale = await annual('-4.0000');
  const tampered = stale.token.replace(/^./, char => char === '0' ? '1' : '0');
  expect((await api('/books', { ...stale, token: tampered })).body.error.code).toBe('YEAR_CLOSE_CHANGED');
  expect((await api('/books', { ...stale, confirm: false })).status).toBe(422);
  expect((await api('/books', { ...stale, day: '2026-12-31' })).status).toBeGreaterThanOrEqual(400);
  const manager = await staff('OPERATIONS_MANAGER');
  expect((await api('/books', stale, 'post', manager.session)).status).toBe(403);
  expect((await api('/books', stale, 'post', owner, randomUUID())).status).toBe(403);
  const { planId } = await db.businessSubscription.findUniqueOrThrow({ where: { businessId } });
  const tier = (tier: string) => db.billingPlan.update({ where: { id: planId }, data: { tier } });
  try {
    await tier('STARTER');
    expect((await api('/books', stale)).body.error.code).toBe('PLAN_FEATURE_REQUIRED');
    await tier('GROWTH');
    await auth.transaction(tx => post(tx, {
      businessId, locationId: shop, actorId: userId, sourceId: randomUUID(), source: 'TEST',
      reference: 'Late adjustment', currency: 'USD', postedAt: new Date(end + 'T20:00:00Z'),
    }, { fees: 100n, bank: -100n }));
    expect((await api('/books', stale)).body.error.code).toBe('YEAR_CLOSE_CHANGED');
    expect(await closeCount()).toBe(0);
    const command = await annual('-4.0100');
    const attempts = await Promise.all([api('/books', command), api('/books', command)]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await closeCount()).toBe(1);
    expect((await year()).metrics).toMatchObject({ profit: '-4.0100', retainedEarnings: '-4.0100' });
    const log = await ok('/audit', undefined, 'get', manager.session);
    const event = log.items.find((row: { action: string }) => row.action === 'books.closeYear');
    expect(event.changes).toEqual({ day: end, entries: [expect.any(Number)] });
  } finally {
    await tier('PRO');
  }
});

it('waits for both local clocks and refuses a pending cash difference before transferring a loss', async () => {
  await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'America/New_York' } });
  await expense('15');
  await at(end);
  const drawer = await ok('/workflows/cash', {
    locationId: shop, day: end, opening: '50', counted: '49', expected: '50',
    reason: 'Missing one dollar', confirm: true,
  });
  await advanceTo(january + 'T04:59:00Z');
  expect((await preview()).yearEnd).toBeNull();
  await advanceTo(january + 'T05:01:00Z');
  expect((await api('/books', await annual('-15.0000'))).body.error.code).toBe('CASH_VARIANCE_PENDING');
  await ok('/workflows/cash/' + drawer.id + '/variance', {
    currency: 'USD', variance: '-1', reason: 'Recount confirmed shortage', confirm: true,
  });
  await ok('/books', await annual('-16.0000'));
  const statement = await year();
  expect(balance(statement, 'cashvariance')).toBe('0.0000');
  expect(balance(statement, 'retained')).toBe('16.0000');
  expect(statement.metrics).toMatchObject({ expenses: '16.0000', earnings: '-16.0000', profit: '-16.0000' });
});
