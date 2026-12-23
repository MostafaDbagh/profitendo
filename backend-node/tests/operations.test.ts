import {supplierBalance} from '../src/finance/service.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, afterAll, it, expect } from 'vitest';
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
let owner:AuthContext,staff:AuthContext,admin:AuthContext,foreign:AuthContext,business:string,other:string,planId:string,hash:string,location:string,hiddenLocation:string,supplier:string,product:string,secondProduct:string,pack:string;
async function actor(role:'OWNER'|'WAREHOUSE_STAFF'|'SUPER_ADMIN',tenant=business){
 const id=randomUUID();ids.push(id);const user=await db.authUser.create({data:{id,name:'Operations tester',email:`${id}@example.test`,passwordHash:hash,emailVerifiedAt:new Date(),platformRole:role==='SUPER_ADMIN'?'SUPER_ADMIN':'USER',mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}});
 if(role!=='SUPER_ADMIN')await db.membership.create({data:{businessId:tenant,userId:id,role}});
 return auth.transaction(tx=>auth.makeSession(tx,user,true));
}
const cookie=(ctx:AuthContext)=>`pl_session=${ctx.token}`;
const get=(path:string,who=owner,b=business)=>request(app).get(`/api/businesses/${b}/operations${path}`).set('Cookie',cookie(who));
const write=(path:string,body:object,who=owner,method:'post'|'patch'='post',b=business)=>request(app)[method](`/api/businesses/${b}/operations${path}`).set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token)).send(body);
const input=(extra:Record<string,unknown>={})=>({clientKey:randomUUID(),kind:'RECEIPT',locationId:location,supplierId:supplier,documentDate:'2026-11-11',lines:[{productId:product,quantity:'5',unitCost:'1.2345'}],...extra});
async function draft(extra:Record<string,unknown>={}){const r=await write('/purchases',input(extra));expect(r.status,r.text).toBe(201);return r.body;}
async function submit(doc:any){const r=await write(`/purchases/${doc.id}/status`,{revision:doc.revision,action:'submit',confirm:true});expect(r.status,r.text).toBe(200);return r.body;}
const confirm=(doc:any,who=owner)=>write(`/purchases/${doc.id}/status`,{revision:doc.revision,action:'confirm',confirm:true},who);
beforeAll(async()=>{
 hash=await passwordHash('Operations password 412!');business=(await db.business.create({data:{name:'Operations tenant'}})).id;other=(await db.business.create({data:{name:'Other operations'}})).id;bids.push(business,other);
 owner=await actor('OWNER');staff=await actor('WAREHOUSE_STAFF');admin=await actor('SUPER_ADMIN');foreign=await actor('OWNER',other);
 planId=(await db.billingPlan.create({data:{code:`operations-${randomUUID()}`,name:'Operations test',nameAr:'اختبار',trialDays:14,maxMembers:10,maxWarehouses:10,maxShops:10}})).id;
 await db.businessSubscription.createMany({data:bids.map(businessId=>({businessId,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000)}))});
 location=(await db.location.create({data:{businessId:business,code:'MAIN',name:'Main warehouse',kind:'WAREHOUSE'}})).id;
 hiddenLocation=(await db.location.create({data:{businessId:business,code:'HIDDEN',name:'Other warehouse',kind:'WAREHOUSE'}})).id;
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:staff.user.id}}});
 await db.locationAssignment.create({data:{businessId:business,locationId:location,membershipId:member.id}});
 supplier=(await db.supplier.create({data:{businessId:business,code:'SUP',name:'Food Supplier'}})).id;
 for(const sku of ['MILK','WATER']){
  const row=await db.product.create({data:{businessId:business,sku,name:sku,unit:'PIECE',purchasePrice:'1.2345',sellingPrice:'2'}});
  if(sku==='MILK')product=row.id;else secondProduct=row.id;
 }
 pack=(await db.productPack.create({data:{businessId:business,productId:product,name:'Carton',baseQuantity:'12'}})).id;
});
afterAll(async()=>{
 // Isolated test fixtures only. Table lock keeps the append-only trigger disabled
 // solely within this cleanup transaction; rollback restores it on any failure.
 await db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('ALTER TABLE stock_movements DISABLE TRIGGER stock_history_immutable');
  await tx.$executeRawUnsafe('ALTER TABLE money_entries DISABLE TRIGGER money_entries_immutable');
  await tx.moneyEntry.deleteMany({where:{businessId:{in:bids}}});
  await tx.$executeRawUnsafe('ALTER TABLE money_entries ENABLE TRIGGER money_entries_immutable');
  await tx.stockMovement.deleteMany({where:{businessId:{in:bids}}});
  await tx.$executeRawUnsafe('ALTER TABLE stock_movements ENABLE TRIGGER stock_history_immutable');
 });
 await db.stockBalance.deleteMany({where:{businessId:{in:bids}}});await db.purchaseLine.deleteMany({where:{businessId:{in:bids}}});
 await db.purchaseDocument.deleteMany({where:{businessId:{in:bids},kind:'RECEIPT'}});await db.purchaseDocument.deleteMany({where:{businessId:{in:bids}}});
 await db.supplier.deleteMany({where:{businessId:{in:bids}}});await db.locationAssignment.deleteMany({where:{businessId:{in:bids}}});await db.location.deleteMany({where:{businessId:{in:bids}}});
 await db.productPack.deleteMany({where:{businessId:{in:bids}}});await db.product.deleteMany({where:{businessId:{in:bids}}});await db.authAudit.deleteMany({where:{businessId:{in:bids}}});
 await db.business.deleteMany({where:{id:{in:bids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});await db.billingPlan.delete({where:{id:planId}});await db.$disconnect();
});
it('creates suppliers without a user-entered code and preserves generated codes on edits',async()=>{
 const first=await write('/suppliers',{name:'Automatic supplier one'}),second=await write('/suppliers',{name:'Automatic supplier two'});
 expect(first.status).toBe(201);expect(second.status).toBe(201);
 expect(first.body.code).toMatch(/^SUP-[A-F0-9]{20}$/);expect(second.body.code).not.toBe(first.body.code);
 const edited=await write(`/suppliers/${first.body.id}`,{revision:0,name:'Updated supplier'},owner,'patch');
 expect(edited.status).toBe(200);expect(edited.body.code).toBe(first.body.code);
 expect((await write('/suppliers',{name:'Not permitted'},staff)).status).toBe(403);
});
it('isolates suppliers, validates contacts, revision checks edits and preserves inactive codes',async()=>{
 expect((await get('/suppliers',admin)).status).toBe(403);
 expect((await get('/suppliers',foreign)).status).toBe(403);
 expect((await write('/suppliers',{code:'NEW',name:'New supplier'},staff)).status).toBe(403);
 expect((await write('/suppliers',{code:'NEW',name:'New supplier',email:'invalid'})).status).toBe(422);
 const row=await write('/suppliers',{code:'NEW',name:'New supplier',phone:'+971 50 123 4567'});expect(row.status).toBe(201);
 expect((await write(`/suppliers/${row.body.id}`,{revision:0,active:false},owner,'patch')).status).toBe(200);
 expect((await write(`/suppliers/${row.body.id}`,{revision:0,name:'Stale'},owner,'patch')).body.error.code).toBe('REVISION_CONFLICT');
 expect((await write('/suppliers',{code:'NEW',name:'Duplicate'})).body.error.code).toBe('SUPPLIER_CODE_EXISTS');
 expect((await write(`/suppliers/${supplier}`,{revision:0,name:'Wrong tenant'},foreign,'patch',other)).status).toBe(404);
});
it('numbers planned and stocked orders together, independently of receipts and other businesses',async()=>{
 const plan={clientKey:randomUUID(),kind:'ORDER',documentDate:'2026-11-11',plannedItems:[{name:'Paper bags',quantity:'10'}]};
 const planned=await write('/purchases',plan);
 expect(planned.status,planned.text).toBe(201);
 expect(planned.body.reference).toBe('PO-0001');
 expect((await write('/purchases',plan)).body).toMatchObject({id:planned.body.id,reference:'PO-0001'});
 const receipt=await draft({supplierReference:'Supplier/2026-003581'});
 expect(receipt).toMatchObject({reference:'RCV-0001',supplierReference:'Supplier/2026-003581'});
 expect((await draft({kind:'ORDER'})).reference).toBe('PO-0002');

 const otherPlan=await write('/purchases',plan,foreign,'post',other);
 expect(otherPlan.status,otherPlan.text).toBe(201);
 expect(otherPlan.body.reference).toBe('PO-0001');
 expect(otherPlan.body.id).not.toBe(planned.body.id);
 const site=await db.location.create({data:{businessId:other,code:'MAIN',name:'Other warehouse',kind:'WAREHOUSE'}});
 const item=await db.product.create({data:{businessId:other,sku:'MILK',name:'Milk',unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}});
 const otherReceipt=await write('/purchases',input({locationId:site.id,supplierId:null,paymentTerms:'CASH',lines:[{productId:item.id,quantity:'1'}]}),foreign,'post',other);
 expect(otherReceipt.status,otherReceipt.text).toBe(201);
 expect(otherReceipt.body.reference).toBe('RCV-0001');
 expect(otherReceipt.body.id).not.toBe(receipt.id);
});
it('allocates distinct consecutive receipt numbers under concurrent submissions and reuses them on replay',async()=>{
 const first=await draft();
 expect(first.reference).toMatch(/^RCV-\d{4}$/);
 const next=Number(first.reference.slice(4))+1;
 const expected=(index:number)=>'RCV-'+String(index).padStart(4,'0');
 const requests=[input({supplierReference:'INV-034'}),input({supplierReference:'INV-034'})];
 const responses=await Promise.all(requests.map(body=>write('/purchases',body)));
 expect(responses.map(r=>r.status)).toEqual([201,201]);
 expect(responses.map(r=>r.body.reference).sort()).toEqual([expected(next),expected(next+1)]);
 expect(responses[0]!.body.id).not.toBe(responses[1]!.body.id);
 for(const [i,body] of requests.entries()){
  const {id,reference}=responses[i]!.body;
  const replay=await write('/purchases',body);
  expect(replay.status,replay.text).toBe(201);
  expect(replay.body).toMatchObject({id,reference,supplierReference:'INV-034'});
 }
 expect((await draft()).reference).toBe(expected(next+2));
});
it('requires CSRF, location assignments and cost permission; never exposes draft costs to warehouse staff',async()=>{
 expect((await request(app).post(`/api/businesses/${business}/operations/purchases`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).send(input())).status).toBe(403);
 expect((await write('/purchases',input({locationId:hiddenLocation,lines:[{productId:product,quantity:'1'}]}),staff)).status).toBe(404);
 expect((await write('/purchases',input(),staff)).status).toBe(403);
 expect((await write('/purchases',input({discount:'1',lines:[{productId:product,quantity:'1'}]}),staff)).status).toBe(403);
 const discounted=await draft({discount:'1'});
 const hidden=await get('/purchases/'+discounted.id,staff);
 expect(hidden.status).toBe(200);
 expect(hidden.text).not.toMatch(/originalUnitCost|unitCost|discount|netAmount|invoiceTotal|lineTotal/);
 const doc=await write('/purchases',input({lines:[{productId:product,quantity:'1'}]}),staff);expect(doc.status).toBe(201);
 expect(doc.text).not.toContain('unitCost');expect(doc.text).not.toContain('totalValue');
 expect((await get(`/purchases/${doc.body.id}`,staff)).text).not.toContain('1.2345');
 expect((await confirm(await submit(doc.body),staff)).status).toBe(403);
 expect((await get(`/inventory?locationId=${hiddenLocation}`,staff)).status).toBe(404);
 expect((await get(`/purchases/${doc.body.id}`,foreign,other)).status).toBe(404);
});
it('creates drafts idempotently and changes no stock before confirmation',async()=>{
 const body=input();const rows=await Promise.all([write('/purchases',body),write('/purchases',body)]);
 expect(rows.map(r=>r.status)).toEqual([201,201]);expect(rows[0]!.body.id).toBe(rows[1]!.body.id);
 expect((await write('/purchases',{...body,notes:'different'})).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
 expect(await db.stockBalance.count({where:{businessId:business}})).toBe(0);
 const doc=rows[0]!.body;
 expect((await confirm(doc)).body.error.code).toBe('DOCUMENT_STATE');
 const pending=await submit(doc);
 expect(await db.stockMovement.count({where:{businessId:business}})).toBe(0);
 const done=await Promise.all([confirm(pending),confirm(pending)]);
 expect(done.map(r=>r.status)).toEqual([200,200]);
 expect(await db.stockMovement.count({where:{businessId:business,sourceId:doc.id}})).toBe(1);
 expect((await db.stockBalance.findFirstOrThrow({where:{businessId:business,locationId:location,productId:product}})).onHand.toFixed(4)).toBe('5.0000');
 expect((await write(`/purchases/${doc.id}/status`,{revision:done[0]!.body.revision,action:'cancel',confirm:true})).body.error.code).toBe('DOCUMENT_STATE');
});
it('snapshots pack factors and costs, supports exact draft edits and locks completed records',async()=>{
 const doc=await draft({lines:[{productId:product,quantity:'2',packId:pack,unitCost:'0.1001'}]});
 expect(doc.lines[0]).toMatchObject({factor:'12.0000',baseQuantity:'24.0000',unitCost:'0.1001',packName:'Carton'});
 expect(doc.totalValue).toBe('2.40240000');
 const edit={revision:0,documentDate:'2026-11-10',notes:'Changed draft',lines:[{productId:product,quantity:'1',packId:pack,unitCost:'0.1001'}]};
 const saved=await write(`/purchases/${doc.id}`,edit,owner,'patch');expect(saved.status).toBe(200);
 expect((await write(`/purchases/${doc.id}`,edit,owner,'patch')).body.error.code).toBe('REVISION_CONFLICT');
 const done=await confirm(await submit(saved.body));expect(done.status).toBe(200);
 expect((await write(`/purchases/${doc.id}`,{...edit,revision:done.body.revision},owner,'patch')).body.error.code).toBe('DOCUMENT_STATE');
 expect((await get(`/purchases/${doc.id}`)).body.lines[0].baseQuantity).toBe('12.0000');
});
it('tracks partial order deliveries and rejects concurrent over-receiving atomically',async()=>{
 const order=await submit(await draft({kind:'ORDER',lines:[{productId:secondProduct,quantity:'10',unitCost:'1'}]}));
 const receipt=()=>draft({orderId:order.id,lines:[{productId:secondProduct,quantity:'6',unitCost:'1'}]});
 const a=await submit(await receipt()),b=await submit(await receipt());
 const results=await Promise.all([confirm(a),confirm(b)]);expect(results.map(r=>r.status).sort()).toEqual([200,409]);
 expect((await get(`/purchases/${order.id}`)).body).toMatchObject({status:'PARTIAL',lines:[{receivedQuantity:'6.0000'}]});
 const last=await submit(await draft({orderId:order.id,lines:[{productId:secondProduct,quantity:'4',unitCost:'1'}]}));
 expect((await confirm(last)).status).toBe(200);
 expect((await get(`/purchases/${order.id}`)).body.status).toBe('RECEIVED');
 expect((await db.stockBalance.findFirstOrThrow({where:{businessId:business,productId:secondProduct}})).onHand.toFixed(4)).toBe('10.0000');
});
it('rolls back balances, movements and order progress if completion fails after posting',async()=>{
 const order=await submit(await draft({kind:'ORDER',lines:[{productId:product,quantity:'10',unitCost:'1'}]}));
 const pending=await submit(await draft({notes:'force rollback',orderId:order.id}));
 const before=await db.stockBalance.findFirstOrThrow({where:{businessId:business,productId:product}});
 await db.$executeRawUnsafe("CREATE FUNCTION test_receipt_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.notes='force rollback' AND NEW.status='COMPLETED' THEN RAISE EXCEPTION 'test'; END IF; RETURN NEW; END; $$");
 await db.$executeRawUnsafe('CREATE TRIGGER test_receipt_failure BEFORE UPDATE ON purchase_documents FOR EACH ROW EXECUTE FUNCTION test_receipt_failure()');
 try{
  expect((await confirm(pending)).status).toBe(500);
  expect((await db.stockBalance.findUniqueOrThrow({where:{id:before.id}})).onHand.toFixed(4)).toBe(before.onHand.toFixed(4));
  expect(await db.stockMovement.count({where:{sourceId:pending.id}})).toBe(0);
  expect((await get(`/purchases/${pending.id}`)).body.status).toBe('PENDING');
  expect((await get(`/purchases/${order.id}`)).body).toMatchObject({status:'OPEN',lines:[{receivedQuantity:'0.0000'}]});
 }finally{await db.$executeRawUnsafe('DROP TRIGGER test_receipt_failure ON purchase_documents');await db.$executeRawUnsafe('DROP FUNCTION test_receipt_failure()');}
 expect((await confirm(pending)).status).toBe(200);
});
it('prevents concurrent overselling in the internal stock engine and keeps history immutable',async()=>{
 const make=()=>auth.transaction(tx=>postStock(tx,{businessId:business,locationId:location,productId:secondProduct,delta:'-7',type:'TEST_SALE',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'test',actorId:owner.user.id,notes:''}));
 const result=await Promise.allSettled([make(),make()]);expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);
 expect((await db.stockBalance.findFirstOrThrow({where:{businessId:business,productId:secondProduct}})).onHand.toFixed(4)).toBe('3.0000');
 const movement=await db.stockMovement.findFirstOrThrow({where:{businessId:business}});
 await expect(db.stockMovement.update({where:{id:movement.id},data:{notes:'tampered'}})).rejects.toThrow();
 await expect(db.stockMovement.delete({where:{id:movement.id}})).rejects.toThrow();
 const view=await get(`/inventory?locationId=${location}&view=movements`,staff);expect(view.status).toBe(200);
 expect(view.text).not.toContain('unitCost');
});
it('finds stock and movements by exact barcode without leaking hidden locations or cost',async()=>{
 const barcode=await db.productBarcode.create({data:{businessId:business,productId:secondProduct,value:'00+MiXeD'}});
 try{
  for(const view of ['balances','movements']){
   const path='/inventory?view='+view+'&search='+encodeURIComponent(barcode.value);
   const stock=await get(path+'&locationId='+location,staff);
   expect(stock.status).toBe(200);
   expect(stock.body.total).toBeGreaterThan(0);
   expect(stock.body.items.every((row:{productId:string})=>row.productId===secondProduct)).toBe(true);
   expect(stock.text).not.toContain('unitCost');
   expect((await get(path+'&locationId='+hiddenLocation,staff)).status).toBe(404);
   expect((await get(path+'&locationId='+location,foreign,other)).status).toBe(404);
  }
 }finally{await db.productBarcode.delete({where:{id:barcode.id}});}
});
it('validates quantities, product uniqueness and cross-tenant references without writes',async()=>{
 const before=await db.purchaseDocument.count({where:{businessId:business}});
 for(const quantity of ['0','-1','1.00001','1e3']){
  expect((await write('/purchases',input({lines:[{productId:product,quantity}]}))).status).toBe(422);
 }
 expect((await write('/purchases',input({lines:[{productId:product,quantity:'1'},{productId:product,quantity:'2'}]}))).status).toBe(422);
 expect((await write('/purchases',input({supplierId:randomUUID()}))).body.error.code).toBe('SUPPLIER_INACTIVE');
 expect((await write('/purchases',input({lines:[{productId:randomUUID(),quantity:'1'}]}))).body.error.code).toBe('PRODUCT_NOT_FOUND');
 expect((await write('/purchases',input({lines:[{productId:product,quantity:'1',packId:randomUUID()}]}))).body.error.code).toBe('PACK_NOT_FOUND');
 expect((await write('/purchases',input({lines:[{productId:product,quantity:'99999999999999',packId:pack}]}))).body.error.code).toBe('QUANTITY_OVERFLOW');
 expect(await db.purchaseDocument.count({where:{businessId:business}})).toBe(before);
});
it('reopens and cancels without posting, guards empty locations with drafts, and retains supplier snapshots',async()=>{
 const doc=await draft({locationId:hiddenLocation});
 const archive=()=>request(app).patch(`/api/businesses/${business}/locations/${hiddenLocation}`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:0,active:false});
 expect((await archive()).body.error.code).toBe('LOCATION_IN_USE');
 const pending=await submit(doc);
 const reopened=await write(`/purchases/${doc.id}/status`,{revision:pending.revision,action:'reopen',confirm:true});expect(reopened.body.status).toBe('DRAFT');
 const cancelled=await write(`/purchases/${doc.id}/status`,{revision:reopened.body.revision,action:'cancel',confirm:true});expect(cancelled.body.status).toBe('CANCELLED');
 expect(await db.stockMovement.count({where:{sourceId:doc.id}})).toBe(0);
 expect((await archive()).status).toBe(200);
 await db.supplier.update({where:{id:supplier},data:{name:'Renamed supplier'}});
 expect((await get(`/purchases/${doc.id}`)).body.supplierName).toBe('Food Supplier');
 expect((await get(`/purchases?kind=RECEIPT&supplierId=${supplier}`)).body.total).toBeGreaterThan(0);
});
it('uses approved order costs for cost-blind receiving and prevents order cancellation with open receipts',async()=>{
 const order=await submit(await draft({kind:'ORDER',lines:[{productId:product,quantity:'3',unitCost:'0.4321'}]}));
 const response=await write('/purchases',input({orderId:order.id,lines:[{productId:product,quantity:'1'}]}),staff);
 expect(response.status).toBe(201);expect(response.text).not.toContain('0.4321');
 expect((await get(`/purchases/${response.body.id}`)).body.lines[0].unitCost).toBe('0.4321');
 expect((await write(`/purchases/${order.id}/status`,{revision:order.revision,action:'cancel',confirm:true})).body.error.code).toBe('OPEN_RECEIPTS');
 expect((await write(`/purchases/${response.body.id}/status`,{revision:0,action:'cancel',confirm:true})).status).toBe(200);
 expect((await write(`/purchases/${order.id}/status`,{revision:order.revision,action:'cancel',confirm:true})).status).toBe(200);
});
it('preserves approved order prices when cost-blind staff add receipt lines during draft editing',async()=>{
 const order=await submit(await draft({kind:'ORDER',lines:[{productId:product,quantity:'3',unitCost:'0.4321'},{productId:secondProduct,quantity:'3',unitCost:'0.9876'}]}));
 const response=await write('/purchases',input({orderId:order.id,lines:[{productId:product,quantity:'1'}]}),staff);
 expect(response.status,response.text).toBe(201);
 const saved=await write(`/purchases/${response.body.id}`,{revision:0,documentDate:'2026-11-11',lines:[{productId:product,quantity:'2'},{productId:secondProduct,quantity:'1'}]},staff,'patch');
 expect(saved.status,saved.text).toBe(200);expect(saved.text).not.toContain('unitCost');
 const priced=(await get(`/purchases/${response.body.id}`)).body;
 expect(priced.lines.find((l:{productId:string})=>l.productId===product).unitCost).toBe('0.4321');
 expect(priced.lines.find((l:{productId:string})=>l.productId===secondProduct).unitCost).toBe('0.9876');
 expect(priced.totalValue).toBe('1.85180000');
});
it('blocks archive with stock or open documents, and rechecks supplier, location access and entitlement at posting',async()=>{
 const pending=await submit(await draft());
 const archive=await request(app).patch(`/api/businesses/${business}/locations/${location}`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:0,active:false});
 expect(archive.body.error.code).toBe('LOCATION_IN_USE');
 await db.supplier.update({where:{id:supplier},data:{active:false}});expect((await confirm(pending)).body.error.code).toBe('SUPPLIER_INACTIVE');
 await db.supplier.update({where:{id:supplier},data:{active:true}});
 await db.businessSubscription.update({where:{businessId:business},data:{trialStartedAt:new Date(Date.now()-86400000),trialEndsAt:new Date(Date.now()-1000)}});
 expect((await confirm(pending)).body.error.code).toBe('SUBSCRIPTION_REQUIRED');
 expect((await get(`/purchases/${pending.id}`)).status).toBe(200);
 const completed=await db.purchaseDocument.findFirstOrThrow({where:{businessId:business,status:'COMPLETED'}});
 expect((await confirm(completed)).status).toBe(200);
 await db.locationAssignment.deleteMany({where:{businessId:business}});expect((await get(`/purchases/${pending.id}`,staff)).status).toBe(404);
});

