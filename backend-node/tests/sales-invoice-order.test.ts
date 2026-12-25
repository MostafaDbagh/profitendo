import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { adjust, businessId, db, ok, product, receive, sell, setupRetail, shop, staff, userId, warehouse } from './retail-fixture.js';

setupRetail({ start: '2026-12-25T15:00:00Z', booksOffset: -40 });

it('orders the full range by displayed day before paging across drafts, edited invoices and saved time zones', async () => {
  const productId = await product('5');
  await receive(productId, '2', '5');
  const sale = await sell(productId, '1');
  const { invoiceDay: _stored, ...template } = await db.sale.findUniqueOrThrow({ where: { id: sale.id } });
  await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'America/New_York' } });
  const rows = Array.from({ length: 28 }, (_, i) => {
    const paid = i % 2 === 0;
    // Paid receipts saved at checkout in Tokyo. Drafts and cancelled invoices
    // must instead use New York's current day even if the stored zone differs.
    const date = 1 + (i * 7) % 24;
    const day = '2026-12-' + String(date).padStart(2, '0');
    const time = new Date(day + (paid ? 'T00:15:00+09:00' : 'T23:45:00-05:00'));
    const implicit = i % 3 === 0;
    const data = {
      ...template, timezone: 'Asia/Tokyo', id: randomUUID(), reference: randomUUID(), clientKey: randomUUID(),
      status: paid ? 'COMPLETED' : i % 5 === 0 ? 'CANCELLED' : 'DRAFT',
      invoiceDate: implicit ? null : time,
      createdAt: implicit ? time : new Date('2026-12-25T13:00:00Z'),
      completedAt: paid ? (implicit ? time : template.completedAt) : null,
      completedBy: paid ? userId : null, checkoutKey: paid ? randomUUID() : null, checkoutHash: paid ? 'test' : null,
    };
    return { day, data };
  });
  const hidden = { ...rows[0]!.data, id: randomUUID(), clientKey: randomUUID(), checkoutKey: randomUUID(),
    reference: randomUUID(), locationId: warehouse };
  await db.sale.createMany({ data: [...rows.map(row => row.data), hidden] });
  const { session } = await staff('CASHIER');
  const query = (suffix: string) => ok('/sales' + suffix, undefined, 'get', session);
  const range = '?from=2026-12-01&to=2026-12-25';
  const expected = [...rows, { day: '2026-12-25', data: template }].sort((a,b) =>
    a.day.localeCompare(b.day) || +b.data.createdAt - +a.data.createdAt || b.data.id.localeCompare(a.data.id));
  const ids = (page: { items: { id: string }[] }) => page.items.map(row => row.id);
  const second = await query(range + '&page=2');
  const first = await query(range);
  expect(first).toMatchObject({ total: 29, salesTotals: [{ currency: 'USD', value: '150' }] });
  expect(second.salesTotals).toEqual(first.salesTotals);
  expect([...ids(first), ...ids(second)]).toEqual(expected.map(row => row.data.id));
  expect(ids(await query('?from=2026-12-01'))).toEqual(ids(first));
  expect(ids(await query('?to=2026-12-25&page=2'))).toEqual(ids(second));
  expect(ids(await query(''))[0]).toBe(sale.id);
  expect(ids(await query(range + '&invoiceStatus=COMPLETED'))).toEqual(
    expected.filter(row => row.data.status === 'COMPLETED').map(row => row.data.id));
});

it('keeps return filters and paid totals aligned with the dated page', async () => {
  const productId = await product('5');
  await receive(productId, '5', '5');
  const first = await sell(productId, '2');
  const second = await sell(productId, '3');
  await adjust('CUSTOMER_RETURN', {
    productId, quantity: '1', sourceLineId: first.lines[0].id, condition: 'RESTOCK',
  }, first.id);
  const query = (state: string) => ok('/sales?from=2026-12-01&to=2026-12-25&invoiceStatus=' + state);
  expect(await query('PARTIALLY_RETURNED')).toMatchObject({
    total: 1, items: [{ id: first.id, invoiceStatus: 'PARTIALLY_RETURNED' }], salesTotals: [{ value: '20' }],
  });
  expect(await query('COMPLETED')).toMatchObject({
    total: 1, items: [{ id: second.id, invoiceStatus: 'COMPLETED' }], salesTotals: [{ value: '30' }],
  });
  expect(await query('FULLY_RETURNED')).toMatchObject({ total: 0, items: [], salesTotals: [{ value: '0' }] });
});
