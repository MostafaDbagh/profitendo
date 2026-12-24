import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  setupRetail, db, day, userId, businessId, shop, warehouse, supplierId, api, ok,
  product, receive, sell, adjust, books, balance, reconcile, staff,
} from './retail-fixture.js';

setupRetail();

const history = (id: string, filters = '') => ok('/products/' + id + '/movements' + filters);
const confirm = { action: 'confirm', confirm: true, revision: 0 };
const approve = (id: string) => ok('/workflows/adjustments/' + id + '/status', confirm);
const reversal = (kind: 'CUSTOMER_RETURN'|'SUPPLIER_RETURN', sourceId: string, lines: object[]) =>
  ok('/workflows/adjustments', {
    clientKey: randomUUID(), invoiceCancellation: true, sourceId, lines, kind,
    locationId: shop, reason: 'Reverse remaining goods',
  });

async function count(productId: string, quantity: string) {
  const snapshot = await ok(`/workflows/snapshot?locationId=${shop}&productId=${productId}`);
  return adjust('COUNT', { productId, quantity, ...snapshot });
}

async function dispatch(productId: string, quantity: string, sourceId: string, destinationId: string) {
  const draft = await ok('/transfers', {
    sourceId, destinationId, clientKey: randomUUID(), lines: [{productId, quantity}],
  });
  const sent = await ok('/transfers/' + draft.id + '/status', {...confirm, action: 'dispatch'});
  let revision = sent.revision;
  return async (kind: 'RECEIVE'|'RETURN'|'LOSS', quantity: string) => {
    const event = {
      clientKey: randomUUID(), kind, revision, confirm: true, reason: 'Recount in transit',
      lines: [{lineId: draft.lines[0].id, quantity}],
    };
    const path = '/transfers/' + draft.id + '/events';
    const result = await ok(path, event);
    expect((await ok(path, event)).eventId).toBe(result.eventId);
    revision = result.transfer.revision;
  };
}

// Expected quantities below are a hand-written stock card. Each checkpoint
// compares the public responses with separate inventory and journal queries.
it('posts all twelve signed events to one product and reconciles the two sites, refunds and general ledger', async () => {
  const opening = {
    name: 'Audit item', clientKey: randomUUID(), purchasePrice: '2', sellingPrice: '10',
    openingStock: {locationId: shop, quantity: '20', confirm: true},
  };
  const {id} = await ok('/products', opening);
  const path = '?locationId=' + shop;
  let serial = 0;
  async function checkpoint(type: string, delta: number, expected: number) {
    const card = await history(id, path);
    expect(card.total).toBe(++serial);
    expect(card.items.at(-1)).toMatchObject({
      type, quantity_delta: delta.toFixed(4), running_balance: expected.toFixed(4), balance: expected.toFixed(4),
    });
    const inventory = await ok('/operations/inventory' + path);
    expect(inventory.items[0]).toMatchObject({ productId: id, onHand: expected.toFixed(4) });
    expect(card.closing_balance).toBe(inventory.items[0].onHand);
    expect(card.reconciliation).toMatchObject({matches: true, difference: '0.0000'});
  }
  await checkpoint('OPENING_BALANCE', 20, 20);
  const bill = await receive(id, '10', '2');
  await checkpoint('PURCHASE', 10, 30);
  const sale = await sell(id, '5');
  await checkpoint('SALE', -5, 25);
  const sold = {productId: id, sourceLineId: sale.lines[0].id};
  await adjust('CUSTOMER_RETURN', {...sold, quantity: '1'}, sale.id);
  await checkpoint('SALE_RETURN', 1, 26);
  const cancelSale = await reversal('CUSTOMER_RETURN', sale.id, [{...sold, quantity:'4'}]);
  await approve(cancelSale.id);
  await approve(cancelSale.id);
  await checkpoint('SALE_CANCEL', 4, 30);
  const received = {productId: id, sourceLineId: bill.lines[0].id};
  await adjust('SUPPLIER_RETURN', {...received, quantity:'2'}, bill.id);
  await checkpoint('PURCHASE_RETURN', -2, 28);
  const cancelPurchase = await reversal('SUPPLIER_RETURN', bill.id, [{...received, quantity:'8'}]);
  await approve(cancelPurchase.id);
  await checkpoint('PURCHASE_CANCEL', -8, 20);
  await count(id, '23');
  await checkpoint('ADJUSTMENT_IN', 3, 23);
  await count(id, '22');
  await checkpoint('ADJUSTMENT_OUT', -1, 22);
  await adjust('DAMAGE', {productId: id, quantity:'2'});
  await checkpoint('DAMAGE', -2, 20);
  const outward = await dispatch(id, '5', shop, warehouse);
  await checkpoint('TRANSFER_OUT', -5, 15);
  await outward('RECEIVE','5');
  const inward = await dispatch(id, '2', warehouse, shop);
  await inward('RECEIVE','2');
  await checkpoint('TRANSFER_IN', 2, 17);
  expect(await history(id, path)).toMatchObject({
    opening_balance: '0.0000', total_in:'40.0000', total_out:'23.0000', closing_balance:'17.0000',
    purchases:[{documents:1,quantity:'10.0000'}], sales:[{documents:1,quantity:'5.0000'}],
  });
  expect(await history(id, '?locationId=' + warehouse)).toMatchObject({total_in:'5.0000',total_out:'2.0000',onHand:'3.0000'});
  expect(await history(id)).toMatchObject({total:14,total_in:'45.0000',total_out:'25.0000',closing_balance:'20.0000'});
  const refunds = await db.moneyEntry.aggregate({where:{businessId, kind:'CUSTOMER_REFUND'},_sum:{amount:true},_count:true});
  expect(refunds._count).toBe(2);
  expect(refunds._sum.amount?.toFixed(4)).toBe('50.0000');
  const statement = await books();
  expect(balance(statement, 'inventory')).toBe('40.0000');
  expect(balance(statement, 'supplier')).toBe('0.0000');
  expect(balance(statement, 'cash')).toBe('0.0000');
  await reconcile();
}, 15000);

