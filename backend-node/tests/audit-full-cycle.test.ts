import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  advanceTo, adjust, api, balance, books, businessId, db, ok, receive, sell, setupRetail, shop, warehouse,
} from './retail-fixture.js';

const december = '2025-12-31';
const january = '2026-01-31';
setupRetail({ start: '2025-12-01T09:00:00Z', booksOffset: 0, trialDays: 100 });

type Posting = { source: string; lines: { purpose: string; amount: string }[] };
type Trial = { purpose: string; opening: string; debit: string; credit: string; balance: string };
const dayTime = (day: string, hour: number) => advanceTo(day + 'T' + String(hour).padStart(2, '0') + ':00:00Z');
const statement = (from: string, to: string) => ok('/books?from=' + from + '&to=' + to);
const summary = (from: string, to: string) => ok('/workflows/reports?view=summary&from=' + from + '&to=' + to);
const close = (day: string) => ({ action: 'close', day, confirm: true });
const due = (id: string) => ok('/workflows/balances/' + id + '?kind=SUPPLIER');
const card = (id: string, from: string, to: string, site?: string) =>
  ok('/products/' + id + '/movements?date_from=' + from + '&date_to=' + to + (site ? '&locationId=' + site : ''));

// Independent amounts in cents. No application posting, pricing or rounding functions.
function cents(amount: string) {
  expect(amount).toMatch(/^-?\d+\.\d{2}00$/);
  return Number(amount.replace('.', '').slice(0, -2));
}

function checkTrial(rows: Trial[], entries: Posting[], expected: Record<string, [number, number]>, prior: Trial[] = []) {
  const ledger = new Map<string, [number, number]>();
  for (const { source, lines } of entries) {
    expect(lines.length, source).toBeGreaterThanOrEqual(2);
    let net = 0;
    for (const { purpose, amount } of lines) {
      const value = cents(amount);
      expect(value).not.toBe(0);
      net += value;
      const pair = ledger.get(purpose) ?? [0, 0];
      pair[value > 0 ? 0 : 1] += Math.abs(value);
      ledger.set(purpose, pair);
    }
    expect(net, source).toBe(0);
  }
  expect(Object.fromEntries(ledger)).toEqual(expected);
  const opening = new Map(prior.map(row => [row.purpose, row.balance]));
  expect(rows.map(r => r.purpose).sort()).toEqual([...new Set([...Object.keys(expected), ...opening.keys()])].sort());
  for (const row of rows) {
    const key = row.purpose;
    expect(row.opening, key).toBe(opening.get(key) ?? '0.0000');
    expect([cents(row.debit), cents(row.credit)], key).toEqual(expected[key] ?? [0, 0]);
    expect(cents(row.balance), key).toBe(cents(row.opening) + cents(row.debit) - cents(row.credit));
  }
}

async function match(sourceId: string, amount: string, fee = '0') {
  const { number } = await db.journalEntry.findFirstOrThrow({ where: { businessId, sourceId } });
  const command = { action: 'match', number, amount, fee, reference: 'Statement ' + number, confirm: true };
  await ok('/books', command);
  expect((await api('/books', command)).body.error.code).toBe('REVISION_CONFLICT');
}

async function transferPayment(kind: string, sourceId: string, amount: string) {
  const input = {
    kind, sourceId, amount, method: 'TRANSFER', locationId: shop, clientKey: randomUUID(),
    reason: 'Invoice settlement', reference: 'Bank ' + amount, confirm: true,
  };
  const payment = await ok('/workflows/payments', input);
  expect((await ok('/workflows/payments', input)).id).toBe(payment.id);
  await match(payment.id, amount);
}

async function cancel(kind: string, productId: string, source: { id: string; lines: { id: string }[] }, quantity: string) {
  const draft = await ok('/workflows/adjustments', {
    clientKey: randomUUID(), kind, sourceId: source.id, locationId: shop, invoiceCancellation: true,
    reason: 'Reverse remaining invoice', lines: [{ productId, sourceLineId: source.lines[0]!.id, quantity }],
  });
  const path = '/workflows/adjustments/' + draft.id + '/status';
  const approval = { revision: 0, action: 'confirm', confirm: true };
  await ok(path, approval);
  await ok(path, approval);
}

