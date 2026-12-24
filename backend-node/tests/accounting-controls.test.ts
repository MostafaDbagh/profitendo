import { it, expect, describe } from 'vitest';
import { prepareReportBatch } from '../src/reports/delivery-worker.js';
import { queueDailyReports } from '../src/reports/daily.js';
import { randomUUID } from 'node:crypto';
import {
  auth,
  userId,
  advanceTo,
  setupRetail,
  db,
  day,
  businessId,
  shop,
  supplierId,
  staff,
  api,
  ok,
  product,
  receive,
  sell,
  report,
  reconcile,
} from './retail-fixture.js';

const purchases = '/operations/purchases';
const stock = async () => (await ok('/operations/inventory?view=balances&locationId=' + shop)).items[0];
async function receipt(id: string, price = '8.75', terms = 'CASH', discount = '0') {
  const draft = await ok(purchases, {
    clientKey: randomUUID(),
    kind: 'RECEIPT',
    paymentTerms: terms,
    supplierId: terms === 'CASH' ? null : supplierId,
    locationId: shop,
    documentDate: day(),
    discount,
    lines: [{ productId: id, quantity: '2', unitCost: price }],
  });
  return ok(purchases + '/' + draft.id + '/status', { action: 'receive', revision: 0, confirm: true });
}
async function pnl(offset = 0, view = 'summary', exportCsv = false) {
  return ok(
    '/workflows/reports?view=' +
      view +
      '&from=' +
      day(offset) +
      '&to=' +
      day(offset) +
      (exportCsv ? '&export=true' : ''),
  );
}
async function checkout(productId: string, date: string | null, session?: Parameters<typeof api>[3]) {
  const draft = await ok(
    '/sales',
    { clientKey: randomUUID(), locationId: shop, lines: [{ productId, quantity: '1' }] },
    'post',
    session,
  );
  const path = '/sales/' + draft.id;
  let revision = 0;
  if (date) {
    const edit = await api(path + '/invoice-date', { revision, invoiceDate: date }, 'patch', session);
    if (edit.status >= 400) return { status: edit.status, code: edit.body.error.code };
    revision = edit.body.revision;
  }
  const sale = await api(
    path + '/checkout',
    {
      revision,
      clientKey: randomUUID(),
      confirm: true,
      expectedTotal: draft.total,
      payment: { method: 'CASH', received: draft.total },
    },
    'post',
    session,
  );
  return { status: sale.status, code: sale.body.error?.code };
}
describe('Accounting controls', () => {
  setupRetail();
  it('A1 reported profit independently agrees with 200.00 - 62.16 - 6.47 - 1.16', async () => {
    const sold = await product('62.16', '200'),
      held = await product('2');
    await receive(sold, '1', '62.16');
    await receive(held, '2', '2');
    await sell(sold, '1');
    await ok('/workflows/payments', {
      kind: 'EXPENSE',
      expenseCategory: 'transport',
      amount: '6.47',
      clientKey: randomUUID(),
      locationId: shop,
      method: 'CASH',
      reason: 'Delivery charge',
      confirm: true,
    });
    await ok('/products/' + held, { revision: 0, purchasePrice: '1.42' }, 'patch');
    for (const view of ['summary', 'profit']) {
      const { netSalesExTax, estimatedCost, grossProfit, expenses, stockProfitImpact, estimatedProfit } = await pnl(
        0,
        view,
      );
      const actual = { netSalesExTax, estimatedCost, grossProfit, expenses, stockProfitImpact, estimatedProfit };
      expect(actual).toEqual({
        netSalesExTax: '200.0000',
        estimatedCost: '62.1600',
        grossProfit: '137.8400',
        expenses: '6.4700',
        stockProfitImpact: '-1.1600',
        estimatedProfit: '130.2100',
      });
    }
    await reconcile();
  });
  it('rejects a pre-opening invoice on edit and rechecks legacy drafts before any stock or payment posts', async () => {
    const productId = await product('2');
    await receive(productId, '2', '2');
    const draft = await ok('/sales', { clientKey: randomUUID(), locationId: shop, lines: [{ productId, quantity: '1' }] });
    const path = '/sales/' + draft.id;
    const invoiceDate = day(-5) + 'T12:00';
    const edit = await api(path + '/invoice-date', { revision: 0, invoiceDate }, 'patch');
    expect(edit.body.error.code).toBe('INVOICE_BEFORE_OPENING');
    await db.sale.update({ where: { id: draft.id }, data: { invoiceDate: new Date(invoiceDate + 'Z') } });
    const paid = await api(path + '/checkout', {
      revision: 0, confirm: true, clientKey: randomUUID(), expectedTotal: draft.total,
      payment: { method: 'CASH', received: draft.total },
    });
    expect(paid.body.error.code).toBe('INVOICE_BEFORE_OPENING');
    expect(await db.salePayment.count({ where: { businessId, saleId: draft.id } })).toBe(0);
    expect(await db.stockMovement.count({ where: { businessId, sourceId: draft.id } })).toBe(0);
  });

  it.each(['current', 'legacy'])('excludes a later drawer approval from an earlier snapshot (%s journal)', async (version) => {
    const yesterday = day(-1);
    const drawer = await ok('/workflows/cash', {
      locationId: shop, day: yesterday, opening: '100', expected: '100', counted: '99',
      reason: 'One short after recount', confirm: true,
    });
    const path = '/workflows/report-delivery';
    await ok(path + '/settings', { revision: 0, enabled: false, reportTypes: ['EXPENSES', 'NET_PROFIT'], language: 'en' }, 'put');
    const queue = () => ok(path + '/send', { clientKey: randomUUID(), from: yesterday, to: yesterday });
    const earlier = await queue();
    if (version === 'current') {
      await ok('/workflows/cash/' + drawer.id + '/variance', {
        currency: 'USD', variance: '-1', reason: 'Reviewed shortage after recount', confirm: true,
      });
    } else {
      // Simulate approval on a database from before the recording timestamp was introduced.
      await db.$transaction(async tx => {
        await tx.chartAccount.create({ data: {
          businessId, purpose: 'cashvariance', code: '6100', name: 'Cash over and short', category: 'expenses', nature: 'debit',
        } });
        const entry = await tx.journalEntry.create({ data: {
          businessId, source: 'CASH_VARIANCE', sourceId: drawer.id, actorId: userId, locationId: shop,
          reference: 'Legacy approval', day: yesterday, currency: 'USD', postedAt: new Date(yesterday + 'T12:00Z'), recordedAt: null,
        } });
        await tx.journalLine.createMany({ data: [
          { businessId, entryNumber: entry.number, purpose: 'cash', amount: '-1' },
          { businessId, entryNumber: entry.number, purpose: 'cashvariance', amount: '1' },
        ] });
        await tx.authAudit.create({ data: { businessId, userId, action: 'cash.variance.approved', targetId: drawer.id } });
      });
    }
    const later = await queue();
    await prepareReportBatch(db, auth.settings);
    async function expenses(id: string) {
      const snapshot = await ok(path + '/' + id);
      return snapshot.sections[0].metrics.find((item: { key: string }) => item.key === 'expenses').value;
    }
    expect(await expenses(earlier.id)).toBe('$0.00');
    expect(await expenses(later.id)).toBe('$1.00');
    expect((await pnl(-1, 'profit')).expenses).toBe('1.0000');
  });

  it('includes a completed same-day sale even when the invoice hour is later than the request', async () => {
    const id = await product('2');
    await receive(id, '2', '2');
    expect((await checkout(id, day() + 'T23:59')).status).toBe(200);
    const path = '/workflows/report-delivery';
    await ok(path + '/settings', { revision: 0, enabled: false, reportTypes: ['SALES'], language: 'en' }, 'put');
    const queue = await ok(path + '/send', { clientKey: randomUUID(), from: day(), to: day() });
    await sell(id, '1');
    await prepareReportBatch(db, auth.settings);
    const snapshot = await ok(path + '/' + queue.id);
    expect(snapshot.sections[0].metrics.find((item: { key: string }) => item.key === 'saleCount').value).toBe('1');
    expect((await pnl()).saleCount).toBe(2);
  });

  it('A2 a future invoice cannot move a collected sale out of the current reporting day', async () => {
    const id = await product('2');
    await receive(id, '1', '2');
    const { session } = await staff('CASHIER');
    const result = await checkout(id, day(1) + 'T12:00', session);
    expect(result).toEqual({ status: 422, code: 'FUTURE_INVOICE_DATE' });
    // Also guard checkout of a draft dated before this validation was introduced.
    const draft = await db.sale.findFirstOrThrow({ where: { businessId } });
    await db.sale.update({ where: { id: draft.id }, data: { invoiceDate: new Date(day(1) + 'T12:00Z') } });
    const rejected = await api(
      '/sales/' + draft.id + '/checkout',
      {
        revision: 0,
        clientKey: randomUUID(),
        confirm: true,
        expectedTotal: '10.0000',
        payment: { method: 'CASH', received: '10.0000' },
      },
      'post',
      session,
    );
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe('FUTURE_INVOICE_DATE');
    expect(await db.salePayment.count({ where: { businessId } })).toBe(0);
    expect(await db.journalEntry.count({ where: { businessId, source: 'SALE' } })).toBe(0);
    expect(Number((await stock()).onHand)).toBe(1);
  });
  for (const action of ['reversal', 'discount', 'return'])
    it('A3 no unassigned open balance after a cash purchase ' + action, async () => {
      const id = await product('8.75'),
        doc = await receipt(id);
      const payment = await db.moneyEntry.findFirstOrThrow({
        where: { businessId, sourceId: doc.id, kind: 'SUPPLIER_PAYMENT' },
      });
      const url = purchases + '/' + doc.id;
      const draft =
        action === 'return' &&
        (await ok('/workflows/adjustments', {
          kind: 'SUPPLIER_RETURN',
          locationId: shop,
          sourceId: doc.id,
          lines: [{ productId: id, sourceLineId: doc.lines[0].id, quantity: '1' }],
          reason: 'Return to vendor',
          clientKey: randomUUID(),
        }));
      const attempt = (revision: number) => {
        if (action === 'reversal')
          return api('/workflows/payments/' + payment.id + '/reverse', {
            clientKey: randomUUID(),
            reason: 'Erroneous cash payment',
            confirm: true,
          });
        if (action === 'discount')
          return api(url + '/discounts', { revision, reason: 'Late supplier credit', amount: '2', confirm: true });
        return api('/workflows/adjustments/' + draft.id + '/status', { action: 'confirm', revision: 0, confirm: true });
      };
      const state = () =>
        Promise.all([
          db.journalEntry.count({ where: { businessId } }),
          db.stockMovement.count({ where: { businessId } }),
          db.moneyEntry.count({ where: { businessId } }),
          stock(),
          ok(url),
        ]);
      const before = await state();
      const blocked = await attempt(doc.revision);
      expect(blocked.status).toBe(422);
      expect(blocked.body.error.code).toBe('SUPPLIER_BALANCE_REQUIRED');
      expect(await state()).toEqual(before);
      expect((await report('balances')).items[0]).toMatchObject({ outstanding: '0.0000', refundDue: '0.0000' });
      await ok(url + '/amendments', {
        revision: doc.revision,
        documentDate: day(),
        notes: '',
        supplierReference: '',
        supplierId,
        reason: 'Identify the vendor',
        confirm: true,
      });
      const retry = await attempt(doc.revision + 1);
      expect(retry.status, retry.text).toBeLessThan(300);
      expect((await report('balances')).items[0]).toMatchObject({
        supplier: 'Vendor',
        outstanding: action === 'reversal' ? '17.5000' : '0.0000',
        refundDue: action === 'return' ? '8.7500' : action === 'discount' ? '2.0000' : '0.0000',
      });
      await reconcile();
    });
  it('flags old unassigned cash balances, prevents partial settlements and clears the flag after linking', async () => {
    const doc = await receipt(await product('8.75'));
    const url = purchases + '/' + doc.id;
    const amend = {
      documentDate: day(),
      notes: '',
      supplierReference: '',
      supplierId,
      reason: 'Identify vendor',
      confirm: true,
    };
    await ok(url + '/amendments', { ...amend, revision: doc.revision });
    const payment = await db.moneyEntry.findFirstOrThrow({
      where: { businessId, sourceId: doc.id, kind: 'SUPPLIER_PAYMENT' },
    });
    await ok('/workflows/payments/' + payment.id + '/reverse', {
      clientKey: randomUUID(),
      reason: 'Wrong payment',
      confirm: true,
    });
    await db.purchaseDocument.update({ where: { id: doc.id }, data: { supplierId: null, supplierName: '' } });
    expect((await ok(url)).unassignedBalance).toBe(true);
    expect((await ok(purchases + '?kind=ALL&includeValues=true')).items[0].unassignedBalance).toBe(true);
    const { session } = await staff('OPERATIONS_MANAGER', { 'payments.view': false, 'catalogue.cost': true });
    expect((await ok(url, undefined, 'get', session)).unassignedBalance).toBeUndefined();
    const restricted = await ok(purchases + '?kind=ALL&includeValues=true', undefined, 'get', session);
    expect(restricted.items[0].unassignedBalance).toBeUndefined();
    const partial = await api('/workflows/payments', {
      clientKey: randomUUID(),
      locationId: shop,
      sourceId: doc.id,
      method: 'CARD',
      kind: 'SUPPLIER_PAYMENT',
      reference: 'P1',
      amount: '5',
      confirm: true,
      reason: 'Partial payment',
    });
    expect(partial.body.error.code).toBe('SUPPLIER_BALANCE_REQUIRED');
    await ok(url + '/amendments', { ...amend, revision: doc.revision + 1 });
    expect((await ok(url)).unassignedBalance).toBeUndefined();
    expect((await report('balances')).items[0]).toMatchObject({ supplier: 'Vendor', outstanding: '17.5000' });
  });
  it('A4 explicit stock cost edit to the catalogue price actually revalues the discounted stock', async () => {
    const id = await product('10');
    await receipt(id, '10', 'CREDIT', '4');
    const original = await stock();
    await ok(
      '/products/' + id,
      { revision: original.product.revision, name: 'Updated item', purchasePrice: '10' },
      'patch',
    );
    const before = await stock();
    const { session } = await staff('OPERATIONS_MANAGER', { 'inventory.revalue': false, 'catalogue.cost': true });
    const revalue = { revision: before.product.revision, purchasePrice: '10' };
    const denied = await api('/products/' + id, revalue, 'patch', session);
    expect(denied.status).toBe(403);
    const change = await api('/products/' + id, revalue, 'patch');
    const after = await stock();
    const entries = await db.journalEntry.count({ where: { businessId, source: 'CATALOGUE_COST' } });
    expect(Number(before.unitCost)).toBe(8);
    expect(change.status).toBe(200);
    expect(Number(after.unitCost)).toBe(10);
    expect(Number(after.stockValue)).toBe(20);
    expect(entries).toBe(1);
    const adjustment = await db.journalEntry.findFirstOrThrow({
      where: { businessId, source: 'CATALOGUE_COST' },
      include: { lines: true },
    });
    expect(adjustment.reference).toContain('8.0000 → 10');
    expect(Object.fromEntries(adjustment.lines.map((line) => [line.purpose, line.amount.toFixed(2)]))).toEqual({
      inventory: '4.00',
      variance: '-4.00',
    });
    await reconcile();
  });
  it('A5 signed adjustment remains a decimal in profit CSV', async () => {
    const id = await product('2');
    await receive(id, '2', '2');
    await ok('/products/' + id, { revision: 0, purchasePrice: '1.42' }, 'patch');
    const row = (await pnl(0, 'profit', true)).csv.split('\r\n').find((s: string) => s.includes('stockProfitImpact'));
    expect(row).toContain('"-1.1600"');
  });
});
describe('Day boundaries and reporting snapshots', () => {
  setupRetail({ start: '2026-12-23T00:30:00Z' });
  it('A6 the same sale instant gets the same closed-day treatment with or without an explicit date', async () => {
    const id = await product('2');
    await receive(id, '2', '2');
    await db.business.update({
      where: { id: businessId },
      data: { booksClosedThrough: day(-1), reportingTimezone: 'America/New_York' },
    });
    const explicit = await checkout(id, '2026-12-22T19:30');
    const implicit = await checkout(id, null);
    const closed = await pnl(-1);
    const ledger = await db.journalEntry.findMany({ where: { businessId, source: 'SALE' }, select: { day: true } });
    expect(explicit).toEqual({ status: 409, code: 'PERIOD_CLOSED' });
    expect(implicit).toEqual(explicit);
    expect(closed.saleCount).toBe(0);
    expect(ledger).toHaveLength(0);
  });
  it('freezes the 23 and 25 hour local days and keeps cash-only requests on the ledger clock', async () => {
    await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'America/New_York' } });
    const path = '/workflows/report-delivery';
    await ok(path + '/settings', { revision: 0, enabled: false, reportTypes: ['SALES'], language: 'en' }, 'put');
    const queue = async (date: string) => {
      const { id } = await ok(path + '/send', { clientKey: randomUUID(), from: date, to: date });
      return db.reportDelivery.findFirstOrThrow({ where: { businessId, id } });
    };
    const spring = await queue('2026-03-08'),
      fall = await queue('2026-11-01');
    expect(spring.periodEnd!.getTime() - spring.periodStart!.getTime()).toBe(23 * 3600000);
    expect(fall.periodEnd!.getTime() - fall.periodStart!.getTime()).toBe(25 * 3600000);
    await ok(path + '/settings', { revision: 1, enabled: false, reportTypes: ['CASH'], language: 'en' }, 'put');
    const cash = await queue('2026-12-23');
    expect(cash).toMatchObject({ timezone: 'UTC', cashTimezone: 'UTC', periodStart: new Date('2026-12-23T00:00Z') });
  });
  it('A7 a queued manual report uses the time zone under which it was requested', async () => {
    const id = await product('2');
    await receive(id, '1', '2');
    const result = await checkout(id, '2026-12-22T22:30');
    expect(result.status).toBe(200);
    const before = await pnl(-1);
    await ok(
      '/workflows/report-delivery/settings',
      { revision: 0, enabled: false, reportTypes: ['SALES'], language: 'en' },
      'put',
    );
    const queue = await ok('/workflows/report-delivery/send', { clientKey: randomUUID(), from: day(-1), to: day(-1) });
    const { business } = await ok('');
    await ok('', { revision: business.revision, reportingTimezone: 'Asia/Dubai' }, 'patch');
    await prepareReportBatch(db, auth.settings);
    const snapshot = await ok('/workflows/report-delivery/' + queue.id);
    const delivered = snapshot.sections[0].metrics.find((item: { key: string }) => item.key === 'saleCount').value;
    expect(snapshot.timezone).toBe('UTC');
    expect(before.saleCount).toBe(1);
    expect(delivered).toBe('1');
  });
});
describe('Daily cash report', () => {
  setupRetail({ start: '2026-12-22T20:10:00Z' });
  it('A8 a daily cash report waits for its ledger day to end', async () => {
    const { planId } = await db.businessSubscription.findUniqueOrThrow({ where: { businessId } });
    const clock = new Date();
    await db.manualSubscriptionPayment.create({
      data: {
        businessId,
        planId,
        actorId: userId,
        requestKey: randomUUID(),
        reference: randomUUID(),
        currency: 'USD',
        amountMinor: 999,
        method: 'CASH',
        paidAt: clock,
        startsAt: new Date(day(-1)),
        endsAt: new Date(day(3)),
      },
    });
    try {
      await db.business.update({ where: { id: businessId }, data: { reportingTimezone: 'Asia/Dubai' } });
      await ok(
        '/workflows/report-delivery/settings',
        { revision: 0, enabled: true, reportTypes: ['CASH', 'SALES'], language: 'en' },
        'put',
      );
      const id = await product('2');
      await receive(id, '1', '2');
      await sell(id, '1');
      const requestKey = 'daily:' + day();
      await queueDailyReports(db, clock);
      expect(await db.reportDelivery.count({ where: { businessId, requestKey } })).toBe(0);
      await advanceTo('2026-12-22T23:30:00Z');
      await ok('/workflows/cash', {
        locationId: shop,
        day: day(),
        opening: '0',
        expected: '10',
        counted: '10',
        confirm: true,
      });
      await advanceTo('2026-12-23T00:10:00Z');
      await queueDailyReports(db);
      const daily = await db.reportDelivery.findFirstOrThrow({ where: { businessId, requestKey } });
      await prepareReportBatch(db, auth.settings);
      const snapshot = await ok('/workflows/report-delivery/' + daily.id);
      expect(snapshot).toMatchObject({ timezone: 'Asia/Dubai', cashTimezone: 'UTC' });
      const cash = snapshot.sections.find((section: { type: string }) => section.type === 'CASH');
      expect(cash.title).toContain('UTC');
      expect(cash.metrics).toContainEqual(expect.objectContaining({ key: 'closeCount', value: '1' }));
      await queueDailyReports(db);
      expect(await db.reportDelivery.count({ where: { businessId, requestKey } })).toBe(1);
    } finally {
      await db.manualSubscriptionPayment.deleteMany({ where: { businessId } });
    }
  });
});
describe('Supplier correction and protection', () => {
  setupRetail();
  it('A9 link after a partial payment and late credit preserves all amounts under two simultaneous saves', async () => {
    const id = await product('8.75');
    const doc = await receipt(id, '8.75', 'CREDIT');
    const url = purchases + '/' + doc.id;
    await ok('/workflows/payments', {
      clientKey: randomUUID(),
      locationId: shop,
      sourceId: doc.id,
      method: 'CARD',
      kind: 'SUPPLIER_PAYMENT',
      reference: 'P1',
      amount: '5',
      confirm: true,
      reason: 'Partial payment',
    });
    const late = await ok(url + '/discounts', {
      revision: doc.revision,
      amount: '2',
      confirm: true,
      reason: 'Vendor credit',
    });
    // Represent a historical receipt with payments already recorded before correction.
    await db.purchaseDocument.update({
      where: { id: doc.id },
      data: { supplierId: null, supplierName: '', supplierReference: 'Vendor' },
    });
    const denied = await api(url + '/discounts', {
      revision: late.revision,
      amount: '1',
      confirm: true,
      reason: 'Vendor credit',
    });
    expect(denied.body.error.code).toBe('CREDIT_SUPPLIER_REQUIRED');
    const snapshot = async () =>
      Promise.all([
        db.moneyEntry.findMany({ where: { businessId } }),
        db.stockMovement.findMany({ where: { businessId } }),
        db.journalEntry.findMany({
          where: { businessId },
          orderBy: { number: 'asc' },
          include: { lines: { orderBy: { purpose: 'asc' } } },
        }),
      ]);
    const before = await snapshot();
    const payload = {
      revision: late.revision,
      documentDate: day(),
      notes: '',
      supplierReference: 'Vendor',
      supplierId,
      reason: 'Forgot supplier',
      confirm: true,
    };
    const results = (await Promise.all([api(url + '/amendments', payload), api(url + '/amendments', payload)]))
      .map((r) => r.status)
      .sort();
    const row = (await report('balances')).items[0];
    const history = await ok(purchases + '?kind=ALL&supplierId=' + supplierId + '&includeValues=true');
    expect(results).toEqual([201, 409]);
    expect(await snapshot()).toEqual(before);
    expect(row).toMatchObject({ supplier: 'Vendor', total: '15.5000', paid: '5.0000', outstanding: '10.5000' });
    expect(history.total).toBe(1);
    expect((await ok(url + '/amendments')).items[0].corrected.supplierCode).toBe('VEN');
    await reconcile();
  });
  it('A10 backdated local invoice moves sales and COGS, never the collection', async () => {
    const id = await product('2');
    await receive(id, '1', '2');
    const { business } = await ok('');
    await ok('', { revision: business.revision, reportingTimezone: 'Asia/Dubai' }, 'patch');
    const result = await checkout(id, day(-2) + 'T00:01');
    expect(result.status).toBe(200);
    const invoiceDay = await pnl(-2),
      payment = await db.salePayment.findFirstOrThrow({ where: { businessId } });
    const salesCsv = (await pnl(-2, 'sales', true)).csv;
    const salesList = await ok('/sales?from=' + day(-2) + '&to=' + day(-2));
    expect(invoiceDay).toMatchObject({ sales: '10.0000', estimatedCost: '2.0000', estimatedProfit: '8.0000' });
    expect(salesList.total).toBe(1);
    expect(salesCsv).toContain(day(-2));
    expect(payment.createdAt.toISOString().slice(0, 10)).toBe(day());
  });
  it('A11 all zero day remains zero and an ordinary revaluation posts equal and opposite amounts', async () => {
    const initial = await pnl(0);
    expect(initial.estimatedProfit).toBe('0.0000');
    const id = await product('10');
    await receive(id, '2', '10');
    await ok('/products/' + id, { revision: 0, purchasePrice: '12' }, 'patch');
    const value = await stock();
    const entry = await db.journalEntry.findFirstOrThrow({
      where: { businessId, source: 'CATALOGUE_COST' },
      include: { lines: true },
    });
    const impact = Object.fromEntries(entry.lines.map((l) => [l.purpose, l.amount.toFixed(2)]));
    expect(impact).toEqual({ inventory: '4.00', variance: '-4.00' });
    expect(Number(value.stockValue)).toBe(24);
    await reconcile();
  });
});