it('counts only the dispatched quantity during partial receipt, loss and return to sender',async()=>{
  const id=await product('1.25');
  await receive(id,'10','1.25');
  const event=await dispatch(id,'8',shop,warehouse);
  await event('RECEIVE','3.5');
  await event('RETURN','2');
  await event('LOSS','2.5');
  const card=await history(id);
  expect(card).toMatchObject({onHand:'7.5000',total_in:'15.5000',total_out:'8.0000',reconciliation:{matches:true}});
  expect(card.items.at(-1)).toMatchObject({type:'TRANSFER_LOSS',quantity:'2.5000',running_balance:'7.5000'});
  expect(Number(card.items.at(-1).quantity_delta)).toBe(0);
  expect((await history(id,'?locationId='+shop)).closing_balance).toBe('4.0000');
  expect((await history(id,'?locationId='+warehouse)).closing_balance).toBe('3.5000');
  await reconcile();
});

it('sorts backdated receipt and sale by document date and leaves later reversals outside the period',async()=>{
  const id=await product('2');
  const draft=await ok('/operations/purchases',{
    kind:'RECEIPT', clientKey:randomUUID(),supplierId,locationId:shop, documentDate:day(-3),
    lines:[{productId:id,quantity:'30',unitCost:'2'}],
  });
  await ok('/operations/purchases/'+draft.id+'/status',{...confirm,action:'receive'});
  await receive(id,'4','2');
  const doc=await ok('/sales',{locationId:shop,clientKey:randomUUID(),lines:[{productId:id,quantity:'8'}]});
  const edited=await ok('/sales/'+doc.id+'/invoice-date',{revision:doc.revision,invoiceDate:day(-2)+'T17:25:00Z'},'patch');
  const sale=await ok('/sales/'+doc.id+'/checkout',{
    confirm:true, revision:edited.revision,clientKey:randomUUID(),expectedTotal:doc.total,
    payment:{method:'CASH',received:doc.total},
  });
  await adjust('CUSTOMER_RETURN',{productId:id,sourceLineId:sale.lines[0].id,quantity:'3'},sale.id);
  const period=await history(id,'?date_from='+day(-2)+'&date_to='+day(-1));
  expect(period).toMatchObject({
    opening_balance:'30.0000',total_in:'0.0000',total_out:'8.0000',closing_balance:'22.0000',onHand:'29.0000',
    reconciliation:{matches:true,inventory_at_end:'22.0000',net_after_period:'7.0000'},
    items:[{type:'SALE',document_date:day(-2),running_balance:'22.0000'}],
  });
  expect((await history(id)).items.map((r:{type:string})=>r.type)).toEqual(['PURCHASE','SALE','PURCHASE','SALE_RETURN']);
  const since=await history(id,'?date_from='+day());
  expect(since).toMatchObject({opening_balance:'22.0000',total_in:'7.0000',total_out:'0.0000',closing_balance:'29.0000'});
});

