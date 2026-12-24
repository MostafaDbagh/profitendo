import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  setupRetail,
  db,
  day,
  userId,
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
  advanceTo,
  staff,
} from './retail-fixture.js';

const pay = '/workflows/payments';
const undo = (id: string) => pay + '/' + id + '/reverse';
const correction = () => ({ reason: 'Wrong amount', confirm: true, clientKey: randomUUID() });
const openDrawer = () =>
  ok('/books', {
    action: 'open',
    currency: 'USD',
    cash: '100',
    bank: '200',
    card: '0',
    supplier: '0',
    refund: '0',
    inventory: '0',
    tax: '0',
    confirm: true,
  });
const ledger = (from: string, to: string, location?: string) =>
  ok('/books?from=' + from + '&to=' + to + (location ? '&locationId=' + location : ''));
const moveToNoon = (date: string) => advanceTo(date + 'T12:00:00Z');
const january = { start: '2025-01-31T12:00:00Z' };
async function activateOldest() {
  const review = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot: review.snapshot, confirmed: true, lines: [] });
}

describe('Sales', () => {
  setupRetail();
  it('re-quotes a repriced mixed basket and charges one transfer at the saved tax after concurrent retry', async () => {
    const tax = (salesTaxRate: string) => db.business.update({ where: { id: businessId }, data: { salesTaxRate } });
    await tax('5');
    const a = await product('3', '12.50'),
      b = await product('1', '2.99');
    await receive(a, '3', '3');
    await receive(b, '2', '1');
    const lines = [
      { productId: a, quantity: '3', unitPriceOverride: '12' },
      { productId: b, quantity: '2', discountPercent: '12.5', discountReason: 'Two pack sale' },
    ];
    const first = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines });
    expect(first).toMatchObject({ subtotal: '43.48', discount: '2.25', tax: '2.06', total: '43.29' });
    const path = '/sales/' + first.id,
      checkoutPath = path + '/checkout',
      clientKey = randomUUID();
    const checkout = (revision: number, expectedTotal: string) => ({
      clientKey,
      revision,
      confirm: true,
      expectedTotal,
      payment: { method: 'TRANSFER', received: expectedTotal, reference: 'Wire 103' },
    });
    await db.product.update({ where: { id: a }, data: { sellingPrice: '13.50' } });
    await tax('7.5');
    expect((await api(checkoutPath, checkout(0, '43.29'))).body.error.code).toBe('PRICE_CHANGED');
    expect(await db.stockMovement.count({ where: { businessId, type: 'SALE' } })).toBe(0);
    const second = await ok(path, { revision: 0, lines }, 'patch');
    expect(second).toMatchObject({ subtotal: '46.48', discount: '5.25', tax: '3.09', total: '44.32' });
    await tax('17');
    expect((await api(checkoutPath, checkout(0, '43.29'))).body.error.code).toBe('REVISION_CONFLICT');
    expect((await api(checkoutPath, checkout(1, '43.29'))).body.error.code).toBe('TOTAL_CHANGED');
    expect(await db.salePayment.count({ where: { businessId } })).toBe(0);
    const result = await Promise.all([1, 2, 3].map(() => ok(checkoutPath, checkout(1, '44.32'))));
    for (const r of result)
      expect(r).toMatchObject({ total: '44.32', tax: '3.09', payment: { amount: '44.32', method: 'TRANSFER' } });
    expect(await db.salePayment.count({ where: { businessId } })).toBe(1);
    expect(await db.stockMovement.count({ where: { businessId, type: 'SALE' } })).toBe(2);
    expect(await report('summary')).toMatchObject({
      saleCount: 1,
      saleSubtotal: '46.4800',
      salesDiscounts: '5.2500',
      negotiatedDiscounts: '4.5000',
      netTax: '3.0900',
      estimatedCost: '11.0000',
      estimatedProfit: '30.2300',
    });
    const statement = await books();
    expect(balance(statement, 'bank')).toBe('44.3200');
    expect(balance(statement, 'tax')).toBe('-3.0900');
    await reconcile();
  });
  it.each(['CASH', 'CARD', 'TRANSFER'])(
    'keeps a full discount and zero amount %s checkout with a restocked return in balance',
    async (method) => {
      await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '19' } });
      const productId = await product('1.005', '2.49');
      await receive(productId, '3', '1.005');
      const d = await ok('/sales', {
        clientKey: randomUUID(),
        locationId: shop,
        lines: [{ productId, quantity: '3', discountPercent: '100', discountReason: 'Complimentary goods' }],
      });
      expect(d).toMatchObject({ subtotal: '7.47', discount: '7.47', total: '0', tax: '0' });
      const sale = await ok('/sales/' + d.id + '/checkout', {
        clientKey: randomUUID(),
        revision: 0,
        confirm: true,
        expectedTotal: '0',
        payment: { method, received: '0', reference: 'No charge' },
      });
      expect((await books()).metrics).toMatchObject({ sales: '0.0000', profit: '-3.0200' });
      await adjust(
        'CUSTOMER_RETURN',
        { productId, sourceLineId: sale.lines[0].id, quantity: '3', condition: 'RESTOCK' },
        sale.id,
      );
      const s = await books();
      expect(s.metrics).toMatchObject({ sales: '0.0000', profit: '0.0000' });
      expect(balance(s, 'inventory')).toBe('3.0200');
      expect(await db.moneyEntry.count({ where: { businessId, kind: 'CUSTOMER_REFUND' } })).toBe(0);
      await reconcile();
    },
  );
});