it('plans unlisted items without a location or supplier and posts inventory only on linked receipt confirmation',async()=>{
 await db.businessSubscription.update({where:{businessId:business},data:{trialEndsAt:new Date(Date.now()+86400000)}});
 const proposal={kind:'ORDER',clientKey:randomUUID(),documentDate:'2026-11-20',plannedItems:[{name:'عطور فرنسية',quantity:'10'}]};
 const movementCount=await db.stockMovement.count({where:{businessId:business}});
 const created=await write('/purchases',proposal);
 expect(created.status,created.text).toBe(201);
 expect(created.body).toMatchObject({kind:'ORDER',status:'DRAFT',locationId:null,supplierId:null,notes:'',supplierReference:'',
  lines:[],plannedItems:[{name:'عطور فرنسية',quantity:'10.0000',receivedQuantity:'0.0000'}]});
 const orderId=created.body.id;
 expect((await write('/purchases',proposal)).body.id).toBe(orderId);
 expect((await get(`/purchases/${orderId}`,foreign,other)).status).toBe(404);
 expect((await get(`/purchases/${orderId}`,staff)).status).toBe(404);
 const changed=await write(`/purchases/${orderId}`,{revision:0,documentDate:'2026-11-21',notes:'Optional note',plannedItems:proposal.plannedItems},owner,'patch');
 expect(changed.status,changed.text).toBe(200);
 expect(changed.body).toMatchObject({documentDate:'2026-11-21',notes:'Optional note'});
 const order=await submit(changed.body);
 expect(await db.stockMovement.count({where:{businessId:business}})).toBe(movementCount);
 const plannedItemId=order.plannedItems[0].id;
 const line=(quantity:string)=>({productId:product,plannedItemId,quantity});
 const unrelated=await write('/purchases',input({lines:[line('1')]}));
 expect(unrelated.status).toBe(422);
 const oversized=await write('/purchases',input({orderId,lines:[line('11')]}));
 expect(oversized.body.error.code).toBe('ORDER_QUANTITY_EXCEEDED');
 const receipt=await submit(await draft({orderId,lines:[line('6')]}));
 expect(await db.stockMovement.count({where:{businessId:business}})).toBe(movementCount);
 expect((await confirm(receipt)).status).toBe(200);
 expect((await get(`/purchases/${orderId}`)).body).toMatchObject({status:'PARTIAL',plannedItems:[{receivedQuantity:'6.0000'}]});
 const rest=await submit(await draft({orderId,lines:[line('4')]}));
 expect((await confirm(rest)).status).toBe(200);
 expect((await get(`/purchases/${orderId}`)).body).toMatchObject({status:'RECEIVED',plannedItems:[{receivedQuantity:'10.0000'}]});
 expect(await db.stockMovement.count({where:{businessId:business}})).toBe(movementCount+2);
});

