import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { passwordHash } from '../src/auth/crypto.js';
import {
  api, businessId, db, ok, owner, product, receive, sell, setupRetail, shop, staff, userId, warehouse,
} from './retail-fixture.js';

setupRetail();

const search = (term = '', state = 'all') =>
  `/products/movements/search?state=${state}&page=1&search=${encodeURIComponent(term)}`;
const history = (id: string, location?: string) =>
  `/products/${id}/movements` + (location ? '?locationId=' + location : '');
const differences = (location: string, page = 1) =>
  `/products/movements/mismatches?locationId=${location}&page=${page}`;
const key = (productId: string, locationId: string) => ({ businessId, productId, locationId });

it('keeps the discrepancy warning when repairs remove the last page, then clears it after all repairs', async () => {
  const products = Array.from({ length: 27 }, (_, i) => {
    const code = 'AUDIT-' + String(i).padStart(2, '0');
    return { id: randomUUID(), businessId, sku: code, name: code, unit: 'PIECE', purchasePrice: '1', sellingPrice: '2' };
  });
  await db.product.createMany({ data: products });
  const ids = products.map(p => p.id);
  // Deliberately recreate stock imported without its movement history.
  await db.stockBalance.createMany({ data: ids.map(id => ({ ...key(id, shop), onHand: '0.0001' })) });
  const where = { businessId, locationId: shop, productId: { in: ids } };
  try {
    const first = await ok(differences(shop)), last = await ok(differences(shop, 2));
    expect(first).toMatchObject({ page: 1, total: 27, pageSize: 25 });
    expect(last).toMatchObject({ page: 2, total: 27, pageSize: 25 });
    expect(first.items).toHaveLength(25);
    expect(last.items).toHaveLength(2);
    expect([...first.items, ...last.items].map(row => row.id)).toEqual(ids);
    expect(last.items[1].difference).toBe('0.0001');
    await db.stockBalance.deleteMany({ where: { ...where, productId: { in: ids.slice(25) } } });
    const stalePage = await ok(differences(shop, 2));
    expect(stalePage).toMatchObject({ total: 25, page: 1, items: first.items });
    expect(await ok(differences(warehouse))).toMatchObject({ total: 0, items: [] });
  } finally {
    await db.stockBalance.deleteMany({ where });
  }
  expect(await ok(differences(shop, 2))).toMatchObject({ page: 1, total: 0, items: [] });
});

it('detects a posted receipt with a missing balance and a balance without postings independently', async () => {
  const posted = await product('2'), unposted = await product('3');
  await receive(posted, '2.125', '2');
  const actual = await db.stockBalance.findFirstOrThrow({ where: key(posted, shop) });
  await db.$transaction([
    db.stockBalance.delete({ where: { id: actual.id } }),
    db.stockBalance.create({ data: { ...key(unposted, shop), onHand: '2.125' } }),
  ]);
  try {
    const report = await ok(differences(shop));
    expect(report.total).toBe(2);
    expect(report.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: posted, difference: '-2.1250' }),
      expect.objectContaining({ id: unposted, difference: '2.1250' }),
    ]));
    expect(await ok(history(posted, shop))).toMatchObject({
      onHand: '0.0000', closing_balance: '2.1250', reconciliation: { matches: false, difference: '-2.1250' },
    });
    expect(await ok(history(unposted, shop))).toMatchObject({
      items: [], onHand: '2.1250', closing_balance: '0.0000', reconciliation: { matches: false, difference: '2.1250' },
    });
  } finally {
    await db.$transaction([
      db.stockBalance.create({ data: actual }),
      db.stockBalance.deleteMany({ where: key(unposted, shop) }),
    ]);
  }
  expect((await ok(history(posted, shop))).reconciliation.matches).toBe(true);
  expect((await ok(differences(shop))).total).toBe(0);
});

it('does not cancel opposite errors across locations or disclose an unassigned or archived location', async () => {
  const id = await product('2');
  await receive(id, '8', '2', shop);
  await receive(id, '12', '2', warehouse);
  const reader = await staff('OPERATIONS_MANAGER', { 'locations.all': false });
  const setStock = (local: string, remote: string, archivedAt: Date | null) => db.$transaction([
    db.stockBalance.updateMany({ where: key(id, shop), data: { onHand: local } }),
    db.stockBalance.updateMany({ where: key(id, warehouse), data: { onHand: remote } }),
    db.location.update({ where: { id: warehouse }, data: { archivedAt } }),
  ]);
  await setStock('8.0001', '11.9999', new Date());
  try {
    const all = await ok(history(id));
    expect(all).toMatchObject({
      onHand: '20.0000', closing_balance: '20.0000',
      reconciliation: { matches: false, difference: '0.0000', mismatches: expect.arrayContaining([
        expect.objectContaining({ locationId: shop, difference: '0.0001' }),
        expect.objectContaining({ locationId: warehouse, difference: '-0.0001' }),
      ]) },
    });
    expect((await ok(history(id, warehouse))).reconciliation.difference).toBe('-0.0001');
    expect((await ok(differences(warehouse))).items).toMatchObject([{ id, difference: '-0.0001' }]);
    const scoped = await ok(history(id), undefined, 'get', reader.session);
    expect(scoped).toMatchObject({
      onHand: '8.0001', closing_balance: '8.0000', locations: [{ id: shop }],
      reconciliation: { matches: false, difference: '0.0001', mismatches: [{ locationId: shop }] },
    });
    expect(JSON.stringify(scoped)).not.toContain(warehouse);
    for (const path of [history(id, warehouse), differences(warehouse)])
      expect((await api(path, undefined, 'get', reader.session)).status).toBe(404);
  } finally {
    await setStock('8', '12', null);
  }
  expect((await ok(history(id))).reconciliation).toMatchObject({ matches: true, mismatches: [] });
});