describe('Supplier balances', () => {
  setupRetail();
  const confirmReceipt = (id: string) =>
    api('/operations/purchases/' + id + '/status', { revision: 0, action: 'receive', confirm: true });
  const duePath = (id: string) => '/workflows/balances/' + id + '?kind=SUPPLIER';
  it.each([false, true])(
    'keeps independent receipt balances for split supplier invoice through mixed costs and staggered returns, oldest-first %s',
    async (fifo) => {
      if (fifo) await activateOldest();
      const productId = await product('1.005');
      async function deliver(unitCost: string, documentDate: string) {
        const body = {
          kind: 'RECEIPT',
          clientKey: randomUUID(),
          supplierId,
          locationId: shop,
          documentDate,
          supplierReference: 'INV-42',
          lines: [{ productId, quantity: '3', unitCost }],
        };
        const draft = await ok('/operations/purchases', body);
        const r = await confirmReceipt(draft.id);
        expect(r.status, r.text).toBe(200);
        expect((await ok('/operations/purchases', body)).id).toBe(draft.id);
        expect((await confirmReceipt(draft.id)).status).toBe(200);
        return r.body;
      }
      const a = await deliver('1.005', day(-3)),
        b = await deliver('2.005', day(-2));
      expect(a.supplierReference).toBe('INV-42');
      expect(b.supplierReference).toBe(a.supplierReference);
      expect(a.reference).not.toBe(b.reference);
      expect(a.invoiceTotal).toBe('3.0200');
      expect(b.invoiceTotal).toBe('6.0200');
      expect(balance(await books(), 'supplier')).toBe('-9.0400');
      const settle = (receipt: { id: string }, amount: string, refund = false) => ({
        sourceId: receipt.id,
        locationId: shop,
        amount,
        kind: refund ? 'SUPPLIER_REFUND' : 'SUPPLIER_PAYMENT',
        method: 'TRANSFER',
        reference: 'INV-42',
        reason: 'Partial supplier settlement',
        clientKey: randomUUID(),
        confirm: true,
      });

      await ok(pay, settle(a, '2'));
      const second = await ok(pay, settle(b, '5'));
      const credit = (receipt: { id: string; lines: [{ id: string }] }, quantity: string) =>
        adjust('SUPPLIER_RETURN', { productId, sourceLineId: receipt.lines[0].id, quantity }, receipt.id);
      const returns = [];
      for (let n = 0; n < 3; n++) returns.push(Number((await credit(b, '1')).total));
      expect(returns).toEqual([2.01, 2, 2.01]);
      expect(await ok(duePath(a.id))).toMatchObject({
        gross: '3.0200',
        credit: '0.0000',
        paid: '2.0000',
        outstanding: '1.0200',
        refundDue: '0.0000',
      });
      expect(await ok(duePath(b.id))).toMatchObject({
        gross: '6.0200',
        credit: '6.0200',
        paid: '5.0000',
        outstanding: '0.0000',
        refundDue: '5.0000',
      });
      const lines = (await report('balances')).items;
      expect(lines).toHaveLength(2);
      expect(lines).toContainEqual(
        expect.objectContaining({ reference: a.reference, outstanding: '1.0200', refundDue: '0.0000' }),
      );
      expect(lines).toContainEqual(
        expect.objectContaining({ reference: b.reference, outstanding: '0.0000', refundDue: '5.0000' }),
      );
      const mid = await books();
      expect(balance(mid, 'supplier')).toBe('3.9800');
      expect(balance(mid, 'inventory')).toBe(fifo ? '6.0200' : '3.0200');
      expect(mid.metrics.profit).toBe(fifo ? '3.0000' : '0.0000');
      await reconcile();
      expect((await api(pay, settle(a, '0.01', true))).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
      expect((await api(pay, settle(b, '0.01'))).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
      const refund = settle(b, '5', true);
      const [r1, r2] = await Promise.all([ok(pay, refund), ok(pay, refund)]);
      expect(r1.id).toBe(r2.id);
      await ok(pay + '/' + second.id + '/reverse', {
        reason: 'Mistaken supplier payment',
        clientKey: randomUUID(),
        confirm: true,
      });
      expect((await ok(duePath(b.id))).outstanding).toBe('5.0000');
      await ok(pay, settle(b, '5'));
      expect((await ok(duePath(b.id))).outstanding).toBe('0.0000');
      await credit(a, '2');
      await credit(a, '1');
      await ok(pay, settle(a, '2', true));
      for (const doc of [a, b])
        expect(await ok(duePath(doc.id))).toMatchObject({ outstanding: '0.0000', refundDue: '0.0000' });
      const final = await books();
      for (const key of ['supplier', 'inventory', 'bank']) expect(balance(final, key)).toBe('0.0000');
      expect(final.metrics.profit).toBe('0.0000');
      await reconcile();
    },
  );
});

describe('Transfers, valuation and stock counts', () => {
  setupRetail();
  async function dispatch(productId: string, quantity: string) {
    let transfer = await ok('/transfers', {
      sourceId: warehouse,
      destinationId: shop,
      clientKey: randomUUID(),
      lines: [{ productId, quantity }],
    });
    const path = '/transfers/' + transfer.id;
    transfer = await ok(path + '/status', { revision: 0, action: 'dispatch', confirm: true });
    return async (kind: string, quantity: string, expectedError?: string) => {
      const body = {
        revision: transfer.revision,
        clientKey: randomUUID(),
        confirm: true,
        kind,
        reason: 'Inspect partial handling',
        lines: [{ lineId: transfer.lines[0].id, quantity }],
      };
      if (expectedError) {
        const rejected = await api(path + '/events', body);
        expect(rejected.status).toBe(422);
        expect(rejected.body.error.code).toBe(expectedError);
        return;
      }
      const result = await ok(path + '/events', body);
      expect((await ok(path + '/events', body)).eventId).toBe(result.eventId);
      transfer = result.transfer;
    };
  }
  it.each([true, false])(
    'KWD split receipts, returned transfer, mid-transit reprice, loss, count and sellout FIFO %s',
    async (fifo) => {
      await db.business.update({ where: { id: businessId }, data: { baseCurrency: 'KWD' } });
      if (fifo) await activateOldest();
      const id = await product('0.3335');
      await receive(id, '1', '0.0005', shop);
      await receive(id, '3', '0.3335', warehouse);
      await receive(id, '1', '1.0005', warehouse);
      expect(balance(await books(), 'supplier')).toBe('-2.0030');
      const ship = await dispatch(id, '3.5');
      await ship('RECEIVE', '0.5');
      await ship('RETURN', '0.5');
      if (!fifo) await ok('/products/' + id, { revision: 0, purchasePrice: '0.6675' }, 'patch');
      await ship('LOSS', '0.5');
      await ship('RECEIVE', '2');
      await reconcile();
      expect(balance(await books(shop), 'inventory')).toBe(fifo ? '1.1690' : '2.3360');
      expect(balance(await books(warehouse), 'inventory')).toBe(fifo ? '0.6670' : '0.6680');
      const snapshot = await ok('/workflows/snapshot?locationId=' + shop + '&productId=' + id);
      await adjust('COUNT', { productId: id, quantity: '3', ...snapshot });
      expect(balance(await books(shop), 'inventory')).toBe(fifo ? '1.1680' : '2.0030');
      await sell(id, '3');
      const second = await dispatch(id, '1');
      await second('RECEIVE', '1');
      await sell(id, '1');
      const b = await books();
      expect(balance(b, 'inventory')).toBe('0.0000');
      expect(balance(b, 'interbranch')).toBe('0.0000');
      expect(balance(b, 'loss')).toBe(fifo ? '0.1670' : '0.3340');
      expect(b.metrics).toMatchObject({ sales: '40.0000', profit: '37.9970', cost: fifo ? '1.8350' : '2.6710' });
      await reconcile();
    },
  );

  it('settles two individually bounded shipment losses after a catalogue cost change', async () => {
    const id = await product('50000');
    await receive(id, '1200000000', '50000', warehouse);
    const ship = await dispatch(id, '1200000000');
    await ok('/products/' + id, { revision: 0, purchasePrice: '100000' }, 'patch');
    await ship('LOSS', '1200000000', 'MONEY_OVERFLOW');
    expect(await db.transferEvent.count({ where: { businessId } })).toBe(0);
    expect(balance(await books(), 'loss')).toBe('0.0000');
    expect(balance(await books(), 'inventory')).toBe('120000000000000.0000');
    await ship('LOSS', '600000000');
    expect(balance(await books(), 'inventory')).toBe('60000000000000.0000');
    await ship('LOSS', '600000000');
    expect(balance(await books(), 'inventory')).toBe('0.0000');
    expect(balance(await books(), 'loss')).toBe('120000000000000.0000');
    expect(await db.transferEvent.count({ where: { businessId } })).toBe(2);
    expect((await report('summary')).transferLossCost).toBe('120000000000000.0000');
    await reconcile();
  });
});

describe('Damaged goods and spoilage', () => {
  setupRetail({ unit: 'LITRE' });
  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])('separates damaged return, restock and racing spoilage, FIFO %s damaged first %s', async (fifo, damagedFirst) => {
    if (fifo) await activateOldest();
    await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '5' } });
    const id = await product('4.50', '12');
    await receive(id, '1.5', '2.67');
    await receive(id, '0.5', '9.99');
    expect(balance(await books(), 'supplier')).toBe('-9.0100');
    const sale = await sell(id, '1.75');
    expect(balance(await books(), 'cash')).toBe('22.0500');
    const back = (condition: string, quantity: string) =>
      adjust('CUSTOMER_RETURN', { productId: id, sourceLineId: sale.lines[0].id, condition, quantity }, sale.id);
    const bad = () => back('DAMAGED', '0.75');
    const good = () => back('RESTOCK', '1');
    if (!damagedFirst) await good();
    const spoiled = await bad();
    if (damagedFirst) await good();
    expect(await db.stockMovement.count({ where: { businessId, sourceId: spoiled.id } })).toBe(0);
    const value = fifo ? (damagedFirst ? '7.0000' : '5.1700') : '5.6300';
    const cost = fifo ? (damagedFirst ? '2.0100' : '3.8400') : '3.3700';
    expect((await report('stock')).items).toMatchObject([{ onHand: '1.2500', estimatedValue: value }]);
    const returned = await books();
    expect(returned.metrics.cost).toBe(cost);
    for (const k of ['cash', 'tax', 'damage', 'refund']) expect(balance(returned, k)).toBe('0.0000');
    await reconcile();
    const snapshot = await ok('/workflows/snapshot?locationId=' + shop + '&productId=' + id);
    const draft = () =>
      ok('/workflows/adjustments', {
        kind: 'DAMAGE',
        clientKey: randomUUID(),
        locationId: shop,
        reason: 'Cold storage failure',
        lines: [{ productId: id, quantity: '1.25' }],
      });
    const count = await ok('/workflows/adjustments', {
      kind: 'COUNT',
      clientKey: randomUUID(),
      locationId: shop,
      reason: 'Before spoilage',
      lines: [{ productId: id, quantity: '1.25', ...snapshot }],
    });
    const pair = [await draft(), await draft()];
    const approve = (d: { id: string }) =>
      api('/workflows/adjustments/' + d.id + '/status', { action: 'confirm', confirm: true, revision: 0 });
    const results = await Promise.all(pair.map(approve));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const rejected = results.findIndex((r) => r.status === 409);
    expect(results[rejected]!.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await db.stockMovement.count({ where: { businessId, sourceId: pair[rejected].id } })).toBe(0);
    expect((await approve(count)).body.error.code).toBe('COUNT_STALE');
    expect((await approve(pair[1 - rejected])).status).toBe(200);
    expect(await db.journalEntry.count({ where: { businessId, source: 'DAMAGE' } })).toBe(1);
    expect((await report('stock')).items).toMatchObject([{ onHand: '0.0000', estimatedValue: '0.0000' }]);
    expect(await report('summary')).toMatchObject({
      damageCost: value,
      estimatedCost: cost,
      customerReturns: '22.0500',
      netTax: '0.0000',
      estimatedProfit: '-9.0100',
    });
    await reconcile();
  });
});