const receiveDirect=(doc:any,who=owner,b=business)=>write(`/purchases/${doc.id}/status`,{revision:doc.revision,action:'receive',confirm:true},who,'post',b);
it('receives a reviewed draft atomically, records its approver and safely replays concurrent requests',async()=>{
 const doc=await draft({lines:[{productId:product,quantity:'2.5',unitCost:'1.2345'},{productId:secondProduct,quantity:'3',unitCost:'2'}]});
 const before=await db.stockBalance.findFirstOrThrow({where:{businessId:business,locationId:location,productId:product}});
 const result=await Promise.all([receiveDirect(doc),receiveDirect(doc)]);
 expect(result.map(r=>r.status)).toEqual([200,200]);
 expect(result[0]!.body).toMatchObject({status:'COMPLETED',revision:1,completedName:owner.user.name});
 expect(await db.stockMovement.count({where:{businessId:business,sourceId:doc.id}})).toBe(2);
 const after=await db.stockBalance.findFirstOrThrow({where:{id:before.id}});
 expect(after.onHand.minus(before.onHand).toFixed(4)).toBe('2.5000');
 expect(await db.authAudit.count({where:{businessId:business,targetId:doc.id,action:'purchase.status_changed'}})).toBe(1);
 expect((await db.authAudit.findFirstOrThrow({where:{targetId:doc.id,action:'purchase.status_changed'}})).changes).toEqual({from:'DRAFT',to:'COMPLETED'});
 expect((await receiveDirect(doc)).status).toBe(200);
 expect((await write(`/purchases/${doc.id}`,{revision:1,documentDate:'2026-11-23',notes:'Cannot edit',lines:[{productId:product,quantity:'1'}]},owner,'patch')).body.error.code).toBe('DOCUMENT_STATE');
});
it('preserves receiving approval permissions, location scope and tenant isolation on direct receiving and replay',async()=>{
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:staff.user.id}}});
 await db.locationAssignment.create({data:{businessId:business,locationId:location,membershipId:member.id}});
 const doc=await draft();
 expect((await receiveDirect(doc,staff)).status).toBe(403);
 expect((await receiveDirect(doc,admin)).status).toBe(403);
 expect((await receiveDirect(doc,foreign,other)).status).toBe(404);
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'receiving.confirm':true,'receiving.create':false}}});
 expect((await receiveDirect(doc,staff)).status).toBe(403);
 // An approver without preparation permission can still approve a submitted receipt.
 const pending=await submit(doc);
 expect((await confirm(pending,staff)).status).toBe(200);
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'receiving.confirm':true}}});
 const direct=await draft();
 const result=await receiveDirect(direct,staff);expect(result.status,result.text).toBe(200);expect(result.text).not.toContain('unitCost');
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{}}});
 expect((await receiveDirect(direct,staff)).status).toBe(403);
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'receiving.confirm':true}}});
 await db.location.update({where:{id:hiddenLocation},data:{archivedAt:null}});
 const hidden=await draft({locationId:hiddenLocation});expect((await receiveDirect(hidden,staff)).status).toBe(404);
 await db.locationAssignment.deleteMany({where:{membershipId:member.id}});
 expect((await receiveDirect(direct,staff)).status).toBe(404);
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{}}});
});
it('rejects stale reviews and wrong states without posting stock',async()=>{
 const doc=await draft();
 const edited=await write(`/purchases/${doc.id}`,{revision:doc.revision,documentDate:'2026-11-23',notes:'Changed since review',lines:[{productId:product,quantity:'1'}]},owner,'patch');expect(edited.status,edited.text).toBe(200);
 expect((await receiveDirect(doc)).body.error.code).toBe('REVISION_CONFLICT');
 const pending=await submit(edited.body);
 expect((await receiveDirect(pending)).body.error.code).toBe('DOCUMENT_STATE');
 const order=await draft({kind:'ORDER'});expect((await receiveDirect(order)).body.error.code).toBe('DOCUMENT_STATE');
 const cancelled=await draft();const cancel=await write(`/purchases/${cancelled.id}/status`,{revision:cancelled.revision,action:'cancel',confirm:true});
 expect((await receiveDirect(cancel.body)).body.error.code).toBe('DOCUMENT_STATE');
 expect(await db.stockMovement.count({where:{sourceId:{in:[doc.id,order.id,cancelled.id]}}})).toBe(0);
 expect((await write(`/purchases/${doc.id}/status`,{revision:pending.revision,action:'receive'})).status).toBe(422);
});
it('revalidates active records and subscription before direct receiving, leaving failed drafts untouched',async()=>{
 const doc=await draft();
 await db.supplier.update({where:{id:supplier},data:{active:false}});
 try{expect((await receiveDirect(doc)).body.error.code).toBe('SUPPLIER_INACTIVE');}finally{await db.supplier.update({where:{id:supplier},data:{active:true}});}
 await db.product.update({where:{id:product},data:{active:false}});
 try{expect((await receiveDirect(doc)).body.error.code).toBe('PRODUCT_INACTIVE');}finally{await db.product.update({where:{id:product},data:{active:true}});}
 await db.location.update({where:{id:location},data:{archivedAt:new Date()}});
 try{expect((await receiveDirect(doc)).body.error.code).toBe('LOCATION_ARCHIVED');}finally{await db.location.update({where:{id:location},data:{archivedAt:null}});}
 await db.businessSubscription.update({where:{businessId:business},data:{trialEndsAt:new Date(Date.now()-1000)}});
 try{expect((await receiveDirect(doc)).body.error.code).toBe('SUBSCRIPTION_REQUIRED');}finally{await db.businessSubscription.update({where:{businessId:business},data:{trialEndsAt:new Date(Date.now()+86400000)}});}
 expect((await get(`/purchases/${doc.id}`)).body).toMatchObject({status:'DRAFT',revision:0});
 expect(await db.stockMovement.count({where:{sourceId:doc.id}})).toBe(0);
 expect((await receiveDirect(doc)).status).toBe(200);
});
it('updates linked order quantities on direct receiving and rejects concurrent over-receiving',async()=>{
 const order=await submit(await draft({kind:'ORDER',lines:[{productId:product,quantity:'5'}]}));
 const a=await draft({orderId:order.id,lines:[{productId:product,quantity:'4'}]});
 const b=await draft({orderId:order.id,lines:[{productId:product,quantity:'4'}]});
 const result=await Promise.all([receiveDirect(a),receiveDirect(b)]);
 expect(result.map(r=>r.status).sort()).toEqual([200,409]);
 expect(result.find(r=>r.status===409)!.body.error.code).toBe('ORDER_QUANTITY_EXCEEDED');
 expect((await get(`/purchases/${order.id}`)).body).toMatchObject({status:'PARTIAL',lines:[{receivedQuantity:'4.0000'}]});
 expect(await db.stockMovement.count({where:{sourceId:{in:[a.id,b.id]}}})).toBe(1);
 const rest=await draft({orderId:order.id,lines:[{productId:product,quantity:'1'}]});
 expect((await receiveDirect(rest)).status).toBe(200);
 expect((await get(`/purchases/${order.id}`)).body.status).toBe('RECEIVED');
});
it('rejects supplierless credit on creation, editing, submission and posting including old drafts',async()=>{
 for(const paymentTerms of ['CREDIT',undefined]){
  const result=await write('/purchases',input({supplierId:null,paymentTerms}));
  expect(result.status).toBe(422);
  expect(result.body.error.code).toBe('CREDIT_SUPPLIER_REQUIRED');
 }
 const doc=await draft({supplierId:null,paymentTerms:'CASH'});
 const path='/purchases/'+doc.id;
 const patch={revision:0,documentDate:doc.documentDate,lines:input().lines,paymentTerms:'CREDIT'};
 expect((await write(path,patch,owner,'patch')).body.error.code).toBe('CREDIT_SUPPLIER_REQUIRED');
 await db.purchaseDocument.update({where:{id:doc.id},data:{paymentTerms:'CREDIT'}});
 for(const action of ['submit','receive','confirm']){
  const result=await write(path+'/status',{revision:0,confirm:true,action});
  expect(result.body.error.code).toBe('CREDIT_SUPPLIER_REQUIRED');
 }
 expect(await db.stockMovement.count({where:{businessId:business,sourceId:doc.id}})).toBe(0);
 expect((await write(path,{...patch,supplierId:randomUUID()},owner,'patch')).body.error.code).toBe('SUPPLIER_INACTIVE');
 const corrected=await write(path,{...patch,supplierId:supplier},owner,'patch');
 expect(corrected.body).toMatchObject({supplierId:supplier,paymentTerms:'CREDIT'});
 expect((await receiveDirect(corrected.body)).status).toBe(200);
});
it('receives cash goods without a supplier, preserving review and stock posting',async()=>{
 const doc=await draft({supplierId:null,paymentTerms:'CASH'});
 expect(doc.supplierId).toBeNull();expect(doc.supplierName).toBe('');
 const edited=await write(`/purchases/${doc.id}`,{revision:doc.revision,documentDate:'2026-11-11',lines:[{productId:product,quantity:'2',unitCost:'1.2345'}]},owner,'patch');
 expect(edited.status,edited.text).toBe(200);
 const pending=await submit(edited.body),posted=await confirm(pending);
 expect(posted.status,posted.text).toBe(200);expect(posted.body.status).toBe('COMPLETED');
 expect(await db.stockMovement.count({where:{businessId:business,sourceId:doc.id,type:'PURCHASE_RECEIPT'}})).toBe(1);
 const withoutField=await draft({supplierId:undefined,paymentTerms:'CASH'});expect(withoutField.supplierId).toBeNull();
 const invalid=await write('/purchases',input({supplierId:randomUUID()}));expect(invalid.status).toBe(409);
});
it('shows exact document values and totals completed receipts across pages within the permitted supplier and location scope',async()=>{
 const vendor=await db.supplier.create({data:{businessId:business,code:'HISTORY',name:'History supplier'}});
 const first=await draft({supplierId:vendor.id,lines:[{productId:product,quantity:'2',packId:pack,unitCost:'0.1001'},{productId:secondProduct,quantity:'1',unitCost:'0.02'}]});
 expect((await receiveDirect(first)).status).toBe(200);
 const second=await draft({supplierId:vendor.id,locationId:hiddenLocation});
 await db.purchaseDocument.update({where:{id:second.id},data:{currency:'AED'}});
 expect((await receiveDirect(second)).status).toBe(200);
 const cancelled=await draft({supplierId:vendor.id});
 expect((await write(`/purchases/${cancelled.id}/status`,{revision:0,action:'cancel',confirm:true})).status).toBe(200);
 await draft({supplierId:vendor.id,kind:'ORDER'});
 const plan=await write('/purchases',{kind:'ORDER',clientKey:randomUUID(),documentDate:'2026-11-20',supplierId:vendor.id,plannedItems:[{name:'Unpriced item',quantity:'2'}]});
 expect(plan.status).toBe(201);
 const path=`/purchases?kind=ALL&includeValues=true&supplierId=${vendor.id}`;
 const result=await get(path);
 expect(result.status,result.text).toBe(200);
 expect(result.body.items.find((row:{id:string})=>row.id===first.id)).toMatchObject({totalValue:first.totalValue,currency:'USD'});
 expect(result.body.items.find((row:{id:string})=>row.id===cancelled.id)).toMatchObject({totalValue:cancelled.totalValue,status:'CANCELLED'});
 expect(result.body.items.find((row:{id:string})=>row.id===plan.body.id)).not.toHaveProperty('totalValue');
 const usd={currency:'USD',value:'2.42240000'};
 expect(result.body.purchaseTotals).toEqual([{currency:'AED',value:'6.17250000'},usd]);
 expect((await get(path+'&page=2')).body).toMatchObject({items:[],purchaseTotals:result.body.purchaseTotals});
 expect((await get(path+'&locationId='+location)).body.purchaseTotals).toEqual([usd]);
 const restricted=await actor('WAREHOUSE_STAFF');
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:restricted.user.id}}});
 await db.locationAssignment.create({data:{businessId:business,locationId:location,membershipId:member.id}});
 const blind=await get(path,restricted);
 expect(blind.status).toBe(200);
 expect(blind.text).not.toMatch(/purchaseTotals|totalValue|unitCost/);
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'catalogue.cost':true}}});
 expect((await get(path,restricted)).body.purchaseTotals).toEqual([usd]);
 expect((await get(path,foreign,other)).body).toMatchObject({items:[],purchaseTotals:[{currency:'USD',value:'0.00000000'}]});
});
it('all operation types includes both orders and receipts without crossing tenants',async()=>{
 const receipt=await draft(),order=await draft({kind:'ORDER'});
 const all=await get('/purchases?kind=ALL');expect(all.status,all.text).toBe(200);
 expect(all.body.items.some((row:any)=>row.id===receipt.id)).toBe(true);
 expect(all.body.items.some((row:any)=>row.id===order.id)).toBe(true);
 expect(all.body.items.every((row:any)=>row.businessId===business)).toBe(true);
 const receipts=await get('/purchases?kind=RECEIPT');expect(receipts.body.items.every((row:any)=>row.kind==='RECEIPT')).toBe(true);
});