it('balances opening through year-end adjustments, supplier settlement and the next month close', async () => {
  await db.business.update({ where: { id: businessId }, data: { timezone: 'UTC', countryCode: 'US', salesTaxRate: '5' } });
  const review = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
  const opening = {
    action: 'open', currency: 'USD', cash: '500', bank: '1000', card: '0', inventory: '0',
    supplier: '0', tax: '0', refund: '0', confirm: true,
  };
  await ok('/books', opening);
  expect((await api('/books', opening)).body.error.code).toBe('REVISION_CONFLICT');
  const { id } = await ok('/products', {
    clientKey: randomUUID(), name: 'Full cycle stock', purchasePrice: '4', sellingPrice: '10',
    openingStock: { locationId: shop, quantity: '20', confirm: true },
  });
  expect((await books()).metrics).toMatchObject({ capital: '1580.0000', assets: '1580.0000', profit: '0.0000' });
  await dayTime('2025-12-10', 9);
  const receipt = await receive(id, '40', '5');
  await dayTime('2025-12-11', 9);
  await adjust('SUPPLIER_RETURN', { productId: id, sourceLineId: receipt.lines[0].id, quantity: '2' }, receipt.id);
  await transferPayment('SUPPLIER_PAYMENT', receipt.id, '120');
  expect(await due(receipt.id)).toMatchObject({ outstanding: '70.0000', paid: '120.0000' });

  await dayTime(december, 9);
  const paid = await sell(id, '12', { lines: [{ productId: id, quantity: '12', discount: '10' }] });
  expect(paid).toMatchObject({ total: '115.5', tax: '5.5' });
  await dayTime(december, 10);
  const draft = await ok('/sales', { locationId: shop, clientKey: randomUUID(), lines: [{ productId: id, quantity: '10' }] });
  const sale = await ok('/sales/' + draft.id + '/checkout', {
    clientKey: randomUUID(), revision: 0, expectedTotal: '105', confirm: true,
    payment: { method: 'CARD', received: '105', reference: 'Terminal 1' },
  });
  await match(sale.id, '103', '2');
  await dayTime(december, 11);
  const credit = await adjust('CUSTOMER_RETURN', {
    productId: id, sourceLineId: sale.lines[0].id, quantity: '2', condition: 'RESTOCK',
  }, sale.id);
  await transferPayment('CUSTOMER_REFUND', credit.id, '21');
  expect((await ok('/workflows/balances/' + credit.id + '?kind=CUSTOMER')).outstanding).toBe('0.0000');
  await ok('/workflows/payments', {
    kind: 'EXPENSE', expenseCategory: 'transport', amount: '15', method: 'CASH',
    locationId: shop, clientKey: randomUUID(), reason: 'Local delivery', confirm: true,
  });

  // Supplier credit was 10 against FIFO cost 8. Sales took 48 and 44,
  // and the two returned units restore 8 from the original sale slices.
  await dayTime(december, 12);
  await adjust('DAMAGE', { productId: id, quantity: '1' });
  for (const [hour, quantity] of [[13, '36'], [14, '38']] as const) {
    await dayTime(december, hour);
    const snapshot = await ok('/workflows/snapshot?locationId=' + shop + '&productId=' + id);
    await adjust('COUNT', { productId: id, quantity, ...snapshot });
  }
  await dayTime(december, 15);
  const transfer = await ok('/transfers', {
    clientKey: randomUUID(), sourceId: shop, destinationId: warehouse, lines: [{ productId: id, quantity: '5' }],
  });
  const sent = await ok('/transfers/' + transfer.id + '/status', { revision: 0, action: 'dispatch', confirm: true });
  expect(balance(await books(), 'inventory')).toBe('188.0000');
  await dayTime(december, 16);
  await ok('/transfers/' + transfer.id + '/events', {
    clientKey: randomUUID(), kind: 'RECEIVE', revision: sent.revision, confirm: true, reason: 'Received shipment',
    lines: [{ lineId: sent.lines[0].id, quantity: '5' }],
  });
  const store = await books(shop), depot = await books(warehouse);
  expect([balance(store, 'inventory'), balance(depot, 'inventory')]).toEqual(['163.0000', '25.0000']);
  expect([balance(store, 'interbranch'), balance(depot, 'interbranch')]).toEqual(['25.0000', '-25.0000']);

  await dayTime('2026-01-01', 8);
  expect((await api('/books', close(december))).body.error.code).toBe('CASH_CLOSE_REQUIRED');
  const drawer = await ok('/workflows/cash', {
    locationId: shop, day: december, opening: '500', expected: '600.50', counted: '599.50',
    reason: 'One dollar short', confirm: true,
  });
  expect((await api('/books', close(december))).body.error.code).toBe('CASH_VARIANCE_PENDING');
  const approve = { currency: 'USD', variance: '-1', reason: 'Confirmed by owner', confirm: true };
  const route = '/workflows/cash/' + drawer.id + '/variance';
  const approval = await ok(route, approve);
  expect((await api(route, approve)).body.error.code).toBe('REVISION_CONFLICT');
  expect((await ok('/books/' + approval.number + '/source')).detail).toContain(december);
  expect((await ok('/books?pending=1')).total).toBe(0);
  await ok('/books', close(december));
  const first = await statement('2025-12-01', december);
  expect(first).toMatchObject({ closedThrough: december, total: 17, stockReview: false, metrics: {
    debit: '2469.5000', credit: '2469.5000', sales: '190.0000', cost: '84.0000', gross: '106.0000',
    expenses: '18.0000', adjustments: '-2.0000', profit: '90.0000', assets: '1749.5000',
    liabilities: '79.5000', capital: '1580.0000', equity: '1670.0000', earnings: '90.0000',
  } });
  checkTrial(first.trial, first.entries, {
    cash: [61550, 1600], bank: [110300, 14100], inventory: [32100, 13300], card: [10500, 10500],
    tax: [100, 1050], supplier: [13000, 20000], interbranch: [2500, 2500], variance: [400, 1000],
    cost: [9200, 800], sales: [0, 22000], returns: [3000, 0], capital: [0, 158000], fees: [200, 0],
    transport: [1500, 0], cashvariance: [100, 0], damage: [400, 0], refund: [2100, 2100],
  });
  expect(await summary('2025-12-01', december)).toMatchObject({
    saleCount: 2, netSalesExTax: '190.0000', netTax: '9.5000', estimatedCost: '84.0000',
    expenses: '18.0000', cashVarianceExpense: '1.0000', estimatedProfit: '90.0000',
  });

  // No edits into the locked period. The failed attempt stays a draft.
  const stale = await ok('/sales', { locationId: shop, clientKey: randomUUID(), lines: [{ productId: id, quantity: '2' }] });
  const blocked = await api('/sales/' + stale.id + '/invoice-date', {
    revision: 0, invoiceDate: december + 'T14:00',
  }, 'patch');
  expect(blocked.body.error.code).toBe('PERIOD_CLOSED');
  await transferPayment('SUPPLIER_PAYMENT', receipt.id, '70');
  expect(await due(receipt.id)).toMatchObject({ outstanding: '0.0000', paid: '190.0000' });
  await dayTime(january, 10);
  await sell(id, '2');
  await dayTime(january, 11);
  const extra = await receive(id, '3', '7');
  await dayTime(january, 12);
  await cancel('SUPPLIER_RETURN', id, extra, '3');
  await dayTime(january, 13);
  const reversed = await sell(id, '1');
  await dayTime(january, 14);
  await cancel('CUSTOMER_RETURN', id, reversed, '1');
  await ok('/workflows/cash', {
    locationId: shop, day: january, opening: '599.50', expected: '620.50', counted: '620.50', confirm: true,
  });
  await dayTime('2026-02-01', 8);
  await ok('/books', close(january));
  const next = await statement('2026-01-01', january);
  expect(next).toMatchObject({ closedThrough: january, total: 7, stockReview: false, metrics: {
    debit: '184.5000', credit: '184.5000', sales: '20.0000', cost: '10.0000', expenses: '0.0000',
    profit: '10.0000', earnings: '100.0000', assets: '1690.5000', liabilities: '10.5000', equity: '1680.0000',
  } });
  checkTrial(next.trial, next.entries, {
    supplier: [9100, 2100], bank: [0, 7000], inventory: [2600, 3600], cash: [3150, 1050],
    cost: [1500, 500], sales: [0, 3000], tax: [50, 150], returns: [1000, 0], refund: [1050, 1050],
  }, first.trial);
  expect(await summary('2026-01-01', january)).toMatchObject({
    netSalesExTax: '20.0000', netTax: '1.0000', estimatedProfit: '10.0000',
  });
  const historical = await statement('2025-12-01', december);
  expect(historical.metrics).toEqual(first.metrics);
  expect(historical.trial).toEqual(first.trial);
  expect(historical.entries).toEqual(first.entries);
  expect((await ok('/books?pending=1')).total).toBe(0);
  expect(await card(id, '2025-12-01', december, shop)).toMatchObject({
    opening_balance: '0.0000', total_in: '64.0000', total_out: '31.0000', closing_balance: '33.0000',
    reconciliation: { matches: true, inventory_at_end: '33.0000' },
  });
  expect(await card(id, '2026-01-01', january, shop)).toMatchObject({
    opening_balance: '33.0000', total_in: '4.0000', total_out: '6.0000', closing_balance: '31.0000',
    onHand: '31.0000', reconciliation: { matches: true },
  });
  expect(await card(id, '2026-01-01', january, warehouse)).toMatchObject({
    opening_balance: '5.0000', closing_balance: '5.0000', onHand: '5.0000', reconciliation: { matches: true },
  });
  const all = await card(id, '2025-12-01', january);
  expect(new Set(all.items.map((line: { type: string }) => line.type))).toEqual(new Set([
    'OPENING_BALANCE', 'PURCHASE', 'PURCHASE_RETURN', 'SALE', 'SALE_RETURN', 'DAMAGE', 'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT', 'TRANSFER_OUT', 'TRANSFER_IN', 'PURCHASE_CANCEL', 'SALE_CANCEL',
  ]));
  expect(all).toMatchObject({ closing_balance: '36.0000', onHand: '36.0000', reconciliation: { matches: true } });
  const layers = await db.fifoLayer.aggregate({ where: { businessId, productId: id }, _sum: { remaining: true, remainingCost: true } });
  expect(layers._sum.remaining?.toFixed(4)).toBe('36.0000');
  expect(layers._sum.remainingCost?.toFixed(4)).toBe('178.0000');
  for (const [location, quantity, value] of [[shop, '31.0000', '153.0000'], [warehouse, '5.0000', '25.0000']] as const) {
    const inventory = await ok('/operations/inventory?locationId=' + location);
    expect(inventory.items).toMatchObject([{ productId: id, onHand: quantity }]);
    expect(balance(await books(location), 'inventory')).toBe(value);
    expect((await ok('/products/movements/mismatches?locationId=' + location)).total).toBe(0);
  }
  expect(await db.salePayment.count({ where: { businessId, saleId: stale.id } })).toBe(0);
  expect(await db.bankMatch.count({ where: { businessId } })).toBe(4);
  expect(await db.journalEntry.count({ where: { businessId } })).toBe(24);
  const rollover = await statement('2026-02-01', '2026-02-01');
  checkTrial(rollover.trial, rollover.entries, {}, next.trial);
  expect(rollover.metrics).toMatchObject({ profit: '0.0000', earnings: '100.0000', equity: '1680.0000' });
}, 30000);