describe('Customer returns across periods', () => {
  setupRetail(january);
  it.each([false, true])('keeps closed January unchanged when February reverses a sale then its receipt, FIFO=%s', async (fifo) => {
    if (fifo) await activateOldest();
    await openDrawer();
    const id = await product('5', '10');
    const receipt = await receive(id, '6', '5');
    // Give sequential operations distinct times on the frozen fixture clock.
    // Identical timestamps are ordered by UUID, independently of request order.
    await advanceTo(day() + 'T12:05:00Z');
    const sale = await sell(id, '4');
    const closed = day(), next = day(1);
    const card = (d: string) => ok(`/products/${id}/movements?locationId=${shop}&date_from=${d}&date_to=${d}`);
    const path = (draft: string) => '/workflows/adjustments/' + draft + '/status';
    const confirm = { action: 'confirm', revision: 0, confirm: true };
    const cancel = (kind: string, sourceId: string, sourceLineId: string, quantity: string) =>
      ok('/workflows/adjustments', {
        kind, sourceId, locationId: shop, clientKey: randomUUID(), reason: 'Reverse order',
        invoiceCancellation: true, lines: [{ productId: id, sourceLineId, quantity }],
      });
    await ok('/workflows/cash', {
      locationId: shop, day: closed, opening: '100', expected: '140', counted: '140', confirm: true,
    });
    const refund = await cancel('CUSTOMER_RETURN', sale.id, sale.lines[0].id, '4');
    expect((await api(path(refund.id), confirm)).body.error?.code).toBe('CASH_DAY_CLOSED');
    const before = await card(closed);
    expect(before).toMatchObject({
      total: 2, closing_balance: '2.0000', onHand: '2.0000', saleCancellations: [],
      items: [{ type: 'PURCHASE', running_balance: '6.0000' }, { type: 'SALE', running_balance: '2.0000' }],
    });
    expect(await db.moneyEntry.count({ where: { businessId, kind: 'CUSTOMER_REFUND' } })).toBe(0);
    await reconcile();

    await moveToNoon(next);
    await ok('/books', { action: 'close', day: closed, confirm: true });
    const locked = (await ledger(closed, closed)).metrics;
    await ok(path(refund.id), confirm);
    await advanceTo(next + 'T12:05:00Z');
    const reverseReceipt = await cancel('SUPPLIER_RETURN', receipt.id, receipt.lines[0].id, '6');
    await ok(path(reverseReceipt.id), confirm);
    expect(await card(closed)).toMatchObject({
      items: before.items, closing_balance: '2.0000', onHand: '0.0000',
      reconciliation: { matches: true, inventory_at_end: '2.0000', net_after_period: '-2.0000' },
    });
    const firstDay = await card(next);
    expect(firstDay.items[0].created_at).not.toBe(firstDay.items[1].created_at);
    expect(firstDay).toMatchObject({
      opening_balance: '2.0000', total_in: '4.0000', total_out: '6.0000', closing_balance: '0.0000',
      items: [
        { type: 'SALE_CANCEL', document_date: next, running_balance: '6.0000' },
        { type: 'PURCHASE_CANCEL', document_date: next, running_balance: '0.0000' },
      ],
    });
    expect((await ledger(closed, closed)).metrics).toEqual(locked);
    const statement = await books();
    expect(balance(statement, 'cash')).toBe('100.0000');
    expect(balance(statement, 'inventory')).toBe('0.0000');
    expect(balance(statement, 'supplier')).toBe('0.0000');
    await reconcile();
  });
  const refund = (sourceId: string, amount: string, method: string = 'CARD') => ({
    sourceId,
    locationId: shop,
    kind: 'CUSTOMER_REFUND',
    reason: 'Customer paid back',
    reference: 'Terminal slip',
    clientKey: randomUUID(),
    amount,
    method,
    confirm: true,
  });
  const due = (id: string) => ok('/workflows/balances/' + id + '?kind=CUSTOMER');
  const forPeriod = (from: string, to: string) => ok('/workflows/reports?view=summary&from=' + from + '&to=' + to);
  it.each([false, true])(
    'reconciles full returns split across fiscal months with repricing, tax changes, reversal and partial settlement, oldest=%s',
    async (oldest) => {
      await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '7.5' } });
      if (oldest) await activateOldest();
      const id = await product('2', '9.99');
      await receive(id, '3', '2');
      const draft = await ok('/sales', {
        locationId: shop,
        clientKey: randomUUID(),
        lines: [{ productId: id, quantity: '3', discount: '1' }],
      });
      const sale = await ok('/sales/' + draft.id + '/checkout', {
        clientKey: randomUUID(),
        confirm: true,
        revision: 0,
        expectedTotal: '31.14',
        payment: { method: 'CARD', received: '31.14', reference: 'January card sale' },
      });
      const january = await forPeriod('2025-01-01', '2025-01-31');
      expect(january).toMatchObject({
        netSalesExTax: '28.9700',
        netTax: '2.1700',
        estimatedCost: '6.0000',
        estimatedProfit: '22.9700',
      });
      await moveToNoon('2025-02-01');
      await ok('/books', { action: 'close', day: '2025-01-31', confirm: true });
      await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '19' } });
      await ok('/products/' + id, { revision: 0, purchasePrice: '5', sellingPrice: '13' }, 'patch');
      const accept = async (condition: string, tax: string) => {
        const ret = await adjust(
          'CUSTOMER_RETURN',
          { productId: id, sourceLineId: sale.lines[0].id, condition, quantity: '1' },
          sale.id,
        );
        expect(ret.total).toBe('10.38');
        expect(ret.lines[0]).toMatchObject({ tax, costAmount: '2' });
        return ret;
      };
      const first = await accept('RESTOCK', '0.72');
      const part = await ok(pay, refund(first.id, '8.79'));
      expect((await due(first.id)).outstanding).toBe('1.5900');
      const feb1 = await forPeriod(day(), day());
      expect(feb1).toMatchObject({
        netSalesExTax: '-9.6600',
        netTax: '-0.7200',
        estimatedCost: '-2.0000',
        estimatedProfit: oldest ? '-7.6600' : '-4.6600',
      });
      await moveToNoon('2025-02-02');
      await ok('/books', { action: 'close', day: '2025-02-01', confirm: true });
      await ok(undo(part.id), correction());
      expect((await due(first.id)).outstanding).toBe('10.3800');
      expect((await forPeriod('2025-02-01', '2025-02-01')).estimatedProfit).toBe(feb1.estimatedProfit);
      const second = await accept('DAMAGED', '0.73');
      const third = await accept('RESTOCK', '0.72');
      for (const ret of [first, second, third]) await ok(pay, refund(ret.id, '10.38'));
      const february = await forPeriod('2025-02-01', '2025-02-28');
      expect(february).toMatchObject({
        netSalesExTax: '-28.9700',
        netTax: '-2.1700',
        estimatedCost: '-4.0000',
        estimatedProfit: oldest ? '-24.9700' : '-18.9700',
      });
      expect((await ledger('2025-02-01', '2025-02-28')).metrics.profit).toBe(february.estimatedProfit);
      expect((await ledger('2025-01-01', '2025-01-31')).metrics.profit).toBe(january.estimatedProfit);
      expect((await forPeriod('2025-01-01', '2025-01-31')).estimatedProfit).toBe(january.estimatedProfit);
      const final = await books();
      expect(final.metrics.profit).toBe(oldest ? '-2.0000' : '4.0000');
      for (const key of ['refund', 'tax', 'card']) expect(balance(final, key)).toBe('0.0000');
      expect(balance(final, 'inventory')).toBe(oldest ? '4.0000' : '10.0000');
      expect((await report('stock')).items[0].onHand).toBe('2.0000');
      await reconcile();
    },
    30000,
  );
});