it('values all on-hand stock in the selected location across pages and product searches',async()=>{
 const site=await db.location.create({data:{businessId:business,name:'Valuation test',code:'STOCK-VALUE',kind:'SHOP'}});
 const path='/inventory?view=balances&locationId='+site.id;
 expect((await get(path)).body.stockValuation).toEqual({currency:'USD',total:'0'});
 const products=Array.from({length:26},(_,i)=>({id:randomUUID(),businessId:business,sku:'VALUE-'+i,name:'Value '+String(i).padStart(2,'0'),unit:'PIECE',purchasePrice:'2.01',sellingPrice:'10'}));
 await db.product.createMany({data:products});
 await db.stockBalance.createMany({data:products.map(p=>({businessId:business,locationId:site.id,productId:p.id,onHand:'0.5',reserved:'0.1'}))});
 await db.stockBalance.create({data:{businessId:business,locationId:hiddenLocation,productId:products[0]!.id,onHand:'10'}});
 for(const suffix of ['','&page=2','&search=VALUE-25','&search=absent']){
  const result=await get(path+suffix);
  expect(result.status,result.text).toBe(200);
  expect(result.body.stockValuation).toEqual({currency:'USD',total:'26.26'});
  expect(result.body.items.every((r:{stockValue:string;unitCost:string})=>r.stockValue==='1.01'&&Number(r.unitCost)===2.01)).toBe(true);
 }
 // This search spans more than one page of candidate products.
 const broad=await get(path+'&search=value-&page=2');
 expect(broad.body).toMatchObject({total:26,items:[{productId:products[25]!.id}]});
 expect((await get(path+'&search=value-&page=3')).body).toMatchObject({total:26,items:[]});
 const [item]=(await get(path+'&page=2')).body.items;
 const update=()=>request(app).patch(`/api/businesses/${business}/products/${item.productId}`)
  .set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token))
  .send({revision:item.product.revision,purchasePrice:'4.5000'});
 expect((await update()).status).toBe(200);
 expect((await update()).status).toBe(409);
 const refreshed=await get(path+'&page=2');
 expect(refreshed.body.items).toHaveLength(1);
 expect(refreshed.body.items[0]).toMatchObject({unitCost:'4.5000',stockValue:'2.25'});
 expect(refreshed.body.stockValuation.total).toBe('27.50');
 expect((await get(path,foreign,other)).status).toBe(404);
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:staff.user.id}}});
 await db.locationAssignment.create({data:{businessId:business,locationId:site.id,membershipId:member.id}});
 const restricted=await get(path,staff);
 expect(restricted.status).toBe(200);
 expect(restricted.body).not.toHaveProperty('stockValuation');
 expect(restricted.text).not.toContain('"stockValue"');
 expect(restricted.text).not.toContain('"unitCost"');
});
it('posts bulk FIFO receipts exactly once and rolls back every line on balance overflow',async()=>{
 const makeProduct=(sku:string)=>db.product.create({data:{businessId:business,sku,name:sku,unit:'PIECE',purchasePrice:'0',sellingPrice:'0'}});
 const [a,b]=await Promise.all([makeProduct('BULK-FIFO-A'),makeProduct('BULK-FIFO-B')]);
 const old=await db.business.findUniqueOrThrow({where:{id:business}});
 await db.business.update({where:{id:business},data:{fifoStartedAt:new Date()}});
 const receive=(doc:any)=>write('/purchases/'+doc.id+'/status',{revision:doc.revision,action:'receive',confirm:true});
 try{
  const doc=await draft({lines:[{productId:a.id,quantity:'3',unitCost:'1.2345'},{productId:b.id,quantity:'2',unitCost:'0.50'}]});
  expect((await receive(doc)).status).toBe(200);expect((await receive(doc)).status).toBe(200);
  const layers=await db.fifoLayer.findMany({where:{businessId:business,productId:{in:[a.id,b.id]}},orderBy:{totalCost:'desc'}});
  expect(layers.map(l=>[l.remaining.toString(),l.totalCost.toFixed(2)])).toEqual([['3','3.70'],['2','1.00']]);
  const moves=await db.stockMovement.findMany({where:{businessId:business,sourceId:doc.id},orderBy:{costAmount:'desc'}});
  expect(moves.map(m=>m.costAmount?.toFixed(2))).toEqual(['3.70','1.00']);
  await db.stockBalance.update({where:{businessId_locationId_productId:{businessId:business,locationId:location,productId:a.id}},data:{reserved:'1'}});
  const excess=await draft({lines:[{productId:b.id,quantity:'5'},{productId:a.id,quantity:'99999999999999'}]});
  const rejected=await receive(excess);expect(rejected.body.error.code).toBe('QUANTITY_OVERFLOW');
  const stocks=await db.stockBalance.findMany({where:{businessId:business,productId:{in:[a.id,b.id]}},orderBy:{onHand:'desc'}});
  expect(stocks.map(s=>[s.onHand.toString(),s.reserved.toString()])).toEqual([['3','1'],['2','0']]);
  expect(await db.stockMovement.count({where:{sourceId:excess.id}})).toBe(0);
  expect(await db.fifoLayer.count({where:{businessId:business,productId:{in:[a.id,b.id]}}})).toBe(2);
 }finally{
  await db.fifoLayer.deleteMany({where:{businessId:business,productId:{in:[a.id,b.id]}}});
  await db.business.update({where:{id:business},data:{fifoStartedAt:old.fifoStartedAt}});
 }
});
it('checks the sum of rounded order prices before approving a linked receipt',async()=>{
 const lines=[product,secondProduct].map(productId=>({productId,quantity:'1'}));
 const order=await submit(await draft({kind:'ORDER',lines:lines.map(line=>({...line,unitCost:'49999999999999.995'}))}));
 const receipt=await draft({orderId:order.id,lines});
 // The raw sum fits. Rounding each half-cent to a full cent puts the invoice over the limit.
 expect(receipt).toMatchObject({totalValue:'99999999999999.99000000',invoiceTotal:'100000000000000.0000'});
 const pending=await submit(receipt);
 const rejected=await confirm(pending);
 expect(rejected.status).toBe(422);
 expect(rejected.body.error.code).toBe('MONEY_OVERFLOW');
 expect((await get('/purchases/'+receipt.id)).body).toMatchObject({status:'PENDING',revision:pending.revision});
 expect((await get('/purchases/'+order.id)).body).toMatchObject({
  status:'OPEN',revision:order.revision,lines:[{receivedQuantity:'0.0000'},{receivedQuantity:'0.0000'}],
 });
 const where={businessId:business,sourceId:receipt.id};
 expect(await db.stockMovement.count({where})).toBe(0);
 expect(await db.journalEntry.count({where})).toBe(0);

 // Correcting one line brings the invoice to the largest payable USD amount.
 const path='/purchases/'+receipt.id;
 const reopened=await write(path+'/status',{revision:pending.revision,action:'reopen',confirm:true});
 expect(reopened.status).toBe(200);
 const edited=await write(path,{revision:reopened.body.revision,documentDate:receipt.documentDate,
  lines:[{productId:product,quantity:'1',unitCost:'49999999999999.9949'},{productId:secondProduct,quantity:'1'}],
 },owner,'patch');
 expect(edited.status).toBe(200);
 const approved=await confirm(await submit(edited.body));
 expect(approved.status,approved.text).toBe(200);
 expect(approved.body.invoiceTotal).toBe('99999999999999.9900');
 expect((await get('/purchases/'+order.id)).body.status).toBe('RECEIVED');
 expect(await db.stockMovement.count({where})).toBe(2);
 expect(await db.journalEntry.count({where})).toBe(1);
});

