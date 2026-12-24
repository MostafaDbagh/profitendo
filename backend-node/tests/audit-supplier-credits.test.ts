import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  adjust, api, balance, books, businessId, day, db, ok, owner, product, receive,
  reconcile, setupRetail, shop, supplierId, userId,
} from './retail-fixture.js';

setupRetail();

const url = '/operations/purchases/';
const payable = (id: string) => ok('/workflows/balances/' + id + '?kind=SUPPLIER');
const rebate = (revision: number, amount: string) => ({
  revision, amount, confirm: true, reason: 'Supplier agreed final credit',
});
const settlement = (sourceId: string, kind: 'SUPPLIER_PAYMENT' | 'SUPPLIER_REFUND', amount: string) => ({
  clientKey: randomUUID(), sourceId, kind, locationId: shop, method: 'CASH',
  reason: 'Settle supplier statement', amount, confirm: true,
});
const open = (cash: string, supplier = '0') => ok('/books', {
  action: 'open', currency: 'USD', cash, supplier, inventory: '0', refund: '0',
  bank: '0', card: '0', tax: '0', confirm: true,
});

it('repairs an unlinked credit purchase without netting the penny receivable against another supplier', async () => {
  await open('100');
  const id = await product('10');
  const first = await receive(id, '10', '10');
  await ok('/workflows/payments', settlement(first.id, 'SUPPLIER_PAYMENT', '99.99'));
  const other = await ok('/operations/suppliers', { name: 'Other supplier' });
  const second = await ok('/operations/purchases', {
    clientKey: randomUUID(), kind: 'RECEIPT', locationId: shop, supplierId: other.id,
    paymentTerms: 'CREDIT', documentDate: day(), lines: [{ productId: id, quantity: '3', unitCost: '10' }],
  });
  await ok(url + second.id + '/status', { action: 'receive', revision: 0, confirm: true });
  // Recreate a historical missing link on the first receipt after partial payment.
  await db.purchaseDocument.update({ where: { id: first.id }, data: { supplierId: null, supplierName: '' } });
  const repair = { ...rebate(first.revision, '0.02'), supplierId };
  expect(await ok(url + first.id + '/discounts', repair)).toMatchObject({
    invoiceTotal: '99.9800', outstanding: '0.0000', refundDue: '0.0100',
  });
  expect((await api(url + first.id + '/discounts', repair)).status).toBe(409);
  const check = async (refunded: boolean) => {
    const statement = await books();
    // USD 130 stock plus USD 0.02 split between drawer and receivable.
    expect(statement.metrics).toMatchObject({
      assets: '130.0200', liabilities: '30.0000', equity: '100.0200', profit: '0.0200',
    });
    expect(balance(statement, 'cash')).toBe(refunded ? '0.0200' : '0.0100');
    expect(balance(statement, 'supplier')).toBe(refunded ? '-30.0000' : '-29.9900');
    expect(await payable(first.id)).toMatchObject({
      paid: '99.9900', outstanding: '0.0000', refundDue: refunded ? '0.0000' : '0.0100',
    });
    expect(await payable(second.id)).toMatchObject({ outstanding: '30.0000', refundDue: '0.0000' });
  };
  await check(false);
  const refund = await ok('/workflows/payments', settlement(first.id, 'SUPPLIER_REFUND', '0.01'));
  await check(true);
  await ok('/workflows/payments/' + refund.id + '/reverse', {
    clientKey: randomUUID(), confirm: true, reason: 'Returned cheque',
  });
  await check(false);
  expect(await db.stockMovement.count({ where: { businessId, productId: id } })).toBe(2);
  expect(await db.journalEntry.count({ where: { businessId, source: 'PURCHASE_DISCOUNT' } })).toBe(1);
  await reconcile();
});

it('settles a pre-books imported receipt with two late credits and a partial payment without adding stock', async () => {
  const productId = await product('0.3333');
  const draft = await ok('/operations/purchases', {
    kind: 'RECEIPT', clientKey: randomUUID(), supplierId, locationId: shop,
    paymentTerms: 'CREDIT', documentDate: day(-20),
    lines: [{ productId, quantity: '3', unitCost: '0.3333' }],
  });
  // An old invoice has no persisted line total, original journal or stock posting.
  await db.purchaseLine.update({ where: { id: draft.lines[0].id }, data: { netAmount: null } });
  await db.purchaseDocument.update({ where: { id: draft.id }, data: {
    revision: 1, supplierId: null, supplierName: '', completedAt: new Date(day(-20)),
    completedBy: userId, completedName: owner.user.name, status: 'COMPLETED',
  } });
  await db.business.update({ where: { id: businessId }, data: { booksNeedsOpening: true } });
  await open('1', '1');
  const endpoint = url + draft.id + '/discounts';
  expect(await ok(endpoint, { ...rebate(1, '0.01'), supplierId })).toMatchObject({
    invoiceTotal: '0.9900', outstanding: '0.9900',
  });
  await ok('/workflows/payments', settlement(draft.id, 'SUPPLIER_PAYMENT', '0.98'));
  await ok(endpoint, rebate(2, '0.01'));
  expect(await payable(draft.id)).toMatchObject({
    gross: '0.9800', paid: '0.9800', outstanding: '0.0000', refundDue: '0.0000',
  });
  expect((await api('/workflows/payments', settlement(draft.id, 'SUPPLIER_PAYMENT', '0.01'))).body.error.code)
    .toBe('PAYMENT_EXCEEDS_BALANCE');
  const statement = await books();
  expect(balance(statement, 'supplier')).toBe('0.0000');
  expect(balance(statement, 'purchasediscount')).toBe('-0.0200');
  expect(balance(statement, 'cash')).toBe('0.0200');
  expect(await db.journalEntry.count({ where: { businessId, source: 'RECEIPT' } })).toBe(0);
  expect(await ok('/products/' + productId + '/movements')).toMatchObject({
    total: 0, onHand: '0.0000', purchases: [], reconciliation: { matches: true },
  });
  await reconcile();
});

it('allocates a remaining cent over three supplier returns and zeroes out the rebate and variance', async () => {
  const productId = await product('1');
  const receipt = await receive(productId, '3', '1');
  await ok(url + receipt.id + '/discounts', rebate(receipt.revision, '2.99'));
  const line = { productId, quantity: '1', sourceLineId: receipt.lines[0].id };
  // A single cent split across three equal returns rounds cumulatively to 0, 1, 1 cents.
  for (const expected of ['0', '0.01', '0']) {
    const returned = await adjust('SUPPLIER_RETURN', line, receipt.id);
    expect(returned.total).toBe(expected);
  }
  expect(await payable(receipt.id)).toMatchObject({
    gross: '0.0100', credit: '0.0100', refundDue: '0.0000', outstanding: '0.0000',
  });
  const statement = await books();
  expect(balance(statement, 'purchasediscount')).toBe('-2.9900');
  expect(balance(statement, 'variance')).toBe('2.9900');
  expect(statement.metrics.profit).toBe('0.0000');
  expect(await ok('/products/' + productId + '/movements')).toMatchObject({
    total: 4, total_in: '3.0000', total_out: '3.0000', closing_balance: '0.0000',
  });
  await reconcile();
});
