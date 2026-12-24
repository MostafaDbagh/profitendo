import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { api, ok, receive, reconcile, setupRetail, shop } from './retail-fixture.js';

setupRetail();

const preview = (...lines: string[]) => ok('/product-imports/preview', {
  filename: 'stock.csv',
  fileBase64: Buffer.from(['sku,name,unit,purchasePrice,barcodes', ...lines].join('\r\n')).toString('base64'),
});
const commit = (id: string) => api('/product-imports/' + id + '/commit', { confirm: true });
const backup = async () => (await ok('/backup?format=json')).tables;

function remove(id: string, revision: number, onHand: string) {
  return api('/products/' + id, { revision, onHand, confirm: true }, 'delete');
}

it('rejects a whole stale import after its normalized name was claimed and deleted, preserving backup history', async () => {
  const rows = ['SAFE-1,Other item,PIECE,1,01001', 'CLAIM-1,قهوة Ａ,PIECE,2,01002'];
  const batch = await preview(...rows);
  expect(batch).toMatchObject({ total: 2, issues: [] });
  const p = await ok('/products', { name: 'قـهوة   a', sku: 'ORIG-1', purchasePrice: '2', barcodes: ['00100'] });
  const receipt = await receive(p.id, '3', '2');
  const revision = (await ok('/products/' + p.id)).product.revision;
  const removed = await remove(p.id, revision, '3');
  expect(removed.status).toBe(200);
  const stale = await commit(batch.id);
  expect(stale.status).toBe(409);
  expect(stale.body.error.code).toBe('IMPORT_CONFLICT');
  expect(await preview(...rows)).toMatchObject({
    id: null, issues: [{ row: 3, field: 'name', code: 'PRODUCT_NAME_EXISTS' }],
  });
  const tables = await backup();
  expect(tables.Products).toMatchObject([{ id: p.id, active: false, deletedAt: removed.body.deletedAt }]);
  expect(tables.Barcodes).toMatchObject([{ productId: p.id, value: '00100' }]);
  expect(tables.PurchaseLines).toMatchObject([{ documentId: receipt.id, productId: p.id }]);
  expect(tables.StockBalances).toEqual([]);
  expect(tables.StockMovements).toHaveLength(2);
  expect(tables.StockMovements).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'PURCHASE_RECEIPT', productId: p.id, quantity: '3' }),
    expect.objectContaining({ type: 'PRODUCT_DELETED', productId: p.id, quantity: '-3' }),
  ]));
});

it('serializes concurrent imports with different SKUs and equivalent names without partial sibling rows', async () => {
  const a = await preview('A1,Alpha Tea,PIECE,2,001', 'A2,Alpha sibling,PIECE,2,002');
  const b = await preview('B1,Bravo sibling,PIECE,3,003', 'B2,ALPHA   TEA,PIECE,3,004');
  expect([a.issues, b.issues]).toEqual([[], []]);
  const results = await Promise.all([commit(a.id), commit(b.id)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  expect(results.find(r => r.status === 409)?.body.error.code).toBe('IMPORT_CONFLICT');
  const firstWon = results[0].status === 200;
  const replay = await commit(firstWon ? a.id : b.id);
  expect(replay.body.count).toBe(2);
  const tables = await backup();
  expect(tables.Products.map((p: { sku: string }) => p.sku).sort()).toEqual(firstWon ? ['A1', 'A2'] : ['B1', 'B2']);
  expect(tables.Barcodes.map((b: { value: string }) => b.value).sort()).toEqual(firstWon ? ['001', '002'] : ['003', '004']);
});

it('permits exactly one of checkout or a write-off of the original stock during concurrent submission', async () => {
  const p = await ok('/products', { name: 'Race batch', purchasePrice: '2', sellingPrice: '5' });
  await receive(p.id, '3', '2');
  const sale = await ok('/sales', {
    clientKey: randomUUID(), locationId: shop, lines: [{ productId: p.id, quantity: '1' }],
  });
  const revision = (await ok('/products/' + p.id)).product.revision;
  const [checkout, removal] = await Promise.all([
    api('/sales/' + sale.id + '/checkout', {
      clientKey: randomUUID(), revision: 0, confirm: true, expectedTotal: '5', payment: { method: 'CASH', received: '5' },
    }),
    remove(p.id, revision, '3'),
  ]);
  expect([checkout.status, removal.status].sort()).toEqual([200, 409]);
  const sold = checkout.status === 200;
  expect(sold ? removal.body.error.code : checkout.body.error.code).toBe(sold ? 'REVISION_CONFLICT' : 'PRODUCT_INACTIVE');
  expect(await ok('/products/' + p.id + '/movements')).toMatchObject({
    total: 2, total_in: '3.0000', total_out: sold ? '1.0000' : '3.0000',
    onHand: sold ? '2.0000' : '0.0000', reconciliation: { matches: true },
  });
  const snapshot = await backup();
  expect(snapshot.SalePayments).toHaveLength(sold ? 1 : 0);
  expect(snapshot.Sales).toMatchObject([{ id: sale.id, status: sold ? 'COMPLETED' : 'DRAFT' }]);
  expect(snapshot.Products[0].active).toBe(sold);
  await reconcile();
});
