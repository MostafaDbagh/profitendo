import { expect, it } from 'vitest';
import { passwordHash } from '../src/auth/crypto.js';
import {
  api, businessId, day, db, ok, owner, product, receive, setupRetail, shop, staff, supplierId, userId, warehouse,
} from './retail-fixture.js';

setupRetail();

async function unlinkedReceipt() {
  const item = await product('5');
  const receipt = await receive(item, '4', '5');
  // Reproduce a historical credit receipt that predates mandatory suppliers.
  await db.purchaseDocument.update({ where: { id: receipt.id }, data: { supplierId: null, supplierName: '' } });
  const base = '/operations/purchases/' + receipt.id;
  const common = { supplierId, revision: receipt.revision, reason: 'Assign original vendor', confirm: true };
  return {
    id: receipt.id as string,
    amendment: base + '/amendments',
    discounts: base + '/discounts',
    details: { ...common, documentDate: day(), supplierReference: 'R-102', notes: '' },
    rebate: { ...common, amount: '1' },
  };
}

async function withExpiredTrial(check: () => Promise<void>) {
  const where = { businessId };
  const { trialStartedAt, trialEndsAt } = await db.businessSubscription.findUniqueOrThrow({ where });
  await db.businessSubscription.update({ where, data: {
    trialStartedAt: new Date(Date.now() - 86400000), trialEndsAt: new Date(Date.now() - 1000),
  } });
  try {
    await check();
  } finally {
    await db.businessSubscription.update({ where, data: { trialStartedAt, trialEndsAt } });
  }
}

it('rechecks the owner PIN for supplier repair, discount and history after an unlock expires', async () => {
  const receipt = await unlinkedReceipt();
  const setUnlock = (ownerPinUnlockedUntil: Date | null) =>
    db.authSession.update({ where: { id: owner.session.id }, data: { ownerPinUnlockedUntil } });
  await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('789456') } });
  try {
    const locked = async () => {
      for (const response of [
        await api(receipt.amendment), await api(receipt.amendment, receipt.details),
        await api(receipt.discounts, receipt.rebate),
      ]) {
        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe('OWNER_PIN_REQUIRED');
      }
    };
    await locked();
    await setUnlock(new Date(Date.now() + 60000));
    expect((await ok(receipt.amendment)).items).toEqual([]);
    await ok(receipt.amendment, receipt.details);
    expect((await ok(receipt.amendment)).items).toMatchObject([{ corrected: { supplierId } }]);
    await setUnlock(new Date(Date.now() - 1000));
    await locked();
    expect(await db.purchaseAmendment.count({ where: { businessId, documentId: receipt.id } })).toBe(1);
    expect(await db.stockMovement.count({ where: { businessId } })).toBe(1);
  } finally {
    await setUnlock(null);
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
  }
});

it('blocks supplier repair through either route outside the tenant, owner role or paid access window', async () => {
  const receipt = await unlinkedReceipt();
  const manager = await staff('OPERATIONS_MANAGER');
  const other = await db.business.create({ data: { name: 'Independent business' } });
  const endpoints = [[receipt.amendment, receipt.details], [receipt.discounts, receipt.rebate]] as const;
  try {
    for (const [path, input] of endpoints) {
      expect((await api(path, input, 'post', owner, other.id)).status).toBe(403);
      expect((await api(path, input, 'post', manager.session)).status).toBe(403);
    }
    await withExpiredTrial(async () => {
      for (const [path, input] of endpoints) {
        const denied = await api(path, input);
        expect(denied.status).toBe(402);
        expect(denied.body.error.code).toBe('SUBSCRIPTION_REQUIRED');
      }
    });
    expect(await db.purchaseDocument.findUniqueOrThrow({ where: { id: receipt.id } }))
      .toMatchObject({ supplierId: null, revision: receipt.details.revision });
    expect((await ok(receipt.amendment)).items).toEqual([]);
    await ok(receipt.discounts, receipt.rebate);
    expect(await ok('/workflows/balances/' + receipt.id + '?kind=SUPPLIER')).toMatchObject({ outstanding: '19.0000' });
  } finally {
    await db.business.delete({ where: { id: other.id } });
  }
});

it('reauthorizes the same multi-site deletion before any write-off and permits exactly one per site', async () => {
  const productId = await product('2');
  await receive(productId, '3', '2', shop);
  await receive(productId, '4', '2', warehouse);
  const manager = await staff('OPERATIONS_MANAGER');
  const revision = (await ok('/products/' + productId)).product.revision;
  const remove = () => api('/products/' + productId, { confirm: true, onHand: '7', revision }, 'delete', manager.session);
  const writeOffs = () => db.stockMovement.findMany({ where: { businessId, productId, type: 'PRODUCT_DELETED' } });
  for (const permission of ['catalogue.delete', 'counts.approve', 'locations.all', 'inventory.view']) {
    await manager.restrict({ [permission]: false });
    expect((await remove()).status, permission).toBe(403);
  }
  await manager.restrict({});
  await withExpiredTrial(async () => { expect((await remove()).status).toBe(402); });
  expect(await writeOffs()).toHaveLength(0);
  expect(await db.stockBalance.count({ where: { businessId, productId } })).toBe(2);
  expect((await remove()).status).toBe(200);
  expect((await remove()).status).toBe(200);
  const posted = await writeOffs();
  expect(posted).toHaveLength(2);
  expect(Object.fromEntries(posted.map(row => [row.locationId, row.quantity.toFixed(4)])))
    .toEqual({ [shop]: '-3.0000', [warehouse]: '-4.0000' });
  expect(await db.journalEntry.count({ where: { businessId, source: 'PRODUCT_DELETED' } })).toBe(2);
  expect(await db.authAudit.count({ where: { businessId, action: 'product.deleted', targetId: productId } })).toBe(1);
});
