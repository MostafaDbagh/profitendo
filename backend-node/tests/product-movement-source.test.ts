import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { passwordHash } from '../src/auth/crypto.js';
import {
  adjust, api, businessId, db, ok, owner, product, receive, sell, setupRetail, shop, staff, userId, warehouse,
} from './retail-fixture.js';

setupRetail();

const card = (id: string) => '/products/' + id + '/movements';
const confirm = { action: 'confirm', revision: 0, confirm: true };

it('links receipts, sales, returns and cancellations to the posted document and the exact original invoice', async () => {
  const id = await product('3');
  const bill = await receive(id, '8', '3');
  await receive(id, '4', '3');
  const sale = await sell(id, '2');
  await sell(id, '1');
  const saleLine = { productId: id, sourceLineId: sale.lines[0].id, quantity: '1' };
  const billLine = { productId: id, sourceLineId: bill.lines[0].id, quantity: '1' };
  const damaged = await adjust('CUSTOMER_RETURN', { ...saleLine, condition: 'DAMAGED' }, sale.id);
  const returned = await adjust('SUPPLIER_RETURN', billLine, bill.id);
  async function cancel(kind: string, sourceId: string, line: object) {
    const draft = await ok('/workflows/adjustments', {
      kind, sourceId, locationId: shop, clientKey: randomUUID(), invoiceCancellation: true,
      lines: [line], reason: 'Cancel remaining invoice lines',
    });
    return ok('/workflows/adjustments/' + draft.id + '/status', confirm);
  }
  const saleCancel = await cancel('CUSTOMER_RETURN', sale.id, saleLine);
  const purchaseCancel = await cancel('SUPPLIER_RETURN', bill.id, { ...billLine, quantity: '7' });
  const all = await ok(card(id));
  expect(all.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'PURCHASE', reference: bill.reference, sourceId: bill.id }),
    expect.objectContaining({ type: 'SALE', reference: sale.reference, sourceId: sale.id }),
  ]));
  // Filter out the original document to ensure links also work across pages.
  for (const [type, doc, original, root] of [
    ['SALE_RETURN', damaged, sale, '/sales/'], ['SALE_CANCEL', saleCancel, sale, '/sales/'],
    ['PURCHASE_RETURN', returned, bill, '/operations/purchases/'],
    ['PURCHASE_CANCEL', purchaseCancel, bill, '/operations/purchases/'],
  ] as const) {
    const { items } = await ok(card(id) + '?type=' + type);
    expect(items).toMatchObject([{ type, sourceId: doc.id, invoiceId: original.id, sourceReference: original.reference }]);
    expect(await ok('/workflows/adjustments/' + items[0].sourceId)).toMatchObject({ id: doc.id, status: 'COMPLETED' });
    expect(await ok(root + items[0].invoiceId)).toMatchObject({ id: original.id, status: 'COMPLETED' });
  }
});

it('links real opening, count, damage and transfer records, leaving unmatched stock events unlinked', async () => {
  const { id } = await ok('/products', {
    name: 'Tracked item', purchasePrice: '2', clientKey: randomUUID(),
    openingStock: { locationId: shop, quantity: '10', confirm: true },
  });
  const { items: [opening] } = await ok(card(id));
  expect(await ok('/workflows/adjustments/' + opening.sourceId)).toMatchObject({ kind: 'OPENING', status: 'COMPLETED' });
  for (const [quantity, type] of [['12', 'ADJUSTMENT_IN'], ['11', 'ADJUSTMENT_OUT'], ['11', 'COUNT']] as const) {
    const snapshot = await ok('/workflows/snapshot?locationId=' + shop + '&productId=' + id);
    const doc = await adjust('COUNT', { productId: id, quantity, ...snapshot });
    expect(await ok(card(id) + '?type=' + type)).toMatchObject({ items: [{ sourceId: doc.id }] });
  }
  const damage = await adjust('DAMAGE', { productId: id, quantity: '1' });
  expect(await ok(card(id) + '?type=DAMAGE')).toMatchObject({ items: [{ sourceId: damage.id }] });
  const transfer = await ok('/transfers', {
    sourceId: shop, destinationId: warehouse, clientKey: randomUUID(), lines: [{ productId: id, quantity: '3' }],
  });
  const path = '/transfers/' + transfer.id;
  let sent = await ok(path + '/status', { ...confirm, action: 'dispatch' });
  for (const kind of ['RECEIVE', 'RETURN', 'LOSS']) {
    const event = await ok(path + '/events', {
      clientKey: randomUUID(), kind, revision: sent.revision, confirm: true, reason: 'Transfer inspection',
      lines: [{ lineId: transfer.lines[0].id, quantity: '1' }],
    });
    sent = event.transfer;
  }
  for (const type of ['TRANSFER_IN', 'TRANSFER_OUT', 'TRANSFER_RETURN', 'TRANSFER_LOSS']) {
    expect(await ok(card(id) + '?type=' + type)).toMatchObject({ items: [{ sourceId: transfer.id }] });
  }
  expect((await ok(path)).id).toBe(transfer.id);
  const other = await product('2');
  await db.stockMovement.create({ data: {
    businessId, locationId: shop, productId: other, actorId: userId, sourceId: damage.id, sourceLineId: randomUUID(),
    type: 'DAMAGE', quantity: '-1', reference: damage.reference,
  } });
  expect((await ok(card(other))).items[0]).not.toHaveProperty('sourceId');
});