it('keeps credit outstanding and settles a cash receipt once, only at confirmation',async()=>{
 const credit=await draft({paymentTerms:'CREDIT'});
 expect((await receiveDirect(credit)).body.paymentTerms).toBe('CREDIT');
 const balance=(id:string)=>auth.transaction(tx=>supplierBalance(tx,business,id));
 expect((await balance(credit.id)).outstanding).toBe(61700n);
 const receipt=await draft({paymentTerms:'CREDIT'});
 const edited=await write('/purchases/'+receipt.id,{revision:receipt.revision,documentDate:receipt.documentDate,
  lines:input().lines,paymentTerms:'CASH'},owner,'patch');
 expect(edited.body.paymentTerms).toBe('CASH');
 const pending=await submit(edited.body);
 const where={businessId:business,sourceId:receipt.id};
 expect(await db.moneyEntry.count({where})).toBe(0);
 for(const result of await Promise.all([confirm(pending),confirm(pending)]))expect(result.status,result.text).toBe(200);
 expect(await db.moneyEntry.findMany({where})).toMatchObject([{kind:'SUPPLIER_PAYMENT',method:'CASH'}]);
 expect(await balance(receipt.id)).toMatchObject({outstanding:0n,paid:61700n});
});
it('rolls stock and journal back when the cash settlement fails',async()=>{
 const receipt=await draft({paymentTerms:'CASH'});
 await db.purchaseDocument.update({where:{id:receipt.id},data:{currency:'AED'}});
 expect((await receiveDirect(receipt)).body.error.code).toBe('PAYMENT_CURRENCY_MISMATCH');
 const where={businessId:business,sourceId:receipt.id};
 expect(await db.stockMovement.count({where})).toBe(0);
 expect(await db.journalEntry.count({where})).toBe(0);
 expect((await get('/purchases/'+receipt.id)).body.status).toBe('DRAFT');
});

