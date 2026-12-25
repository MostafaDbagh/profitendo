import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { passwordHash } from '../src/auth/crypto.js';
import { prepareReportBatch } from '../src/reports/delivery-worker.js';
import {
  adjust, advanceTo, api, auth, balance, businessId, db, ok, owner, product, receive,
  sell, setupRetail, shop, staff, userId,
} from './retail-fixture.js';

const start = '2025-12-30', dec = '2025-12-31', jan = '2026-01-01';
setupRetail({ start: start + 'T08:00:00Z', booksOffset: 0 });
const at = (day: string) => advanceTo(day + 'T10:00:00Z');
const url = (id: string) => '/sales/' + id + '/invoice-date';
const command = (revision: number, day = dec, time = '15:30') => ({
  revision, invoiceDate: day + 'T' + time, confirm: true, reason: 'Correct invoice after checking receipt',
});
const statement = (day: string) => ok('/books?from=' + day + '&to=' + day);
const summary = (day: string) => ok('/workflows/reports?view=summary&from=' + day + '&to=' + day);
const corrections = () => db.saleDateCorrection.findMany({ where: { businessId }, orderBy: { revision: 'asc' } });
const journals = () => db.journalEntry.findMany({
  where: { businessId, source: { in: ['SALE_DATE_OUT', 'SALE_DATE_IN'] } },
  include: { lines: true }, orderBy: { number: 'asc' },
});
async function stocked() {
  const id = await product('4', '10');
  await receive(id, '5', '4');
  await at(jan);
  return id;
}

it('preserves the invoice date and cost as of each queued report across two later changes', async () => {
  const sale = await sell(await stocked(), '1');
  const root = '/workflows/report-delivery';
  await ok(root + '/settings', {
    revision: 0, enabled: false, reportTypes: ['SALES', 'NET_PROFIT'], language: 'en',
  }, 'put');
  const queue = (date: string) => ok(root + '/send', { clientKey: randomUUID(), from: date, to: date });
  const hour = (time: string) => advanceTo(jan + 'T' + time + ':00:00Z');
  await hour('11');
  const before = await queue(jan);
  const beforeDec = await queue(dec);
  await hour('12');
  const changed = await ok(url(sale.id), command(sale.revision), 'patch');
  await hour('13');
  const between = await queue(dec);
  await hour('14');
  await ok(url(sale.id), command(changed.revision, start), 'patch');
  await hour('15');
  const after = await queue(start);
  await db.reportDelivery.updateMany({where:{businessId}, data:{availableAt:new Date(0)}});
  expect((await prepareReportBatch(db, auth.settings)).failed).toBe(0);
  for (const item of [before, beforeDec, between, after]) {
    const { sections } = await ok(root + '/' + item.id);
    const metrics = sections.flatMap((s: {metrics: unknown[]}) => s.metrics);
    expect(metrics).toContainEqual(expect.objectContaining({key:'saleCount',value:item===beforeDec?'0':'1'}));
    expect(metrics).toContainEqual(expect.objectContaining({key:'estimatedProfit',value:item===beforeDec?'$0.00':'$6.00'}));
  }
  expect((await summary(dec)).saleCount).toBe(0);
});