it('rechecks assigned locations, source permissions, hidden costs and owner PIN before returning links', async () => {
  const id = await product('3');
  const bill = await receive(id, '4', '3');
  const remote = await receive(id, '2', '3', warehouse);
  const sale = await sell(id, '2', { customerName: 'Restricted client' });
  const adjustment = await adjust('CUSTOMER_RETURN', { productId: id, quantity: '1', sourceLineId: sale.lines[0].id }, sale.id);
  const manager = await staff('OPERATIONS_MANAGER', { 'locations.all': false, 'catalogue.cost': false });
  const read = () => ok(card(id), undefined, 'get', manager.session);
  const visible = await read();
  expect(visible.total).toBe(3);
  expect(visible.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ sourceId: bill.id }), expect.objectContaining({ sourceId: sale.id }),
    expect.objectContaining({ sourceId: adjustment.id, invoiceId: sale.id }),
  ]));
  expect(JSON.stringify(visible)).not.toContain(remote.id);
  const receipt = await ok('/operations/purchases/' + bill.id, undefined, 'get', manager.session);
  expect(receipt.lines[0]).not.toHaveProperty('unitCost');
  await manager.restrict({ 'locations.all': false, 'returns.view': false });
  expect((await read()).items.find((r: { type: string }) => r.type === 'SALE_RETURN')).not.toHaveProperty('sourceId');
  await manager.restrict({ 'locations.all': false, 'customers.view': false, 'suppliers.view': false });
  const redacted = (await read()).items;
  expect(JSON.stringify(redacted)).not.toContain(sale.id);
  expect(JSON.stringify(redacted)).not.toContain(bill.id);
  await manager.restrict({ 'locations.all': false, 'sales.view': false, 'purchasing.view': false });
  expect(JSON.stringify((await read()).items)).not.toMatch(/"(?:sourceId|invoiceId)":/);
  expect((await api('/sales/' + sale.id, undefined, 'get', manager.session)).status).toBe(403);
  await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('654321') } });
  try {
    expect(JSON.stringify((await ok(card(id))).items)).not.toMatch(/"(?:sourceId|invoiceId|price|amount)":/);
    await db.authSession.update({ where: { id: owner.session.id }, data: { ownerPinUnlockedUntil: new Date(Date.now() + 60000) } });
    expect((await ok(card(id) + '?type=SALE')).items).toMatchObject([{ sourceId: sale.id }]);
  } finally {
    await db.authSession.update({ where: { id: owner.session.id }, data: { ownerPinUnlockedUntil: null } });
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
  }
});

it('links the redeemed gift to the correct customer profile only with both customer and loyalty access', async () => {
  const id = await product('3');
  await receive(id, '2', '3');
  const { revision } = await db.business.findUniqueOrThrow({ where: { id: businessId } });
  await ok('/sales/loyalty/program', {
    revision, program: { enabled: true, repeat: false, length: 1, stages: [{ step: 1, name: 'Gift', productId: id }] },
  }, 'put');
  const { customer } = await ok('/sales/loyalty/customers', { phone: '+14155550101', name: 'Test customer' });
  await sell(id, '1', { customerId: customer.id });
  const [gift] = (await ok('/sales/loyalty/customers/' + customer.id)).rewards;
  await ok('/sales/loyalty/rewards/' + gift.id + '/redeem', { locationId: shop });
  const path = card(id) + '?type=LOYALTY_GIFT';
  expect((await ok(path)).items).toMatchObject([{ sourceId: gift.id, customerId: customer.id }]);
  const manager = await staff('OPERATIONS_MANAGER');
  for (const denied of ['customers.view', 'loyalty.redeem']) {
    await manager.restrict({ [denied]: false });
    const { items } = await ok(path, undefined, 'get', manager.session);
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty('customerId');
    expect(items[0]).not.toHaveProperty('sourceId');
  }
});