it('receives credit stock once without cash and settles only the remaining supplier debt',async()=>{
 const stock=async()=>Number((await db.stockBalance.findFirst({where:{businessId:business,locationId:location,productId:product}}))?.onHand??0);
 const before=await stock();
 const receipt=await draft({paymentTerms:'CREDIT',lines:[{productId:product,quantity:'144',unitCost:'0.52'}]});
 const where={businessId:business,sourceId:receipt.id};
 expect((await get('/purchases/'+receipt.id)).body).toMatchObject({status:'DRAFT',supplierId:supplier,paymentTerms:'CREDIT',invoiceTotal:'74.8800'});
 expect(await stock()).toBe(before);
 for(const response of await Promise.all([receiveDirect(receipt),receiveDirect(receipt)])){
  expect(response.status,response.text).toBe(200);
  expect(response.body).toMatchObject({status:'COMPLETED',paymentTerms:'CREDIT'});
 }
 expect(await stock()).toBe(before+144);
 expect(await db.stockMovement.count({where})).toBe(1);
 expect(await db.moneyEntry.count({where})).toBe(0);
 const entry=await db.journalEntry.findFirstOrThrow({where,include:{lines:true}});
 expect(entry.lines.some(line=>line.purpose==='cash')).toBe(false);
 expect(entry.lines.find(line=>line.purpose==='supplier')?.amount.toFixed(2)).toBe('-74.88');
 const root='/api/businesses/'+business+'/workflows';
 const balance=async()=> (await request(app).get(root+'/balances/'+receipt.id+'?kind=SUPPLIER').set('Cookie',cookie(owner)).expect(200)).body;
 const pay=(amount:string)=>request(app).post(root+'/payments').set('Cookie',cookie(owner)).set('Origin',settings.appOrigin)
  .set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({clientKey:randomUUID(),locationId:location,sourceId:receipt.id,
   kind:'SUPPLIER_PAYMENT',method:'CASH',amount,reason:'Pay credit receipt',confirm:true});
 expect(await balance()).toMatchObject({paid:'0.0000',outstanding:'74.8800'});
 await pay('20').expect(201);
 expect(await balance()).toMatchObject({paid:'20.0000',outstanding:'54.8800'});
 expect((await pay('54.89')).body.error.code).toBe('PAYMENT_EXCEEDS_BALANCE');
 await pay('54.88').expect(201);
 expect(await balance()).toMatchObject({paid:'74.8800',outstanding:'0.0000'});
 expect(await db.moneyEntry.count({where})).toBe(2);
 expect(await stock()).toBe(before+144);
});