it('distinguishes a reader with no authorized stock from an assigned location with zero stock', async () => {
  const id = await product('1');
  await receive(id, '17', '1', warehouse);
  const reader = await staff('CASHIER', { 'inventory.view': true });
  const read = () => ok(history(id), undefined, 'get', reader.session);
  expect(await read()).toMatchObject({ locations: [{ id: shop }], items: [], reconciliation: { matches: true } });
  const where = { businessId, membershipId: reader.member, locationId: shop };
  const assignment = await db.locationAssignment.findFirstOrThrow({ where });
  await db.locationAssignment.delete({ where: { id: assignment.id } });
  try {
    expect(await read()).toMatchObject({ locations: [], items: [], total: 0, reconciliation: { matches: null } });
    for (const path of [differences(shop), history(id, shop)])
      expect((await api(path, undefined, 'get', reader.session)).status).toBe(404);
  } finally {
    await db.locationAssignment.create({ data: assignment });
  }
  expect((await read()).reconciliation.matches).toBe(true);
});

it('rechecks plan and permissions for search, history and discrepancies on the same live session', async () => {
  const id = await product('1');
  const reader = await staff('OPERATIONS_MANAGER');
  const routes = [search(), history(id), differences(shop)];
  const check = async (status: number, code?: string) => {
    for (const path of routes) {
      const response = await api(path, undefined, 'get', reader.session);
      expect(response.status, path + ' ' + response.text).toBe(status);
      if (code) expect(response.body.error.code).toBe(code);
    }
  };
  const sub = await db.businessSubscription.findUniqueOrThrow({ where: { businessId } });
  const tier = (tier: string) => db.billingPlan.update({ where: { id: sub.planId }, data: { tier } });
  try {
    await check(200);
    for (const denied of ['inventory.view', 'locations.view', 'catalogue.view']) {
      await reader.restrict({ [denied]: false });
      await check(403, 'FORBIDDEN');
    }
    await reader.restrict({});
    await tier('STARTER');
    await check(403, 'PLAN_FEATURE_REQUIRED');
    await tier('GROWTH');
    await check(200);
    await db.businessSubscription.update({ where: { businessId }, data: {
      trialStartedAt: new Date(Date.now() - 86400000), trialEndsAt: new Date(Date.now() - 1000),
    } });
    await check(403, 'PLAN_FEATURE_REQUIRED');
  } finally {
    await reader.restrict({});
    await tier('PRO');
    await db.businessSubscription.update({ where: { businessId }, data: {
      trialStartedAt: sub.trialStartedAt, trialEndsAt: sub.trialEndsAt,
    } });
  }
});

it('returns only picker fields, preserving Arabic, barcode, inactive and deleted product searches', async () => {
  const fields = { businessId, unit: 'PIECE', purchasePrice: '13.75', sellingPrice: '19.95', description: 'Not a picker field' };
  const active = { id: randomUUID(), sku: 'A-001', name: 'قهوة محمصة', unit: 'PIECE', active: true };
  const inactive = { id: randomUUID(), sku: 'B-002', name: 'Retired tea', unit: 'PIECE', active: false };
  const deleted = { id: randomUUID(), sku: 'C-003', name: 'Deleted tea', unit: 'PIECE', active: false };
  await db.product.createMany({ data: [
    { ...fields, ...active }, { ...fields, ...inactive }, { ...fields, ...deleted, deletedAt: new Date() },
  ] });
  await db.productBarcode.create({ data: { businessId, productId: active.id, value: '00001234' } });
  const reader = await staff('CASHIER', { 'inventory.view': true });
  for (const who of [owner, reader.session]) {
    const pick = (term: string, state?: string) => ok(search(term, state), undefined, 'get', who);
    expect((await pick('قهوة')).items).toEqual([active]);
    expect((await pick('00001234')).items).toEqual([active]);
    expect((await pick('b-002')).items).toEqual([inactive]);
    expect((await pick('tea')).items).toEqual([inactive]);
    expect((await pick('tea', 'deleted')).items).toEqual([deleted]);
    expect(await pick('unknown')).toMatchObject({ items: [], page: 1, pageSize: 25, total: 0 });
  }
});