describe('Expense cutoffs and corrections', () => {
  setupRetail(january);
  const expense = (amount: string, expenseCategory: string, method = 'CASH') => ({
    amount,
    expenseCategory,
    method,
    kind: 'EXPENSE',
    locationId: shop,
    reason: 'Expense check',
    confirm: true,
    clientKey: randomUUID(),
  });
  const on = (date: string, view: string) => ok('/workflows/reports?view=' + view + '&from=' + date + '&to=' + date);
  const check = async (date: string, expenses: string, profit: string) => {
    const statement = await ledger(date, date);
    expect(statement.metrics).toMatchObject({ expenses, profit });
    for (const view of ['summary', 'profit'])
      expect(await on(date, view)).toMatchObject({ expenses, estimatedProfit: profit });
    const rows = await ok('/workflows/reports?view=profit&from=' + date + '&to=' + date + '&export=true&format=rows');
    for (const [metric, amount] of Object.entries({ expenses, estimatedProfit: profit }))
      expect(rows.items).toContainEqual(expect.objectContaining({ metric, amount }));
  };
  it.each(['Asia/Dubai', 'America/New_York'])(
    'preserves the correct local month for drawer variance, manual fees, settlement fees and expense reversals %s',
    async (timezone) => {
      const jan = '2025-01-31',
        feb = '2025-02-01';
      await db.business.update({ where: { id: businessId }, data: { timezone } });
      await advanceTo(timezone === 'Asia/Dubai' ? '2025-01-31T19:56:00Z' : '2025-02-01T04:56:00Z');
      await openDrawer();
      const productId = await product('3', '12');
      await receive(productId, '1', '3');
      const sale = await ok('/sales', {
        clientKey: randomUUID(),
        locationId: shop,
        lines: [{ productId, quantity: '1' }],
      });
      await ok('/sales/' + sale.id + '/checkout', {
        clientKey: randomUUID(),
        revision: 0,
        confirm: true,
        expectedTotal: '12',
        payment: { method: 'CARD', received: '12', reference: 'Closing card sale' },
      });
      const entry = await db.journalEntry.findFirstOrThrow({
        where: { businessId, source: 'SALE', sourceId: sale.id },
      });
      expect(entry.day).toBe(jan);
      const cash = await ok(pay, expense('3.21', 'transport'));
      const util = await ok(pay, expense('5.25', 'utilities', 'CARD'));
      await ok(pay, expense('1.03', 'fees', 'TRANSFER'));
      const closing = await ok('/workflows/cash', {
        locationId: shop,
        day: jan,
        opening: '100',
        counted: '96.77',
        expected: '96.79',
        reason: 'Closing cash shortage',
        confirm: true,
      });
      expect((await api(undo(cash.id), correction())).body.error?.code).toBe('CASH_DAY_CLOSED');
      await check(jan, '9.4900', '-0.4900');
      await advanceTo(timezone === 'Asia/Dubai' ? '2025-01-31T20:03:00Z' : '2025-02-01T05:03:00Z');
      const lock = { action: 'close', day: jan, confirm: true };
      expect((await api('/books', lock)).body.error?.code).toBe('CASH_VARIANCE_PENDING');
      await ok('/workflows/cash/' + closing.id + '/variance', {
        confirm: true,
        reason: 'Verified shortage',
        currency: 'USD',
        variance: '-0.02',
      });
      await ok('/books', lock);
      await check(jan, '9.5100', '-0.5100');
      const match = {
        action: 'match',
        number: entry.number,
        amount: '11.65',
        fee: '0.35',
        reference: 'Merchant payout',
        confirm: true,
      };
      expect((await api('/books', { ...match, day: jan })).body.error?.code).toBe('PERIOD_CLOSED');
      await ok('/books', match);
      const retry = correction();
      const posts = await Promise.all([ok(undo(cash.id), retry), ok(undo(cash.id), retry)]);
      expect(posts[0].id).toBe(posts[1].id);
      await ok(undo(util.id), correction());
      await ok(pay, expense('3', 'transport'));
      await ok(pay, expense('6.78', 'utilities', 'CARD'));
      await check(jan, '9.5100', '-0.5100');
      await check(feb, '1.6700', '-1.6700');
      expect((await on(feb, 'expenses')).items.map((x: { amount: string }) => x.amount).sort()).toEqual([
        '-3.21',
        '-5.25',
        '3.00',
        '6.78',
      ]);
      await ok('/workflows/cash', {
        locationId: shop,
        day: feb,
        opening: '96.77',
        counted: '96.98',
        expected: '96.98',
        confirm: true,
      });
      const statement = await books();
      for (const [account, expected] of Object.entries({
        bank: '203.8400',
        cash: '96.9800',
        fees: '1.3800',
        card: '0.0000',
        transport: '3.0000',
        utilities: '6.7800',
        cashvariance: '0.0200',
      }))
        expect(balance(statement, account), account).toBe(expected);
      expect(statement.metrics).toMatchObject({
        profit: '-2.1800',
        expenses: '11.1800',
        assets: '300.8200',
        liabilities: '3.0000',
        equity: '297.8200',
      });
      await advanceTo('2025-02-02T12:00:00Z');
      await reconcile();
    },
    30000,
  );
});

