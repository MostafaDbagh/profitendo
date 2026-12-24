import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { api, businessId, day, db, ok, product, receive, setupRetail, shop, staff, supplierId } from './retail-fixture.js';

setupRetail({ start: '2026-03-01T12:00:00Z' });

it('revalidates an edited sales draft after closing the invoice month and never repeats its collection', async () => {
  const productId = await product('2', '9');
  await receive(productId, '5', '2');
  const draft = await ok('/sales', {
    clientKey: randomUUID(), locationId: shop, lines: [{ productId, quantity: '2' }],
  });
  const path = '/sales/' + draft.id;
  const editDate = (revision: number, date: string) =>
    ok(path + '/invoice-date', { revision, invoiceDate: date + 'T10:00:00Z' }, 'patch');
  const edited = await editDate(draft.revision, day(-1));
  const checkout = {
    revision: draft.revision, clientKey: randomUUID(), confirm: true, expectedTotal: '18',
    payment: { method: 'CASH', received: '20' },
  };
  expect((await api(path + '/checkout', checkout)).body.error?.code).toBe('REVISION_CONFLICT');
  await ok('/books', { action: 'close', day: day(-1), confirm: true });
  const locked = await api(path + '/checkout', { ...checkout, revision: edited.revision });
  expect(locked.body.error?.code).toBe('PERIOD_CLOSED');
  const where = { businessId, sourceId: draft.id };
  expect(await db.salePayment.count({ where: { businessId, saleId: draft.id } })).toBe(0);
  expect(await db.stockMovement.count({ where })).toBe(0);
  expect(await db.journalEntry.count({ where })).toBe(0);

  const corrected = await editDate(edited.revision, day());
  const payment = { ...checkout, revision: corrected.revision };
  await ok(path + '/checkout', payment);
  await ok('/workflows/cash', {
    locationId: shop, day: day(), opening: '0', counted: '18', expected: '18', confirm: true,
  });
  expect((await ok(path + '/checkout', payment)).id).toBe(draft.id);
  const altered = await api(path + '/checkout', { ...payment, payment: { method: 'CASH', received: '18' } });
  expect(altered.body.error?.code).toBe('IDEMPOTENCY_CONFLICT');
  expect(await db.journalEntry.findMany({ where })).toMatchObject([{ source: 'SALE', day: day() }]);
  expect(await db.stockMovement.count({ where })).toBe(1);
  const cash = await db.salePayment.findMany({ where: { businessId, saleId: draft.id } });
  expect(cash.map(p => [p.amount.toFixed(2), p.received.toFixed(2), p.change.toFixed(2)])).toEqual([['18.00', '20.00', '2.00']]);
  expect((await ok('/products/' + productId + '/movements')).closing_balance).toBe('3.0000');
});

it('rolls back an edited cash receipt after settlement permission is revoked and again after drawer closing', async () => {
  const productId = await product('4');
  const lines = [{ productId, quantity: '3', unitCost: '4' }];
  const draft = await ok('/operations/purchases', {
    kind: 'RECEIPT', locationId: shop, supplierId, lines, documentDate: day(),
    clientKey: randomUUID(), paymentTerms: 'CREDIT',
  });
  const path = '/operations/purchases/' + draft.id;
  const updated = await ok(path, { revision: draft.revision, lines, documentDate: day(), paymentTerms: 'CASH' }, 'patch');
  const receipt = { action: 'receive', revision: updated.revision, confirm: true };
  const operator = await staff('OPERATIONS_MANAGER');
  const submit = (revision: number) => api(path + '/status', { ...receipt, revision }, 'post', operator.session);
  expect((await submit(draft.revision)).body.error?.code).toBe('REVISION_CONFLICT');
  await operator.restrict({ 'payments.manage': false });
  expect((await submit(updated.revision)).status).toBe(403);
  await operator.restrict({});
  await ok('/workflows/cash', {
    locationId: shop, day: day(), opening: '20', counted: '20', expected: '20', confirm: true,
  });
  expect((await submit(updated.revision)).body.error?.code).toBe('CASH_DAY_CLOSED');
  expect(await ok(path)).toMatchObject({ revision: updated.revision, status: 'DRAFT', paymentTerms: 'CASH' });
  const where = { businessId, sourceId: draft.id };
  expect(await db.moneyEntry.count({ where })).toBe(0);
  expect(await db.stockMovement.count({ where })).toBe(0);
  expect(await db.journalEntry.count({ where })).toBe(0);
  expect(await db.stockBalance.count({ where: { businessId, productId } })).toBe(0);
});

it('checks current supplier settlement permissions even on retries and posts a reversal exactly once', async () => {
  const receipt = await receive(await product('4'), '5', '4');
  const staffMember = await staff('OPERATIONS_MANAGER');
  const pay = '/workflows/payments';
  const payment = {
    kind: 'SUPPLIER_PAYMENT', sourceId: receipt.id, locationId: shop, method: 'TRANSFER', amount: '12.50',
    clientKey: randomUUID(), reason: 'First instalment', reference: 'Wire 78', confirm: true,
  };
  const post = (url: string, data: object) => api(url, data, 'post', staffMember.session);
  const transfer = await ok(pay, payment, 'post', staffMember.session);
  const undo = pay + '/' + transfer.id + '/reverse';
  const correction = { clientKey: randomUUID(), reason: 'Duplicate bank transfer', confirm: true };
  for (const key of ['payments.manage', 'payments.view', 'catalogue.cost', 'purchasing.manage']) {
    await staffMember.restrict({ [key]: false });
    expect((await post(pay, payment)).status, key).toBe(403);
    expect((await post(undo, correction)).status, key).toBe(403);
  }
  await staffMember.restrict({ 'payments.reverse': false });
  expect((await post(undo, correction)).status).toBe(403);
  const balance = () => ok('/workflows/balances/' + receipt.id + '?kind=SUPPLIER');
  expect(await balance()).toMatchObject({ outstanding: '7.5000', paid: '12.5000' });
  await staffMember.restrict({});
  const results = await Promise.all([post(undo, correction), post(undo, correction)]);
  expect(results.map(r => r.status)).toEqual([201, 201]);
  expect(results[0]!.body.id).toBe(results[1]!.body.id);
  await staffMember.restrict({ 'payments.reverse': false });
  expect((await post(undo, correction)).status).toBe(403);
  expect(await balance()).toMatchObject({ outstanding: '20.0000', paid: '0.0000' });
  expect(await db.moneyEntry.count({ where: { businessId, sourceId: receipt.id } })).toBe(2);
  expect(await db.journalEntry.count({ where: { businessId, source: 'SUPPLIER_PAYMENT' } })).toBe(2);
  expect(await db.authAudit.count({ where: { businessId, targetId: transfer.id, action: 'payment.reversed' } })).toBe(1);
});