it('moves discounted taxable income, cost and product history twice without repeating collection or stock', async () => {
  await db.business.update({ where: { id: businessId }, data: { countryCode: 'US', salesTaxRate: '10' } });
  const productId = await stocked();
  const sale = await sell(productId, '2', { lines: [{ productId, quantity: '2', discount: '2' }] });
  expect((await ok('/sales/' + sale.id)).capabilities.editInvoiceDate).toBe(true);
  const where = { businessId, saleId: sale.id };
  const stock = () => db.stockMovement.findMany({ where: { businessId, sourceId: sale.id } });
  const before = await stock();
  expect(before).toHaveLength(1);
  const payment = await db.salePayment.findMany({ where });
  expect(payment).toHaveLength(1);
  await ok('/workflows/cash', { locationId: shop, day: jan, opening: '0', counted: '19.8', expected: '19.8', confirm: true });
  const patch = url(sale.id);
  const saved = await ok(patch, command(sale.revision), 'patch');
  expect(saved).toMatchObject({
    id: sale.id, reference: sale.reference, completedAt: sale.completedAt, payment: sale.payment,
    revision: sale.revision + 1, invoiceDate: dec + 'T15:30:00.000Z', capabilities: { editInvoiceDate: true },
  });
  const prior = await statement(dec), collected = await statement(jan);
  expect(prior.metrics).toMatchObject({ sales: '18.0000', cost: '8.0000', profit: '10.0000' });
  expect(balance(prior, 'inventory')).toBe('12.0000');
  expect(balance(prior, 'customers')).toBe('19.8000');
  expect(balance(prior, 'tax')).toBe('-1.8000');
  expect(balance(prior, 'cash')).toBe('0.0000');
  expect(collected.metrics.profit).toBe('0.0000');
  expect(balance(collected, 'customers')).toBe('0.0000');
  expect(balance(collected, 'cash')).toBe('19.8000');
  expect(await summary(dec)).toMatchObject({ estimatedProfit: '10.0000', netTax: '1.8000' });
  expect((await summary(jan)).estimatedProfit).toBe('0.0000');
  expect(await ok('/sales?from=' + dec + '&to=' + dec)).toMatchObject({
    total: 1, items: [{ id: sale.id }], salesTotals: [{ value: '19.8' }],
  });
  const movement = () => ok('/products/' + productId + '/movements?date_from=' + dec + '&date_to=' + dec);
  expect(await movement()).toMatchObject({
    opening_balance: '5.0000', closing_balance: '3.0000', reconciliation: { matches: true },
    items: [{ type: 'SALE', document_date: dec, quantity_delta: '-2.0000' }],
  });
  const second = await ok(patch, command(saved.revision, jan, '08:00'), 'patch');
  expect(second.revision).toBe(saved.revision + 1);
  expect((await statement(dec)).metrics.profit).toBe('0.0000');
  expect((await statement(jan)).metrics.profit).toBe('10.0000');
  expect(await movement()).toMatchObject({ items: [], closing_balance: '5.0000', onHand: '3.0000', reconciliation: { matches: true } });
  expect(await stock()).toEqual(before);
  expect(await db.salePayment.findMany({ where })).toEqual(payment);
  const log = await corrections();
  expect(log).toMatchObject([
    { saleId: sale.id, revision: saved.revision, previousDate: new Date(sale.completedAt), invoiceDate: new Date(saved.invoiceDate),
      actorId: userId, reason: command(sale.revision).reason },
    { saleId: sale.id, revision: second.revision, previousDate: new Date(saved.invoiceDate), invoiceDate: new Date(second.invoiceDate) },
  ]);
  const moves = await journals();
  expect(moves.map(row => [row.source, row.day])).toEqual([
    ['SALE_DATE_OUT', jan], ['SALE_DATE_IN', dec], ['SALE_DATE_OUT', dec], ['SALE_DATE_IN', jan],
  ]);
  for (const entry of moves) {
    expect(entry.lines.map(l => l.purpose)).not.toContain('cash');
    expect(entry.lines.reduce((n,l) => n + BigInt(l.amount.toFixed(4).replace('.', '')), 0n)).toBe(0n);
    expect(await ok('/books/' + entry.number + '/source')).toMatchObject({
      actor: owner.user.name, detail: command(sale.revision).reason, items: [{ sku: sale.lines[0].sku }],
    });
  }
  await expect(db.saleDateCorrection.delete({ where: { id: log[0]!.id } })).rejects.toThrow();
  await expect(db.sale.update({ where: { id: sale.id }, data: { notes: 'Changed' } })).rejects.toThrow();
  await expect(db.sale.update({ where: { id: sale.id }, data: {
    invoiceDate: new Date(dec + 'T12:00Z'), revision: { increment: 1 },
  } })).rejects.toThrow();
  expect(await corrections()).toEqual(log);
});