it('rolls back every line and journal entry if a purchase cancellation would use reserved stock',async()=>{
  const ids=[await product('3'),await product('4')].sort();
  const draft=await ok('/operations/purchases',{kind:'RECEIPT',clientKey:randomUUID(),supplierId,locationId:shop,
    documentDate:day(),lines:ids.map(productId=>({productId,quantity:'5'}))});
  const doc=await ok('/operations/purchases/'+draft.id+'/status',{...confirm,action:'receive'});
  const rows=doc.lines.map((l:{id:string;productId:string})=>({productId:l.productId,sourceLineId:l.id,quantity:'5'}));
  const cancel=await reversal('SUPPLIER_RETURN',doc.id,rows);
  await db.stockBalance.updateMany({where:{businessId,locationId:shop,productId:ids[1]!},data:{reserved:'1'}});
  expect((await history(ids[1]!)).available).toBe('4.0000');
  const result=await api('/workflows/adjustments/'+cancel.id+'/status',confirm);
  expect(result.status).toBe(409);
  expect(result.body.error.code).toBe('INSUFFICIENT_STOCK');
  for(const id of ids)expect(await history(id)).toMatchObject({total:1,onHand:'5.0000',purchaseCancellations:[]});
  expect(await db.journalEntry.count({where:{businessId,sourceId:cancel.id}})).toBe(0);
  expect((await ok('/workflows/adjustments/'+cancel.id)).status).toBe('DRAFT');
  await reconcile();
});

it('allows just one financial and quantity reversal when two operators cancel the same cash sale',async()=>{
  const id=await product('3.05');
  await receive(id,'4','3.05');
  const sale=await sell(id,'1.25');
  const line={productId:id,quantity:'1.25',sourceLineId:sale.lines[0].id};
  const a=await reversal('CUSTOMER_RETURN',sale.id,[line]);
  const b=await reversal('CUSTOMER_RETURN',sale.id,[line]);
  const reviewer=await staff('OPERATIONS_MANAGER');
  const results=await Promise.all([api('/workflows/adjustments/'+a.id+'/status',confirm),
    api('/workflows/adjustments/'+b.id+'/status',confirm,'post',reviewer.session)]);
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);
  expect(results.find(r=>r.status===409)?.body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
  expect(await history(id)).toMatchObject({total:3,closing_balance:'4.0000',saleCancellations:[{documents:1,quantity:'1.2500'}]});
  expect(await db.moneyEntry.count({where:{businessId,kind:'CUSTOMER_REFUND'}})).toBe(1);
  expect(await db.journalEntry.count({where:{businessId,source:'CUSTOMER_RETURN'}})).toBe(1);
  await reconcile();
});

it('commits concurrent retries of product creation, opening stock, and its capital entry only once', async()=>{
  const input={sku:'ONE',name:'One opening',purchasePrice:'2',sellingPrice:'3',clientKey:randomUUID(),
    openingStock:{locationId:shop,quantity:'3.125',confirm:true}};
  const attempts=await Promise.all(Array.from({length:4},()=>ok('/products',input)));
  const id=attempts[0].id;
  expect(new Set(attempts.map(item=>item.id))).toEqual(new Set([id]));
  expect(await history(id)).toMatchObject({total:1,closing_balance:'3.1250',onHand:'3.1250'});
  expect(await db.journalEntry.count({where:{businessId,source:'OPENING'}})).toBe(1);
  const statement=await books();
  expect(balance(statement,'inventory')).toBe('6.2500');
  expect(balance(statement,'capital')).toBe('-6.2500');
  await reconcile();
});