describe('Bank reconciliation and cash variances', () => {
  setupRetail();
  it.each([
    ['67.97', '-0.03', '0.8300', '5.4200', '318.1700'],
    ['68.03', '0.03', '0.7700', '5.4800', '318.2300'],
  ])(
    'matched card refund reversed then repaid, non-refundable processing fees and cash variance %s',
    async (counted, variance, expenses, profit, assets) => {
      await openDrawer();
      const find = (id: string) => db.journalEntry.findFirstOrThrow({ where: { businessId, sourceId: id } });
      const pending = () => ok('/books?pending=1');
      const match = (number: number, amount: string, fee: string) => ({
        action: 'match',
        number,
        amount,
        fee,
        reference: 'Bank ' + number,
        confirm: true,
      });
      const matchOnce = async (id: string, amount: string, fee = '0') => {
        const { number } = await find(id);
        const rows = await pending();
        expect(rows.entries.map((e: { number: number }) => e.number)).toEqual([number]);
        const payload = match(number, amount, fee);
        const matches = await Promise.all([api('/books', payload), api('/books', payload)]);
        expect(matches.map((r) => r.status).sort()).toEqual([200, 409]);
        expect((await pending()).total).toBe(0);
      };
      const item = await product('4.25', '10.5');
      await receive(item, '3', '4.25');
      const draft = await ok('/sales', {
        locationId: shop,
        clientKey: randomUUID(),
        lines: [{ productId: item, quantity: '2' }],
      });
      const sale = await ok('/sales/' + draft.id + '/checkout', {
        clientKey: randomUUID(),
        revision: 0,
        confirm: true,
        expectedTotal: '21',
        payment: { method: 'CARD', received: '21', reference: 'AB-1' },
      });
      await matchOnce(sale.id, '20.45', '0.55');
      const ret = await adjust(
        'CUSTOMER_RETURN',
        { productId: item, sourceLineId: sale.lines[0].id, condition: 'RESTOCK', quantity: '1' },
        sale.id,
      );
      const refund = () =>
        ok(pay, {
          kind: 'CUSTOMER_REFUND',
          locationId: shop,
          method: 'CARD',
          reference: 'CREDIT',
          sourceId: ret.id,
          amount: '10.5',
          reason: 'Customer refund',
          clientKey: randomUUID(),
          confirm: true,
        });
      const initial = await refund();
      const orig = await find(initial.id);
      expect((await api('/books', match(orig.number, '10.25', '0.25'))).body.error.code).toBe('MATCH_AMOUNT');
      await matchOnce(initial.id, '10.75', '0.25');
      const request = correction();
      const [rev, again] = await Promise.all([ok(undo(initial.id), request), ok(undo(initial.id), request)]);
      expect(rev.id).toBe(again.id);
      expect(balance(await books(), 'refund')).toBe('-10.5000');
      expect((await report('refunds')).items[0].outstanding).toBe('10.5000');
      await matchOnce(rev.id, '10.5');
      expect(balance(await books(), 'bank')).toBe('220.2000');
      const corrected = await refund();
      await matchOnce(corrected.id, '10.5');
      expect(balance(await books(), 'bank')).toBe('209.7000');
      const bank = await ok(pay, {
        kind: 'CASH_OUT',
        amount: '32',
        expenseCategory: 'bank',
        method: 'CASH',
        locationId: shop,
        reason: 'Bank deposit',
        confirm: true,
        clientKey: randomUUID(),
      });
      await matchOnce(bank.id, '32');
      expect(await ok('/workflows/cash?locationId=' + shop + '&day=' + day())).toMatchObject({
        inflow: '0.0000',
        outflow: '32.0000',
      });
      const closed = await ok('/workflows/cash', {
        day: day(),
        locationId: shop,
        opening: '100',
        expected: '68',
        counted,
        confirm: true,
        reason: 'Count variance',
      });
      const approve = () =>
        api('/workflows/cash/' + closed.id + '/variance', {
          variance,
          currency: 'USD',
          confirm: true,
          reason: 'Manager reviewed',
        });
      const result = await Promise.all([approve(), approve()]);
      expect(result.map((r) => r.status).sort()).toEqual([200, 409]);
      const stmt = await books();
      for (const [purpose, total] of Object.entries({
        bank: '241.7000',
        cash: counted + '00',
        refund: '0.0000',
        card: '0.0000',
        inventory: '8.5000',
        fees: '0.8000',
        supplier: '-12.7500',
      }))
        expect(balance(stmt, purpose), purpose).toBe(total);
      expect(stmt.metrics).toMatchObject({ sales: '10.5000', cost: '4.2500', expenses, profit, assets });
      expect(await report('profit')).toMatchObject({ expenses, estimatedProfit: profit });
      expect((await report('cash')).items[0]).toMatchObject({
        counted,
        variance,
        opening: '100.00',
        expected: '68.00',
      });
      expect(await db.bankMatch.count({ where: { businessId } })).toBe(5);
      await reconcile();
    },
    20000,
  );
});

