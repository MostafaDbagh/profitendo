import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import {
  setupRetail,
  password,
  product,
  day,
  shop,
  supplierId,
  ok,
  api,
  sell,
  staff,
  db,
  businessId,
  warehouse,
  receive,
  report,
  reconcile,
  adjust,
} from './retail-fixture.js';
setupRetail();
const path = '/operations/purchases';
const body = (lines: object[], discount: string) => ({
  lines,
  discount,
  kind: 'RECEIPT',
  locationId: shop,
  supplierId,
  documentDate: day(),
  clientKey: randomUUID(),
  paymentTerms: 'CREDIT',
});
const post = { action: 'receive', revision: 0, confirm: true };
for (const [quantity, unitCost, discount] of [
  ['250', '0.06', '3'],
  ['10000', '0.0001', '0.60'],
  ['1000', '0.05', '0.01'],
] as const) {
  it('sellout ' + quantity, async () => {
    const productId = await product(unitCost);
    const d = await ok(path, body([{ quantity, unitCost, productId }], discount));
    await ok(path + '/' + d.id + '/status', post);
    await sell(productId, quantity);
    const sale = await db.saleLine.findFirstOrThrow({ where: { businessId, productId } });

    await reconcile();
    expect(sale.costAmount?.toFixed(4)).toBe(d.invoiceTotal);
  });
}
it('discount only update retains unit', async () => {
  const productId = await product('1');
  const lines = [{ productId, quantity: '250', unitCost: '1' }];
  const d = await ok(path, body(lines, '0'));
  await ok('/products/' + productId, { revision: 0, unit: 'KG' }, 'patch');
  const changed = await ok(path + '/' + d.id, { revision: 0, documentDate: day(), discount: '1', lines }, 'patch');
  expect(changed.lines[0].unit).toBe(d.lines[0].unit);
});
it('restricted receiver cannot reprice another location', async () => {
  const productId = await product('10');
  await receive(productId, '10', '10', warehouse);
  const { session } = await staff('OPERATIONS_MANAGER', {
    'locations.all': false,
    'catalogue.edit': false,
    'catalogue.manage': false,
    'catalogue.cost': true,
  });
  expect(
    (await api('/products/' + productId, { revision: 0, purchasePrice: '15' }, 'patch', session)).status,
  ).toBe(403);
  const d = await ok(path, body([{ productId, quantity: '10', unitCost: '20' }], '1'), 'post', session);
  const r = await api(path + '/' + d.id + '/status', post, 'post', session);
  const item = await db.product.findUniqueOrThrow({ where: { id: productId } });
  expect(r.status).toBe(200);
  const other = await ok('/operations/inventory?view=balances&locationId=' + warehouse);
  expect(Number(other.stockValuation.total)).toBe(100);
  const here = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(here.stockValuation.total)).toBe(199);
  await reconcile();
  expect(item.purchasePrice.toFixed(4)).toBe('10.0000');
});
it('discounted export total agrees with amount payable', async () => {
  const lines = [];
  for (let i = 0; i < 3; i++) lines.push({ productId: await product('0.005'), unitCost: '0.005', quantity: '1' });
  const d = await ok(path, body(lines, '0.01'));
  expect(Number(d.totalValue)).toBe(Number(d.invoiceTotal));
});
it('matching products receive matching valuation except allocated cent', async () => {
  const lines = [];
  for (let i = 0; i < 2; i++) {
    const productId = await product('10');
    await receive(productId, '10', '10');
    lines.push({ productId, quantity: '10', unitCost: '20' });
  }
  const d = await ok(path, body(lines, '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const inventory = await ok('/operations/inventory?view=balances&locationId=' + shop);
  const costs = inventory.items.map((row: { unitCost: string }) => Number(row.unitCost));
  expect(costs.sort()).toEqual([14.9995, 15]);
  expect(Number(inventory.stockValuation.total)).toBe(599.99);
  await reconcile();
  expect(Math.max(...costs) - Math.min(...costs)).toBeLessThan(0.001);
});
it('posted movement retains recorded unit', async () => {
  const id = await product('1');
  const d = await receive(id, '250', '1');
  await ok('/products/' + id, { revision: 0, unit: 'KG' }, 'patch');
  const movement = (await ok('/operations/inventory?view=movements&locationId=' + shop)).items[0];
  const invoice = await ok(path + '/' + d.id);
  expect(invoice.lines[0].unit).toBe('PIECE');
  expect(movement.product.unit).toBe(invoice.lines[0].unit);
});
it('full discounted supplier return credits exact amount', async () => {
  const productId = await product('0.05');
  const d = await ok(path, body([{ quantity: '1000', unitCost: '0.05', productId }], '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const result = await adjust(
    'SUPPLIER_RETURN',
    { productId, sourceLineId: d.lines[0].id, quantity: '1000' },
    d.id,
  );
  expect(Number(result.total)).toBe(49.99);
  await reconcile();
});
it('cash retry posts once at net amount', async () => {
  const productId = await product('0.06');
  const request = { ...body([{ productId, quantity: '250', unitCost: '0.06' }], '3'), paymentTerms: 'CASH' };
  const d = await ok(path, request);
  await ok(path + '/' + d.id + '/status', post);
  await ok(path + '/' + d.id + '/status', post);
  const payments = await db.moneyEntry.findMany({ where: { businessId, sourceId: d.id } });
  expect(payments.map((p) => p.amount.toFixed(2))).toEqual(['12.00']);
  await reconcile();
});

it('split sales, a partial return and resale preserve exact location cost', async () => {
  const productId = await product('0.05');
  const d = await ok(path, body([{ productId, quantity: '1000', unitCost: '0.05' }], '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const sale = await sell(productId, '700');
  await adjust('CUSTOMER_RETURN', { productId, sourceLineId: sale.lines[0].id, quantity: '200' }, sale.id);
  await reconcile();
  await sell(productId, '500');
  const inventory = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(inventory.stockValuation.total)).toBe(0);
  await reconcile();
});

it('retains the residual cent on activating FIFO', async () => {
  const productId = await product('0.05');
  const d = await ok(path, body([{ productId, quantity: '1000', unitCost: '0.05' }], '0.01'));
  await ok(path + '/' + d.id + '/status', post);
  const review = await ok('/operations/fifo-review');
  const line = review.lines[0];
  expect(line.carryingValue).toBe('49.9900');
  await ok('/operations/fifo-activate', {
    snapshot: review.snapshot,
    confirmed: true,
    lines: [{ balanceId: line.balanceId, unitCost: line.suggestedCost }],
  });
  await reconcile();
  await sell(productId, '1000');
  const sale = await db.saleLine.findFirstOrThrow({ where: { businessId, productId } });
  expect(sale.costAmount?.toFixed(4)).toBe('49.9900');
  await reconcile();
});

it('preserves net cost through a partial transfer, loss and return', async () => {
  const productId = await product('2');
  const d = await ok(path, { ...body([{ productId, quantity: '6', unitCost: '2' }], '3'), locationId: warehouse });
  await ok(path + '/' + d.id + '/status', post);
  const draft = await ok('/transfers', {
    sourceId: warehouse,
    destinationId: shop,
    clientKey: randomUUID(),
    lines: [{ productId, quantity: '6' }],
  });
  const target = '/transfers/' + draft.id;
  let transfer = await ok(target + '/status', { revision: 0, action: 'dispatch', confirm: true });
  for (const [kind, quantity] of [
    ['RECEIVE', '3'],
    ['LOSS', '1'],
    ['RETURN', '2'],
  ]) {
    const result = await ok(target + '/events', {
      revision: transfer.revision,
      kind,
      confirm: true,
      clientKey: randomUUID(),
      reason: 'Split delivery',
      lines: [{ lineId: transfer.lines[0].id, quantity }],
    });
    transfer = result.transfer;
  }
  await reconcile();
  await sell(productId, '3');
  expect((await db.saleLine.findFirstOrThrow({ where: { businessId, productId } })).costAmount?.toFixed(4)).toBe(
    '4.5000',
  );
  await reconcile();
});

it('accepts a discounted invoice once and rejects reuse of the same key without the discount', async () => {
  const productId = await product('2');
  const request = body([{ productId, quantity: '3', unitCost: '2' }], '1');
  const receipt = await ok(path, request);
  expect(receipt.invoiceTotal).toBe('5.0000');
  expect((await ok(path, request)).id).toBe(receipt.id);
  const { discount, ...different } = request;
  expect((await api(path, different)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
});

it('blends later purchases at the same location without discounting the next quote again', async () => {
  const productId = await product('100');
  const request = () => body([{ productId, quantity: '1' }], '10');
  for (let i = 0; i < 2; i++) {
    const receipt = await ok(path, request());
    expect(receipt.invoiceTotal).toBe('90.0000');
    await ok(path + '/' + receipt.id + '/status', post);
  }
  await receive(productId, '1', '120');
  const stock = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(stock.stockValuation.total)).toBe(300);
  const { session } = await staff('CASHIER', { 'inventory.view': true, 'catalogue.cost': false });
  const hidden = await ok('/operations/inventory?view=balances&locationId=' + shop, undefined, 'get', session);
  expect(hidden.items[0]).not.toHaveProperty('carryingValue');
  expect(hidden.items[0]).not.toHaveProperty('unitCost');
  expect(hidden.items[0]).not.toHaveProperty('stockValue');
  await ok('/products/' + productId, { revision: 0, purchasePrice: '110' }, 'patch');
  expect(Number((await ok('/operations/inventory?view=balances&locationId=' + shop)).stockValuation.total)).toBe(
    330,
  );
  await reconcile();
});

it('a location-limited editor cannot change shared purchase costs, but can correct a name', async () => {
  const productId = await product('10');
  await receive(productId, '10', '10', warehouse);
  const { session } = await staff('OPERATIONS_MANAGER', {
    'locations.all': false,
    'catalogue.edit': true,
    'catalogue.cost': true,
  });
  const url = '/products/' + productId;
  expect((await api(url, { revision: 0, purchasePrice: '20' }, 'patch', session)).status).toBe(403);
  await ok(url, { revision: 0, name: 'Coffee', purchasePrice: '10.0000' }, 'patch', session);
  const other = await ok('/operations/inventory?view=balances&locationId=' + warehouse);
  expect(Number(other.stockValuation.total)).toBe(100);
  await reconcile();
});

it('tiny sales accumulate fractional cost before sellout and agree with one combined sale', async () => {
  const productId = await product('0.01');
  const receipt = await ok(path, body([{ productId, quantity: '100', unitCost: '0.01' }], '0.60'));
  await ok(path + '/' + receipt.id + '/status', post);
  for (let i = 0; i < 10; i++) await sell(productId, '1');
  const sales = await db.saleLine.aggregate({ where: { businessId, productId }, _sum: { costAmount: true } });
  expect(sales._sum.costAmount?.toFixed(4)).toBe('0.0400');
  const inventory = await ok('/operations/inventory?view=balances&locationId=' + shop);
  expect(Number(inventory.stockValuation.total)).toBe(0.36);
  await sell(productId, '90');
  await reconcile();
});

async function correctionFixture(completed = true) {
  const productId = await product('10');
  const draft = await ok(path, {
    ...body([{ productId, quantity: '5', unitCost: '10' }], '5'),
    paymentTerms: 'CASH', documentDate: day(-1), supplierReference: 'OLD', notes: 'Original',
  });
  const url = path + '/' + draft.id;
  const doc = completed ? await ok(url + '/status', post) : draft;
  const input = { revision: doc.revision, documentDate: day(-2), supplierReference: 'NEW',
    notes: 'Corrected', reason: 'Supplier sent original', confirm: true };
  return { url, endpoint: url + '/amendments', doc, input, productId };
}

it('corrects only receipt metadata after a sale, retaining immutable revisions and the original postings', async () => {
  const { url, endpoint, doc, input, productId } = await correctionFixture();
  await sell(productId, '2');
  const financialState = () => Promise.all([
    db.journalEntry.findMany({ where: { businessId }, orderBy: { number: 'asc' } }),
    db.stockMovement.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    db.stockBalance.findMany({ where: { businessId } }),
    db.moneyEntry.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
  ]);
  const original = await financialState();
  const { revision } = await ok(endpoint, input);
  expect(await ok(url)).toMatchObject({
    revision, status: 'COMPLETED', documentDate: input.documentDate, notes: input.notes,
    supplierReference: 'NEW', completedAt: doc.completedAt, reference: doc.reference,
    lines: doc.lines, invoiceTotal: doc.invoiceTotal, paymentTerms: 'CASH',
  });
  await ok(endpoint, { ...input, revision, notes: '', supplierReference: '', reason: 'Remove duplicate reference' });
  const { items } = await ok(endpoint);
  expect(items).toHaveLength(2);
  expect(items[1]).toMatchObject({ revision, reason: input.reason, actorName: doc.completedName,
    previous: { documentDate: day(-1), notes: 'Original', supplierReference: 'OLD' } });
  expect(items[0].previous).toEqual(items[1].corrected);
  expect(items[0].corrected.notes).toBe('');
  expect(await financialState()).toEqual(original);
  await expect(db.purchaseAmendment.deleteMany({ where: { businessId } })).rejects.toThrow();
  expect(await db.authAudit.count({ where: { businessId, action: 'purchase.amended' } })).toBe(2);
  await reconcile();
});

it('denies amendments and private history to managers and other tenants even with all-location permissions', async () => {
  const { endpoint, input } = await correctionFixture();
  const { session } = await staff('OPERATIONS_MANAGER', { 'locations.all': true, 'receiving.confirm': true });
  expect((await api(endpoint, input, 'post', session)).status).toBe(403);
  expect((await api(endpoint, undefined, 'get', session)).status).toBe(403);
  expect((await api(endpoint, input, 'post', undefined, randomUUID())).status).toBe(403);
  expect((await api(endpoint, undefined, 'get', undefined, randomUUID())).status).toBe(403);
  expect((await ok(endpoint)).items).toEqual([]);
});

it('requires confirmation, a reason and a real metadata change, and rejects financial fields and future dates', async () => {
  const { endpoint, input, doc } = await correctionFixture();
  for (const change of [{ reason: '  ' }, { confirm: false }, { paymentTerms: 'CREDIT' }, { lines: [] },
    { discount: '0' }, { documentDate: day(2) }, { documentDate: '2026-02-30' },
    { documentDate: doc.documentDate, supplierReference: 'OLD', notes: 'Original' }]) {
    expect((await api(endpoint, { ...input, ...change })).status).toBe(422);
  }
  expect((await ok(endpoint)).items).toEqual([]);
  const results = await Promise.all([api(endpoint, input), api(endpoint, { ...input, notes: 'Concurrent' })]);
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  expect((await ok(endpoint)).items).toHaveLength(1);
});

it('blocks closed target and original periods and does not modify drafts', async () => {
  const draft = await correctionFixture(false);
  expect((await api(draft.endpoint, draft.input)).status).toBe(409);
  const { endpoint, input } = await correctionFixture();
  for (const offset of [-2, -1]) {
    await db.business.update({ where: { id: businessId }, data: { booksClosedThrough: day(offset) } });
    const result = await api(endpoint, { ...input, documentDate: offset === -2 ? day(-2) : day() });
    expect(result.body.error.code).toBe('PERIOD_CLOSED');
  }
  expect((await ok(endpoint)).items).toHaveLength(0);
});

it('respects the owner PIN on history and writes, and keeps history readable on expiry', async () => {
  const { endpoint, input } = await correctionFixture();
  await ok('/owner-pin', { password, pin: '654321' }, 'put');
  try {
    expect((await api(endpoint)).body.error.code).toBe('OWNER_PIN_REQUIRED');
    expect((await api(endpoint, input)).body.error.code).toBe('OWNER_PIN_REQUIRED');
  } finally {
    await ok('/owner-pin', { password, pin: null }, 'put');
  }
  await db.businessSubscription.update({ where: { businessId }, data: {
    trialStartedAt: new Date(day(-4)), trialEndsAt: new Date(day(-1)),
  } });
  expect((await api(endpoint, input)).status).toBe(402);
  expect((await ok(endpoint)).items).toHaveLength(0);
});

it('filters receipt history and net totals by inclusive supplier dates including corrected dates', async () => {
  const productId = await product('10');
  const create = async (offset: number, quantity: string, locationId = shop) => {
    const draft = await ok(path, { ...body([{ productId, quantity, unitCost: '10' }], '1'),
      locationId, documentDate: day(offset) });
    return ok(path + '/' + draft.id + '/status', post);
  };
  const a = await create(-3, '1');
  const b = await create(-2, '2');
  const c = await create(-1, '3', warehouse);
  const list = path + '?kind=ALL&includeValues=true&supplierId=' + supplierId;
  const check = async (filters: string, ids: string[], total: number) => {
    const result = await ok(list + filters);
    expect(result.total).toBe(ids.length);
    expect(result.items.map((r:{id:string})=>r.id).sort()).toEqual(ids.sort());
    expect(Number(result.invoiceTotals[0].value)).toBe(total);
    expect(Number(result.purchaseTotals[0].value)).toBe(total);
  };
  await check('&reference='+b.reference.toLowerCase()+'&from='+day(-2)+'&to='+day(-2), [b.id], 19);
  await check('&reference='+b.reference.slice(-4), [b.id], 19);
  await check('&reference='+b.reference+'&from='+day(-1), [], 0);
  await check('&reference='+c.reference+'&locationId='+shop, [], 0);
  await check('&reference=%25', [], 0);
  await check('&from='+day(-2), [b.id,c.id], 48);
  await check('&to='+day(-2), [a.id,b.id], 28);
  await check('&from='+day(-2)+'&to='+day(-2), [b.id], 19);
  await check('&from='+day(-3)+'&to='+day(-1)+'&locationId='+shop, [a.id,b.id], 28);
  await check('&from='+day(), [], 0);
  await ok(path+'/'+b.id+'/amendments', {revision:b.revision,documentDate:day(-3),supplierReference:'',
    notes:'',reason:'Correct date',confirm:true});
  await check('&from='+day(-2)+'&to='+day(-2), [], 0);
  await check('&to='+day(-3), [a.id,b.id], 28);
  await check('', [a.id,b.id,c.id], 57);
  for (const filter of ['&from='+day()+'&to='+day(-1), '&from=2026-02-30', '&to=invalid']) {
    expect((await api(list+filter)).status).toBe(422);
  }
});

it('returns only uncredited receipt quantities, rejects a stale preview and does not double post', async () => {
  const first = await product('2'), second = await product('5');
  const draft = await ok(path, body([
    {productId:first,quantity:'2',unitCost:'2'}, {productId:second,quantity:'2.5',unitCost:'5'},
  ], '0.01'));
  const receipt = await ok(path+'/'+draft.id+'/status',post);
  const url = '/workflows/adjustments';
  const source = url+'/source/'+receipt.id+'?kind=SUPPLIER_RETURN';
  const request = async () => ({kind:'SUPPLIER_RETURN',locationId:shop,sourceId:receipt.id,
    reason:'Return remaining quantities',clientKey:randomUUID(),remainingToken:(await ok(source)).remainingToken});
  const original = await request();
  expect((await api(url,{...original,locationId:warehouse})).body.error.code).toBe('SOURCE_LOCATION_MISMATCH');
  expect((await api(url,{...original,lines:[]})).status).toBe(422);
  const one = await adjust('SUPPLIER_RETURN',{productId:first,quantity:'2',
    sourceLineId:receipt.lines.find((line:{productId:string})=>line.productId===first).id},receipt.id);
  const two = await adjust('SUPPLIER_RETURN',{productId:second,quantity:'0.5',
    sourceLineId:receipt.lines.find((line:{productId:string})=>line.productId===second).id},receipt.id);
  expect((await api(url,original)).body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
  const input = await request();
  const result = await ok(url,input);
  expect((await ok(url,input)).id).toBe(result.id);
  expect(result.lines).toHaveLength(1);
  expect(result.lines[0].productId).toBe(second);
  expect(Number(result.lines[0].quantity)).toBe(2);
  const confirm = {action:'confirm',revision:0,confirm:true};
  const complete = await ok(url+'/'+result.id+'/status',confirm);
  await ok(url+'/'+result.id+'/status',confirm);
  expect(Number(one.total)+Number(two.total)+Number(complete.total)).toBeCloseTo(16.49,4);
  expect((await api(url,await request())).body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
  expect((await db.stockBalance.findMany({where:{businessId}})).every(b=>b.onHand.isZero())).toBe(true);
  await reconcile();
});

it('returns a complete 101-line purchase in a single reviewed adjustment',async()=>{
  const products=Array.from({length:101},(_,i)=>({id:randomUUID(),businessId,sku:'RETURN-'+i,name:'Item '+i,
    unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}));
  await db.product.createMany({data:products});
  const receipt=await ok(path,body(products.map(p=>({productId:p.id,quantity:'1',unitCost:'1'})),'1'));
  await ok(path+'/'+receipt.id+'/status',post);
  const url='/workflows/adjustments';
  const source=await ok(url+'/source/'+receipt.id+'?kind=SUPPLIER_RETURN');
  const adjustment=await ok(url,{kind:'SUPPLIER_RETURN',sourceId:receipt.id,locationId:shop,reason:'Entire purchase',
    remainingToken:source.remainingToken,clientKey:randomUUID()});
  expect(adjustment.lines).toHaveLength(101);
  const completed=await ok(url+'/'+adjustment.id+'/status',{action:'confirm',revision:0,confirm:true});
  expect(Number(completed.total)).toBe(100);
  await reconcile();
},30000);

const late = {amount:'90',reason:'Supplier rebate',revision:1,confirm:true};
for(const fifo of [false,true])it('keeps original stock and sale values after an invoice discount and customer return, FIFO='+fifo,async()=>{
 const productId=await product('149','170');
 if(fifo){
   const review=await ok('/operations/fifo-review');
   await ok('/operations/fifo-activate',{snapshot:review.snapshot,confirmed:true,lines:[]});
 }
 const draft=await ok(path,body([{productId,quantity:'6',unitCost:'149'}],'0'));
 const url=path+'/'+draft.id;
 await ok(url+'/status',post);
 const sale=await sell(productId,'2');
 const unchanged=()=>Promise.all([
   db.purchaseLine.findMany({where:{businessId}}),
   db.saleLine.findMany({where:{businessId}}),
   db.stockMovement.findMany({where:{businessId},orderBy:{id:'asc'}}),
   db.stockBalance.findMany({where:{businessId}}),
   db.fifoLayer.findMany({where:{businessId}}),
   db.product.findMany({where:{businessId}}),
 ]);
 const snapshots=await unchanged();
 const result=await ok(url+'/discounts',late);
 expect(result).toMatchObject({revision:2,invoiceTotal:'804.0000',outstanding:'804.0000',refundDue:'0.0000'});
 expect(await unchanged()).toEqual(snapshots);
 expect((await ok(url)).lines[0]).toMatchObject({unitCost:'149.0000'});
 expect(await report('summary',shop)).toMatchObject({purchases:'804.0000',estimatedCost:'298.0000',
   grossProfit:'42.0000',inventoryAdjustment:'0.0000',purchaseDiscounts:'90.0000',estimatedProfit:'132.0000'});
 expect(Number((await ok('/operations/inventory?view=balances&locationId='+shop)).stockValuation.total)).toBe(596);
 expect((await api(url+'/discounts',late)).status).toBe(409);
 await reconcile();
 await adjust('CUSTOMER_RETURN',{productId,sourceLineId:sale.lines[0].id,quantity:'1'},sale.id);
 expect(Number((await ok('/operations/inventory?view=balances&locationId='+shop)).stockValuation.total)).toBe(745);
 await sell(productId,'5');
 await reconcile();
});

it('preserves the original cash payment and tracks a credit without issuing cash',async()=>{
 const productId=await product('150');
 const draft=await ok(path,{...body([{productId,quantity:'6',unitCost:'150'}],'6'),paymentTerms:'CASH'});
 const url=path+'/'+draft.id;
 await ok(url+'/status',post);
 const result=await ok(url+'/discounts',late);
 expect(result).toMatchObject({invoiceTotal:'804.0000',outstanding:'0.0000',refundDue:'90.0000'});
 expect(await db.moneyEntry.count({where:{businessId,sourceId:draft.id}})).toBe(1);
 const history=(await ok(url+'/amendments')).items[0];
 expect(history.previous.invoiceTotal).toBe('894.0000');
 expect(history.corrected.invoiceTotal).toBe('804.0000');
 expect(await ok(url)).toMatchObject({discount:'96.0000',invoiceDiscount:'90.0000',lines:[{unitCost:'149.0000'}]});
 await reconcile();
 const returned=await adjust('SUPPLIER_RETURN',{productId,sourceLineId:draft.lines[0].id,quantity:'6'},draft.id);
 expect(Number(returned.total)).toBe(804);
 expect((await api(url+'/discounts',{...late,revision:2})).status).toBe(409);
 await reconcile();
});

it('protects discounts against staff, invalid amounts, stale writes, closed books and wrong tenants',async()=>{
 const draft=await ok(path,body([{productId:await product('149'),quantity:'6',unitCost:'149'}],'0'));
 const url=path+'/'+draft.id, endpoint=url+'/discounts';
 const input={...late,revision:0};
 expect((await api(endpoint,input)).status).toBe(409);
 await ok(url+'/status',post);
 const {session}=await staff('OPERATIONS_MANAGER',{'locations.all':true,'purchasing.view':true});
 expect((await api(endpoint,late,'post',session)).status).toBe(403);
 expect((await api(endpoint,late,'post',undefined,randomUUID())).status).toBe(403);
 for(const change of [{amount:'895'},{amount:'0'},{amount:'0.001'},{reason:''},{confirm:false},{invoiceTotal:'0'}]){
   expect((await api(endpoint,{...late,...change})).status).toBe(422);
 }
 await db.business.update({where:{id:businessId},data:{booksClosedThrough:day()}});
 expect((await api(endpoint,late)).status).toBe(409);
 expect((await ok(url)).invoiceTotal).toBe('894.0000');
 expect((await ok(url+'/amendments')).items).toHaveLength(0);
});

it('rounds cumulative discounts once per currency and settles only the overpayment',async()=>{
 const draft=await ok(path,body(await Promise.all([1,2,3].map(async()=>({productId:await product('1'),quantity:'1',unitCost:'1'}))),'0.01'));
 const url=path+'/'+draft.id;
 await ok(url+'/status',post);
 const payment={locationId:shop,method:'CARD',reason:'Supplier settlement',reference:'REF',sourceId:draft.id,confirm:true};
 await ok('/workflows/payments',{...payment,clientKey:randomUUID(),kind:'SUPPLIER_PAYMENT',amount:'2.98'});
 const request={...late,amount:'0.01'};
 const writes=await Promise.all([api(url+'/discounts',request),api(url+'/discounts',request)]);
 expect(writes.map(w=>w.status).sort()).toEqual([201,409]);
 const result=await ok(url+'/discounts',{...late,revision:2,amount:'0.10'});
 expect(result).toMatchObject({invoiceTotal:'2.8800',refundDue:'0.1000'});
 const balance='/workflows/balances/'+draft.id+'?kind=SUPPLIER';
 expect((await ok(balance)).refundDue).toBe('0.1000');
 await ok('/workflows/payments',{...payment,clientKey:randomUUID(),kind:'SUPPLIER_REFUND',amount:'0.10'});
 expect((await ok(balance)).refundDue).toBe('0.0000');
 await reconcile();
});

it('saves the discount and details as a single protected revision and history entry',async()=>{
 const {url,endpoint,doc,input}=await correctionFixture();
 const {documentDate,supplierReference,notes}=input;
 const details={documentDate,supplierReference,notes};
 const request={...late,amount:'5',details};
 const before=await ok(url);
 for(const patch of [{documentDate:day(2)},{documentDate:'2026-02-30'},{locationId:warehouse},{lines:[]}]){
   expect((await api(url+'/discounts',{...request,details:{...details,...patch}})).status).toBe(422);
 }
 await db.business.update({where:{id:businessId},data:{booksClosedThrough:day(-2)}});
 expect((await api(url+'/discounts',request)).status).toBe(409);
 expect(await ok(url)).toEqual(before);
 await db.business.update({where:{id:businessId},data:{booksClosedThrough:null}});
 expect(await ok(url+'/discounts',request)).toMatchObject({invoiceTotal:'40.0000',refundDue:'5.0000',revision:2});
 expect((await api(endpoint,input)).status).toBe(409);
 expect(await ok(url)).toMatchObject({...details,invoiceTotal:'40.0000',revision:2,completedAt:doc.completedAt});
 const {items}=await ok(endpoint);
 expect(items).toHaveLength(1);
 expect(items[0].previous).toEqual({invoiceTotal:'45.0000',documentDate:day(-1),supplierReference:'OLD',notes:'Original'});
 expect(items[0].corrected).toMatchObject({...details,invoiceTotal:'40.0000',discount:'5.0000'});
 expect(items[0].corrected).not.toHaveProperty('lines');
 await reconcile();
});

it('accepts a total discount after catalogue revaluation without changing the new valuation',async()=>{
 const first=await product('100'),second=await product('100');
 const [a,b]=await Promise.all([first,second].map(productId=>
   ok(path,body([{productId,quantity:'10',unitCost:'100'}],'0'))));
 await ok(path+'/'+a.id+'/status',post);
 await ok(path+'/'+b.id+'/status',post);
 await ok('/products/'+first,{revision:0,purchasePrice:'110'},'patch');
 await ok('/products/'+second,{revision:0,purchasePrice:'100.0000',name:'Renamed'},'patch');
 const stock=()=>db.stockBalance.findMany({where:{businessId},orderBy:{id:'asc'}});
 const before=await stock();
 expect((await ok(path+'/'+a.id+'/discounts',late)).invoiceTotal).toBe('910.0000');
 expect(await stock()).toEqual(before);
 expect((await ok(path+'/'+b.id+'/discounts',late)).invoiceTotal).toBe('910.0000');
 await reconcile();
});

it('saves invoice metadata and a single discount on multiple lines even after damage',async()=>{
 const first=await product('20'),second=await product('20');
 const draft=await ok(path,body([first,second].map(productId=>({productId,quantity:'3',unitCost:'20'})),'0'));
 const url=path+'/'+draft.id;
 await ok(url+'/status',post);
 await adjust('DAMAGE',{productId:second,quantity:'1'});
 const before=await ok(url);
 const details={documentDate:day(-1),supplierReference:'Updated',notes:'Supplier approved'};
 const result=await ok(url+'/discounts',{...late,details});
 expect(result.invoiceTotal).toBe('30.0000');
 expect(await ok(url)).toMatchObject({...details,invoiceTotal:'30.0000',invoiceDiscount:'90.0000',lines:before.lines});
 expect((await ok(url+'/amendments')).items).toHaveLength(1);
 const list=await ok(path+'?kind=RECEIPT&includeValues=true&locationId='+shop);
 expect(list.items[0]).toMatchObject({invoiceTotal:'30.0000',totalValue:'30.00000000'});
 expect(list.invoiceTotals).toEqual([{currency:'USD',value:'30.0000'}]);
 expect(list.purchaseTotals).toEqual([{currency:'USD',value:'30.00000000'}]);
 expect((await report('purchases',shop)).items[0].total).toBe('30.0000');
 expect((await report('balances',shop)).items[0]).toMatchObject({total:'30.0000',outstanding:'30.0000'});
 expect((await report('summary',shop)).purchases).toBe('30.0000');
 await reconcile();
});

it('corrects a sold-out receipt without touching a later independent stock pool or leaking costs',async()=>{
 const productId=await product('140','200');
 const draft=await ok(path,body([{productId,quantity:'6',unitCost:'149'}],'0'));
 const url=path+'/'+draft.id;
 await ok(url+'/status',post);
 await sell(productId,'6');
 await receive(productId,'2','140');
 const where={businessId,productId,locationId:shop};
 const before=await db.stockBalance.findFirstOrThrow({where});
 await ok(url+'/discounts',late);
 expect(await db.stockBalance.findFirstOrThrow({where})).toEqual(before);
 const audit=await db.authAudit.findFirstOrThrow({where:{businessId,targetId:draft.id,action:'purchase.discounted'}});
 expect(audit.changes).not.toHaveProperty('discount');
 const entry=await db.journalEntry.findFirstOrThrow({where:{businessId,source:'PURCHASE_DISCOUNT'},include:{lines:true}});
 expect(Object.fromEntries(entry.lines.map(l=>[l.purpose,l.amount.toFixed(4)]))).toEqual({
   supplier:'90.0000',purchasediscount:'-90.0000',
 });
 await reconcile();
});

it('limits partial supplier returns to the discounted total and retains the withdrawal costs',async()=>{
 const productId=await product('10');
 const draft=await ok(path,body([{productId,quantity:'3',unitCost:'10'}],'0'));
 const url=path+'/'+draft.id;
 await ok(url+'/status',post);
 await ok(url+'/discounts',{...late,amount:'1'});
 const credits=[];
 for(let n=0;n<3;n++){
   const returned=await adjust('SUPPLIER_RETURN',{productId,sourceLineId:draft.lines[0].id,quantity:'1'},draft.id);
   credits.push(Number(returned.total));
   const movement=await db.stockMovement.findFirstOrThrow({where:{businessId,sourceId:returned.id}});
   expect(movement.costAmount?.toFixed(4)).toBe('10.0000');
 }
 expect(credits).toEqual([9.67,9.66,9.67]);
 expect(await ok('/workflows/balances/'+draft.id+'?kind=SUPPLIER')).toMatchObject({
   gross:'29.0000',credit:'29.0000',outstanding:'0.0000',refundDue:'0.0000',
 });
 await reconcile();
});

it('applies a full rebate only once across repeated reads, metadata changes and status replay',async()=>{
 const productId=await product('100');
 const request=body([{productId,quantity:'10',unitCost:'100'}],'0');
 const draft=await ok(path,request);
 const url=path+'/'+draft.id;
 const original=await ok(url+'/status',post);
 await ok(url+'/discounts',{...late,amount:'1000'});
 await ok(url+'/amendments',{revision:2,reason:'Supplier reference',confirm:true,documentDate:day(),
   supplierReference:'Updated',notes:''});
 const expected={invoiceTotal:'0.0000',invoiceDiscount:'1000.0000',revision:3,lines:original.lines};
 expect(await ok(url)).toMatchObject(expected);
 expect(await ok(path,request)).toMatchObject(expected);
 expect(await ok(url+'/status',post)).toMatchObject(expected);
 expect((await api(url+'/discounts',{...late,revision:3})).status).toBe(422);
 const {session}=await staff('OPERATIONS_MANAGER',{'locations.all':true,'purchasing.view':true,'catalogue.cost':false});
 const blind=await api(url,undefined,'get',session);
 expect(blind.status).toBe(200);
 expect(blind.text).not.toMatch(/invoiceDiscount|invoiceTotal|unitCost|totalValue/);
 await reconcile();
});