it('keeps a single mixed-condition return on the approval day across local midnight', async()=>{
  // PostgreSQL NOW() is fixed at transaction start. Simulate a document
  // that finished after midnight, with a restocked and a damaged line.
  const id=await product('2'), documentId=randomUUID(), reference='RET-NIGHT';
  const start=new Date('2026-06-30T23:59:59.990Z'), end=new Date('2026-07-01T00:00:00.010Z');
  await db.adjustment.create({data:{id:documentId,businessId,kind:'CUSTOMER_RETURN',sourceId:randomUUID(),
    actorId:userId,actorName:'Tester',locationId:shop,locationName:'Shop',clientKey:randomUUID(),
    reference,requestHash:'fixture',reason:'Mixed conditions',currency:'USD',currencyDigits:2,createdAt:start}});
  const line={businessId,documentId,productId:id,name:'Item',unit:'PIECE',sku:'ITEM',quantity:'1',sourceLineId:randomUUID()};
  const restock=randomUUID();
  await db.adjustmentLine.createMany({data:[
    {...line,id:restock,condition:'RESTOCK',delta:'1'},
    {...line,id:randomUUID(),sourceLineId:randomUUID(),condition:'DAMAGED',delta:'0'},
  ]});
  await db.stockMovement.create({data:{businessId,productId:id,locationId:shop,type:'CUSTOMER_RETURN',
    actorId:userId,sourceId:documentId,sourceLineId:restock,createdAt:start,quantity:'1',reference}});
  await db.stockBalance.create({data:{businessId,productId:id,locationId:shop,onHand:'1'}});
  await db.adjustment.update({where:{id:documentId},data:{status:'COMPLETED',completedAt:end,completedBy:userId}});
  const prior=await history(id,'?date_to=2026-06-30');
  expect(prior).toMatchObject({total:0,customerReturns:[],closing_balance:'0.0000'});
  const posted=await history(id,'?date_from=2026-07-01');
  expect(posted).toMatchObject({total:2,opening_balance:'0.0000',total_in:'1.0000',closing_balance:'1.0000',
    customerReturns:[{documents:1,quantity:'2.0000'}],
    items:[{document_date:'2026-07-01',running_balance:'1.0000'},{document_date:'2026-07-01',running_balance:'1.0000'}]});
});

it('carries the last ten-thousandth through 1,001 pages and the filtered final page', async () => {
  const productId = await product('1');
  // Load a long ledger directly, in reverse order. This isolates the report
  // from posting and exercises the page boundary with a single remaining row.
  await db.$executeRaw`
    INSERT INTO stock_movements
      (id, business_id, location_id, product_id, type, quantity, source_id, source_line_id, reference, actor_id, created_at)
    SELECT gen_random_uuid(), ${businessId}::uuid, ${shop}::uuid, ${productId}::uuid,
      CASE WHEN n=0 THEN 'OPENING' WHEN n%2=1 THEN 'COUNT' ELSE 'DAMAGE' END,
      CASE WHEN n=0 THEN 100 WHEN n%2=1 THEN 0.0001 ELSE -0.0001 END,
      gen_random_uuid(), gen_random_uuid(), 'LONG-' || n, ${userId}::uuid,
      '2025-01-01 09:00:00+00'::timestamptz + n * interval '1 second'
    FROM generate_series(25000, 0, -1) n`;
  const key = { businessId, locationId: shop, productId };
  await db.stockBalance.create({ data: { ...key, onHand: '100', reserved: '99.9999' } });
  const totals = {
    total_in: '101.2500', total_out: '1.2500', closing_balance: '100.0000',
    available: '0.0001', reconciliation: { matches: true },
  };
  const path = '?locationId=' + shop;
  const penultimate = await history(productId, path + '&page=1000');
  expect(penultimate).toMatchObject({ ...totals, total: 25001 });
  expect(penultimate.items.at(-1)).toMatchObject({ reference: 'LONG-24999', running_balance: '100.0001' });
  const last = await history(productId, path + '&page=1001');
  expect(last).toMatchObject({
    ...totals, total: 25001,
    items: [{ type: 'DAMAGE', reference: 'LONG-25000', quantity_delta: '-0.0001', running_balance: '100.0000' }],
  });
  const losses = await history(productId, path + '&type=DAMAGE&page=500');
  expect(losses).toMatchObject({ ...totals, total: 12500 });
  expect(losses.items.at(-1)).toEqual(last.items[0]);
  const alerts = '/products/movements/mismatches' + path;
  expect((await ok(alerts)).total).toBe(0);
  await db.stockBalance.updateMany({ where: key, data: { onHand: '99.9999' } });
  expect(await ok(alerts)).toMatchObject({ total: 1, items: [{ id: productId, difference: '-0.0001' }] });
}, 30000);

