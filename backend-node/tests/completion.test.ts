import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import request from 'supertest';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService, type AuthContext } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { csrfFor, encrypt, passwordHash } from '../src/auth/crypto.js';
import { postStock } from '../src/operations/inventory.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!new URL(url).pathname.endsWith('_test'))throw new Error('Dedicated TEST_DATABASE_URL required');
const db=createDatabase(url),settings=readAuthSettings({AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3000'}),auth=new AuthService(db,settings);
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
const ids:string[]=[],bids:string[]=[];
let historyOwner:AuthContext,owner:AuthContext,cashier:AuthContext,secondCashier:AuthContext,unassigned:AuthContext,foreign:AuthContext,admin:AuthContext,business:string,other:string,source:string,destination:string,foreignLocation:string,planId:string,product:string,hash:string;
async function actor(role:'OWNER'|'CASHIER'|'SUPER_ADMIN',tenant=business,location?:string){
 const id=randomUUID();ids.push(id);const user=await db.authUser.create({data:{id,name:'Transfer tester',email:`${id}@example.test`,passwordHash:hash,emailVerifiedAt:new Date(),platformRole:role==='SUPER_ADMIN'?'SUPER_ADMIN':'USER',mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}});
 if(role!=='SUPER_ADMIN'){const member=await db.membership.create({data:{businessId:tenant,userId:id,role}});if(location)await db.locationAssignment.create({data:{businessId:tenant,membershipId:member.id,locationId:location}});}
 return auth.transaction(tx=>auth.makeSession(tx,user,true));
}
const cookie=(ctx:AuthContext)=>`pl_session=${ctx.token}`;
const get=(path='',who=owner,b=business)=>request(app).get(`/api/businesses/${b}/workflows${path}`).set('Cookie',cookie(who));
const write=(path:string,body:object,who=owner,method:'post'|'patch'='post',b=business)=>request(app)[method](`/api/businesses/${b}/workflows${path}`).set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token)).send(body);
async function chartAmount(source:string){
 const response=await request(app).get(`/api/businesses/${business}/accounts`).set('Cookie',cookie(owner));
 expect(response.status,response.text).toBe(200);
 return Number(response.body.activity.records.find((r:{source:string;currency:string})=>r.source===source&&r.currency==='USD')?.amount??0);
}
async function stock(locationId:string,productId=product){return (await db.stockBalance.findFirst({where:{businessId:business,locationId,productId}}))?.onHand.toFixed(4)??'0.0000';}
async function funded(quantity='100'){
 const p=await db.product.create({data:{businessId:business,sku:`SKU-${randomUUID().slice(0,8).toUpperCase()}`,name:'Transfer product '+randomUUID(),unit:'PIECE',purchasePrice:'9.8765',sellingPrice:'12'}});
 await auth.transaction(tx=>postStock(tx,{businessId:business,locationId:source,productId:p.id,delta:quantity,type:'TEST_OPENING',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'test opening',actorId:owner.user.id,notes:''}));return p.id;
}
beforeAll(async()=>{
 hash=await passwordHash('Transfer integration password 914!');
 business=(await db.business.create({data:{name:'Transfer business'}})).id;other=(await db.business.create({data:{name:'Foreign transfer business'}})).id;bids.push(business,other);
 source=(await db.location.create({data:{businessId:business,code:'SOURCE',name:'Main warehouse',kind:'SHOP'}})).id;
 destination=(await db.location.create({data:{businessId:business,code:'DEST',name:'Branch shop',kind:'SHOP'}})).id;
 foreignLocation=(await db.location.create({data:{businessId:other,code:'FOREIGN',name:'Foreign location',kind:'SHOP'}})).id;
 historyOwner=await actor('OWNER');owner=await actor('OWNER');cashier=await actor('CASHIER',business,source);secondCashier=await actor('CASHIER',business,source);unassigned=await actor('CASHIER');foreign=await actor('OWNER',other);admin=await actor('SUPER_ADMIN');
 planId=(await db.billingPlan.create({data:{code:`transfer-${randomUUID()}`,name:'Transfer test',nameAr:'اختبار',tier:'PRO',priceMinor:4999,archivedAt:new Date(),trialDays:14,maxMembers:20,maxWarehouses:10,maxShops:10}})).id;
 await db.businessSubscription.createMany({data:bids.map(businessId=>({businessId,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000)}))});
 product=await funded('1000');
});
afterAll(async()=>{
 await db.$transaction(async tx=>{
  for(const [table,trigger] of [['adjustments','adjustment_immutable'],['adjustment_lines','adjustment_lines_immutable'],['money_entries','money_entries_immutable'],['cash_closes','cash_closes_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  for(const [table,trigger] of [['transfer_events','transfer_events_immutable'],['transfer_event_lines','transfer_event_lines_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  await tx.transferEventLine.deleteMany({where:{businessId:{in:bids}}});await tx.transferEvent.deleteMany({where:{businessId:{in:bids}}});await tx.transferLine.deleteMany({where:{businessId:{in:bids}}});await tx.stockTransfer.deleteMany({where:{businessId:{in:bids}}});
  for(const [table,trigger] of [['transfer_events','transfer_events_immutable'],['transfer_event_lines','transfer_event_lines_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
  await tx.migrationPreview.deleteMany({where:{businessId:{in:bids}}});await tx.moneyEntry.deleteMany({where:{businessId:{in:bids}}});await tx.cashClose.deleteMany({where:{businessId:{in:bids}}});await tx.adjustmentLine.deleteMany({where:{businessId:{in:bids}}});await tx.adjustment.deleteMany({where:{businessId:{in:bids}}});
  for(const [table,trigger] of [['adjustments','adjustment_immutable'],['adjustment_lines','adjustment_lines_immutable'],['money_entries','money_entries_immutable'],['cash_closes','cash_closes_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
  await tx.$executeRawUnsafe('ALTER TABLE stock_movements DISABLE TRIGGER stock_history_immutable');
  await tx.stockMovement.deleteMany({where:{businessId:{in:bids}}});
  await tx.$executeRawUnsafe('ALTER TABLE stock_movements ENABLE TRIGGER stock_history_immutable');
  for(const [table,trigger] of [['sale_payments','sale_payments_immutable'],['sale_lines','completed_sale_lines_immutable'],['sales','completed_sale_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  await tx.salePayment.deleteMany({where:{businessId:{in:bids}}});await tx.saleLine.deleteMany({where:{businessId:{in:bids}}});await tx.sale.deleteMany({where:{businessId:{in:bids}}});
  for(const [table,trigger] of [['sale_payments','sale_payments_immutable'],['sale_lines','completed_sale_lines_immutable'],['sales','completed_sale_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
 });
 await db.purchaseLine.deleteMany({where:{businessId:{in:bids}}});await db.purchaseDocument.deleteMany({where:{businessId:{in:bids}}});await db.supplier.deleteMany({where:{businessId:{in:bids}}});
 await db.productBarcode.deleteMany({where:{businessId:{in:bids}}});await db.productPack.deleteMany({where:{businessId:{in:bids}}});
 await db.stockBalance.deleteMany({where:{businessId:{in:bids}}});await db.locationAssignment.deleteMany({where:{businessId:{in:bids}}});await db.location.deleteMany({where:{businessId:{in:bids}}});await db.product.deleteMany({where:{businessId:{in:bids}}});
 await db.authAudit.deleteMany({where:{businessId:{in:bids}}});await db.business.deleteMany({where:{id:{in:bids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});await db.billingPlan.delete({where:{id:planId}});await db.$disconnect();
});
const api=(path:string,body:object,who=owner)=>request(app).post(`/api/businesses/${business}${path}`).set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token)).send(body);
async function sold(quantity='5',price='12'){
 const p=await funded('100');await db.product.update({where:{id:p},data:{sellingPrice:price}});const draft=await api('/sales',{clientKey:randomUUID(),locationId:source,lines:[{productId:p,quantity}]});expect(draft.status,draft.text).toBe(201);
 const done=await api(`/sales/${draft.body.id}/checkout`,{clientKey:randomUUID(),revision:0,expectedTotal:draft.body.total,payment:{method:'CARD',received:draft.body.total,reference:'Terminal test'},confirm:true});expect(done.status,done.text).toBe(200);return done.body;
}
async function adjustment(kind:string,lines:any[],extra:object={},who=owner){if(kind==='COUNT')lines=await Promise.all(lines.map(async l=>({...l,...(await get(`/snapshot?locationId=${(extra as {locationId?:string}).locationId??source}&productId=${l.productId}`,who)).body})));const r=await write('/adjustments',{clientKey:randomUUID(),kind,locationId:source,reason:'Counted and verified with manager',lines,...extra},who);expect(r.status,r.text).toBe(201);return r.body;}
const approve=(doc:any,who=owner)=>write(`/adjustments/${doc.id}/status`,{revision:doc.revision,action:'confirm',confirm:true},who);
async function receipt(){const p=await funded('100'),supplier=await db.supplier.create({data:{businessId:business,code:`S-${randomUUID().slice(0,8).toUpperCase()}`,name:'Test supplier'}});const d=await api('/operations/purchases',{clientKey:randomUUID(),kind:'RECEIPT',locationId:source,supplierId:supplier.id,documentDate:'2026-11-11',lines:[{productId:p,quantity:'10',unitCost:'10'}]});expect(d.status,d.text).toBe(201);const pending=await api(`/operations/purchases/${d.body.id}/status`,{revision:0,action:'submit',confirm:true});expect(pending.status,pending.text).toBe(200);const done=await api(`/operations/purchases/${d.body.id}/status`,{revision:pending.body.revision,action:'confirm',confirm:true});expect(done.status,done.text).toBe(200);return done.body;}
const pay=(kind:string,amount:string,extra:object={})=>write('/payments',{clientKey:randomUUID(),kind,locationId:source,amount,method:'CARD',reference:'Terminal record',reason:'Verified payment record',confirm:true,...extra});
// Give the additional history requests a separate per-process HTTP budget.
const historyApp=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
const mismatches = (id:string, who:AuthContext) =>
 request(historyApp).get(`/api/businesses/${business}/products/movements/mismatches?locationId=${id}`).set('Cookie',cookie(who));
const movements = (id:string, query='', who=historyOwner, bid=business) =>
 request(historyApp).get(`/api/businesses/${bid}/products/${id}/movements${query}`).set('Cookie',cookie(who));

it('product movements require an active Growth or Pro plan, stock permission and the right tenant',async()=>{
 const reviewer=await actor('OWNER');
 const p=await db.product.create({data:{businessId:business,sku:'NO-STOCK',name:'No stock',unit:'KG',purchasePrice:'0',sellingPrice:'0'}});
 const empty=await movements(p.id);
 expect(empty.status,empty.text).toBe(200);
 expect(empty.body).toMatchObject({product:{id:p.id,createdAt:p.createdAt.toISOString()},firstStockAt:null,total:0,items:[],sales:[],purchases:[],onHand:'0.0000'});
 expect((await movements(p.id,'',admin)).status).toBe(403);
 expect((await movements(p.id,'',foreign)).status).toBe(403);
 expect((await movements(p.id,'',foreign,other)).status).toBe(404);
 expect((await movements(p.id,'',secondCashier)).status).toBe(403);
 expect((await movements(p.id,'?locationId='+foreignLocation)).status).toBe(404);
 expect((await movements(p.id,'?from=2026-11-11&to=2026-11-10')).status).toBe(422);
 expect((await movements(p.id,'?page=0')).status).toBe(422);
 expect((await movements(p.id,'?date_from=2026-12-02&date_to=2026-12-01',reviewer)).status).toBe(422);
 expect((await movements(p.id,'?from=2026-12-01&date_from=2026-12-02',reviewer)).status).toBe(422);
 expect((await mismatches(foreignLocation,reviewer)).status).toBe(404);
 expect((await mismatches(source,admin)).status).toBe(403);
 const changeTier=(tier:string)=>db.billingPlan.update({where:{id:planId},data:{tier}});
 const trial=await db.businessSubscription.findUniqueOrThrow({where:{businessId:business}});
 try {
  await changeTier('STARTER');
  expect((await movements(p.id)).body.error.code).toBe('PLAN_FEATURE_REQUIRED');
  expect((await mismatches(source,reviewer)).body.error.code).toBe('PLAN_FEATURE_REQUIRED');
  const restricted=await api('/products',{name:'Restricted opening',clientKey:randomUUID(),purchasePrice:'1',
   openingStock:{locationId:source,quantity:'10',confirm:true}});
  expect(restricted.body.error.code).toBe('PLAN_FEATURE_REQUIRED');
  await changeTier('GROWTH');
  expect((await movements(p.id)).status).toBe(200);
  await db.businessSubscription.update({where:{businessId:business},data:{
   trialStartedAt:new Date(Date.now()-86400000),trialEndsAt:new Date(Date.now()-1000)}});
  expect((await movements(p.id)).body.error.code).toBe('PLAN_FEATURE_REQUIRED');
 } finally {
  await changeTier('PRO');
  await db.businessSubscription.update({where:{businessId:business},data:{
   trialStartedAt:trial.trialStartedAt,trialEndsAt:trial.trialEndsAt}});
 }
});

it('product movements count posted invoices once, keep returns separate and scope balances before filtering',async()=>{
 const received=await receipt(),productId=received.lines[0].productId;
 const pending=await api('/operations/purchases',{clientKey:randomUUID(),kind:'RECEIPT',locationId:source,
  supplierId:received.supplierId,documentDate:'2026-11-11',lines:[{productId,quantity:'11'}]});
 expect(pending.status,pending.text).toBe(201);
 expect((await api(`/operations/purchases/${pending.body.id}/status`,{revision:0,action:'submit',confirm:true})).body.status).toBe('PENDING');
 const pack=await db.productPack.create({data:{businessId:business,productId,name:'Pair',baseQuantity:'2'}});
 const input={locationId:source,customerName:'Movement buyer',lines:[{productId,packId:pack.id,quantity:'2'},{productId,quantity:'1.25'}]};
 const draft=await api('/sales',{...input,clientKey:randomUUID()});
 expect(draft.status,draft.text).toBe(201);
 const paid=await api(`/sales/${draft.body.id}/checkout`,{clientKey:randomUUID(),revision:0,expectedTotal:draft.body.total,
  payment:{method:'CARD',received:draft.body.total,reference:'Movement terminal'},confirm:true});
 expect(paid.status,paid.text).toBe(200);
 expect((await api('/sales',{...input,clientKey:randomUUID()})).status).toBe(201);
 const damaged=await adjustment('CUSTOMER_RETURN',[{productId,sourceLineId:paid.body.lines[0].id,quantity:'1',condition:'DAMAGED'}],{sourceId:paid.body.id});
 expect((await approve(damaged)).status).toBe(200);
 await auth.transaction(tx=>postStock(tx,{businessId:business,productId,locationId:destination,type:'OPENING',delta:'8.5',
  sourceId:randomUUID(),sourceLineId:randomUUID(),actorId:owner.user.id,reference:'Private branch',notes:''}));
 const result=await movements(productId);
 expect(result.status,result.text).toBe(200);
 expect(result.body).toMatchObject({total:6,onHand:'113.2500',firstStockAt:expect.any(String),
  purchases:[{documents:1,quantity:'10.0000'}],sales:[{documents:1,quantity:'5.2500'}],customerReturns:[{documents:1,quantity:'1.0000'}]});
 expect(result.body.items).toEqual(expect.arrayContaining([
  expect.objectContaining({type:'SALE_RETURN',quantity:'1.0000',change:'0.0000',balance:'104.7500'}),
  expect.objectContaining({type:'PURCHASE',reference:received.reference,party:'Test supplier',amount:'100.0000',invoiceDay:'2026-11-11'}),
  expect.objectContaining({type:'SALE',party:'Movement buyer',amount:'48.0000',pack:'Pair'}),
 ]));
 const filtered=await movements(productId,`?type=SALE&locationId=${source}`);
 expect(filtered.body).toMatchObject({total:2,onHand:'104.7500',purchases:[{documents:1}]});
 const [firstSale,lastSale]=filtered.body.items;
 expect(firstSale.running_balance).toBe(firstSale.change==='-4.0000'?'106.0000':'108.7500');
 expect(lastSale).toMatchObject({balance:'104.7500',running_balance:'104.7500'});
 expect(filtered.body).toMatchObject({total_in:'110.0000',total_out:'5.2500',closing_balance:'104.7500',reconciliation:{matches:true}});
 const before=await movements(productId,'?to=2001-01-01');
 expect(before.body).toMatchObject({items:[],total:0,sales:[],purchases:[],onHand:'113.2500',firstStockAt:result.body.firstStockAt});
 const worker=await actor('CASHIER',business,source);
 await db.membership.updateMany({where:{userId:worker.user.id,businessId:business},data:{permissionOverrides:{
  'inventory.view':true,'purchasing.view':true,'sales.view':false,'customers.view':false,'suppliers.view':false}}});
 const limited=await movements(productId,'',worker);
 expect(limited.body).toMatchObject({total:5,onHand:'104.7500',locations:[{id:source}]});
 expect(limited.body).not.toHaveProperty('sales');
 expect(limited.text).not.toMatch(/Private branch|Movement buyer|Test supplier|"amount"|"price"|"costAmount"|Branch shop/);
 expect((await movements(productId,'?locationId='+destination,worker)).status).toBe(404);
 const locked=await actor('OWNER');
 await db.authUser.update({where:{id:locked.user.id},data:{ownerPinHash:hash}});
 const lockedHistory=await movements(productId,'',locked);
 expect(lockedHistory.body.total).toBe(6);
 expect(lockedHistory.text).not.toMatch(/"price"|"amount"/);
});

it('product movements preserve historical units, stable pages and totals beyond the visible page',async()=>{
 const doc=await receipt(),id=doc.lines[0].productId;
 await db.product.update({where:{id},data:{unit:'KG'}});
 const createdAt=new Date('2099-12-31T00:00:00Z');
 await db.stockMovement.createMany({data:Array.from({length:26},(_,index)=>({
  businessId:business,locationId:source,productId:id,type:'COUNT',quantity:'0.0001',
  actorId:owner.user.id,reference:'fixture-'+index,sourceId:randomUUID(),sourceLineId:randomUUID(),createdAt,
 }))});
 await db.stockBalance.updateMany({where:{businessId:business,productId:id},data:{onHand:'110.0026',reserved:'1'}});
 const first=(await movements(id)).body,second=(await movements(id,'?page=2')).body;
 expect(first).toMatchObject({total:28,available:'109.0026',purchases:[{documents:1,quantity:'10.0000',unit:'PIECE'}]});
 expect(second.purchases).toEqual(first.purchases);
 expect(first.items).toHaveLength(25);
 expect(second.items).toHaveLength(3);
 expect(first.items[0].unit).toBe('PIECE');
 expect(first.items[24]).toMatchObject({type:'ADJUSTMENT_IN',unit:'KG',running_balance:'110.0023'});
 expect(second.items[0].running_balance).toBe('110.0024');
 expect(second.items[2].running_balance).toBe('110.0026');
 expect(second).toMatchObject({opening_balance:'0.0000',closing_balance:'110.0026',reconciliation:{matches:true}});
 const ids=[...first.items.slice(2),...second.items].map(row=>row.id);
 expect(ids).toEqual([...ids].sort());
 expect(new Set([...first.items,...second.items].map(r=>r.id)).size).toBe(28);
});

it('product movements reconcile inclusive document days, opening carry, hidden types and later changes against inventory',async()=>{
 const reviewer=await actor('OWNER');
 const receiptDoc=await receipt(),productId=receiptDoc.lines[0].productId;
 const rows=[
  {type:'OPENING',quantity:'7.0010',day:'2026-11-10T23:59:59.999Z'},
  {type:'DAMAGE',quantity:'-1.0001',day:'2026-11-11T00:00:00.000Z'},
  {type:'COUNT',quantity:'0.0002',day:'2026-11-11T23:59:59.999Z'},
  {type:'DAMAGE',quantity:'-2.0000',day:'2026-11-12T00:00:00.000Z'},
 ];
 await db.stockMovement.createMany({data:rows.map(({day,...row})=>({
  ...row,createdAt:new Date(day),businessId:business,locationId:source,productId,reference:'period test',
  sourceId:randomUUID(),sourceLineId:randomUUID(),actorId:owner.user.id,
 }))});
 await db.stockBalance.updateMany({where:{businessId:business,productId},data:{onHand:'114.0011',reserved:'7'}});
 const query='?locationId='+source+'&date_from=2026-11-11&date_to=2026-11-11';
 const period=await movements(productId,query,reviewer);
 expect(period.status,period.text).toBe(200);
 expect(period.body).toMatchObject({
  total:3,opening_balance:'7.0010',total_in:'10.0002',total_out:'1.0001',closing_balance:'16.0011',
  onHand:'114.0011',available:'107.0011',purchases:[{documents:1,quantity:'10.0000'}],
  reconciliation:{matches:true,inventory_at_end:'16.0011',net_after_period:'98.0000',difference:'0.0000',mismatches:[]},
  items:[
   {type:'DAMAGE',created_at:'2026-11-11T00:00:00.000Z',quantity_delta:'-1.0001',running_balance:'6.0009'},
   {type:'ADJUSTMENT_IN',running_balance:'6.0011'},
   {type:'PURCHASE',document_date:'2026-11-11',running_balance:'16.0011'},
  ],
 });
 const filtered=await movements(productId,query+'&type=PURCHASE',reviewer);
 expect(filtered.body).toMatchObject({total:1,opening_balance:'7.0010',total_out:'1.0001',closing_balance:'16.0011',
  items:[{running_balance:'16.0011'}],reconciliation:{matches:true}});
 const empty=await movements(productId,'?from=2099-01-01&to=2099-01-31',reviewer);
 expect(empty.body).toMatchObject({items:[],opening_balance:'114.0011',closing_balance:'114.0011',total_in:'0.0000',total_out:'0.0000'});
 const all=await movements(productId,'?locationId='+source,reviewer);
 const inventory=await request(historyApp).get(`/api/businesses/${business}/operations/inventory?locationId=${source}&search=${receiptDoc.lines[0].sku}`).set('Cookie',cookie(reviewer));
 expect(inventory.status,inventory.text).toBe(200);
 expect(inventory.body.items[0].onHand).toBe('114.0011');
 expect(all.body.closing_balance).toBe(inventory.body.items[0].onHand);
 expect(all.body.items.at(-1).running_balance).toBe(all.body.closing_balance);
});

it('product movements flag even offsetting location differences and inventory without history, within scope',async()=>{
 const reviewer=await actor('OWNER'),productId=await funded('5');
 await db.stockBalance.create({data:{businessId:business,locationId:destination,productId,onHand:'0.0001'}});
 const sourceBalance={businessId:business,locationId:source,productId};
 await db.stockBalance.updateMany({where:sourceBalance,data:{onHand:'4.9999'}});
 try {
  const report=await movements(productId,'',reviewer);
  expect(report.body).toMatchObject({onHand:'5.0000',closing_balance:'5.0000',
   reconciliation:{matches:false,difference:'0.0000',mismatches:expect.arrayContaining([
    expect.objectContaining({locationId:source,difference:'-0.0001'}),
    expect.objectContaining({locationId:destination,difference:'0.0001'}),
   ])}});
  const location=await movements(productId,'?locationId='+destination,reviewer);
  expect(location.body).toMatchObject({items:[],closing_balance:'0.0000',onHand:'0.0001',
   reconciliation:{matches:false,difference:'0.0001',mismatches:[{locationId:destination}]}});
  const check=await mismatches(source,reviewer);
  expect(check.status,check.text).toBe(200);
  expect(check.body.items).toContainEqual(expect.objectContaining({id:productId,difference:'-0.0001'}));
  const worker=await actor('CASHIER',business,source);
  await db.membership.updateMany({where:{userId:worker.user.id,businessId:business},data:{permissionOverrides:{'inventory.view':true}}});
  expect((await mismatches(destination,worker)).status).toBe(404);
  expect((await movements(productId,'',worker)).body.reconciliation.mismatches).toEqual([
   expect.objectContaining({locationId:source,difference:'-0.0001'})]);
 } finally {
  await db.stockBalance.updateMany({where:sourceBalance,data:{onHand:'5'}});
  await db.stockBalance.deleteMany({where:{businessId:business,locationId:destination,productId}});
 }
 expect((await mismatches(source,reviewer)).body.total).toBe(0);
});

it('product movements post opening stock once at product creation and roll back an invalid location',async()=>{
 const input={name:'Opening test',sku:'OPEN-ITEM',purchasePrice:'2',sellingPrice:'3',clientKey:randomUUID(),
  openingStock:{locationId:source,quantity:'3.125',confirm:true}};
 const wrong=await api('/products',{...input,openingStock:{...input.openingStock,locationId:foreignLocation}});
 expect(wrong.status,wrong.text).toBe(404);
 expect(await db.product.count({where:{businessId:business,sku:input.sku}})).toBe(0);
 const saved=await api('/products',input);
 expect(saved.status,saved.text).toBe(201);
 expect((await api('/products',input)).body.id).toBe(saved.body.id);
 expect((await api('/products',{...input,openingStock:{...input.openingStock,quantity:'4'}})).status).toBe(409);
 const result=await movements(saved.body.id);
 expect(result.body).toMatchObject({total:1,onHand:'3.1250',purchases:[],items:[{type:'OPENING_BALANCE',change:'3.1250'}]});
 const up=await adjustment('COUNT',[{productId:saved.body.id,quantity:'4.25'}]);
 expect((await approve(up)).status).toBe(200);
 expect((await movements(saved.body.id,'?type=ADJUSTMENT_IN')).body).toMatchObject({
  total:1,items:[{change:'1.1250',balance:'4.2500'}]});
});

it('product movements distinguish returns from explicit cancellation of completed sales and receipts',async()=>{
 const sale=await sold('5'),line=sale.lines[0],productId=line.productId;
 const selected={productId,sourceLineId:line.id,quantity:'1'};
 const invalid=await write('/adjustments',{clientKey:randomUUID(),locationId:source,kind:'CUSTOMER_RETURN',sourceId:sale.id,
  invoiceCancellation:true,reason:'Invalid partial reversal',lines:[selected]});
 expect(invalid.body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
 const partial=await adjustment('CUSTOMER_RETURN',[selected],{sourceId:sale.id});
 expect((await approve(partial)).status).toBe(200);
 const reversal=await adjustment('CUSTOMER_RETURN',[{...selected,quantity:'4'}],{sourceId:sale.id,invoiceCancellation:true});
 expect((await movements(productId,'?type=SALE_CANCEL')).body.total).toBe(0);
 expect((await approve(reversal)).status).toBe(200);
 expect((await approve(reversal)).status).toBe(200);
 expect((await movements(productId)).body).toMatchObject({
  onHand:'100.0000',sales:[{documents:1,quantity:'5.0000'}],customerReturns:[{quantity:'1.0000'}],
  saleCancellations:[{documents:1,quantity:'4.0000'}],items:expect.arrayContaining([
   expect.objectContaining({type:'SALE_CANCEL',change:'4.0000',sourceReference:sale.reference}),
   expect.objectContaining({type:'SALE_RETURN',change:'1.0000'}),
   expect.objectContaining({type:'SALE',change:'-5.0000'}),
  ]),
 });
 const purchase=await receipt(),p=purchase.lines[0];
 const returned=await adjustment('SUPPLIER_RETURN',[{productId:p.productId,sourceLineId:p.id,quantity:'2'}],{sourceId:purchase.id});
 expect((await approve(returned)).status).toBe(200);
 const remaining=await get('/adjustments/source/'+purchase.id+'?kind=SUPPLIER_RETURN');
 const cancel=await write('/adjustments',{kind:'SUPPLIER_RETURN',locationId:source,clientKey:randomUUID(),invoiceCancellation:true,
  sourceId:purchase.id,remainingToken:remaining.body.remainingToken,reason:'Cancel receipt'});
 expect(cancel.status,cancel.text).toBe(201);
 expect((await approve(cancel.body)).status).toBe(200);
 expect((await approve(cancel.body)).status).toBe(200);
 expect((await movements(p.productId)).body).toMatchObject({onHand:'100.0000',
  purchases:[{documents:1,quantity:'10.0000'}],supplierReturns:[{quantity:'2.0000'}],
  purchaseCancellations:[{documents:1,quantity:'8.0000'}],items:expect.arrayContaining([
   expect.objectContaining({type:'PURCHASE_CANCEL',change:'-8.0000',sourceReference:purchase.reference}),
   expect.objectContaining({type:'PURCHASE_RETURN',change:'-2.0000'}),
   expect.objectContaining({type:'PURCHASE',change:'10.0000'}),
  ]),
 });
});
it('shows a paid invoice as fully returned only when approved returns cover every original line, even at zero value',async()=>{
 const products=[await funded(),await funded()];
 await db.product.updateMany({where:{businessId:business,id:{in:products}},data:{sellingPrice:'0'}});
 const draft=await api('/sales',{clientKey:randomUUID(),locationId:source,lines:products.map(productId=>({productId,quantity:'2'}))});
 expect(draft.status,draft.text).toBe(201);
 const paid=await api(`/sales/${draft.body.id}/checkout`,{clientKey:randomUUID(),revision:0,expectedTotal:'0',payment:{method:'CASH',received:'0'},confirm:true});
 expect(paid.status,paid.text).toBe(200);
 const sale=paid.body;
 const sales=(suffix:string,who=cashier)=>request(app).get(`/api/businesses/${business}/sales${suffix}`).set('Cookie',cookie(who));
 const createReturn=(i:number,quantity:string)=>adjustment('CUSTOMER_RETURN',[{
  productId:sale.lines[i].productId,sourceLineId:sale.lines[i].id,quantity,
 }],{sourceId:sale.id});
 async function checkStatus(expected:string){
  const detail=await sales('/'+sale.id);
  expect(detail.body).toMatchObject({status:'COMPLETED',invoiceStatus:expected,total:sale.total,payment:{id:sale.payment.id}});
  for(const filter of ['COMPLETED','PARTIALLY_RETURNED','FULLY_RETURNED','CANCELLED']){
   const list=await sales('?invoiceStatus='+filter);
   expect(list.status,list.text).toBe(200);
   const row=list.body.items.find((item:{id:string})=>item.id===sale.id);
   if(filter===expected)expect(row).toMatchObject({invoiceStatus:expected,canDelete:false});
   else expect(row).toBeUndefined();
  }
 }
 const first=await createReturn(0,'2');
 await checkStatus('COMPLETED');
 expect((await approve(first)).status).toBe(200);
 await checkStatus('PARTIALLY_RETURNED');
 const abandoned=await createReturn(1,'2');
 expect((await write(`/adjustments/${abandoned.id}/status`,{revision:abandoned.revision,action:'cancel',confirm:true})).status).toBe(200);
 await checkStatus('PARTIALLY_RETURNED');
 const last=await createReturn(1,'2');
 expect((await approve(last)).status).toBe(200);
 await checkStatus('FULLY_RETURNED');
 expect((await sales('?invoiceStatus=FULLY_RETURNED',unassigned)).body.items).toEqual([]);
 expect((await sales('?invoiceStatus=FULLY_RETURNED',foreign)).status).toBe(403);
});
it('scopes returns/counts/payments/reports and migration to tenant and assigned location',async()=>{
 for(const path of ['/adjustments?kind=COUNT','/payments','/reports?from=2026-01-01&to=2026-12-31','/migration'])expect((await get(path,admin)).status).toBe(403);
 expect((await get('/migration',cashier)).status).toBe(403);expect((await get('/payments',cashier)).status).toBe(403);
 const d=await sold(),a=await adjustment('CUSTOMER_RETURN',[{productId:d.lines[0].productId,sourceLineId:d.lines[0].id,quantity:'1'}],{sourceId:d.id},cashier);
 expect((await approve(a,cashier)).status).toBe(403);expect((await get(`/adjustments/${a.id}`,unassigned)).status).toBe(404);expect((await get(`/adjustments/${a.id}`,foreign,other)).status).toBe(404);
 expect((await get(`/adjustments/source/${d.id}?kind=CUSTOMER_RETURN`,cashier)).text).not.toContain('unitCost');
 expect((await request(app).post(`/api/businesses/${business}/workflows/payments`).set('Cookie',cookie(owner)).send({})).status).toBe(403);
});
it('filters return history by inclusive business dates before counting and paging',async()=>{
 const sale=await sold();
 const draft=await adjustment('CUSTOMER_RETURN',[{productId:sale.lines[0].productId,sourceLineId:sale.lines[0].id,quantity:'1'}],{sourceId:sale.id});
 const template=await db.adjustment.findUniqueOrThrow({where:{id:draft.id}});
 const tenant=await db.business.findUniqueOrThrow({where:{id:business}});
 const record=(createdAt:string,locationId=source)=>({...template,id:randomUUID(),clientKey:randomUUID(),reference:randomUUID(),locationId,createdAt:new Date(createdAt)});
 const before=record('2025-03-09T04:59:59.999Z'),after=record('2025-03-10T04:00:00Z');
 const first=record('2025-03-09T05:00:00Z');
 const sameDay=Array.from({length:25},()=>record('2025-03-10T03:59:59.999Z'));
 const history=(query:string)=>get('/adjustments?kind=CUSTOMER_RETURN&'+query,cashier);
 try{
  await db.business.update({where:{id:business},data:{timezone:'America/New_York'}});
  await db.adjustment.createMany({data:[before,first,...sameDay,after,record('2025-03-09T12:00:00Z',destination)]});
  const range='from=2025-03-09&to=2025-03-09';
  const page1=await history(range),page2=await history(range+'&page=2');
  expect(page1.status,page1.text).toBe(200);
  expect(page1.body.total).toBe(26);
  expect(page1.body.items.map((r:{id:string})=>r.id).sort()).toEqual(sameDay.map(r=>r.id).sort());
  expect(page2.body.items.map((r:{id:string})=>r.id)).toEqual([first.id]);
  expect((await history('to=2025-03-08')).body.items.map((r:{id:string})=>r.id)).toContain(before.id);
  const later=await history('from=2025-03-10');
  expect(later.body.items.map((r:{id:string})=>r.id)).toContain(after.id);
  expect((await history('from=2025-03-10&to=2025-03-09')).status).toBe(422);
  expect((await history('to=2025-02-30')).status).toBe(422);
 }finally{await db.business.update({where:{id:business},data:{timezone:tenant.timezone}});}
});
it('returns sellable stock once, keeps damaged returns out of stock and caps cumulative returns',async()=>{
 const s=await sold('5'),line=s.lines[0],a=await adjustment('CUSTOMER_RETURN',[{productId:line.productId,sourceLineId:line.id,quantity:'2'}],{sourceId:s.id});const rows=await Promise.all([approve(a),approve(a)]);expect(rows.map(r=>r.status)).toEqual([200,200]);expect(await stock(source,line.productId)).toBe('97.0000');
 const b=await adjustment('CUSTOMER_RETURN',[{productId:line.productId,sourceLineId:line.id,quantity:'3',condition:'DAMAGED'}],{sourceId:s.id});expect((await approve(b)).status).toBe(200);expect(await stock(source,line.productId)).toBe('97.0000');
 const r=await write('/adjustments',{clientKey:randomUUID(),kind:'CUSTOMER_RETURN',locationId:source,sourceId:s.id,reason:'Too many returned',lines:[{productId:line.productId,sourceLineId:line.id,quantity:'1'}]});expect(r.body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
 expect(await db.stockMovement.count({where:{sourceId:a.id}})).toBe(1);expect(await db.stockMovement.count({where:{sourceId:b.id}})).toBe(0);
});
it('rejects simultaneous over-returns and allocates fractional money exactly',async()=>{
 const s=await sold('3','0.3333'),l=s.lines[0];const a=await adjustment('CUSTOMER_RETURN',[{productId:l.productId,sourceLineId:l.id,quantity:'2'}],{sourceId:s.id}),b=await adjustment('CUSTOMER_RETURN',[{productId:l.productId,sourceLineId:l.id,quantity:'2'}],{sourceId:s.id});const rows=await Promise.all([approve(a),approve(b)]);expect(rows.map(r=>r.status).sort()).toEqual([200,409]);
 const c=await adjustment('CUSTOMER_RETURN',[{productId:l.productId,sourceLineId:l.id,quantity:'1'}],{sourceId:s.id});expect((await approve(c)).status).toBe(200);const totals=await db.adjustment.aggregate({where:{sourceId:s.id,status:'COMPLETED'},_sum:{total:true}});expect(totals._sum.total!.toFixed(2)).toBe('1.00');
});
it('counts record discrepancies and require an unchanged stock snapshot',async()=>{
 const p=await funded('10'),a=await adjustment('COUNT',[{productId:p,quantity:'7'}]);expect(a.lines[0].delta).toBe('-3');expect(await stock(source,p)).toBe('10.0000');expect((await approve(a)).status).toBe(200);expect(await stock(source,p)).toBe('7.0000');
 const stale=await adjustment('COUNT',[{productId:p,quantity:'6'}]),damage=await adjustment('DAMAGE',[{productId:p,quantity:'1'}]);expect((await approve(damage)).status).toBe(200);expect((await approve(stale)).body.error.code).toBe('COUNT_STALE');
 const zero=await adjustment('COUNT',[{productId:p,quantity:'0'}]);expect((await approve(zero)).status).toBe(200);expect(await stock(source,p)).toBe('0.0000');
});
it('values posted count gains and losses at saved cost and excludes drafts',async()=>{
 const day=new Date().toISOString().slice(0,10),path=`/reports?from=${day}&to=${day}&view=summary`;
 const before=(await get(path)).body;
 const p=await funded('10'),loss=await adjustment('COUNT',[{productId:p,quantity:'8'}]);
 expect((await get(path)).body.countAdjustmentValue).toBe(before.countAdjustmentValue);
 expect((await approve(loss)).status).toBe(200);
 const afterLoss=(await get(path)).body;
 // At 9.8765 per unit, stock falls from 98.77 to 79.01. Rounding
 // 2 × 9.8765 in isolation used to leave a phantom cent.
 const change=await db.journalLine.findFirstOrThrow({where:{businessId:business,purpose:'inventory',entry:{sourceId:loss.id}}});
 expect(change.amount.toFixed(4)).toBe('-19.7600');
 expect(Number(afterLoss.countAdjustmentValue)-Number(before.countAdjustmentValue)).toBeCloseTo(-19.76,4);
 expect(Number(afterLoss.estimatedProfit)-Number(before.estimatedProfit)).toBeCloseTo(-19.76,4);
 const gain=await adjustment('COUNT',[{productId:p,quantity:'9'}]);
 expect((await approve(gain)).status).toBe(200);
 await db.product.update({where:{id:p},data:{purchasePrice:'999'}});
 const afterGain=(await get(path)).body;
 expect(Number(afterGain.countAdjustmentValue)-Number(afterLoss.countAdjustmentValue)).toBeCloseTo(9.88,4);
 expect(Number(afterGain.estimatedProfit)-Number(afterLoss.estimatedProfit)).toBeCloseTo(9.88,4);
});
it('damage respects reservations and approval rollback preserves all lines',async()=>{
 const a=await funded('10'),b=await funded('1'),d=await adjustment('DAMAGE',[{productId:a,quantity:'2'},{productId:b,quantity:'2'}]);expect((await approve(d)).body.error.code).toBe('INSUFFICIENT_STOCK');expect(await stock(source,a)).toBe('10.0000');expect(await db.stockMovement.count({where:{sourceId:d.id}})).toBe(0);
 await db.stockBalance.updateMany({where:{productId:a},data:{reserved:'10'}});const r=await adjustment('DAMAGE',[{productId:a,quantity:'1'}]);expect((await approve(r)).body.error.code).toBe('INSUFFICIENT_STOCK');
});
it('supplier returns reduce stock, create credits, and support partial payments and refunds',async()=>{
 const r=await receipt(),l=r.lines[0];expect((await pay('SUPPLIER_PAYMENT','60',{sourceId:r.id})).status).toBe(201);
 expect((await pay('SUPPLIER_PAYMENT','41',{sourceId:r.id})).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
 const ret=await adjustment('SUPPLIER_RETURN',[{productId:l.productId,sourceLineId:l.id,quantity:'5'}],{sourceId:r.id});expect((await approve(ret)).status).toBe(200);expect(await stock(source,l.productId)).toBe('105.0000');
 let balance=await get(`/balances/${r.id}?kind=SUPPLIER`);expect(balance.body).toMatchObject({gross:'100.0000',credit:'50.0000',paid:'60.0000',refundDue:'10.0000',outstanding:'0.0000'});
 expect((await pay('SUPPLIER_REFUND','11',{sourceId:r.id})).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');expect((await pay('SUPPLIER_REFUND','10',{sourceId:r.id})).status).toBe(201);balance=await get(`/balances/${r.id}?kind=SUPPLIER`);expect(balance.body.refundDue).toBe('0.0000');
});
it('customer refunds are capped and payment recording never changes stock',async()=>{
 const dueBefore=await chartAmount('refundDue');
 const s=await sold(),l=s.lines[0],r=await adjustment('CUSTOMER_RETURN',[{productId:l.productId,sourceLineId:l.id,quantity:'1'}],{sourceId:s.id});await approve(r);const before=await stock(source,l.productId),input={clientKey:randomUUID(),kind:'CUSTOMER_REFUND',locationId:source,sourceId:r.id,amount:'7',method:'CARD',reference:'Refund terminal',reason:'Customer refund paid',confirm:true};
 const result=await Promise.all([write('/payments',input),write('/payments',input)]);expect(result.map(r=>r.status)).toEqual([201,201]);expect(result[0]!.body.id).toBe(result[1]!.body.id);
 expect(await chartAmount('refundDue')).toBeCloseTo(dueBefore+5);
 expect((await pay('CUSTOMER_REFUND','6',{sourceId:r.id})).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');expect((await pay('CUSTOMER_REFUND','5',{sourceId:r.id})).status).toBe(201);expect(await stock(source,l.productId)).toBe(before);
});
it('returns selected invoice items first and credits only the outstanding quantities on a full return',async()=>{
 const a=await funded('10'),b=await funded('10');
 const draft=await api('/sales',{clientKey:randomUUID(),locationId:source,lines:[{productId:a,quantity:'3',unitPriceOverride:'10'},{productId:b,quantity:'2'}]});
 expect(draft.status,draft.text).toBe(201);
 const paid=await api(`/sales/${draft.body.id}/checkout`,{clientKey:randomUUID(),revision:0,expectedTotal:'54',payment:{method:'CARD',received:'54',reference:'Terminal'},confirm:true});
 expect(paid.status,paid.text).toBe(200);
 const first=paid.body.lines.find((line:{productId:string})=>line.productId===a);
 const partial=await adjustment('CUSTOMER_RETURN',[{productId:a,sourceLineId:first.id,quantity:'1'}],{sourceId:paid.body.id});
 expect((await approve(partial)).body.total).toBe('10');
 const url=`/adjustments/source/${paid.body.id}?kind=CUSTOMER_RETURN`;
 const remaining=(await get(url)).body.lines;
 expect(remaining.map((line:{remaining:string})=>line.remaining)).toEqual(['2.0000','2.0000']);
 const full=await adjustment('CUSTOMER_RETURN',remaining.map((line:{productId:string;id:string;remaining:string})=>({productId:line.productId,sourceLineId:line.id,quantity:line.remaining})),{sourceId:paid.body.id,reason:'Invoice cancellation'});
 expect((await approve(full)).body.total).toBe('44');
 expect((await approve(full)).body.total).toBe('44');
 expect((await get(url)).body.lines.map((line:{remaining:string})=>line.remaining)).toEqual(['0.0000','0.0000']);
 expect(await stock(source,a)).toBe('10.0000');expect(await stock(source,b)).toBe('10.0000');
});
it('expense and cash movements are immutable, require precise amounts and accept optional references',async()=>{
 expect((await pay('EXPENSE','1.001')).body.error.code).toBe('MONEY_PRECISION');expect((await pay('EXPENSE','2',{reference:''})).status).toBe(201);
 const r=await pay('EXPENSE','3');expect(r.status).toBe(201);
 const expenses=await get('/payments?kind=EXPENSE');expect(expenses.status).toBe(200);expect(expenses.body.items.length).toBeGreaterThan(0);expect(expenses.body.items.every((row:{kind:string})=>row.kind==='EXPENSE')).toBe(true);expect((await get('/payments?kind=INVALID')).status).toBe(422);
await expect(db.moneyEntry.update({where:{id:r.body.id},data:{amount:'1'}})).rejects.toThrow();
});
it('cash closing reconciles opening/in/out, explains variances and blocks later cash only',async()=>{
 const {businessDay}=await import('../src/finance/cash.js'),b=await db.business.findUniqueOrThrow({where:{id:business}}),day=businessDay(new Date(),b.timezone);
 expect((await pay('CASH_IN','50',{method:'CASH'})).status).toBe(201);expect((await pay('EXPENSE','5',{method:'CASH'})).status).toBe(201);
 const c=await get(`/cash?locationId=${source}&day=${day}`);expect(c.body).toMatchObject({inflow:'50.0000',outflow:'5.0000'});
 const input={locationId:source,day,opening:'10',counted:'54',expected:'55',reason:'One unit cash difference',confirm:true};expect((await write('/cash',{...input,expected:'54'})).body.error.code).toBe('CASH_TOTAL_CHANGED');expect((await write('/cash',{...input,reason:''})).body.error.code).toBe('VARIANCE_REASON_REQUIRED');
 const done=await write('/cash',input);expect(done.status,done.text).toBe(200);expect(done.body.variance).toBe('-1');expect((await write('/cash',input)).body.id).toBe(done.body.id);expect((await pay('EXPENSE','1',{method:'CASH'})).body.error.code).toBe('CASH_DAY_CLOSED');expect((await pay('EXPENSE','1')).status).toBe(201);
 const p=await funded(),s=await api('/sales',{clientKey:randomUUID(),locationId:source,lines:[{productId:p,quantity:'1'}]});const attempted=await api(`/sales/${s.body.id}/checkout`,{clientKey:randomUUID(),revision:0,expectedTotal:s.body.total,payment:{method:'CASH',received:s.body.total},confirm:true});expect(attempted.body.error.code).toBe('CASH_DAY_CLOSED');
});
it('reports reconcile posted rows, hide costs, scope locations and neutralize CSV formulas',async()=>{
 const day=new Date().toISOString().slice(0,10),q=`from=${day}&to=${day}`;const r=await get(`/reports?${q}&view=summary`);expect(r.status,r.text).toBe(200);
 const sum=await db.sale.aggregate({where:{businessId:business,status:'COMPLETED'},_sum:{total:true}});expect(r.body.sales).toBe(sum._sum.total!.toFixed(4));
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:cashier.user.id}}});await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'reports.view':true}}});
 const safe=await get(`/reports?${q}`,cashier);expect(safe.body.estimatedProfit).toBeUndefined();expect((await get(`/reports?${q}&view=purchases`,cashier)).status).toBe(403);expect((await get(`/reports?${q}&locationId=${destination}`,cashier)).status).toBe(404);
 await db.product.update({where:{id:product},data:{name:'=HYPERLINK("evil")'}});const exported=await get(`/reports?${q}&view=stock&export=true`);expect(exported.status).toBe(200);expect(exported.body.csv).toContain("'=HYPERLINK");
});
it('opening-stock preview is non-mutating, owner-only, repeat-safe and reconciles the ledger',async()=>{
 const p=await db.product.create({data:{businessId:business,sku:`OPEN-${randomUUID().slice(0,8).toUpperCase()}`,name:'Migrated stock',unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}}),input={clientKey:randomUUID(),locationId:destination,reason:'Approved opening allocation',rows:[{sku:p.sku,quantity:'20'}]};
 const preview=await write('/migration/preview',input);expect(preview.status,preview.text).toBe(201);expect(await stock(destination,p.id)).toBe('0.0000');
 expect((await write('/migration/preview',input,cashier)).status).toBe(403);const first=await write(`/migration/${preview.body.id}/confirm`,{confirm:true});expect(first.status,first.text).toBe(200);const again=await write(`/migration/${preview.body.id}/confirm`,{confirm:true});expect(again.status,again.text).toBe(200);expect(again.body.id).toBe(first.body.id);expect(await stock(destination,p.id)).toBe('20.0000');
 expect((await write('/migration/preview',{...input,clientKey:randomUUID()})).body.error.code).toBe('OPENING_STOCK_EXISTS');expect((await get('/migration')).body.stockLedgerMismatches).toBe(0);
});
it('expired migration previews and changed count snapshots cannot overwrite stock',async()=>{
 const p=await db.product.create({data:{businessId:business,sku:`EXP-${randomUUID().slice(0,8).toUpperCase()}`,name:'Expired migration',unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}}),r=await write('/migration/preview',{clientKey:randomUUID(),locationId:destination,reason:'Opening balance check',rows:[{sku:p.sku,quantity:'3'}]});await db.migrationPreview.update({where:{id:r.body.id},data:{expiresAt:new Date(0)}});expect((await write(`/migration/${r.body.id}/confirm`,{confirm:true})).body.error.code).toBe('MIGRATION_EXPIRED');expect(await stock(destination,p.id)).toBe('0.0000');
});
it('completed adjustment documents and lines cannot be rewritten',async()=>{
 const p=await funded(),d=await adjustment('DAMAGE',[{productId:p,quantity:'1'}]);await approve(d);await expect(db.adjustment.update({where:{id:d.id},data:{reason:'Changed history'}})).rejects.toThrow();await expect(db.adjustmentLine.update({where:{id:d.lines[0].id},data:{quantity:'2'}})).rejects.toThrow();
});
it('runs the agreed warehouse/shop pilot: receive 100, transfer 30, sell 5, return 2, damage 1, count 24; reconcile every step',async()=>{
 const warehouse=await db.location.create({data:{businessId:business,code:'PILOT-WH',name:'Pilot warehouse',kind:'WAREHOUSE'}}),p=await db.product.create({data:{businessId:business,sku:'PILOT-BOTTLE',name:'Pilot bottle',unit:'PIECE',purchasePrice:'10',sellingPrice:'12'}}),supplier=await db.supplier.create({data:{businessId:business,code:'PILOT-SUP',name:'Pilot supplier'}});
 async function checkpoint(warehouseQty:string,shopQty:string){
  for(const [locationId,expected] of [[warehouse.id,warehouseQty],[destination,shopQty]]){
   expect(await stock(locationId!,p.id)).toBe(expected);
   const sum=await db.stockMovement.aggregate({where:{businessId:business,locationId,productId:p.id},_sum:{quantity:true}});
   expect(sum._sum.quantity?.toFixed(4)??'0.0000').toBe(expected);
  }
 }
 await checkpoint('0.0000','0.0000');
 const r=await api('/operations/purchases',{clientKey:randomUUID(),kind:'RECEIPT',locationId:warehouse.id,supplierId:supplier.id,documentDate:'2026-11-11',lines:[{productId:p.id,quantity:'100'}]});expect(r.status,r.text).toBe(201);await api(`/operations/purchases/${r.body.id}/status`,{revision:0,action:'submit',confirm:true});expect((await api(`/operations/purchases/${r.body.id}/status`,{revision:1,action:'confirm',confirm:true})).status).toBe(200);
 await checkpoint('100.0000','0.0000');
 const tr=await api('/transfers',{clientKey:randomUUID(),sourceId:warehouse.id,destinationId:destination,lines:[{productId:p.id,quantity:'30'}]});expect(tr.status).toBe(201);const dispatched=await api(`/transfers/${tr.body.id}/status`,{revision:0,action:'dispatch',confirm:true});expect(dispatched.status).toBe(200);await checkpoint('70.0000','0.0000');expect((await api(`/transfers/${tr.body.id}/events`,{clientKey:randomUUID(),revision:1,kind:'RECEIVE',confirm:true,lines:[{lineId:tr.body.lines[0].id,quantity:'30'}]})).status).toBe(200);
 await checkpoint('70.0000','30.0000');
 const sale=await api('/sales',{clientKey:randomUUID(),locationId:destination,lines:[{productId:p.id,quantity:'5'}]});const paid=await api(`/sales/${sale.body.id}/checkout`,{clientKey:randomUUID(),revision:0,expectedTotal:sale.body.total,payment:{method:'CARD',received:sale.body.total,reference:'Pilot terminal'},confirm:true});expect(paid.status).toBe(200);
 await checkpoint('70.0000','25.0000');
 const returned=await adjustment('CUSTOMER_RETURN',[{productId:p.id,sourceLineId:paid.body.lines[0].id,quantity:'2'}],{locationId:destination,sourceId:sale.body.id});expect((await approve(returned)).status).toBe(200);expect(await stock(warehouse.id,p.id)).toBe('70.0000');expect(await stock(destination,p.id)).toBe('27.0000');expect((await db.stockTransfer.findUniqueOrThrow({where:{id:tr.body.id}})).status).toBe('COMPLETED');expect((await get('/migration')).body.stockLedgerMismatches).toBe(0);
 await checkpoint('70.0000','27.0000');
 const damage=await adjustment('DAMAGE',[{productId:p.id,quantity:'1'}],{locationId:destination});expect((await approve(damage)).status).toBe(200);await checkpoint('70.0000','26.0000');
 const count=await adjustment('COUNT',[{productId:p.id,quantity:'24'}],{locationId:destination});expect((await approve(count)).status).toBe(200);await checkpoint('70.0000','24.0000');
 const history=await movements(p.id);
 expect(history.body).toMatchObject({total:7,onHand:'94.0000',purchases:[{quantity:'100.0000'}],sales:[{quantity:'5.0000'}]});
 expect(history.body.items.map((row:{type:string})=>row.type)).toEqual([
  'PURCHASE','TRANSFER_OUT','TRANSFER_IN','SALE','SALE_RETURN','DAMAGE','ADJUSTMENT_OUT']);
 expect(history.body.items[2]).toMatchObject({location:'Branch shop',otherLocation:'Pilot warehouse',balance:'30.0000',running_balance:'100.0000'});
 expect(history.body).toMatchObject({opening_balance:'0.0000',total_in:'132.0000',total_out:'38.0000',closing_balance:'94.0000',
  reconciliation:{matches:true,difference:'0.0000',mismatches:[]}});
 const reviewer=await actor('OWNER');
 for(const [locationId,expected] of [[warehouse.id,'70.0000'],[destination,'24.0000']]){
  const ledger=await movements(p.id,'?locationId='+locationId,reviewer);
  expect(ledger.body).toMatchObject({closing_balance:expected,onHand:expected,reconciliation:{matches:true}});
  expect(ledger.body.items.at(-1).running_balance).toBe(expected);
 }
});
it('cash closing races safely against a cash expense',async()=>{
 const {businessDay}=await import('../src/finance/cash.js'),b=await db.business.findUniqueOrThrow({where:{id:business}}),day=businessDay(new Date(),b.timezone);
 const rows=await Promise.all([write('/cash',{locationId:destination,day,opening:'0',counted:'0',expected:'0',reason:'Pilot closing check',confirm:true}),pay('EXPENSE','1',{locationId:destination,method:'CASH'})]);expect([[200,409],[409,201]]).toContainEqual(rows.map(r=>r.status));
});
it('refund limits withstand two different concurrent payment requests',async()=>{
 const s=await sold(),l=s.lines[0],r=await adjustment('CUSTOMER_RETURN',[{productId:l.productId,sourceLineId:l.id,quantity:'1'}],{sourceId:s.id});await approve(r);const rows=await Promise.all([pay('CUSTOMER_REFUND','7',{sourceId:r.id}),pay('CUSTOMER_REFUND','7',{sourceId:r.id})]);expect(rows.map(r=>r.status).sort()).toEqual([201,409]);
});
it('analyzes legacy exports without importing accounts or silently allocating stock',async()=>{
 const {analyzeLegacy}=await import('../src/migration/legacy.js');const raw=JSON.stringify({meta:{app:'ProfitLens',format_version:1,business_id:'legacy'},data:{business:{base_currency:'USD'},products:[{business_id:'legacy',product_id:'p1',sku:'MILK-001',name:'Milk',stock_qty:100,product_cost:2,selling_price:3}],users:[{business_id:'legacy',password_hash:'DO_NOT_COPY'}]}});const r=analyzeLegacy(raw);expect(r.readyToPost).toBe(false);expect(r.products[0]).toMatchObject({legacyStock:'100',allocations:[],baseUnit:null});expect(JSON.stringify(r)).not.toContain('DO_NOT_COPY');expect(r.sourceSha256).toHaveLength(64);expect(()=>analyzeLegacy(raw.replace('"business_id":"legacy","product_id"','"business_id":"foreign","product_id"'))).toThrow();
});
it('refuses count snapshots that changed before draft save and source IDs on non-returns',async()=>{
 const p=await funded('5'),snapshot=(await get(`/snapshot?locationId=${source}&productId=${p}`)).body,d=await adjustment('DAMAGE',[{productId:p,quantity:'1'}]);await approve(d);
 expect((await write('/adjustments',{clientKey:randomUUID(),kind:'COUNT',locationId:source,reason:'Stale count preparation',lines:[{productId:p,quantity:'5',...snapshot}]})).body.error.code).toBe('COUNT_STALE');
 expect((await write('/adjustments',{clientKey:randomUUID(),kind:'DAMAGE',locationId:source,reason:'Invalid linked adjustment',lines:[{productId:p,quantity:'1',sourceLineId:randomUUID()}]})).status).toBe(422);
});
it('rolls back financial records if the final audit insert fails',async()=>{
 const suffix=randomUUID().replaceAll('-',''),fn=`reject_payment_${suffix}`,before=await db.moneyEntry.count({where:{businessId:business}});
 try{await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='payment.recorded' AND NEW.business_id='${business}'::uuid THEN RAISE EXCEPTION 'test final audit failure'; END IF; RETURN NEW; END $$`);await db.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON auth_audit FOR EACH ROW EXECUTE FUNCTION ${fn}()`);expect((await pay('EXPENSE','7')).status).toBe(500);expect(await db.moneyEntry.count({where:{businessId:business}})).toBe(before);}finally{await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON auth_audit`);await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);}
});
it('keeps cash-day boundaries correct for local time and daylight-saving dates',async()=>{
 const {businessDay}=await import('../src/finance/cash.js');expect(businessDay(new Date('2026-11-01T03:30:00Z'),'America/New_York')).toBe('2026-10-31');expect(businessDay(new Date('2026-11-01T06:30:00Z'),'America/New_York')).toBe('2026-11-01');expect(businessDay(new Date('2026-11-11T22:30:00Z'),'Asia/Dubai')).toBe('2026-11-12');
 const b=await db.business.findUniqueOrThrow({where:{id:business}});const r=await request(app).patch(`/api/businesses/${business}`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:b.revision,timezone:b.timezone==='UTC'?'Asia/Dubai':'UTC'});expect(r.body.error.code).toBe('TIMEZONE_LOCKED');
});
it('detects count staleness even when movements net to zero within one transaction',async()=>{
 const p=await funded('10'),d=await adjustment('COUNT',[{productId:p,quantity:'9'}]);await auth.transaction(async tx=>{for(const delta of ['1','-1'])await postStock(tx,{businessId:business,locationId:source,productId:p,delta,type:'TEST_CHANGE',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'same-time count test',actorId:owner.user.id,notes:''});});expect(await stock(source,p)).toBe('10.0000');expect((await approve(d)).body.error.code).toBe('COUNT_STALE');
});
it('requires renewed review if an intervening return changes one-cent rounding',async()=>{
 const s=await sold('3','0.3333'),l=s.lines[0],line=[{productId:l.productId,sourceLineId:l.id,quantity:'1'}],a=await adjustment('CUSTOMER_RETURN',line,{sourceId:s.id}),b=await adjustment('CUSTOMER_RETURN',line,{sourceId:s.id});expect((await approve(a)).status).toBe(200);expect((await approve(b)).body.error.code).toBe('RETURN_VALUE_CHANGED');expect((await db.adjustment.findUniqueOrThrow({where:{id:b.id}})).status).toBe('DRAFT');
});
it('supplier return history and refund reports retain scoped financial totals',async()=>{
 const r=await db.purchaseDocument.findFirstOrThrow({where:{businessId:business,kind:'RECEIPT',supplierName:'Test supplier'}}),history=await get(`/adjustments?kind=SUPPLIER_RETURN&supplierId=${r.supplierId}`);expect(history.status).toBe(200);expect(history.body.items.every((x:any)=>x.sourceId===r.id)).toBe(true);
 const day=new Date().toISOString().slice(0,10),report=await get(`/reports?from=${day}&to=${day}&view=refunds`);expect(report.status,report.text).toBe(200);expect(report.body.items.length).toBeGreaterThan(0);expect(report.body.items.every((r:any)=>Number(r.outstanding)>=0)).toBe(true);
});
it('shows product sale frequency, scoped available stock, low stock and filtered exports',async()=>{
 const sale=await sold('3'),productId=sale.lines[0].productId;
 await db.product.update({where:{id:productId},data:{minimumStock:'98',name:'Insight test product'}});
 const insights=(query:string,who=owner,bid=business)=>request(app).get(`/api/businesses/${bid}/products/insights?${query}`).set('Cookie',cookie(who));
 const result=await insights('search=Insight%20test%20product');expect(result.status,result.text).toBe(200);const row=result.body.items.find((p:{id:string})=>p.id===productId);expect(row.saleCount).toBe(1);expect(row.unitsSold).toBe('3.0000');expect(row.available).toBe('97.0000');expect(row.onHand).toBe('97.0000');expect(row.lowStock).toBe(true);
 const top=await insights('filter=top&search=Insight%20test%20product');expect(top.body.items[0].id).toBe(productId);
 const low=await insights('filter=low&search=Insight%20test%20product');expect(low.body.total).toBe(1);
 const csv=await insights('export=true&search=Insight%20test%20product');expect(csv.body.csv).toContain('Insight test product');expect(csv.body.csv.split('\r\n')[0]).toContain('"Completed invoices"');
 expect((await insights('',foreign)).status).toBe(403);expect((await insights('',admin)).status).toBe(403);
 const restricted=await insights('search=Insight%20test%20product',unassigned);expect(restricted.status).toBe(200);expect(restricted.body.items[0].saleCount??0).toBe(0);expect(restricted.body.items[0].available??'0.0000').toBe('0.0000');
});
it('authenticates a report once per request and rejects a revoked session on the next request',async()=>{
 const viewer=await actor('OWNER');
 const authenticate=vi.spyOn(auth,'authenticate');
 try {
  const path=`/api/businesses/${business}/products/insights`;
  const read=()=>request(app).get(path).set('Cookie',cookie(viewer));
  expect((await read()).status).toBe(200);
  expect(authenticate).toHaveBeenCalledTimes(1);
  await db.authSession.delete({where:{id:viewer.session.id}});
  expect((await read()).status).toBe(401);
  expect(authenticate).toHaveBeenCalledTimes(2);
 }finally{authenticate.mockRestore();}
});
it('shares the heavy report budget across API instances and keeps other users isolated',async()=>{
 const limited=await actor('OWNER');
 for(let i=0;i<30;i++)await auth.limit('heavy-api-user',limited.user.id,30,60);
 const second=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
 const path=`/api/businesses/${business}/products/insights`;
 const blocked=await request(second).get(path).set('Cookie',cookie(limited));
 expect(blocked.status).toBe(429);expect(blocked.headers['retry-after']).toBe('60');
 const fresh=await actor('OWNER');expect((await request(second).get(path).set('Cookie',cookie(fresh))).status).toBe(200);
 expect((await request(second).get(path)).status).toBe(401);
});
it('paginates a large catalogue before loading stock and sales statistics',async()=>{
 const prefix=`PERF-${randomUUID().slice(0,8).toUpperCase()}`;
 await db.product.createMany({data:Array.from({length:2000},(_,i)=>({businessId:business,sku:`${prefix}-${i}`,name:`${prefix}-${String(i).padStart(4,'0')}`,unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}))});
 const times:number[]=[];
 for(const page of [1,2,40,80,81]){
  const start=performance.now();const res=await request(app).get(`/api/businesses/${business}/products/insights?search=${prefix}&page=${page}`).set('Cookie',cookie(owner));times.push(performance.now()-start);
  expect(res.status,res.text).toBe(200);expect(res.body.total).toBe(2000);expect(res.body.items).toHaveLength(page===81?0:25);
  if(page<=80)expect(res.body.items[0].name).toBe(`${prefix}-${String((page-1)*25).padStart(4,'0')}`);
 }
 console.log('Catalogue benchmark (2,000 products, local API, five sequential pages), ms:',times.map(t=>Math.round(t)));
});
it('returns separate report pages with a full matching count and full export',async()=>{
 const prefix=`PAGING-${randomUUID().slice(0,8).toUpperCase()}`;
 await db.product.createMany({data:Array.from({length:60},(_,i)=>({businessId:business,sku:`${prefix}-${i}`,name:`${prefix}-${i}`,unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}))});
 const products=await db.product.findMany({where:{businessId:business,sku:{startsWith:prefix}}});
 await db.stockBalance.createMany({data:products.map(p=>({businessId:business,locationId:source,productId:p.id,onHand:'1',reserved:'0'}))});
 const day=new Date().toISOString().slice(0,10),query=`/reports?view=stock&from=${day}&to=${day}`;
 const first=await get(`${query}&page=1`),second=await get(`${query}&page=2`);
 expect(first.status).toBe(200);expect(second.status).toBe(200);expect(first.body.items).toHaveLength(25);expect(second.body.items).toHaveLength(25);expect(first.body.total).toBeGreaterThanOrEqual(60);expect(second.body.total).toBe(first.body.total);
 const keys=new Set(first.body.items.map((r:any)=>`${r.location}:${r.sku}`));expect(second.body.items.some((r:any)=>keys.has(`${r.location}:${r.sku}`))).toBe(false);
 const exported=await get(`${query}&export=true`);expect(exported.status).toBe(200);expect(exported.body.total).toBe(first.body.total);
});

async function treasuryLocation(){return (await db.location.create({data:{businessId:business,code:`CASH-${randomUUID().slice(0,8).toUpperCase()}`,name:'Isolated mock cash drawer',kind:'SHOP'}})).id;}
async function treasuryDay(){const {businessDay}=await import('../src/finance/cash.js');return businessDay(new Date(),(await db.business.findUniqueOrThrow({where:{id:business}})).timezone);}
it('treasury: rejects malformed payments without recording money or audit events',async()=>{
 const locationId=await treasuryLocation(),before=await db.moneyEntry.count({where:{businessId:business}}),audit=await db.authAudit.count({where:{businessId:business,action:'payment.recorded'}});
 const invalid=[{amount:'0'},{amount:'-1'},{amount:'NaN'},{amount:'1e3'},{amount:'1.001'},{amount:1},{method:'CHEQUE'},{reason:'x'},{confirm:false},{reference:'x'.repeat(151)},{kind:'CASH_IN',method:'CARD'},{kind:'CASH_OUT',method:'TRANSFER'},{kind:'CUSTOMER_REFUND'},{sourceId:randomUUID()}];
 for(const extra of invalid){const r=await pay('EXPENSE','1',{locationId,...extra});expect(r.status,JSON.stringify(extra)+r.text).toBe(422);}
 expect(await db.moneyEntry.count({where:{businessId:business}})).toBe(before);expect(await db.authAudit.count({where:{businessId:business,action:'payment.recorded'}})).toBe(audit);
});
it('treasury: repeated cash submission records one entry and changed retries conflict',async()=>{
 const locationId=await treasuryLocation(),clientKey=randomUUID();const rows=await Promise.all(Array.from({length:5},()=>pay('CASH_IN','10.25',{locationId,clientKey,method:'CASH'})));
 expect(rows.map(r=>r.status)).toEqual([201,201,201,201,201]);expect(new Set(rows.map(r=>r.body.id)).size).toBe(1);
 expect((await pay('CASH_IN','10.26',{locationId,clientKey,method:'CASH'})).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
 expect(await db.moneyEntry.count({where:{businessId:business,locationId}})).toBe(1);expect(await db.authAudit.count({where:{targetId:rows[0]!.body.id,action:'payment.recorded'}})).toBe(1);
});
it('treasury: exact cents reconcile cash only and isolate another drawer',async()=>{
 const locationId=await treasuryLocation(),day=await treasuryDay();
 for(const [kind,amount,method] of [['CASH_IN','0.10','CASH'],['CASH_IN','0.20','CASH'],['CASH_OUT','0.05','CASH'],['EXPENSE','0.02','CASH'],['EXPENSE','90','CARD'],['EXPENSE','80','TRANSFER']])expect((await pay(kind!,amount!,{locationId,method,reference:''})).status).toBe(201);
 expect((await get(`/cash?locationId=${locationId}&day=${day}`)).body).toMatchObject({inflow:'0.3000',outflow:'0.0700'});
 const otherDrawer=await treasuryLocation();expect((await get(`/cash?locationId=${otherDrawer}&day=${day}`)).body).toMatchObject({inflow:'0.0000',outflow:'0.0000'});
 const closed=await write('/cash',{locationId,day,opening:'10',counted:'10.23',expected:'10.23',confirm:true});expect(closed.status,closed.text).toBe(200);expect(closed.body.variance).toBe('0');
});
it('treasury: preserves a one-cent difference on large daily flows through closing, history and export',async()=>{
 const locationId=await treasuryLocation(),day=await treasuryDay(),cash={locationId,method:'CASH'};
 expect((await pay('CASH_IN','100000000000000',cash)).status).toBe(422);
 for(const amount of ['50000000000000','50000000000000.01']){
  expect((await pay('CASH_IN',amount,cash)).status).toBe(201);
  expect((await pay('CASH_OUT','50000000000000',cash)).status).toBe(201);
 }
 const drawer=await get(`/cash?locationId=${locationId}&day=${day}`);
 expect(drawer.body).toMatchObject({inflow:'100000000000000.0100',outflow:'100000000000000.0000'});
 const close=await write('/cash',{locationId,day,opening:'0',counted:'0.01',expected:'0.01',confirm:true});
 expect(close.status,close.text).toBe(200);
 const history=await get('/cash/history?locationId='+locationId);
 expect(history.body.items).toMatchObject([{id:close.body.id,inflow:'100000000000000.01',outflow:'100000000000000',expected:'0.01',variance:'0'}]);
 const report=await get(`/reports?view=cash&locationId=${locationId}&from=${day}&to=${day}&export=true&format=rows`,await actor('OWNER'));
 expect(report.body.items).toMatchObject([{inflow:'100000000000000.01',outflow:'100000000000000.00',expected:'0.01',variance:'0.00'}]);
});
it('treasury: cash sales contribute sale value after giving change, not cash tendered',async()=>{
 const locationId=await treasuryLocation(),p=await funded();await auth.transaction(tx=>postStock(tx,{businessId:business,locationId,productId:p,delta:'5',type:'TEST_OPENING',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'Mock treasury stock',actorId:owner.user.id,notes:''}));
 const sale=await api('/sales',{clientKey:randomUUID(),locationId,lines:[{productId:p,quantity:'2'}]});expect(sale.status).toBe(201);
 const paid=await api(`/sales/${sale.body.id}/checkout`,{clientKey:randomUUID(),revision:0,expectedTotal:'24.00',payment:{method:'CASH',received:'50'},confirm:true});expect(paid.status,paid.text).toBe(200);
 expect((await db.salePayment.findUniqueOrThrow({where:{businessId_saleId:{businessId:business,saleId:sale.body.id}}})).change.toFixed(2)).toBe('26.00');
 expect((await get(`/cash?locationId=${locationId}&day=${await treasuryDay()}`)).body).toMatchObject({inflow:'24.0000',outflow:'0.0000'});
 const line=paid.body.lines[0],returned=await adjustment('CUSTOMER_RETURN',[{productId:p,sourceLineId:line.id,quantity:'1'}],{locationId,sourceId:sale.body.id});
 const approvals=await Promise.all([approve(returned),approve(returned)]);
 expect(approvals.map(r=>r.status)).toEqual([200,200]);
 const entries=await db.moneyEntry.findMany({where:{businessId:business,locationId,sourceId:returned.id}});
 expect(entries).toHaveLength(1);
 expect(entries[0]).toMatchObject({kind:'CUSTOMER_REFUND',method:'CASH',createdAt:new Date(approvals[0]!.body.completedAt)});
 expect((await get('/balances/'+returned.id+'?kind=CUSTOMER')).body.outstanding).toBe('0.0000');
 expect((await pay('CUSTOMER_REFUND','12',{locationId,sourceId:returned.id,method:'CASH'})).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
 expect((await get(`/cash?locationId=${locationId}&day=${await treasuryDay()}`)).body).toMatchObject({inflow:'24.0000',outflow:'12.0000'});
 const another=await adjustment('CUSTOMER_RETURN',[{productId:p,sourceLineId:line.id,quantity:'1'}],{locationId,sourceId:sale.body.id});
 const day=await treasuryDay();
 expect((await write('/cash',{locationId,day,opening:'0',counted:'12',expected:'12',confirm:true})).status).toBe(200);
 const stockBefore=await stock(locationId,p);
 expect((await approve(another)).body.error.code).toBe('CASH_DAY_CLOSED');
 expect((await get('/adjustments/'+another.id)).body.status).toBe('DRAFT');
 expect(await db.moneyEntry.count({where:{businessId:business,sourceId:another.id}})).toBe(0);
 expect(await stock(locationId,p)).toBe(stockBefore);

});
it('fully returning a 20,000 cash sale brings the open drawer back to zero',async()=>{
 const locationId=await treasuryLocation(),day=await treasuryDay(),p=await funded();
 await auth.transaction(tx=>postStock(tx,{businessId:business,locationId,productId:p,delta:'2',type:'TEST_OPENING',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'Cash return stock',actorId:owner.user.id,notes:''}));
 await db.product.update({where:{id:p},data:{sellingPrice:'10000'}});
 const draft=await api('/sales',{clientKey:randomUUID(),locationId,lines:[{productId:p,quantity:'2'}]});
 const paid=await api('/sales/'+draft.body.id+'/checkout',{clientKey:randomUUID(),revision:0,expectedTotal:'20000',payment:{method:'CASH',received:'20000'},confirm:true});
 expect(paid.status,paid.text).toBe(200);
 const lines=[{productId:p,sourceLineId:paid.body.lines[0].id,quantity:'1'}],sourceDoc={locationId,sourceId:paid.body.id};
 const first=await adjustment('CUSTOMER_RETURN',lines,sourceDoc);
 const second=await adjustment('CUSTOMER_RETURN',lines,sourceDoc);
 expect((await approve(first)).status).toBe(200);
 expect((await approve(second)).status).toBe(200);
 const cash=await get('/cash?locationId='+locationId+'&day='+day);
 expect(cash.body).toMatchObject({inflow:'20000.0000',outflow:'20000.0000',breakdown:{sales:'20000.0000',refunds:'20000.0000'}});
 expect((await write('/cash',{locationId,day,opening:'0',counted:'0',expected:'0',confirm:true})).body.variance).toBe('0');
});
it('treasury: closing rejects stale totals and future dates; concurrent closing is repeat-safe',async()=>{
 const locationId=await treasuryLocation(),day=await treasuryDay(),input={locationId,day,opening:'20',counted:'20',expected:'20',confirm:true};
 expect((await write('/cash',{...input,day:'2099-01-01'})).body.error.code).toBe('FUTURE_DAY');
 expect((await pay('CASH_IN','5',{locationId,method:'CASH'})).status).toBe(201);expect((await write('/cash',input)).body.error.code).toBe('CASH_TOTAL_CHANGED');
 const valid={...input,counted:'25',expected:'25'};const rows=await Promise.all([write('/cash',valid),write('/cash',valid)]);expect(rows.map(r=>r.status)).toEqual([200,200]);expect(rows[0]!.body.id).toBe(rows[1]!.body.id);
 expect((await write('/cash',{...valid,counted:'24',reason:'Changed count after closing'})).body.error.code).toBe('CASH_DAY_CLOSED');expect(await db.cashClose.count({where:{businessId:business,locationId}})).toBe(1);
 await expect(db.cashClose.update({where:{id:rows[0]!.body.id},data:{counted:'999'}})).rejects.toThrow();
});
it('treasury: surplus requires explanation and closed drawers reject all new cash movements',async()=>{
 const locationId=await treasuryLocation(),day=await treasuryDay();const input={locationId,day,opening:'10',counted:'12',expected:'10',confirm:true};
 expect((await write('/cash',input)).body.error.code).toBe('VARIANCE_REASON_REQUIRED');const closed=await write('/cash',{...input,reason:'Mock surplus confirmed by recount'});expect(closed.status).toBe(200);expect(closed.body.variance).toBe('2');
 for(const kind of ['CASH_IN','CASH_OUT','EXPENSE'])expect((await pay(kind,'1',{locationId,method:'CASH'})).body.error.code).toBe('CASH_DAY_CLOSED');
 for(const method of ['CARD','TRANSFER'])expect((await pay('EXPENSE','1',{locationId,method})).status).toBe(201);
 expect((await get(`/cash?locationId=${locationId}&day=${day}`)).body).toMatchObject({inflow:'0.0000',outflow:'0.0000'});
});
it('treasury: supplier payments racing for the same balance never overpay',async()=>{
 const r=await receipt();const rows=await Promise.all([pay('SUPPLIER_PAYMENT','60',{sourceId:r.id}),pay('SUPPLIER_PAYMENT','60',{sourceId:r.id})]);expect(rows.map(r=>r.status).sort()).toEqual([201,409]);
 expect((await get(`/balances/${r.id}?kind=SUPPLIER`)).body).toMatchObject({paid:'60.0000',outstanding:'40.0000'});
 expect((await pay('SUPPLIER_PAYMENT','40',{sourceId:r.id})).status).toBe(201);expect((await pay('SUPPLIER_PAYMENT','0.01',{sourceId:r.id})).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
 expect((await pay('SUPPLIER_PAYMENT','1',{sourceId:r.id,locationId:destination})).body.error.code).toBe('SOURCE_LOCATION_MISMATCH');
});
it('treasury: unauthorized users cannot post money, close cash or read foreign drawers',async()=>{
 const locationId=await treasuryLocation(),input={clientKey:randomUUID(),locationId,kind:'EXPENSE',amount:'1',method:'CASH',reason:'Mock unauthorized expense',confirm:true};
 for(const who of [cashier,unassigned,admin,foreign]){expect([403,404]).toContain((await write('/payments',input,who)).status);expect([403,404]).toContain((await write('/cash',{locationId,day:await treasuryDay(),opening:'0',counted:'0',expected:'0',confirm:true},who)).status);}
 expect((await get(`/cash?locationId=${foreignLocation}&day=${await treasuryDay()}`)).status).toBe(404);expect(await db.moneyEntry.count({where:{businessId:business,locationId}})).toBe(0);
});
it('filters expenses before pagination using inclusive business days across daylight saving time',async()=>{
 const locationId=await treasuryLocation();
 const tenant=await db.business.findUniqueOrThrow({where:{id:business}});
 const history=(query:string)=>get(`/payments?locationId=${locationId}&kind=EXPENSE&${query}`);
 try{
  await db.business.update({where:{id:business},data:{timezone:'America/New_York'}});
  for(const at of ['2025-03-09T04:59:59Z','2025-03-09T05:00:00Z','2025-03-10T03:59:59.999Z','2025-03-10T04:00:00Z']){
   await db.moneyEntry.create({data:{
    businessId:business,locationId,kind:'EXPENSE',clientKey:randomUUID(),requestHash:randomUUID(),
    method:'CARD',amount:'1',currency:'USD',reference:'',reason:'Date range test',
    actorId:owner.user.id,actorName:'Owner',createdAt:new Date(at),
   }});
  }
  const day=await history('from=2025-03-09&to=2025-03-09');
  expect(day.body.total).toBe(2);
  expect(day.body.items.map((row:{createdAt:string})=>row.createdAt)).toEqual(['2025-03-10T03:59:59.999Z','2025-03-09T05:00:00.000Z']);
  expect((await history('from=2025-03-10')).body.total).toBe(1);
  expect((await history('to=2025-03-08')).body.total).toBe(1);
  expect((await history('from=2025-03-10&to=2025-03-09')).status).toBe(422);
  expect((await history('to=2025-02-30')).status).toBe(422);
 }finally{await db.business.update({where:{id:business},data:{timezone:tenant.timezone}});}
});
it('keeps older expenses and explicit other expenses together, apart from fees and cash transfers',async()=>{
 const locationId=await treasuryLocation();
 for(const expenseCategory of [undefined,'other','fees']){
  expect((await pay('EXPENSE','10',{locationId,expenseCategory})).status).toBe(201);
 }
 const path=`/payments?kind=EXPENSE&locationId=${locationId}&expenseCategory=`;
 expect((await get(path+'other')).body.total).toBe(2);
 expect((await get(path+'fees')).body.total).toBe(1);
 expect((await get(path+'bank')).status).toBe(422);
 expect((await get('/payments?expenseCategory=fees')).status).toBe(422);
 expect((await get(path+'other',foreign)).status).toBe(403);
});
it('treasury: payment pagination has no overlap and expense filter excludes cash deposits',async()=>{
 const locationId=await treasuryLocation();for(let i=0;i<31;i++)expect((await pay('EXPENSE','1',{locationId,reference:`Mock expense ${i}`})).status).toBe(201);
 expect((await pay('CASH_IN','5',{locationId,method:'CASH'})).status).toBe(201);
 const first=await get(`/payments?locationId=${locationId}&page=1`),second=await get(`/payments?locationId=${locationId}&page=2`),empty=await get(`/payments?locationId=${locationId}&page=3`);
 expect(first.body.total).toBe(32);expect(first.body.items).toHaveLength(25);expect(second.body.items).toHaveLength(7);expect(empty.body.items).toHaveLength(0);expect(new Set([...first.body.items,...second.body.items].map(r=>r.id)).size).toBe(32);
 const expenses=await get(`/payments?locationId=${locationId}&kind=EXPENSE`);expect(expenses.body.total).toBe(31);expect(expenses.body.items.every((r:any)=>r.kind==='EXPENSE')).toBe(true);
});
it('refunds snapshotted tax across partial returns and excludes it from estimated profit',async()=>{
 const day=new Date().toISOString().slice(0,10),summary=()=>get(`/reports?from=${day}&to=${day}`);
 const before=(await summary()).body;
 try{
  await db.business.update({where:{id:business},data:{salesTaxRate:'5'}});
  const sale=await sold('3','10'),line=sale.lines[0];expect(Number(sale.total)).toBe(31.5);
  const after=(await summary()).body;expect(Number(after.estimatedProfit)-Number(before.estimatedProfit)).toBeCloseTo(30-29.63,4);
  expect(Number(after.salesTax)-Number(before.salesTax)).toBe(1.5);
  expect(Number(after.netSalesExTax)-Number(before.netSalesExTax)).toBe(30);
  const exportRows=await get(`/reports?from=${day}&to=${day}&view=sales&export=true&format=rows`,await actor('OWNER'));
  expect(exportRows.status).toBe(200);
  expect(exportRows.body.items.find((row:{reference:string})=>row.reference===sale.reference))
   .toMatchObject({subtotal:'30.00',discount:'0.00',tax:'1.50',total:'31.50',currency:'USD'});
  await db.business.update({where:{id:business},data:{salesTaxRate:'20'}});
  let refunded=0,tax=0;
  for(let i=0;i<3;i++){
   const ret=await adjustment('CUSTOMER_RETURN',[{productId:line.productId,sourceLineId:line.id,quantity:'1'}],{sourceId:sale.id});
   const approved=await approve(ret);expect(approved.status,approved.text).toBe(200);refunded+=Number(approved.body.total);tax+=Number(approved.body.lines[0].tax);
  }
  expect(refunded).toBe(31.5);expect(tax).toBe(1.5);
  expect(await chartAmount('returnedTax')).toBeCloseTo(1.5);
  expect(await chartAmount('netTax')).toBeCloseTo((await chartAmount('salesTax'))-1.5);
  const final=(await summary()).body;expect(Number(final.netSales)).toBe(Number(before.netSales));
 }finally{await db.business.update({where:{id:business},data:{salesTaxRate:'0'}});}
});

it('isolates every report/export view and rejects foreign location filters for a dual-business owner',async()=>{
 const dual=await actor('OWNER');await db.membership.create({data:{businessId:other,userId:dual.user.id,role:'OWNER'}});
 const marker=`PRIVATE-${randomUUID().toUpperCase()}`;
 const p=await db.product.create({data:{businessId:other,sku:marker,name:marker,unit:'PIECE',purchasePrice:'7',sellingPrice:'11'}});
 await auth.transaction(tx=>postStock(tx,{businessId:other,locationId:foreignLocation,productId:p.id,delta:'7',type:'TEST_OPENING',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:marker,actorId:foreign.user.id,notes:''}));
 const range='from=2026-01-01&to=2026-12-31';
 const control=await get(`/reports?${range}&view=stock&export=true`,dual,other);expect(control.status,control.text).toBe(200);expect(control.body.csv).toContain(marker);
 for(const view of ['summary','stock','sales','purchases','returns','payments','balances','refunds']){
  const response=await get(`/reports?${range}&view=${view}&export=true`,dual);expect(response.status,response.text).toBe(200);expect(response.text).not.toContain(marker);
  const spoof=await get(`/reports?${range}&view=${view}&export=true&locationId=${foreignLocation}`,dual);expect(spoof.status,spoof.text).toBe(404);
 }
 const denied=await get(`/reports?${range}&view=stock&export=true`,owner,other);expect(denied.status).toBe(403);expect(denied.text).not.toContain(marker);
});

it('rechecks report and export permissions on the next request using the same session',async()=>{
 const viewer=await actor('OWNER');
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:viewer.user.id}}});
 const path='/reports?from=2026-01-01&to=2026-12-31&view=stock&export=true';
 expect((await get(path,viewer)).status).toBe(200);
 await db.membership.update({where:{id:member.id},data:{role:'CASHIER',permissionOverrides:{'reports.view':false}}});
 expect((await get(path,viewer)).status).toBe(403);
 await db.membership.update({where:{id:member.id},data:{role:'OWNER',permissionOverrides:{},disabledAt:new Date()}});
 expect((await get(path,viewer)).status).toBe(403);
});

it('separates count and damage access for viewing, creation and approval',async()=>{
 const worker=await actor('CASHIER',business,source),p=await funded('10');
 const membership=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:worker.user.id}}});
 const set=async(damage:boolean)=>db.membership.update({where:{id:membership.id},data:{permissionOverrides:{'counts.view':!damage,'counts.create':!damage,'counts.approve':!damage,'damage.view':damage,'damage.create':damage,'damage.approve':damage}}});
 await set(true);
 expect((await get('/adjustments?kind=DAMAGE',worker)).status).toBe(200);
 expect((await get('/adjustments?kind=COUNT',worker)).status).toBe(403);
 expect((await get(`/snapshot?locationId=${source}&productId=${p}`,worker)).status).toBe(403);
 const d=await adjustment('DAMAGE',[{productId:p,quantity:'1'}],{},worker);
 const count=await adjustment('COUNT',[{productId:p,quantity:'9'}]);
 expect((await approve(count,worker)).status).toBe(403);
 await set(false);
 expect((await get('/adjustments?kind=COUNT',worker)).status).toBe(200);
 expect((await get('/adjustments?kind=DAMAGE',worker)).status).toBe(403);
 expect((await write('/adjustments',{clientKey:randomUUID(),kind:'DAMAGE',locationId:source,reason:'Damaged item during handling',lines:[{productId:p,quantity:'1'}]},worker)).status).toBe(403);
 expect((await get('/adjustments/'+d.id,worker)).status).toBe(403);
});

it('accounting QA: damage concurrent approval posts one loss and never moves cash',async()=>{
 const p=await funded('10'),day=new Date().toISOString().slice(0,10),path=`/reports?from=${day}&to=${day}&view=summary`;
 const before=(await get(path)).body,money=await db.moneyEntry.count({where:{businessId:business}});
 const d=await adjustment('DAMAGE',[{productId:p,quantity:'1.25'}]);
 expect(await stock(source,p)).toBe('10.0000');
 const results=await Promise.all([approve(d),approve(d)]);
 expect(results.map(r=>r.status)).toEqual([200,200]);
 expect(await stock(source,p)).toBe('8.7500');
 expect(await db.stockMovement.count({where:{sourceId:d.id}})).toBe(1);
 expect(await db.moneyEntry.count({where:{businessId:business}})).toBe(money);
 const after=(await get(path)).body;
 expect(Number(after.damageCost)-Number(before.damageCost)).toBeCloseTo(12.35,4);
 expect(Number(after.estimatedProfit)-Number(before.estimatedProfit)).toBeCloseTo(-12.35,4);
});
it('accounting QA: cancelled count and damage drafts cannot later change inventory',async()=>{
 for(const kind of ['COUNT','DAMAGE']){
  const p=await funded('10'),d=await adjustment(kind,[{productId:p,quantity:'2'}]);
  const cancelled=await write(`/adjustments/${d.id}/status`,{revision:d.revision,action:'cancel',confirm:true});
  expect(cancelled.status,cancelled.text).toBe(200);
  expect((await approve(cancelled.body)).status).toBe(409);
  expect(await stock(source,p)).toBe('10.0000');
  expect(await db.stockMovement.count({where:{sourceId:d.id}})).toBe(0);
 }
});
it('accounting QA: competing damage documents cannot overdraw stock',async()=>{
 const p=await funded('10'),a=await adjustment('DAMAGE',[{productId:p,quantity:'6'}]),b=await adjustment('DAMAGE',[{productId:p,quantity:'6'}]);
 const results=await Promise.all([approve(a),approve(b)]);
 expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 expect(await stock(source,p)).toBe('4.0000');
 expect(await db.stockMovement.count({where:{sourceId:{in:[a.id,b.id]}}})).toBe(1);
});
it('accounting QA: invalid quantities and duplicate products never create adjustment documents',async()=>{
 const p=await funded('10'),before=await db.adjustment.count({where:{businessId:business}});
 for(const quantity of ['0','-1','1.00001','١٢','NaN','1e2','']){
  const r=await write('/adjustments',{clientKey:randomUUID(),kind:'DAMAGE',locationId:source,reason:'Invalid input test',lines:[{productId:p,quantity}]});
  expect(r.status,`${quantity}: ${r.text}`).toBe(422);
 }
 const duplicate=await write('/adjustments',{clientKey:randomUUID(),kind:'DAMAGE',locationId:source,reason:'Duplicate input test',lines:[{productId:p,quantity:'1'},{productId:p,quantity:'2'}]});
 expect(duplicate.status).toBe(422);
 expect(await db.adjustment.count({where:{businessId:business}})).toBe(before);
 expect(await stock(source,p)).toBe('10.0000');
});

it('performance round: concurrent catalogue reads preserve pagination and tenant isolation',async()=>{
 const readers=await Promise.all(Array.from({length:5},()=>actor('OWNER')));
 const times:number[]=[];const started=performance.now();
 for(let batch=0;batch<10;batch++)await Promise.all(Array.from({length:5},async(_,index)=>{
  const start=performance.now();
  const response=await request(app).get(`/api/businesses/${business}/products/insights?page=${index+1}`).set('Cookie',cookie(readers[index]!));
  times.push(performance.now()-start);expect(response.status,response.text).toBe(200);expect(response.body.items.length).toBeLessThanOrEqual(25);
  for(const row of response.body.items)expect(row.businessId===undefined||row.businessId===business).toBe(true);
 }));
 times.sort((a,b)=>a-b);
 console.log('PERFORMANCE_RESULT',JSON.stringify({requests:50,concurrency:5,dataset:'2000+ products',p50Ms:Math.round(times[24]!),p95Ms:Math.round(times[47]!),maxMs:Math.round(times[49]!),elapsedMs:Math.round(performance.now()-started)}));
});

it('dashboard purchases sum completed receipts and hide purchase values without cost permission',async()=>{
 const day=new Date().toISOString().slice(0,10),path=`/reports?view=summary&from=${day}&to=${day}`;
 const before=(await get(path)).body;const r=await receipt();const after=(await get(path)).body;
 expect(Number(after.purchases)-Number(before.purchases)).toBe(100);
 const worker=await actor('CASHIER',business,source);
 await db.membership.updateMany({where:{userId:worker.user.id,businessId:business},data:{permissionOverrides:{'reports.view':true,'catalogue.cost':false}}});
 const redacted=await get(path,worker);expect(redacted.status).toBe(200);expect(redacted.body).not.toHaveProperty('purchases');
});

it('one owner account enables cashier mode, sells, returns stock and closes its shop without an employee account', async () => {
 const person = await actor('OWNER');
 const location = await db.location.create({data:{businessId:business,code:`SOLO-${randomUUID().slice(0,8).toUpperCase()}`,name:'Owner operated shop',kind:'SHOP'}});
 const p = await funded('10');
 await auth.transaction(tx=>postStock(tx,{businessId:business,locationId:location.id,productId:p,delta:'10',type:'TEST_OPENING',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'solo shop opening',actorId:person.user.id,notes:''}));
 const membersBefore = await db.membership.count({where:{businessId:business}});
 const preference = (enabled:boolean) => request(app).patch(`/api/businesses/${business}/preferences`).set('Cookie',cookie(person)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,person.token)).send({hiddenTabs:['sales','payments'],ownerAsCashier:enabled});
 expect((await preference(true)).status).toBe(200);
 expect(await db.membership.count({where:{businessId:business}})).toBe(membersBefore);
 expect(await db.locationAssignment.count({where:{membership:{userId:person.user.id}}})).toBe(0);
 const draft = await api('/sales',{clientKey:randomUUID(),locationId:location.id,lines:[{productId:p,quantity:'2'}]},person);
 expect(draft.status,draft.text).toBe(201);
 const checkout = {clientKey:randomUUID(),revision:0,expectedTotal:draft.body.total,payment:{method:'CASH',received:'30'},confirm:true};
 const sale = await api(`/sales/${draft.body.id}/checkout`,checkout,person);
 expect(sale.status,sale.text).toBe(200);
 expect(sale.body.payment.change).toBe('6');
 expect((await api(`/sales/${draft.body.id}/checkout`,checkout,person)).status).toBe(200);
 expect(await db.salePayment.count({where:{saleId:draft.body.id}})).toBe(1);
 expect(await stock(location.id,p)).toBe('8.0000');
 const daySummary=await request(app).get(`/api/businesses/${business}/sales/my-day`).set('Cookie',cookie(person));
 expect(daySummary.status,daySummary.text).toBe(200);
 expect(daySummary.body.payments).toEqual([{method:'CASH',count:1,amount:'24.0000',received:'30.0000',change:'6.0000'}]);
 const returned=await adjustment('CUSTOMER_RETURN',[{productId:p,sourceLineId:sale.body.lines[0].id,quantity:'1'}],{locationId:location.id,sourceId:sale.body.id},person);
 expect((await approve(returned,person)).status).toBe(200);
 expect(await stock(location.id,p)).toBe('9.0000');
 const {businessDay}=await import('../src/finance/cash.js');
 const b=await db.business.findUniqueOrThrow({where:{id:business}}),day=businessDay(new Date(),b.timezone);
 const cash=await get(`/cash?locationId=${location.id}&day=${day}`,person);
 expect(cash.status,cash.text).toBe(200);expect(cash.body).toMatchObject({inflow:'24.0000',outflow:'12.0000'});
 const close=await write('/cash',{locationId:location.id,day,opening:'0',counted:'12',expected:'12',reason:'Owner counted drawer',confirm:true},person);
 expect(close.status,close.text).toBe(200);expect(close.body.variance).toBe('0');
 expect((await get(`/reports?from=${day}&to=${day}&locationId=${location.id}`,person)).status).toBe(200);
 expect((await preference(false)).status).toBe(200);
 expect((await get(`/cash?locationId=${location.id}&day=${day}`,person)).status).toBe(200);
 const membership=await db.membership.findFirstOrThrow({where:{businessId:business,userId:person.user.id}});
 expect(membership.role).toBe('OWNER');expect(membership.ownerAsCashier).toBe(false);
});

it('rejects linked settlements in a different currency without consuming the balance',async()=>{
 const sale=await sold(),line=sale.lines[0],ret=await adjustment('CUSTOMER_RETURN',[{productId:line.productId,sourceLineId:line.id,quantity:'1'}],{sourceId:sale.id});await approve(ret);
 const received=await receipt();
 await db.business.update({where:{id:business},data:{baseCurrency:'AED'}});
 try{
  for(const [kind,sourceId] of [['CUSTOMER_REFUND',ret.id],['SUPPLIER_PAYMENT',received.id]]){
   const result=await pay(kind!,'1',{sourceId});expect(result.body.error?.code).toBe('PAYMENT_CURRENCY_MISMATCH');
  }
  expect((await get(`/balances/${ret.id}?kind=CUSTOMER`)).body.outstanding).toBe('12.0000');
  const aedSale=await sold();
  const today=await treasuryDay(),period=`from=${today}&to=${today}`,reportOwner=await actor('OWNER');
  const mixed=await get(`/reports?${period}&view=summary`,reportOwner);
  expect(mixed.body.mixedCurrencies).toBe(true);
  expect(mixed.body).not.toHaveProperty('sales');
  const profitExport=await get(`/reports?${period}&view=profit&export=true&format=rows`,reportOwner);
  expect(profitExport.status).toBe(422);
  expect(profitExport.body.error.code).toBe('REPORT_MIXED_CURRENCY');
  const salesExport=await get(`/reports?${period}&view=sales&export=true&format=rows`,reportOwner);
  expect(salesExport.status,salesExport.text).toBe(200);
  expect(salesExport.body.items.find((row:{reference:string})=>row.reference===aedSale.reference).currency).toBe('AED');
  await db.business.update({where:{id:business},data:{baseCurrency:'JPY'}});
  const day=new Date().toISOString().slice(0,10),report=await get(`/reports?from=${day}&to=${day}&view=sales&export=true`);
  expect(report.body.csv.split('\r\n').find((row:string)=>row.includes(sale.reference))).toContain(Number(sale.total).toFixed(2));
 }finally{await db.business.update({where:{id:business},data:{baseCurrency:'USD'}});}
});

it.each([['90','-10','10'],['110','10','-10']])('treasury: owner approves a counted %s difference exactly once',async(counted,variance,offset)=>{
 const locationId=await treasuryLocation(),day=await treasuryDay();
 expect((await pay('CASH_IN','100',{locationId,method:'CASH'})).status).toBe(201);
 const close=await write('/cash',{locationId,day,opening:'0',counted,expected:'100',reason:'Drawer recount completed',confirm:true});
 expect(close.status,close.text).toBe(200);
 const cash=()=>get('/cash?locationId='+locationId+'&day='+day);
 expect((await cash()).body).toMatchObject({pendingDay:day,closed:{varianceEntry:null},breakdown:{deposits:'100.0000',supplierPayments:'0.0000',supplierRefunds:'0.0000'}});
 const reportOwner=await actor('OWNER');
 const summaryPath='/reports?view=summary&from='+day+'&to='+day+'&locationId='+locationId;
 expect((await get(summaryPath,reportOwner)).body).toMatchObject({expenses:'0.0000',cashVarianceExpense:'0.0000',estimatedProfit:'0.0000'});
 const path='/cash/'+close.body.id+'/variance',body={reason:'Reviewed cash records',currency:'USD',variance,confirm:true};
 expect((await write(path,{...body,confirm:false})).status).toBe(422);
 expect((await write(path,{...body,reason:'   '})).status).toBe(422);
 expect((await write(path,{...body,variance:'1'})).status).toBe(409);
 expect((await write(path,body,foreign,'post',other)).status).toBe(404);
 expect((await write(path,body,cashier)).status).toBe(403);
 const rows=await Promise.all([write(path,body),write(path,body)]);
 expect(rows.map(r=>r.status).sort(),rows.map(r=>r.text).join()).toEqual([200,409]);
 const journal=await db.journalEntry.findMany({where:{businessId:business,sourceId:close.body.id},include:{lines:true}});
 expect(journal).toHaveLength(1);
 expect(Object.fromEntries(journal[0]!.lines.map(line=>[line.purpose,line.amount.toString()]))).toEqual({cash:variance,cashvariance:offset});
 expect((await cash()).body).toMatchObject({pendingDay:null,closed:{varianceEntry:journal[0]!.number}});
 expect(await db.authAudit.count({where:{businessId:business,targetId:close.body.id,action:'cash.variance.approved'}})).toBe(1);
 const profit=await get('/reports?view=profit&from='+day+'&to='+day+'&locationId='+locationId);
 expect(profit.status,profit.text).toBe(200);
 const expected={expenses:offset+'.0000',cashVarianceExpense:offset+'.0000',estimatedProfit:variance+'.0000'};
 expect(profit.body).toMatchObject(expected);
 expect((await get(summaryPath,reportOwner)).body).toMatchObject(expected);
 const exported=await get(summaryPath+'&export=true&format=rows',reportOwner);
 expect(exported.body.items).toContainEqual({metric:'cashVarianceExpense',amount:expected.cashVarianceExpense,currency:'USD'});
 const history=await get('/cash/history?locationId='+locationId);
 expect(history.body.items[0].varianceEntry).toBe(journal[0]!.number);
 expect((await get('/cash?locationId='+locationId+'&day=2099-01-01')).body.previous).toMatchObject({day,counted,currency:'USD'});
});

it('lists scoped count products with the same revisions as individual snapshots',async()=>{
 const id=await funded('5');
 const {sku}=await db.product.findUniqueOrThrow({where:{id}});
 const path='/count-products?search='+sku+'&locationId=';
 const snapshot=(await get('/snapshot?locationId='+source+'&productId='+id)).body;
 expect(snapshot.expected).toBe('5.0000');
 const result=await get(path+source);
 expect(result.body).toMatchObject({total:1,items:[{productId:id,sku,...snapshot}]});
 expect(result.body.items[0]).not.toHaveProperty('purchasePrice');
 expect((await get(path+destination)).body.items[0]).toMatchObject({expected:'0.0000',snapshotToken:null});
 expect((await get(path+foreignLocation)).status).toBe(404);
 expect((await get(path+source,cashier)).status).toBe(403);
});
it('links supplier balances to receipts without adding IDs to exports',async()=>{
 const r=await receipt(),day=new Date().toISOString().slice(0,10);
 const path='/reports?view=balances&from='+day+'&to='+day;
 const reader=await actor("OWNER"),report=(await get(path,reader).expect(200)).body;
 expect(report.items.some((row:{documentId:string})=>row.documentId===r.id)).toBe(true);
 expect(report.headers).not.toContain('documentId');
 expect(JSON.stringify((await get(path+'&export=true&format=rows',reader).expect(200)).body)).not.toContain(r.id);
});