it('uses the original receipt timezone and avoids financial entries for time-only corrections', async () => {
  const id = await stocked();
  await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'America/New_York' } });
  const sale = await sell(id, '1');
  await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'Asia/Tokyo' } });
  const patch = url(sale.id);
  const saved = await ok(patch, command(sale.revision, dec, '23:30'), 'patch');
  expect(saved.invoiceDate).toBe(jan + 'T04:30:00.000Z');
  expect(saved.invoiceDay.slice(0, 10)).toBe(dec);
  const movements = await journals();
  expect(movements).toHaveLength(2);
  const next = await ok(patch, command(saved.revision, dec, '23:45'), 'patch');
  expect(next.invoiceDate).toBe(jan + 'T04:45:00.000Z');
  expect((await api(patch, command(next.revision, dec, '23:45'), 'patch')).body.error.code).toBe('INVOICE_UNCHANGED');
  expect(await journals()).toEqual(movements);
  expect(await corrections()).toHaveLength(2);
  expect((await summary(dec)).estimatedProfit).toBe('6.0000');
});

it('keeps an already matched split card collection on its bank date when changing a backdated receipt', async () => {
  const productId = await stocked();
  const draft = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines: [{ productId, quantity: '1' }] });
  const edit = await ok(url(draft.id), { revision: draft.revision, invoiceDate: dec + 'T11:00' }, 'patch');
  const checkout = {
    revision: edit.revision, clientKey: randomUUID(), confirm: true, expectedTotal: '10',
    payment: { method: 'CARD', received: '10', reference: 'Card slip' },
  };
  const sale = await ok('/sales/' + draft.id + '/checkout', checkout);
  const pending = await ok('/books?pending=1');
  expect(pending.entries).toMatchObject([{ source: 'SALE_PAYMENT' }]);
  await ok('/books', {
    action: 'match', number: pending.entries[0].number, day: jan, amount: '9.75', fee: '0.25', reference: 'Deposit', confirm: true,
  });
  const bank = await db.bankMatch.findMany({ where: { businessId } });
  const saved = await ok(url(sale.id), command(sale.revision, start), 'patch');
  const replay = await ok('/sales/' + draft.id + '/checkout', checkout);
  expect(replay.invoiceDate).toBe(saved.invoiceDate);
  expect(await db.bankMatch.findMany({ where: { businessId } })).toEqual(bank);
  expect((await ok('/books?pending=1')).total).toBe(0);
  expect((await statement(start)).metrics.profit).toBe('6.0000');
  expect((await statement(dec)).metrics.profit).toBe('0.0000');
  const settled = await statement(jan);
  expect(settled.metrics.profit).toBe('-0.2500');
  expect(balance(settled, 'bank')).toBe('9.7500');
  expect(balance(settled, 'card')).toBe('0.0000');
  expect(balance(settled, 'customers')).toBe('0.0000');
});

it('requires a reason and confirmation and allows only one concurrent owner correction per revision', async () => {
  const sale = await sell(await stocked(), '1');
  const patch = url(sale.id), change = command(sale.revision);
  for (const field of [{ reason: undefined }, { reason: '  ' }, { confirm: undefined }, { confirm: false }]) {
    expect((await api(patch, { ...change, ...field }, 'patch')).status).toBeGreaterThanOrEqual(400);
  }
  const attempts = await Promise.all([api(patch, change, 'patch'), api(patch, command(sale.revision, start), 'patch')]);
  expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await api(patch, change, 'patch')).status).toBe(409);
  expect(await corrections()).toHaveLength(1);
  expect(await journals()).toHaveLength(2);
});

