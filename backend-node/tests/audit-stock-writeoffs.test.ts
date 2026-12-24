import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  advanceTo, api, balance, books, businessId, day, db, ok, product, reconcile,
  sell, setupRetail, shop, supplierId, warehouse,
} from './retail-fixture.js';

setupRetail({ start: '2026-01-31T09:00:00Z' });

async function discountedReceipt(productId: string, locationId: string, quantity: string, unitCost: string, discount: string) {
  const draft = await ok('/operations/purchases', {
    clientKey: randomUUID(), kind: 'RECEIPT', locationId, documentDate: day(), supplierId,
    paymentTerms: 'CREDIT', discount, lines: [{ productId, quantity, unitCost }],
  });
  await ok('/operations/purchases/' + draft.id + '/status', { action: 'receive', revision: 0, confirm: true });
}

async function writeOff(productId: string, onHand: string) {
  const revision = (await ok('/products/' + productId)).product.revision;
  return api('/products/' + productId, { confirm: true, revision, onHand }, 'delete');
}

// January shop costs are 11.99 for three units plus 7 for one. The cash sale
// consumes round(11.99/3) under FIFO or round(18.99/4) under local valuation.
// The warehouse has another 11.99 in both cases. The catalogue price is never
// the correct value for either write-off.
it.each([
  { fifo: true, soldCost: '4.0000', profit: '6.0000', shopValue: '14.9900', total: '26.9800' },
  { fifo: false, soldCost: '4.7500', profit: '5.2500', shopValue: '14.2400', total: '26.2300' },
])('charges only the residual value at each site on deletion after close, FIFO=$fifo', async (expected) => {
  if (expected.fifo) {
    const { snapshot } = await ok('/operations/fifo-review');
    await ok('/operations/fifo-activate', { snapshot, confirmed: true, lines: [] });
  }
  const id = await product('9', '10');
  await discountedReceipt(id, shop, '3', '4', '0.01');
  await advanceTo('2026-01-31T09:15:00Z');
  await discountedReceipt(id, shop, '1', '8', '1');
  await discountedReceipt(id, warehouse, '4', '3', '0.01');
  await advanceTo('2026-01-31T09:30:00Z');
  await sell(id, '1');
  const jan = day();
  const summary = (d: string) => ok('/workflows/reports?view=summary&from=' + d + '&to=' + d);
  const january = await summary(jan);
  expect(january).toMatchObject({ estimatedCost: expected.soldCost, estimatedProfit: expected.profit });
  expect(balance(await books(), 'inventory')).toBe(expected.total);
  await advanceTo('2026-02-01T10:00:00Z');
  const close = { action: 'close', day: jan, confirm: true };
  expect((await api('/books', close)).body.error?.code).toBe('CASH_CLOSE_REQUIRED');
  await ok('/workflows/cash', {
    locationId: shop, day: jan, opening: '0', expected: '10', counted: '10', confirm: true,
  });
  await ok('/books', close);
  const removed = await writeOff(id, '7');
  expect(removed.status, removed.text).toBe(200);

  const entries = await db.journalEntry.findMany({
    where: { businessId, source: 'PRODUCT_DELETED' }, include: { lines: true },
  });
  expect(entries).toHaveLength(2);
  for (const [site, value] of [[shop, expected.shopValue], [warehouse, '11.9900']] as const) {
    const entry = entries.find(row => row.locationId === site)!;
    expect(entry.day).toBe(day());
    expect(Object.fromEntries(entry.lines.map(line => [line.purpose, line.amount.toFixed(4)])))
      .toEqual({ variance: value, inventory: '-' + value });
    const branch = await books(site);
    expect(balance(branch, 'inventory')).toBe('0.0000');
    expect(balance(branch, 'supplier')).toBe(site === shop ? '-18.9900' : '-11.9900');
    expect(await ok('/products/' + id + '/movements?locationId=' + site + '&date_to=' + jan)).toMatchObject({
      closing_balance: site === shop ? '3.0000' : '4.0000', onHand: '0.0000', reconciliation: { matches: true },
    });
  }
  expect(await summary(jan)).toMatchObject({ estimatedProfit: expected.profit, estimatedCost: expected.soldCost });
  expect(await summary(day())).toMatchObject({
    inventoryAdjustment: '-' + expected.total, estimatedProfit: '-' + expected.total, estimatedCost: '0.0000',
  });
  expect((await books()).metrics).toMatchObject({
    assets: '10.0000', liabilities: '30.9800', equity: '-20.9800', profit: '-20.9800',
  });
  expect(await db.fifoLayer.count({ where: { businessId, productId: id,
    OR: [{ remaining: { gt: 0 } }, { remainingCost: { gt: 0 } }] } })).toBe(0);
  await reconcile();
});
