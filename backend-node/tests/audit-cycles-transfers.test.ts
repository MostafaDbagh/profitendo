import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { checkCycleLedger } from './cycle-ledger.js';
import {
  advanceTo, api, balance, businessId, db, ok, product, receive, sell, setupRetail, shop, warehouse,
} from './retail-fixture.js';

setupRetail({ start: '2026-03-01T10:00:00Z', booksOffset: 0, trialDays: 120 });
const at = (date: string) => advanceTo(date + 'T10:00:00Z');
const close = (day: string) => ok('/books', { action: 'close', day, confirm: true });
const books = (from: string, to: string, site?: string) =>
  ok('/books?from=' + from + '&to=' + to + (site ? '&locationId=' + site : ''));
const fixed = (value: number) => value.toFixed(4);

async function settle(sourceId: string, amount: string) {
  const payment = await ok('/workflows/payments', {
    kind: 'SUPPLIER_PAYMENT', locationId: warehouse, clientKey: randomUUID(), sourceId,
    amount, method: 'TRANSFER', reason: 'Payment for shipment', reference: 'Wire ' + amount, confirm: true,
  });
  const { number } = await db.journalEntry.findFirstOrThrow({ where: { businessId, sourceId: payment.id } });
  await ok('/books', { action: 'match', amount, fee: '0', number, reference: 'Bank ' + number, confirm: true });
  expect((await ok('/workflows/balances/' + sourceId + '?kind=SUPPLIER')).outstanding).toBe('0.0000');
}

async function stock(productId: string, locationId: string, from: string, to: string,
  opening: number, incoming: number, outgoing: number) {
  const expected = fixed(opening + incoming - outgoing);
  const card = await ok('/products/' + productId + '/movements?locationId=' + locationId +
    '&date_from=' + from + '&date_to=' + to);
  expect(card).toMatchObject({
    opening_balance: fixed(opening), total_in: fixed(incoming), total_out: fixed(outgoing),
    closing_balance: expected, onHand: expected,
    reconciliation: { matches: true, inventory_at_end: expected, difference: fixed(0) },
  });
  const inventory = await ok('/operations/inventory?locationId=' + locationId);
  const row = inventory.items.find((item: { productId: string }) => item.productId === productId);
  expect(row?.onHand ?? fixed(0)).toBe(expected);
  return card.items;
}

