import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it } from 'vitest';
import { post } from '../src/books/post.js';
import {
  api,
  balance,
  books,
  businessId,
  day,
  db,
  ok,
  owner,
  product,
  reconcile,
  report,
  sell,
  setupRetail,
  shop,
  supplierId,
  userId,
} from './retail-fixture.js';

setupRetail();
beforeEach(async () => {
  await db.business.update({ where: { id: businessId }, data: { baseCurrency: 'SYP' } });
});

const purchases = '/operations/purchases';
const discount = { revision: 1, amount: '100', reason: 'Supplier rebate', confirm: true };

// Insert the legacy movements directly. Updating a modern movement to clear
// its cost would violate the database's append-only stock history.
async function legacyReceipt(productId: string, offset: number, preBooks = false) {
  const draft = await ok(purchases, {
    clientKey: randomUUID(),
    kind: 'RECEIPT',
    ...(preBooks ? {} : { supplierId }),
    locationId: shop,
    documentDate: day(offset),
    paymentTerms: 'CREDIT',
    lines: [{ productId, quantity: '10', unitCost: '100' }],
  });
  const postedAt = new Date(day(offset));
  const key = { businessId, locationId: shop, productId };
  await db.$transaction(async (tx) => {
    await tx.purchaseDocument.update({
      where: { id: draft.id },
      data: {
        status: 'COMPLETED',
        revision: 1,
        completedAt: postedAt,
        completedBy: userId,
        completedName: owner.user.name,
      },
    });
    await tx.stockBalance.upsert({
      where: { businessId_locationId_productId: key },
      create: { ...key, onHand: '10' },
      update: { onHand: { increment: '10' } },
    });
    await tx.stockMovement.create({
      data: {
        ...key,
        sourceId: draft.id,
        sourceLineId: draft.lines[0].id,
        actorId: userId,
        type: 'PURCHASE_RECEIPT',
        quantity: '10',
        reference: draft.reference,
        createdAt: postedAt,
        costAmount: null,
      },
    });
    if (preBooks) return;
    await post(
      tx,
      {
        businessId,
        locationId: shop,
        source: 'RECEIPT',
        sourceId: draft.id,
        reference: draft.reference,
        postedAt,
        actorId: userId,
        currency: 'SYP',
      },
      { inventory: 1000_0000n, supplier: -1000_0000n },
    );
  });
  return draft.id as string;
}

async function legacySale(productId: string) {
  const sale = await ok('/sales', {
    locationId: shop,
    clientKey: randomUUID(),
    lines: [{ productId, quantity: '4' }],
  });
  const postedAt = new Date(day(-1));
  const key = { businessId, locationId: shop, productId };
  await db.$transaction(async (tx) => {
    await tx.stockBalance.update({
      where: { businessId_locationId_productId: key },
      data: { onHand: { decrement: '4' } },
    });
    await tx.stockMovement.create({
      data: {
        ...key,
        sourceId: sale.id,
        sourceLineId: sale.lines[0].id,
        actorId: userId,
        type: 'SALE',
        quantity: '-4',
        reference: sale.reference,
        createdAt: postedAt,
        costAmount: null,
      },
    });
    await tx.salePayment.create({
      data: {
        businessId,
        saleId: sale.id,
        method: 'CASH',
        amount: '600',
        received: '600',
        change: '0',
        createdAt: postedAt,
        actorId: userId,
        actorName: owner.user.name,
      },
    });
    await tx.sale.update({
      where: { id: sale.id },
      data: {
        status: 'COMPLETED',
        revision: 1,
        completedAt: postedAt,
        completedBy: userId,
        completedName: owner.user.name,
        checkoutKey: randomUUID(),
        checkoutHash: 'legacy',
      },
    });
    await post(
      tx,
      {
        businessId,
        locationId: shop,
        source: 'SALE',
        sourceId: sale.id,
        reference: sale.reference,
        postedAt,
        actorId: userId,
        currency: 'SYP',
      },
      { cash: 600_0000n, sales: -600_0000n, inventory: -400_0000n, cost: 400_0000n },
    );
  });
  return sale.id as string;
}