it('redacts prices while the owner PIN is locked or expired, including search, and blocks opening stock', async () => {
  const id = await product('4', '7');
  await receive(id, '8', '4');
  await sell(id, '3');
  const pinTime = (ownerPinUnlockedUntil: Date | null) =>
    db.authSession.update({ where: { id: owner.session.id }, data: { ownerPinUnlockedUntil } });
  const locked = async () => {
    const report = await ok(history(id, shop));
    expect(report).toMatchObject({ total: 2, onHand: '5.0000', reconciliation: { matches: true } });
    expect(JSON.stringify([report, await ok(search())])).not.toMatch(
      /"(?:amount|price|purchasePrice|sellingPrice|unitCost|unitPrice|costAmount|netAmount)":/,
    );
  };
  await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: await passwordHash('654321') } });
  try {
    await locked();
    const blocked = await api('/products', {
      sku: 'PIN-OPEN', name: 'Restricted opening', purchasePrice: '4', clientKey: randomUUID(),
      openingStock: { locationId: shop, quantity: '1.125', confirm: true },
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('OWNER_PIN_REQUIRED');
    expect(await db.product.count({ where: { businessId, sku: 'PIN-OPEN' } })).toBe(0);
    await pinTime(new Date(Date.now() + 60000));
    expect((await ok(history(id))).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'PURCHASE', price: '4.0000', amount: '32.0000' }),
      expect.objectContaining({ type: 'SALE', price: '7.0000', amount: '21.0000' }),
    ]));
    await pinTime(new Date(Date.now() - 1000));
    await locked();
  } finally {
    await pinTime(null);
    await db.authUser.update({ where: { id: userId }, data: { ownerPinHash: null } });
  }
});

it('separates invoice visibility, purchase costs, names and notes from the right to reconcile quantities', async () => {
  const id = await product('3', '8');
  await receive(id, '10', '3');
  await sell(id, '2', { customerName: 'Private client', notes: 'Private sale notes' });
  const reader = await staff('OPERATIONS_MANAGER', {
    'locations.all': false, 'catalogue.cost': false, 'customers.view': false, 'suppliers.view': false,
  });
  const read = () => ok(history(id), undefined, 'get', reader.session);
  const visible = await read();
  expect(visible.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'SALE', price: '8.0000', amount: '16.0000' }),
    expect.objectContaining({ type: 'PURCHASE', change: '10.0000' }),
  ]));
  const purchase = visible.items.find((item: { type: string }) => item.type === 'PURCHASE');
  expect(purchase).not.toHaveProperty('amount');
  expect(purchase).not.toHaveProperty('price');
  expect(JSON.stringify(visible)).not.toMatch(/Private client|Vendor|"party":/);
  await reader.restrict({ 'locations.all': false, 'sales.view': false, 'purchasing.view': false });
  const hidden = await read();
  expect(hidden).toMatchObject({ onHand: '8.0000', total_in: '10.0000', total_out: '2.0000', reconciliation: { matches: true } });
  expect(hidden).not.toHaveProperty('sales');
  expect(hidden).not.toHaveProperty('purchases');
  expect(JSON.stringify(hidden.items)).not.toMatch(/Private client|Private sale notes|Vendor|"(?:amount|price|notes|party|confirmedBy)":/);
});

it('keeps matching barcodes, product IDs, location balances and discrepancy lists tenant-scoped', async () => {
  const barcode = '00009901', sku = 'SHARED-01';
  const own = await ok('/products', { sku, name: 'Local coffee', purchasePrice: '2', barcodes: [barcode] });
  const foreign = await db.business.create({ data: { name: 'Other business' } });
  const where = { businessId: foreign.id };
  try {
    const location = await db.location.create({ data: { ...where, code: 'SHOP', name: 'Foreign shop', kind: 'SHOP' } });
    const other = await db.product.create({ data: {
      ...where, sku, name: 'Foreign coffee', purchasePrice: '9', sellingPrice: '16', unit: 'PIECE',
    } });
    await db.productBarcode.create({ data: { ...where, productId: other.id, value: barcode } });
    await db.stockBalance.create({ data: { ...where, productId: other.id, locationId: location.id, onHand: '145.001' } });
    expect((await ok(search(barcode))).items).toMatchObject([{ id: own.id }]);
    expect((await ok(search('Foreign'))).items).toEqual([]);
    expect((await ok(differences(shop))).total).toBe(0);
    expect((await api(history(other.id))).status).toBe(404);
    expect((await api(history(own.id, location.id))).status).toBe(404);
    expect((await api(differences(location.id))).status).toBe(404);
    for (const path of [search(barcode), history(other.id), differences(location.id)]) {
      const response = await api(path, undefined, 'get', owner, foreign.id);
      expect(response.status).toBe(403);
      expect(response.text).not.toMatch(/Foreign coffee|Foreign shop|145\.001/);
    }
  } finally {
    await db.stockBalance.deleteMany({ where });
    await db.productBarcode.deleteMany({ where });
    await db.product.deleteMany({ where });
    await db.location.deleteMany({ where });
    await db.business.delete({ where: { id: foreign.id } });
  }
});