// Independent integer model, with no imports from the application's date,
// formatting or posting code. Include same-millisecond ties and stock above
// the safe precision of a JS number, while staying inside numeric(18,4).
const units=(value:bigint)=>{
  const digits=(value<0n?-value:value).toString().padStart(5,'0');
  return (value<0n?'-':'')+digits.slice(0,-4)+'.'+digits.slice(-4);
};
it.each([
  ['America/New_York','2026-03-08'], ['America/New_York','2026-11-01'],
  ['Asia/Dubai','2026-12-31'], ['Asia/Kathmandu','2024-02-29'],
])('matches an independent stock card across all pages in %s near %s',async(zone,boundary)=>{
  const productId=await product('0');
  await db.business.update({where:{id:businessId},data:{reportingTimezone:zone}});
  const formatter=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
  let seed=3241;
  const rows=Array.from({length:150},(_,i)=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const createdAt=new Date(Date.parse(boundary+'T00:00:00Z')+(Math.floor(i/3)-20)*7200000);
    const locationId=i%2?warehouse:shop;
    const delta=i<2?900000000000000001n:BigInt(seed%123457+1)*(i%5<2?-1n:1n);
    const type=i<2?'OPENING':delta<0n?'DAMAGE':'COUNT';
    return {locationId,delta,documentDay:formatter.format(createdAt),createdAt,type,id:randomUUID()};
  });
  const sum=(list:typeof rows)=>list.reduce((s,r)=>s+r.delta,0n);
  await db.stockMovement.createMany({data:rows.map(({delta,documentDay,...r})=>({
    ...r,businessId,productId,actorId:userId,quantity:units(delta),sourceId:randomUUID(),
    sourceLineId:randomUUID(),reference:documentDay,
  })).reverse()});
  await db.stockBalance.createMany({data:[shop,warehouse].map(locationId=>({
    businessId,locationId,productId,onHand:units(sum(rows.filter(r=>r.locationId===locationId))),reserved:'0.0001',
  }))});
  rows.sort((a,b)=>a.documentDay.localeCompare(b.documentDay)||a.createdAt.getTime()-b.createdAt.getTime()||a.id.localeCompare(b.id));
  for(const site of ['',shop,warehouse]){
    const scope=rows.filter(r=>!site||r.locationId===site);
    const bySite=new Map<string,bigint>();
    let running=0n;
    const expected=scope.map(r=>{
      running+=r.delta;
      const local=(bySite.get(r.locationId)??0n)+r.delta;
      bySite.set(r.locationId,local);
      return {id:r.id,document_date:r.documentDay,quantity_delta:units(r.delta),running_balance:units(running),balance:units(local)};
    });
    for(const singleDay of [false,true]){
      const visible=scope.filter(r=>!singleDay||r.documentDay===boundary);
      const opening=singleDay?sum(scope.filter(r=>r.documentDay<boundary)):0n;
      const target=expected.filter(r=>!singleDay||r.document_date===boundary);
      const args=new URLSearchParams();
      if(site)args.set('locationId',site);
      if(singleDay){args.set('date_from',boundary);args.set('date_to',boundary);}
      for(let offset=0;offset<target.length;offset+=25){
        args.set('page',String(offset/25+1));
        const card=await history(productId,'?'+args);
        expect(card).toMatchObject({total:target.length,opening_balance:units(opening),
          total_in:units(sum(visible.filter(r=>r.delta>0n))),total_out:units(-sum(visible.filter(r=>r.delta<0n))),
          closing_balance:units(opening+sum(visible)),onHand:units(sum(scope)),
          reconciliation:{matches:true,difference:'0.0000'},items:target.slice(offset,offset+25)});
      }
    }
  }
},15000);