it('discounts a receipt from before the opening balances without a supplier or original journal', async () => {
  const productId = await product('100');
  const id = await legacyReceipt(productId, -22, true);
  await db.business.update({ where: { id: businessId }, data: { booksNeedsOpening: true } });
  await ok('/books', {
    action: 'open', currency: 'SYP', inventory: '1000', supplier: '1000',
    cash: '0', bank: '0', card: '0', refund: '0', tax: '0', confirm: true,
  });
  const url = purchases + '/' + id;
  expect(await ok(url + '/discounts', discount)).toMatchObject({
    invoiceTotal: '900.0000', outstanding: '900.0000',
  });
  const statement = await books();
  expect(balance(statement, 'supplier')).toBe('-900.0000');
  expect(balance(statement, 'inventory')).toBe('900.0000');
  expect(statement.metrics.debit).toBe(statement.metrics.credit);
  const stock = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(stock.stockValuation.total)).toBe(900);
  expect(await db.journalEntry.count({ where: { businessId, source: 'RECEIPT' } })).toBe(0);
});

it('applies a 100 SYP rebate to a 1000 SYP receipt with unpriced historic movements and sale line', async () => {
  const productId = await product('100', '150');
  const id = await legacyReceipt(productId, -2);
  const saleId = await legacySale(productId);
  const url = purchases + '/' + id;
  const saleLine = await db.saleLine.findFirstOrThrow({ where: { businessId, saleId } });
  expect(saleLine.costAmount).toBeNull();
  expect(saleLine.unitCost.toFixed(4)).toBe('100.0000');
  await reconcile();
  expect(await ok(url + '/discounts', discount)).toMatchObject({
    invoiceTotal: '900.0000',
    outstanding: '900.0000',
    refundDue: '0.0000',
    revision: 2,
  });
  expect((await api(url + '/discounts', discount)).status).toBe(409);
  expect(await ok(url)).toMatchObject({ currency: 'SYP', invoiceTotal: '900.0000', revision: 2 });
  expect((await ok(url + '/amendments')).items).toMatchObject([
    {
      previous: { invoiceTotal: '1000.0000' },
      corrected: { currency: 'SYP', invoiceTotal: '900.0000', discount: '100.0000' },
    },
  ]);
  expect(await ok('/workflows/balances/' + id + '?kind=SUPPLIER')).toMatchObject({
    currency: 'SYP',
    gross: '900.0000',
    outstanding: '900.0000',
    refundDue: '0.0000',
  });
  expect(await db.saleLine.findFirstOrThrow({ where: { businessId, saleId } })).toEqual(saleLine);
  expect(await db.stockMovement.count({ where: { businessId, productId, costAmount: null } })).toBe(2);
  expect(await db.journalEntry.count({ where: { businessId, source: 'PURCHASE_DISCOUNT' } })).toBe(1);
  expect(balance(await books(shop), 'inventory')).toBe('540.0000');
  expect(await report('summary', shop)).toMatchObject({
    currency: 'SYP',
    estimatedCost: '360.0000',
    grossProfit: '240.0000',
  });
  await reconcile();
});

it('pools two legacy SYP receipts before a modern sale and leaves the other supplier invoice intact', async () => {
  const productId = await product('100', '150');
  const first = await legacyReceipt(productId, -3);
  const second = await legacyReceipt(productId, -2);
  const original = await ok(purchases + '/' + second);
  await sell(productId, '4');
  await ok(purchases + '/' + first + '/discounts', discount);
  expect(await ok(purchases + '/' + second)).toEqual(original);
  // 20 units now carry 1900 SYP. Four sold units take 380, leaving 1520.
  const statement = await books(shop);
  expect(balance(statement, 'inventory')).toBe('1520.0000');
  expect(balance(statement, 'supplier')).toBe('-1900.0000');
  expect(await report('summary', shop)).toMatchObject({
    currency: 'SYP',
    purchases: '1900.0000',
    estimatedCost: '380.0000',
    grossProfit: '220.0000',
  });
  await reconcile();
});