describe('General ledger and branch clearing', () => {
  // PostgreSQL timestamps transfers on its real clock. Keep both sides of a
  // possible UTC midnight in range, even when the run starts on the 31st.
  const first = day().slice(0, 7) + '-01',
    now = day(1),
    prior = new Date(new Date(first).getTime() - 86400000).toISOString().slice(0, 10);
  setupRetail({ start: prior + 'T12:00:00Z' });
  const exp = () => ({
    locationId: shop,
    kind: 'EXPENSE',
    expenseCategory: 'transport',
    reason: 'Charge transport',
    method: 'CASH',
    amount: '0.01',
    clientKey: randomUUID(),
    confirm: true,
  });
  it.each([false, true])(
    'keeps in-transit inventory and branch ledgers consistent through monthly locks, pagination, partial transfer and loss, FIFO=%s',
    async (fifo) => {
      if (fifo) await activateOldest();
      const id = await product('2.25', '10');
      await receive(id, '20', '2.25', warehouse);
      let transfer = await ok('/transfers', {
        sourceId: warehouse,
        destinationId: shop,
        clientKey: randomUUID(),
        lines: [{ productId: id, quantity: '16' }],
      });
      const path = '/transfers/' + transfer.id;
      transfer = await ok(path + '/status', { revision: 0, action: 'dispatch', confirm: true });
      const before = await ledger(prior, prior);
      expect(before.metrics).toMatchObject({ assets: '45.0000', liabilities: '45.0000', equity: '0.0000' });
      expect(balance(await ledger(prior, prior, warehouse), 'inventory')).toBe('45.0000');
      expect(balance(await ledger(prior, prior, shop), 'inventory')).toBe('0.0000');
      await moveToNoon(now);
      await ok('/books', { action: 'close', day: prior, confirm: true });
      await moveToNoon(prior);
      expect((await api('/workflows/payments', exp())).body.error?.code).toBe('PERIOD_CLOSED');
      expect(await db.moneyEntry.count({ where: { businessId } })).toBe(0);
      await moveToNoon(now);
      for (const [kind, quantity] of [
        ['RECEIVE', '12'],
        ['LOSS', '2'],
        ['RETURN', '2'],
      ]) {
        const event = await ok(path + '/events', {
          revision: transfer.revision,
          clientKey: randomUUID(),
          confirm: true,
          kind,
          reason: 'Split order',
          lines: [{ lineId: transfer.lines[0].id, quantity }],
        });
        transfer = event.transfer;
      }
      await sell(id, '10');
      for (let i = 0; i < 27; i++) await ok('/workflows/payments', exp());
      await ok('/workflows/cash', {
        day: now,
        locationId: shop,
        opening: '0',
        counted: '99.73',
        expected: '99.73',
        confirm: true,
      });
      const final = await ledger(first, now);
      expect(final.metrics).toMatchObject({
        assets: '117.7300',
        liabilities: '45.0000',
        equity: '72.7300',
        profit: '72.7300',
        sales: '100.0000',
        cost: '22.5000',
        expenses: '0.2700',
        adjustments: '4.5000',
      });
      expect(balance(final, 'cash')).toBe('99.7300');
      expect(balance(final, 'inventory')).toBe('18.0000');
      expect(balance(final, 'interbranch')).toBe('0.0000');
      const source = await ledger(first, now, warehouse),
        destination = await ledger(first, now, shop);
      expect(balance(source, 'interbranch')).toBe('27.0000');
      expect(balance(destination, 'interbranch')).toBe('-27.0000');
      expect(source.metrics).toMatchObject({ profit: '-4.5000', assets: '40.5000', liabilities: '45.0000' });
      expect(destination.metrics).toMatchObject({ profit: '77.2300', assets: '104.2300', liabilities: '27.0000' });
      const page2 = await ok('/books?account=cash&from=' + first + '&to=' + now + '&locationId=' + shop + '&page=2');
      expect(page2.total).toBe(28);
      expect(page2.entries.map((entry: { running: string }) => entry.running)).toEqual([
        '99.7500',
        '99.7400',
        '99.7300',
      ]);
      expect((await ledger(prior, prior)).trial).toEqual(before.trial);
      await reconcile();
    },
    20000,
  );
});