it('closes three FIFO periods from goods in transit through loss recognition, full settlement and sellout', async () => {
  const review = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
  await ok('/books', {
    action: 'open', currency: 'USD', cash: '0', bank: '300', inventory: '0', card: '0',
    supplier: '0', refund: '0', tax: '0', confirm: true,
  });
  const id = await product('6', '11');
  const first = await receive(id, '15', '4', warehouse);
  await at('2026-03-12');
  const second = await receive(id, '9', '6', warehouse);
  await at('2026-03-31');
  const shipment = await ok('/transfers', {
    clientKey: randomUUID(), sourceId: warehouse, destinationId: shop, lines: [{ productId: id, quantity: '20' }],
  });
  const path = '/transfers/' + shipment.id;
  let transfer = await ok(path + '/status', { revision: 0, action: 'dispatch', confirm: true });
  expect(transfer.lines[0].inTransit).toBe(fixed(20));
  await at('2026-04-01');
  await close('2026-03-31');
  // Four units physically remain at the warehouse. The sender still owns
  // all $114, including the $90 shipment (15 x $4 and 5 x $6).
  const march = await books('2026-03-01', '2026-03-31');
  checkCycleLedger(march);
  expect(march).toMatchObject({ closedThrough: '2026-03-31', total: 3, metrics: {
    assets: fixed(414), liabilities: fixed(114), equity: fixed(300), profit: fixed(0),
    debit: fixed(414), credit: fixed(414),
  } });
  expect(balance(await books('2026-03-01', '2026-03-31', warehouse), 'inventory')).toBe(fixed(114));
  expect(balance(await books('2026-03-01', '2026-03-31', shop), 'inventory')).toBe(fixed(0));
  await stock(id, warehouse, '2026-03-01', '2026-03-31', 0, 24, 20);
  await stock(id, shop, '2026-03-01', '2026-03-31', 0, 0, 0);

  const event = (kind: string, quantity: string) => ({
    clientKey: randomUUID(), revision: transfer.revision, kind, confirm: true, reason: 'Shipment reconciliation',
    lines: [{ lineId: transfer.lines[0].id, quantity }],
  });
  transfer = (await ok(path + '/events', event('RECEIVE', '14'))).transfer;
  expect((await api(path + '/events', event('LOSS', '7'))).body.error.code).toBe('TRANSFER_QUANTITY_EXCEEDED');
  await at('2026-04-02');
  const loss = event('LOSS', '3');
  const posted = await ok(path + '/events', loss);
  expect((await ok(path + '/events', loss)).eventId).toBe(posted.eventId);
  transfer = posted.transfer;
  await at('2026-04-03');
  transfer = (await ok(path + '/events', event('RETURN', '3'))).transfer;
  expect(transfer).toMatchObject({ status: 'COMPLETED', lines: [{
    inTransit: fixed(0), received: fixed(14), lost: fixed(3), returned: fixed(3),
  }] });
  await settle(first.id, '60');
  await at('2026-04-30');
  await sell(id, '10');
  await ok('/workflows/cash', {
    locationId: shop, day: '2026-04-30', opening: '0', counted: '110', expected: '110', confirm: true,
  });
  await at('2026-05-01');
  await close('2026-04-30');
  // The loss spans FIFO layers ($4 + $6 + $6). Its quantity left in March.
  const april = await books('2026-04-01', '2026-04-30');
  expect(april).toMatchObject({ closedThrough: '2026-04-30', total: 5, metrics: {
    sales: fixed(110), cost: fixed(40), adjustments: fixed(16), profit: fixed(54),
    assets: fixed(408), liabilities: fixed(54), equity: fixed(354), debit: fixed(338), credit: fixed(338),
  } });
  checkCycleLedger(april, march);
  expect(await ok('/workflows/reports?view=summary&from=2026-04-01&to=2026-04-30')).toMatchObject({
    transferLossCost: fixed(16), estimatedCost: fixed(40), estimatedProfit: fixed(54),
  });
  for (const [site, inventory, clearing, profit] of [[warehouse, 42, 56, -16], [shop, 16, -56, 70]] as const) {
    const branch = await books('2026-04-01', '2026-04-30', site);
    expect(balance(branch, 'inventory')).toBe(fixed(inventory));
    expect(balance(branch, 'interbranch')).toBe(fixed(clearing));
    expect(branch.metrics.profit).toBe(fixed(profit));
  }
  expect(balance(april, 'interbranch')).toBe(fixed(0));
  expect(await stock(id, warehouse, '2026-04-01', '2026-04-30', 4, 3, 0)).toMatchObject([
    { type: 'TRANSFER_LOSS', quantity: fixed(3), quantity_delta: expect.stringMatching(/^0(?:\.0+)?$/), running_balance: fixed(4) },
    { type: 'TRANSFER_RETURN', quantity_delta: fixed(3), running_balance: fixed(7) },
  ]);
  await stock(id, shop, '2026-04-01', '2026-04-30', 0, 14, 10);

  await settle(second.id, '54');
  await at('2026-05-31');
  await sell(id, '4');
  await ok('/workflows/cash', {
    locationId: shop, day: '2026-05-31', opening: '110', counted: '154', expected: '154', confirm: true,
  });
  await at('2026-06-01');
  await close('2026-05-31');
  const may = await books('2026-05-01', '2026-05-31');
  expect(may).toMatchObject({ closedThrough: '2026-05-31', total: 2, metrics: {
    sales: fixed(44), cost: fixed(16), adjustments: fixed(0), profit: fixed(28), earnings: fixed(82),
    assets: fixed(382), liabilities: fixed(0), equity: fixed(382), debit: fixed(114), credit: fixed(114),
  } });
  checkCycleLedger(may, april);
  expect(balance(may, 'inventory')).toBe(fixed(42));
  expect(balance(may, 'bank')).toBe(fixed(186));
  expect(balance(may, 'cash')).toBe(fixed(154));
  expect((await ok('/books?pending=1')).total).toBe(0);
  await stock(id, warehouse, '2026-05-01', '2026-05-31', 7, 0, 0);
  await stock(id, shop, '2026-05-01', '2026-05-31', 4, 0, 4);
  const june = await books('2026-06-01', '2026-06-01');
  checkCycleLedger(june, may);
  expect(june).toMatchObject({ total: 0, metrics: { profit: fixed(0), earnings: fixed(82), assets: fixed(382) } });
  expect((await books('2026-03-01', '2026-03-31')).trial).toEqual(march.trial);
  expect((await books('2026-04-01', '2026-04-30')).trial).toEqual(april.trial);
}, 30000);