it('corrects units with previews, drafts and posted stock while preserving quantities and receipt snapshots',async()=>{
 const item=await db.product.create({data:{businessId:business,sku:'COFFEE',name:'Coffee',unit:'PIECE',purchasePrice:'0.07',sellingPrice:'0'}});
 const root='/api/businesses/'+business;
 const patch=(revision:number,unit:string,name='Coffee')=>request(app).patch(root+'/products/'+item.id)
  .set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token))
  .send({revision,unit,name});
 const preview=await request(app).post(root+'/workflows/migration/preview')
  .set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token))
  .send({clientKey:randomUUID(),locationId:location,reason:'Initial quantity',rows:[{sku:item.sku,quantity:'3'}]})
  .expect(201);
 try {
  expect((await patch(0,'GRAM').expect(200)).body.unit).toBe('GRAM');
  const stale=await request(app).post(root+'/workflows/migration/'+preview.body.id+'/confirm')
   .set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token))
   .send({confirm:true}).expect(409);
  expect(stale.body.error.code).toBe('COUNT_STALE');
 } finally {
  await db.migrationPreview.delete({where:{id:preview.body.id}});
 }
 const receipt=await draft({paymentTerms:'CREDIT',lines:[{productId:item.id,quantity:'10'}]});
 expect(receipt.lines[0].unit).toBe('GRAM');
 expect((await patch(1,'KG','Fresh coffee').expect(200)).body).toMatchObject({name:'Fresh coffee',unit:'KG',revision:2});
 expect((await get('/purchases/'+receipt.id)).body.lines[0].unit).toBe('GRAM');
 expect((await receiveDirect(receipt)).body.error.code).toBe('RECEIPT_UNIT_CHANGED');
 const reviewed=await write('/purchases/'+receipt.id,{revision:0,documentDate:receipt.documentDate,
  lines:[{productId:item.id,quantity:'10',unit:'KG'}]},owner,'patch');
 expect((await receiveDirect(reviewed.body)).status).toBe(200);
 expect((await patch(2,'PIECE').expect(200)).body.unit).toBe('PIECE');
 const balance=await db.stockBalance.findFirstOrThrow({where:{businessId:business,productId:item.id,locationId:location}});
 expect(balance.onHand.toFixed(4)).toBe('10.0000');
 const next=await draft({paymentTerms:'CREDIT',lines:[{productId:item.id,quantity:'1'}]});
 expect(next.lines[0].unit).toBe('PIECE');
 expect((await get('/purchases/'+receipt.id)).body.lines[0]).toMatchObject({unit:'KG',baseQuantity:'10.0000'});
});