describe('Simultaneous checkout and drawer closing', () => {
  setupRetail();
  async function runRush(shared: boolean) {
    const operators = await Promise.all(Array.from({ length: 8 }, () => staff('CASHIER')));
    await db.business.update({ where: { id: businessId }, data: { salesTaxRate: '5' } });
    await activateOldest();
    const first = await product('3', '10'),
      second = await product('1', '5');
    await receive(first, '3', '3');
    await receive(first, '5', '4');
    await receive(second, '5', '1');
    const drafts = await Promise.all(
      operators.map(({ session }, i) => {
        const lines = [
          { productId: first, quantity: '1' },
          { productId: second, quantity: '1' },
        ];
        return ok(
          '/sales',
          { locationId: shop, clientKey: randomUUID(), lines: i % 2 ? lines.reverse() : lines },
          'post',
          session,
        );
      }),
    );
    const same = randomUUID();
    const commands = drafts.map(() => ({
      clientKey: shared ? same : randomUUID(),
      revision: 0,
      confirm: true,
      expectedTotal: '15.75',
      payment: { method: 'CASH', received: '20' },
    }));
    const attempt = (i: number) =>
      api('/sales/' + drafts[i].id + '/checkout', commands[i], 'post', operators[i]!.session);
    const initial = await Promise.all(drafts.map((_, i) => attempt(i)));
    const replay = await Promise.all(drafts.map((_, i) => attempt(i)));
    const winners = replay.flatMap((r, i) => (r.status === 200 ? [i] : []));
    const count = shared ? 1 : 5;
    expect(winners).toHaveLength(count);
    for (const [i, r] of initial.entries()) {
      if (r.status === 503) {
        expect(r.body.error.code).toBe('TRANSACTION_BUSY');
        continue;
      }
      expect(r.status).toBe(replay[i]!.status);
      if (r.status === 409) expect(r.body.error.code).toBe(shared ? 'IDEMPOTENCY_CONFLICT' : 'INSUFFICIENT_STOCK');
      else expect(r.body).toMatchObject({ id: drafts[i].id, payment: { amount: '15.75', change: '4.25' } });
    }
    const close = {
      locationId: shop,
      day: day(),
      opening: '0',
      counted: shared ? '15.75' : '78.75',
      expected: shared ? '15.75' : '78.75',
      confirm: true,
    };
    const closing = await Promise.all(Array.from({ length: 4 }, () => ok('/workflows/cash', close)));
    expect(new Set(closing.map((r) => r.id)).size).toBe(1);
    const after = await Promise.all([...winners, ...winners].map((i) => attempt(i)));
    expect(after.every((r) => r.status === 200)).toBe(true);
    const ids = winners.map((i) => drafts[i].id).sort();
    expect((await db.salePayment.findMany({ where: { businessId } })).map((r) => r.saleId).sort()).toEqual(ids);
    expect(
      (await db.journalEntry.findMany({ where: { businessId, source: 'SALE' } })).map((r) => r.sourceId).sort(),
    ).toEqual(ids);
    expect(await db.stockMovement.count({ where: { businessId, type: 'SALE' } })).toBe(2 * count);
    expect(await db.sale.count({ where: { businessId, status: 'DRAFT' } })).toBe(8 - count);
    expect(await db.cashClose.count({ where: { businessId } })).toBe(1);
    const gl = await books();
    expect(gl.metrics).toMatchObject(
      shared
        ? { sales: '15.0000', cost: '4.0000', profit: '11.0000' }
        : { sales: '75.0000', cost: '22.0000', profit: '53.0000' },
    );
    expect(balance(gl, 'cash')).toBe(shared ? '15.7500' : '78.7500');
    expect(balance(gl, 'tax')).toBe(shared ? '-0.7500' : '-3.7500');
    expect(balance(gl, 'inventory')).toBe(shared ? '30.0000' : '12.0000');
    await reconcile();
  }
  it.each([false, true])('8 cashiers compete for 5 mixed-cost baskets, same key %s', runRush, 30000);
});

