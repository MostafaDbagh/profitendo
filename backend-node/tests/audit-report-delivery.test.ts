import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { queueDailyReports } from '../src/reports/daily.js';
import { prepareReportBatch } from '../src/reports/delivery-worker.js';
import {
  advanceTo, api, auth, businessId, db, ok, product, receive, sell, setupRetail, shop, staff, userId,
} from './retail-fixture.js';

const day = '2026-11-01';
const path = '/workflows/report-delivery';
const reports = '/workflows/reports?from=' + day + '&to=' + day + '&view=';
setupRetail({ start: day + 'T12:00:00Z' });

// Make the local worker eligible regardless of the PostgreSQL host clock.
// Only prepare encrypted snapshots in the test database. No SMTP worker runs.
async function prepare() {
  await db.reportDelivery.updateMany({ where: { businessId }, data: { availableAt: new Date(0) } });
  expect((await prepareReportBatch(db, auth.settings)).failed).toBe(0);
}

it('waits for the second clock after a 25-hour day and excludes a subsequent backdated sale from the queued snapshot', async () => {
  await db.business.update({ where: { id: businessId }, data: { timezone: 'UTC', reportingTimezone: 'America/New_York' } });
  const { planId } = await db.businessSubscription.findUniqueOrThrow({ where: { businessId } });
  await db.manualSubscriptionPayment.create({ data: {
    businessId, planId, actorId: userId, requestKey: randomUUID(), reference: randomUUID(),
    currency: 'USD', amountMinor: 999, method: 'CASH', paidAt: new Date(),
    startsAt: new Date('2026-10-31'), endsAt: new Date('2026-11-04'),
  } });
  try {
    const id = await product('4');
    await receive(id, '2', '4');
    await sell(id, '1');
    await ok('/workflows/cash', {
      locationId: shop, day, opening: '0', expected: '10', counted: '10', confirm: true,
    });
    await ok(path + '/settings', { revision: 0, enabled: true, reportTypes: ['SALES', 'CASH'], language: 'en' }, 'put');
    const where = { businessId, requestKey: 'daily:' + day };
    await advanceTo('2026-11-02T04:59:59Z');
    await queueDailyReports(db);
    expect(await db.reportDelivery.count({ where })).toBe(0);
    await advanceTo('2026-11-02T05:00:00Z');
    await Promise.all([queueDailyReports(db), queueDailyReports(db)]);
    const rows = await db.reportDelivery.findMany({ where });
    expect(rows).toMatchObject([{
      automatic: true, timezone: 'America/New_York', cashTimezone: 'UTC',
      periodStart: new Date('2026-11-01T04:00:00Z'), periodEnd: new Date('2026-11-02T05:00:00Z'),
    }]);
    await advanceTo('2026-11-02T05:05:00Z');
    const sale = await ok('/sales', {
      clientKey: randomUUID(), locationId: shop, lines: [{ productId: id, quantity: '1' }],
    });
    const route = '/sales/' + sale.id;
    const edit = await ok(route + '/invoice-date', { revision: 0, invoiceDate: day + 'T23:55' }, 'patch');
    await ok(route + '/checkout', {
      clientKey: randomUUID(), revision: edit.revision, confirm: true, expectedTotal: '10',
      payment: { method: 'CASH', received: '10' },
    });
    expect(await ok(reports + 'summary')).toMatchObject({ saleCount: 2, sales: '20.0000' });
    await prepare();
    const snapshot = await ok(path + '/' + rows[0]!.id);
    expect(snapshot.sections[0].metrics).toContainEqual(expect.objectContaining({ key: 'sales', value: '$10.00' }));
    expect(snapshot.sections[1].metrics).toContainEqual(expect.objectContaining({ key: 'counted', value: '$10.00' }));
    expect(await db.authMail.count({ where: { reportId: rows[0]!.id } })).toBe(1);
  } finally {
    await db.manualSubscriptionPayment.deleteMany({ where: { businessId } });
  }
});

it('revokes a delegated report after preparation and cancels the second queued copy when the branch is unassigned', async () => {
  const { session, member } = await staff('OPERATIONS_MANAGER', { 'locations.all': false });
  await ok(path + '/settings', { revision: 0, enabled: false, reportTypes: ['SALES'], language: 'en' }, 'put', session);
  const request = () => ok(path + '/send', { clientKey: randomUUID(), from: day, to: day, locationId: shop }, 'post', session);
  const ready = await request();
  await prepare();
  const detail = path + '/' + ready.id;
  expect((await ok(detail, undefined, 'get', session)).location).toBe('Shop');
  const pending = await request();
  await db.locationAssignment.deleteMany({ where: { businessId, membershipId: member, locationId: shop } });
  await prepare();
  expect((await api(detail, undefined, 'get', session)).status).toBe(404);
  expect((await ok(path, undefined, 'get', session)).items).toEqual([]);
  expect((await api(detail)).status).toBe(404);
  const blocked = await db.reportDelivery.findUniqueOrThrow({ where: { id: pending.id } });
  expect(blocked.cancelledAt).not.toBeNull();
  expect(blocked.snapshot).toBe('');
  expect(await db.authMail.count({ where: { reportId: pending.id } })).toBe(0);
});

it('keeps the original invoice day in both export formats and removes all rows on unassignment', async () => {
  await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'Asia/Kathmandu' } });
  const id = await product('3');
  await receive(id, '2', '3');
  const draft = await ok('/sales', {
    clientKey: randomUUID(), locationId: shop, lines: [{ productId: id, quantity: '1' }], customerName: 'Guest, "One"',
  });
  const route = '/sales/' + draft.id;
  const edit = await ok(route + '/invoice-date', { revision: 0, invoiceDate: day + 'T00:02' }, 'patch');
  const sale = await ok(route + '/checkout', {
    clientKey: randomUUID(), revision: edit.revision, confirm: true, expectedTotal: '10',
    payment: { method: 'CASH', received: '10' },
  });
  await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'America/New_York' } });
  const { member, session } = await staff('OPERATIONS_MANAGER', { 'locations.all': false });
  const exported = (suffix: string) => ok(reports + 'sales&export=true' + suffix, undefined, 'get', session);
  expect(await exported('&format=rows')).toMatchObject({
    total: 1, items: [{ reference: sale.reference, date: '2026-10-31T18:17:00.000Z', invoiceTimezone: 'Asia/Kathmandu' }],
  });
  const { csv } = await exported('');
  expect(csv).toContain('"2026-11-01"');
  expect(csv).toContain('"Guest, ""One"""');
  expect(csv).not.toContain('2026-10-31');
  await db.locationAssignment.deleteMany({ where: { businessId, membershipId: member, locationId: shop } });
  expect(await exported('&format=rows')).toMatchObject({ total: 0, items: [] });
  expect((await exported('')).csv).not.toContain(sale.reference);
});