it('allocates invoice discounts, keeps original quotes on edits and posts only the net cost',async()=>{
 const make=(sku:string)=>db.product.create({data:{businessId:business,sku,name:sku,unit:'GRAM',purchasePrice:'0.06',sellingPrice:'1'}});
 const a=await make('DISCOUNT-A'),b=await make('DISCOUNT-B');
 const lines=[{productId:a.id,quantity:'250',unitCost:'0.06'},{productId:b.id,quantity:'1',unitCost:'5'}];
 for(const discount of ['20.01','-1','0.001'])expect((await write('/purchases',input({discount,lines}))).status).toBe(422);
 const d=await draft({discount:'4',lines,paymentTerms:'CREDIT'});
 expect(d).toMatchObject({discount:'4.0000',invoiceTotal:'16.0000'});
 expect(d.lines).toEqual(expect.arrayContaining([
  expect.objectContaining({productId:a.id,unitCost:'0.0480',originalUnitCost:'0.0600',lineTotal:'12.00000000'}),
  expect.objectContaining({productId:b.id,unitCost:'4.0000',lineTotal:'4.00000000'}),
 ]));
 const edit=await write('/purchases/'+d.id,{revision:0,documentDate:d.documentDate,lines:lines.map(({productId,quantity})=>({productId,quantity}))},owner,'patch');
 expect(edit.body).toMatchObject({discount:'4.0000',invoiceTotal:'16.0000'});
 expect((await receiveDirect(edit.body)).status).toBe(200);
 const saved=await db.product.findUniqueOrThrow({where:{id:a.id}});
 expect(saved.purchasePrice.toFixed(4)).toBe('0.0600');
 const balance=()=>db.stockBalance.findFirstOrThrow({where:{businessId:business,locationId:location,productId:a.id}});
 expect((await balance()).carryingValue?.toFixed(4)).toBe('12.0000');
 expect(saved.sellingPrice.toFixed(4)).toBe('1.0000');
 const history=await get('/purchases?includeValues=true');
 expect(history.body.items.find((r:{id:string})=>r.id===d.id).invoiceTotal).toBe('16.0000');
 const free=await draft({discount:'20',lines,paymentTerms:'CASH'});
 expect(free.invoiceTotal).toBe('0.0000');
 const clear=await write('/purchases/'+free.id,{revision:0,documentDate:free.documentDate,discount:'0',lines:lines.map(({productId,quantity})=>({productId,quantity}))},owner,'patch');
 expect(clear.body).toMatchObject({discount:'0.0000',invoiceTotal:'20.0000'});
 const restock=await draft({discount:'6',lines:[lines[0]],paymentTerms:'CREDIT'});
 expect((await receiveDirect(restock)).status).toBe(200);
 expect((await balance()).carryingValue?.toFixed(4)).toBe('21.0000');
});

it('keeps a one-cent adjustment exact across FIFO, cash and invoice totals',async()=>{
 const item=await db.product.create({data:{businessId:business,sku:'DISCOUNT-C',name:'DISCOUNT-C',unit:'GRAM',purchasePrice:'1',sellingPrice:'2'}});
 await db.business.update({where:{id:business},data:{fifoStartedAt:new Date()}});
 try{
  const d=await draft({discount:'0.01',paymentTerms:'CASH',lines:[{productId:item.id,quantity:'1000',unitCost:'0.05'}]});
  expect(d.invoiceTotal).toBe('49.9900');
  const result=await receiveDirect(d);
  expect(result.status,result.text).toBe(200);
  expect((await db.moneyEntry.findFirstOrThrow({where:{businessId:business,sourceId:d.id}})).amount.toFixed(4)).toBe('49.9900');
  expect((await db.fifoLayer.findFirstOrThrow({where:{businessId:business,productId:item.id}})).totalCost.toFixed(4)).toBe('49.9900');
 }finally{
  await db.fifoLayer.deleteMany({where:{businessId:business,productId:item.id}});
  await db.business.update({where:{id:business},data:{fifoStartedAt:null}});
 }
});

it.each([false,true])('removes every balance atomically, writes off actual cost and keeps posted receipts (FIFO %s)',async fifo=>{
 const item=await db.product.create({data:{businessId:business,sku:'DELETE-'+Number(fifo),name:'Delete stock '+fifo,unit:'GRAM',purchasePrice:'9',sellingPrice:'10'}});
 const where={businessId:business,productId:item.id};
 const remove=(who=owner,onHand='253.5')=>request(app).delete('/api/businesses/'+business+'/products/'+item.id)
  .set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token))
  .send({confirm:true,revision:0,onHand});
 const line={productId:item.id,quantity:'250',unitCost:'0.06'};
 if(fifo)await db.business.update({where:{id:business},data:{fifoStartedAt:new Date()}});
 try{
  const receipt=await draft({lines:[line],discount:'3',paymentTerms:'CREDIT'});
  expect((await receiveDirect(receipt)).status).toBe(200);
  const next=await draft({lines:[{...line,quantity:'3.5',unitCost:'2'}],paymentTerms:'CREDIT',locationId:hiddenLocation});
  expect((await receiveDirect(next)).status).toBe(200);
  const pending=await draft({lines:[line],paymentTerms:'CREDIT'});
  expect((await remove(staff)).status).toBe(403);
  expect((await remove(owner,'250')).body.error.code).toBe('REVISION_CONFLICT');
  await db.stockBalance.updateMany({where:{...where,locationId:hiddenLocation},data:{reserved:1}});
  expect((await remove()).body.error.code).toBe('PRODUCT_STOCK_COMMITTED');
  await db.stockBalance.updateMany({where,data:{reserved:0}});
  await db.business.update({where:{id:business},data:{booksClosedThrough:'2099-12-31'}});
  expect((await remove()).body.error.code).toBe('PERIOD_CLOSED');
  await db.business.update({where:{id:business},data:{booksClosedThrough:null}});
  expect(await db.stockBalance.count({where})).toBe(2);
  expect(await db.stockMovement.count({where:{...where,type:'PRODUCT_DELETED'}})).toBe(0);
  const [a,b]=await Promise.all([remove(),remove()]);
  expect(a.status,a.text).toBe(200);expect(b.body).toEqual(a.body);
  expect((await receiveDirect(pending)).body.error.code).toBe('PRODUCT_INACTIVE');
  expect((await get('/purchases/'+receipt.id)).body).toMatchObject({status:'COMPLETED',invoiceTotal:'12.0000'});
  expect(await db.stockBalance.count({where})).toBe(0);
  const movements=await db.stockMovement.findMany({where:{...where,type:'PRODUCT_DELETED'}});
  // The discounted receipt carries its exact net cost. The undiscounted one
  // uses the shop's costing method (3.5 × receipt cost 2 or catalogue cost 9).
  const secondCost=fifo?'7.0000':'31.5000';
  expect(movements.map(m=>m.costAmount!.toFixed(4)).sort()).toEqual(['12.0000',secondCost]);
  const entries=await db.journalEntry.findMany({where:{businessId:business,source:'PRODUCT_DELETED',sourceId:{in:movements.map(m=>m.sourceId)}},include:{lines:true}});
  expect(entries).toHaveLength(2);
  expect(entries.map(e=>e.lines.find(l=>l.purpose==='inventory')!.amount.toFixed(4)).sort()).toEqual(['-12.0000','-'+secondCost]);
  for(const locationId of [location,hiddenLocation]){
   const all=await db.stockMovement.aggregate({where:{...where,locationId},_sum:{quantity:true}});
   expect(all._sum.quantity?.toString()).toBe('0');
  }
  expect(await db.fifoLayer.count({where:{...where,remaining:{gt:0}}})).toBe(0);
  await expect(auth.transaction(tx=>postStock(tx,{...where,locationId:location,delta:'1',unitCost:'2',type:'CUSTOMER_RETURN',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'stale return',actorId:owner.user.id,notes:''}))).rejects.toMatchObject({code:'PRODUCT_DELETED'});
  expect(await db.stockBalance.count({where})).toBe(0);
 }finally{
  await db.fifoLayer.deleteMany({where});
  await db.business.update({where:{id:business},data:{fifoStartedAt:null,booksClosedThrough:null}});
 }
});