it('checks business, assigned locations, owner status, active subscription and PIN on the revision request', async () => {
  const sale = await sell(await stocked(), '1');
  const patch = url(sale.id), change = command(sale.revision);
  const manager = await staff('OPERATIONS_MANAGER', { 'locations.all': false, 'sales.manage': true });
  expect((await ok('/sales/' + sale.id, undefined, 'get', manager.session)).capabilities.editInvoiceDate).toBeFalsy();
  expect((await api(patch, change, 'patch', manager.session)).status).toBe(403);
  expect((await api(patch, change, 'patch', owner, randomUUID())).status).toBe(403);
  await db.locationAssignment.deleteMany({ where: { businessId, membershipId: manager.member } });
  expect((await api(patch, change, 'patch', manager.session)).status).toBe(404);
  const where = { businessId };
  const { trialStartedAt, trialEndsAt } = await db.businessSubscription.findUniqueOrThrow({ where });
  await db.businessSubscription.update({ where, data: {
    trialStartedAt: new Date(Date.now() - 86400000), trialEndsAt: new Date(Date.now() - 1000),
  } });
  await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('789456') } });
  try {
    const unlock = (seconds: number) => db.authSession.update({
      where: { id: owner.session.id }, data: { ownerPinUnlockedUntil: new Date(Date.now() + seconds * 1000) },
    });
    await unlock(60);
    expect((await api(patch, change, 'patch')).body.error.code).toBe('SUBSCRIPTION_REQUIRED');
    await db.businessSubscription.update({ where, data: { trialStartedAt, trialEndsAt } });
    await unlock(-1);
    expect((await api(patch, change, 'patch')).body.error.code).toBe('OWNER_PIN_REQUIRED');
    expect(await corrections()).toHaveLength(0);
    expect(await journals()).toHaveLength(0);
    await unlock(60);
    expect((await ok(patch, change, 'patch')).invoiceDate).toBe(dec + 'T15:30:00.000Z');
  } finally {
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
    await db.businessSubscription.update({ where, data: { trialStartedAt, trialEndsAt } });
  }
});

it('refuses future and pre-opening dates and protects both sides of a year-end boundary', async () => {
  const sale = await sell(await stocked(), '1');
  const patch = url(sale.id);
  const denied = async (revision: number, date: string, code: string) => {
    expect((await api(patch, command(revision, date), 'patch')).body.error.code).toBe(code);
  };
  await denied(sale.revision, '2025-12-29', 'INVOICE_BEFORE_OPENING');
  await denied(sale.revision, '2026-01-02', 'FUTURE_INVOICE_DATE');
  const saved = await ok(patch, command(sale.revision), 'patch');
  const other = await sell(sale.lines[0].productId, '1');
  const { yearEnd } = await ok('/books?closing=1');
  expect(yearEnd.results).toEqual([{ currency: 'USD', profit: '6.0000' }]);
  await ok('/books', { action: 'closeYear', day: dec, token: yearEnd.token, confirm: true });
  await denied(saved.revision, jan, 'PERIOD_CLOSED');
  expect((await api(url(other.id), command(other.revision), 'patch')).body.error.code).toBe('PERIOD_CLOSED');
  expect(await corrections()).toHaveLength(1);
  expect((await statement(dec)).metrics.retainedEarnings).toBe('6.0000');
});

it('does not move the sale after its approved return', async () => {
  const id = await stocked();
  const sale = await sell(id, '2');
  await adjust('CUSTOMER_RETURN', { productId: id, sourceLineId: sale.lines[0].id, quantity: '1', condition: 'RESTOCK' }, sale.id);
  await at('2026-01-02');
  const later = await api(url(sale.id), command(sale.revision, '2026-01-02'), 'patch');
  expect(later.body.error.code).toBe('INVOICE_AFTER_RETURN');
  expect(await corrections()).toHaveLength(0);
  expect(await journals()).toHaveLength(0);
  expect((await ok('/sales/' + sale.id)).invoiceStatus).toBe('PARTIALLY_RETURNED');
});