describe('Shop and business permissions', () => {
  setupRetail();
  const q = (view: string) => '/workflows/reports?from=' + day(-1) + '&to=' + day() + '&view=' + view;
  const money = (locationId: string, amount: string, sourceId?: string) => ({
    kind: sourceId ? 'SUPPLIER_PAYMENT' : 'EXPENSE',
    amount,
    method: 'CASH',
    locationId,
    sourceId,
    reason: 'Year location check',
    confirm: true,
    clientKey: randomUUID(),
  });
  async function twoShops() {
    await db.location.update({ where: { id: warehouse }, data: { kind: 'SHOP', name: 'OtherOutlet' } });
    const local = await product('2'),
      remote = await product('5');
    const a = await receive(local, '8', '2'),
      b = await receive(remote, '78', '5', warehouse);
    await sell(local, '2');
    const second = await sell(remote, '7', { locationId: warehouse });
    const limited = await staff('OPERATIONS_MANAGER', { 'locations.all': false });
    await ok('/workflows/payments', money(shop, '4', a.id));
    await ok('/workflows/payments', money(warehouse, '134', b.id));
    await ok('/workflows/payments', money(shop, '1'));
    const foreign = await ok('/workflows/payments', money(warehouse, '7'));
    return {
      ...limited,
      a,
      b,
      second,
      local,
      foreign,
      get: (path: string) => ok(path, undefined, 'get', limited.session),
      query: (path: string) => api(path, undefined, 'get', limited.session),
    };
  }
  it.each([
    { sales: 1, purchases: 1, stock: 1 },
    { expenses: 1, payments: 2, balances: 1 },
  ])(
    'limits reports, exported CSV and rows, charts, stock movements and money to assigned branches %o',
    async (views) => {
      const { get, query, second, a, b, local, session, foreign } = await twoShops();
      expect(await ok(q('summary'))).toMatchObject({ sales: '90.0000', expenses: '8.0000', purchases: '406.0000' });
      expect(await get(q('summary'))).toMatchObject({
        sales: '20.0000',
        expenses: '1.0000',
        purchases: '16.0000',
        estimatedProfit: '15.0000',
      });
      const pi = await get('/workflows/reports/plan-insights?from=' + day(-1) + '&to=' + day());
      expect(pi).toMatchObject({
        branches: [{ id: shop, profit: '15.0000' }],
        consolidated: { sales: '20.0000', profit: '15.0000' },
        products: [{ id: local }],
      });
      for (const [view, count] of Object.entries(views)) {
        for (const suffix of ['', '&export=true&format=rows', '&export=true']) {
          const r = await get(q(view) + suffix);
          expect(r.total, view + suffix).toBe(count);
          expect(JSON.stringify(r)).not.toContain('OtherOutlet');
          expect(JSON.stringify(r)).not.toContain(second.reference);
          expect(JSON.stringify(r)).not.toContain(b.reference);
          if (view === 'balances' && r.items)
            expect(r.items).toMatchObject([{ reference: a.reference, paid: '4.0000', outstanding: '12.0000' }]);
          if (view === 'stock' && r.items)
            expect(r.items).toMatchObject([{ onHand: '6.0000', estimatedValue: '12.0000' }]);
          expect((await query(q(view) + suffix + '&locationId=' + warehouse)).status).toBe(404);
        }
      }
      expect((await get('/workflows/payments')).total).toBe(2);
      for (const url of [
        '/operations/inventory?locationId=' + warehouse,
        '/operations/inventory?view=movements&locationId=' + warehouse,
        '/workflows/payments?locationId=' + warehouse,
        '/workflows/balances/' + b.id + '?kind=SUPPLIER',
        '/workflows/cash?locationId=' + warehouse + '&day=' + day(),
      ])
        expect((await query(url)).status, url).toBe(404);
      expect((await api('/workflows/payments', money(warehouse, '1'), 'post', session)).status).toBe(404);
      expect(
        (
          await api(
            '/workflows/payments/' + foreign.id + '/reverse',
            { clientKey: randomUUID(), confirm: true, reason: 'Correct this charge' },
            'post',
            session,
          )
        ).status,
      ).toBe(404);
      expect(await db.moneyEntry.count({ where: { businessId } })).toBe(4);
    },
    30000,
  );
  it('honors revocation immediately, preserving non-monetary stock and authorized ordinary reports', async () => {
    const { get, query, restrict, member, session, a } = await twoShops();
    await restrict({ 'locations.all': false, 'catalogue.cost': false });
    const masked = await get(q('stock') + '&export=true&format=rows');
    expect(masked.total).toBe(1);
    expect(masked.items[0]).not.toHaveProperty('estimatedValue');
    expect((await get(q('payments'))).items).toMatchObject([{ kind: 'EXPENSE' }]);
    expect((await get('/workflows/payments')).items).toMatchObject([{ kind: 'EXPENSE' }]);
    expect(await get('/operations/inventory?locationId=' + shop)).not.toHaveProperty('stockValuation');
    for (const key of ['balances', 'purchases', 'profit'])
      expect((await query(q(key) + '&export=true')).status).toBe(403);
    await restrict({ 'locations.all': false, 'payments.view': false });
    for (const key of ['payments', 'expenses', 'balances', 'refunds', 'profit', 'cash'])
      expect((await query(q(key) + '&export=true&format=rows')).status).toBe(403);
    expect((await get(q('purchases'))).total).toBe(1);
    expect(await get(q('summary'))).not.toHaveProperty('expenses');
    expect((await query('/workflows/balances/' + a.id + '?kind=SUPPLIER')).status).toBe(403);
    expect((await api('/workflows/payments', money(shop, '1'), 'post', session)).status).toBe(403);
    await db.membership.update({ where: { id: member }, data: { disabledAt: new Date() } });
    for (const url of [
      q('stock'),
      q('summary') + '&export=true',
      '/operations/inventory?locationId=' + shop,
      '/workflows/payments',
    ])
      expect((await query(url)).status).toBe(403);
  });
  it('requires separate membership before any access to a second business', async () => {
    const { session } = await twoShops();
    const other = randomUUID(),
      site = randomUUID();
    await db.business.create({
      data: {
        id: other,
        name: 'Synthetic secondary',
        memberships: { create: { userId, role: 'OWNER' } },
        locations: { create: { id: site, code: 'SECOND', kind: 'SHOP', name: 'Secondary outlet' } },
      },
    });
    try {
      for (const path of [
        q('summary'),
        q('stock') + '&export=true',
        q('balances') + '&export=true&format=rows',
        '/workflows/payments',
        '/operations/inventory?locationId=' + site,
      ]) {
        const res = await api(path, undefined, 'get', session, other);
        expect(res.status, path).toBe(403);
      }
    } finally {
      await db.location.deleteMany({ where: { businessId: other } });
      await db.business.delete({ where: { id: other } });
    }
  });
});
