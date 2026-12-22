import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, afterAll, it, expect } from 'vitest';
import request from 'supertest';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService, type AuthContext } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { csrfFor, encrypt, passwordHash } from '../src/auth/crypto.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!new URL(url).pathname.endsWith('_test'))throw new Error('Dedicated TEST_DATABASE_URL required');
const db=createDatabase(url),settings=readAuthSettings({AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3000'}),auth=new AuthService(db,settings);
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
const ids:string[]=[],bids:string[]=[];
let owner:AuthContext,staff:AuthContext,manager:AuthContext,admin:AuthContext,foreign:AuthContext,business:string,other:string,planId:string,hash:string,productId:string;
async function actor(role:'OWNER'|'CASHIER'|'OPERATIONS_MANAGER'|'SUPER_ADMIN',tenant=business){
 const id=randomUUID();ids.push(id);const user=await db.authUser.create({data:{id,name:'Catalogue tester',email:`${id}@example.test`,passwordHash:hash,emailVerifiedAt:new Date(),platformRole:role==='SUPER_ADMIN'?'SUPER_ADMIN':'USER',mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}});
 if(role!=='SUPER_ADMIN')await db.membership.create({data:{businessId:tenant,userId:id,role}});
 return auth.transaction(tx=>auth.makeSession(tx,user,true));
}
const cookie=(ctx:AuthContext)=>`pl_session=${ctx.token}`;
const get=(path='',who=owner,b=business)=>request(app).get(`/api/businesses/${b}/products${path}`).set('Cookie',cookie(who));
const write=(path:string,body:object,who=owner,method:'post'|'patch'|'put'|'delete'='post',b=business)=>request(app)[method](`/api/businesses/${b}/products${path}`).set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token)).send(body);
const input=(sku='SKU-01',barcodes=['001234567890'])=>({sku,name:sku==='SKU-01'?'Milk one litre':'Milk '+sku,unit:'LITRE',purchasePrice:'1.2345',sellingPrice:'2.5000',minimumStock:'3.2500',barcodes});
beforeAll(async()=>{
 hash=await passwordHash('Catalogue test password 412!');business=(await db.business.create({data:{name:'Catalogue tenant'}})).id;other=(await db.business.create({data:{name:'Other tenant'}})).id;bids.push(business,other);
 owner=await actor('OWNER');staff=await actor('CASHIER');manager=await actor('OPERATIONS_MANAGER');admin=await actor('SUPER_ADMIN');foreign=await actor('OWNER',other);
 planId=(await db.billingPlan.create({data:{code:`catalogue-${randomUUID()}`,name:'Catalogue test',nameAr:'اختبار',trialDays:14,maxMembers:10,maxWarehouses:1,maxShops:1}})).id;
});
afterAll(async()=>{await db.productPack.deleteMany({where:{businessId:{in:bids}}});await db.productBarcode.deleteMany({where:{businessId:{in:bids}}});await db.product.deleteMany({where:{businessId:{in:bids}}});await db.authAudit.deleteMany({where:{businessId:{in:bids}}});await db.business.deleteMany({where:{id:{in:bids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});await db.billingPlan.delete({where:{id:planId}});await db.$disconnect();});

it('requires tenant access, management, CSRF and trial entitlement',async()=>{
 expect((await get('',admin)).status).toBe(403);expect((await get('',foreign)).status).toBe(403);
 expect((await write('',input(),staff)).status).toBe(403);
 expect((await request(app).post(`/api/businesses/${business}/products`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).send(input())).status).toBe(403);
 expect((await write('',input())).body.error.code).toBe('SUBSCRIPTION_REQUIRED');
 await db.businessSubscription.createMany({data:bids.map(businessId=>({businessId,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000)}))});
});
it('validates precise decimals and unique barcode inputs without rounding',async()=>{
 for(const change of [{purchasePrice:1.25},{sellingPrice:'1.00001'},{minimumStock:'-1'},{purchasePrice:'1e2'},{barcodes:['123','123']},{barcodes:['']},{unit:'INVALID'},{stock:100}])expect((await write('',{...input(),...change})).status).toBe(422);
 const result=await write('',input());expect(result.status).toBe(201);productId=result.body.id;
 expect(result.body).toMatchObject({purchasePrice:'1.2345',sellingPrice:'2.5000',minimumStock:'3.2500',barcodes:['001234567890']});expect(result.body).not.toHaveProperty('stock');
 expect((await db.business.findUniqueOrThrow({where:{id:business}})).currencyLockedAt).not.toBeNull();
});
it('scopes identifiers per business and atomically rolls back barcode conflicts',async()=>{
 expect((await write('',{...input('SKU-01',['OTHER']),name:'Different milk'})).body.error.code).toBe('PRODUCT_IDENTIFIER_EXISTS');
 const results=await Promise.all([write('',input('SKU-02',['SHARED'])),write('',input('SKU-03',['SHARED']))]);expect(results.map(r=>r.status).sort()).toEqual([201,409]);
 expect(await db.product.count({where:{businessId:business}})).toBe(2);
 expect((await write('',input(),foreign,'post',other)).status).toBe(201);
 const failed=await write(`/${productId}`,{revision:0,name:'Should rollback',barcodes:['SHARED']},owner,'patch');expect(failed.status).toBe(409);
 const original=await get(`/${productId}`);expect(original.body.product).toMatchObject({revision:0,name:'Milk one litre',barcodes:['001234567890']});
});
it('redacts costs in lists, detail and exact scanner lookups, preserving leading zeros',async()=>{
 for(const path of ['',`/${productId}`,'/barcode?value=001234567890','/barcode?value=SKU-01','/barcode?value=sku-01']){
  const response=await get(path,staff);expect(response.status).toBe(200);expect(response.text).not.toContain('purchasePrice');expect(response.text).not.toContain('1.2345');
 }
 expect((await get('/barcode?value=1234567890',staff)).body.error.code).toBe('PRODUCT_NOT_FOUND');
 expect((await get('?search=001234567890',staff)).body.total).toBe(1);
 expect((await get(`/${productId}`,foreign,other)).status).toBe(404);
 expect((await get('/barcode?value=001234567890',foreign,other)).body.product.id).not.toBe(productId);
});
it('keeps barcode search tenant scoped and case sensitive and counts pages beyond the last result',async()=>{
 const term='Ab+0007';
 const item=await db.product.create({data:{businessId:business,sku:'READ-ONLY',name:'Search target',unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}});
 await db.productBarcode.create({data:{businessId:business,productId:item.id,value:term}});
 const path='?search='+encodeURIComponent(term);
 expect((await get(path,staff)).body).toMatchObject({total:1,items:[{id:item.id}]});
 expect((await get(path+'&page=2',staff)).body).toMatchObject({total:1,items:[]});
 expect((await get(path.toLowerCase(),staff)).body.total).toBe(0);
 expect((await get('?search=read-only',staff)).body.items[0].id).toBe(item.id);
 expect((await get(path,foreign,other)).body.total).toBe(0);
 await db.product.update({where:{id:item.id},data:{active:false}});
 expect((await get(path+'&state=active')).body.total).toBe(0);
 expect((await get(path+'&state=inactive')).body.items[0].id).toBe(item.id);
 await db.productBarcode.deleteMany({where:{productId:item.id}});
 await db.product.delete({where:{id:item.id}});
});
it('matches exact SKUs within the tenant and rejects ambiguous codes',async()=>{
 expect((await get('/barcode?value=SKU-0')).status).toBe(404);
 expect((await get('/barcode?value=SKU-01',foreign,other)).body.product.id).not.toBe(productId);
 const collision=await write('',input('COLLISION',['SKU-01']));
 expect(collision.status).toBe(201);
 expect((await get('/barcode?value=SKU-01')).body.error.code).toBe('PRODUCT_CODE_AMBIGUOUS');
 await db.productBarcode.deleteMany({where:{productId:collision.body.id}});
 await db.product.delete({where:{id:collision.body.id}});
});
it('checks revisions, unit format, immutable SKUs and purchase-cost permissions on writes',async()=>{
 expect((await write(`/${productId}`,{revision:0,unit:'not a unit'},owner,'patch')).status).toBe(422);
 expect((await write(`/${productId}`,{revision:0,sku:'CHANGED'},owner,'patch')).status).toBe(422);
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:manager.user.id}}});
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'catalogue.cost':false}}});
 expect((await write(`/${productId}`,{revision:0,purchasePrice:'9'},manager,'patch')).status).toBe(403);
 const saved=await write(`/${productId}`,{revision:0,sellingPrice:'3.75',barcodes:['001234567890','ALT-01']},manager,'patch');expect(saved.status).toBe(200);expect(saved.body).not.toHaveProperty('purchasePrice');
 expect((await write(`/${productId}`,{revision:0,name:'Stale'},owner,'patch')).body.error.code).toBe('REVISION_CONFLICT');
 expect((await get('/barcode?value=ALT-01')).body.product.id).toBe(productId);
 const audit=await db.authAudit.findFirstOrThrow({where:{businessId:business,action:'product.updated'}});expect(JSON.stringify(audit.changes)).not.toContain('3.75');
});
it('corrects unused units with catalogue edit permission, tenant-scoped references and a revision check',async()=>{
 const item=await write('',{...input('UNIT-CORRECTION',['001234567891']),name:'Ground coffee',unit:'PIECE'});
 expect(item.status).toBe(201);
 const path='/'+item.body.id;
 const change={revision:0,unit:'GRAM'};
 expect((await write(path,change,staff,'patch')).status).toBe(403);
 expect((await write(path,change,foreign,'patch',other)).status).toBe(404);
 const result=await write(path,change,manager,'patch');
 expect(result.status,result.text).toBe(200);
 expect(result.body).toMatchObject({unit:'GRAM',revision:1,sku:item.body.sku,barcodes:item.body.barcodes});
 expect(result.body).not.toHaveProperty('purchasePrice');
 expect((await get('/barcode?value=001234567891')).body.product).toMatchObject({
  unit:'GRAM',purchasePrice:item.body.purchasePrice,sellingPrice:item.body.sellingPrice,minimumStock:item.body.minimumStock,
 });
 expect((await write(path,{revision:0,unit:'BOX'},owner,'patch')).body.error.code).toBe('REVISION_CONFLICT');
 const audit=await db.authAudit.findFirstOrThrow({where:{businessId:business,action:'product.updated',targetId:item.body.id}});
 expect(audit.changes).toMatchObject({fields:['unit'],unit:{from:'PIECE',to:'GRAM'}});

 const ref={kind:'UNIT',code:'SCOOP',name:'Scoop'};
 expect((await write('/references',ref,foreign,'post',other)).status).toBe(201);
 const custom={revision:1,unit:ref.code};
 const foreignUnit=await write(path,custom,owner,'patch');
 expect(foreignUnit.status).toBe(422);
 expect(foreignUnit.body.error.code).toBe('UNIT_UNAVAILABLE');
 const local=await write('/references',ref);
 expect(local.status).toBe(201);
 expect((await write(path,custom,owner,'patch')).body).toMatchObject({unit:ref.code,revision:2});
 expect((await write('/references/'+local.body.id,{revision:0,active:false},owner,'patch')).status).toBe(200);
 expect((await write(path,{revision:2,unit:ref.code,name:'Coffee'},owner,'patch')).body).toMatchObject({name:'Coffee',unit:ref.code,revision:3});
 expect((await write(path,{revision:3,unit:'GRAM'},owner,'patch')).status).toBe(200);
 expect((await write(path,{revision:4,unit:ref.code},owner,'patch')).body.error.code).toBe('UNIT_UNAVAILABLE');
});
it('creates immutable tenant-scoped packs and converts exactly without stock or price changes',async()=>{
 const path=`/${productId}/packs`;
 expect((await write(path,{name:'Carton',baseQuantity:'12'},staff)).status).toBe(403);
 expect((await write(path,{name:'Carton',baseQuantity:'12'},foreign,'post',other)).status).toBe(404);
 for(const factor of ['0','-1','0.00001','1e2'])expect((await write(path,{name:'Carton',baseQuantity:factor})).status).toBe(422);
 const before=(await get(`/${productId}`)).body.product;
 const pack=await write(path,{name:'Carton',baseQuantity:'12'});
 expect(pack.status).toBe(201);expect(pack.body.baseQuantity).toBe('12.0000');
 expect((await write(path,{name:'Carton',baseQuantity:'24'})).body.error.code).toBe('PACK_EXISTS');
 expect((await get(path,staff)).body.items).toHaveLength(1);
 expect((await get(path,admin)).status).toBe(403);
 const conversion=await write(`${path}/${pack.body.id}/convert`,{quantity:'2.5'},staff);
 expect(conversion.body).toMatchObject({baseQuantity:'30.0000',baseUnit:'LITRE'});
 expect((await write(`${path}/${pack.body.id}/convert`,{quantity:'99999999999999'})).body.error.code).toBe('QUANTITY_OVERFLOW');
 expect((await write(`${path}/${pack.body.id}/convert`,{quantity:'1'},foreign,'post',other)).status).toBe(404);
 expect((await write(`${path}/${pack.body.id}`,{baseQuantity:'24'},owner,'patch')).status).toBe(404);
 const fractional=await write(path,{name:'Small measure',baseQuantity:'0.0001'});
 expect((await write(`${path}/${fractional.body.id}/convert`,{quantity:'0.0001'})).body.error.code).toBe('QUANTITY_PRECISION');
 expect((await get(`/${productId}`)).body.product).toEqual(before);
 expect(await db.authAudit.count({where:{businessId:business,action:'product.pack_created'}})).toBe(2);
 const subscription=await db.businessSubscription.findUniqueOrThrow({where:{businessId:business}});
 await db.businessSubscription.update({where:{businessId:business},data:{trialStartedAt:new Date(Date.now()-86400000),trialEndsAt:new Date(Date.now()-1000)}});
 expect((await write(path,{name:'Expired plan pack',baseQuantity:'6'})).body.error.code).toBe('SUBSCRIPTION_REQUIRED');
 expect((await get(path,staff)).status).toBe(200);
 await db.businessSubscription.update({where:{businessId:business},data:{trialStartedAt:subscription.trialStartedAt,trialEndsAt:subscription.trialEndsAt}});

});
it('retains inactive identifiers and blocks growth after expiry without hiding records',async()=>{
 expect((await write(`/${productId}`,{revision:1,active:false},owner,'patch')).status).toBe(200);
 expect((await get('/barcode?value=ALT-01')).body.error.code).toBe('PRODUCT_INACTIVE');
 expect((await get('/barcode?value=SKU-01')).body.error.code).toBe('PRODUCT_INACTIVE');
 expect((await get('?state=inactive')).body.items[0].id).toBe(productId);
 expect((await write('',input('NEW',['ALT-01']))).status).toBe(409);
 await db.businessSubscription.update({where:{businessId:business},data:{trialStartedAt:new Date(Date.now()-86400000),trialEndsAt:new Date(Date.now()-1000)}});
 expect((await write(`/${productId}`,{revision:2,active:true},owner,'patch')).body.error.code).toBe('SUBSCRIPTION_REQUIRED');
 expect((await get(`/${productId}`)).status).toBe(200);
 expect((await get(`/${productId}/packs`)).status).toBe(200);
 await db.business.update({where:{id:business},data:{suspendedAt:new Date()}});expect((await get()).status).toBe(403);
});

it('manages tenant units and images, and retires packs without rewriting history',async()=>{
 await db.business.update({where:{id:business},data:{suspendedAt:null}});
 await db.businessSubscription.update({where:{businessId:business},data:{trialEndsAt:new Date(Date.now()+86400000)}});
 const ref=await write('/references',{kind:'UNIT',code:'BOTTLE',name:'Bottle'});expect(ref.status).toBe(201);
 expect((await write('/references',{kind:'UNIT',code:'BOTTLE',name:'Duplicate'})).status).toBe(409);
 const created=await write('',{...input('IMAGE-01',['IMAGE']),unit:'BOTTLE'});expect(created.status).toBe(201);
 expect((await write(`/references/${ref.body.id}`,{revision:0,active:false},owner,'patch')).status).toBe(200);
 expect((await write('',{...input('IMAGE-02',['IMAGE2']),unit:'BOTTLE'})).status).toBe(422);
 expect((await get(`/${created.body.id}`)).body.product.unit).toBe('BOTTLE');
 const path=`/${created.body.id}`,sharp=(await import('sharp')).default;
 const fileBase64=(await sharp({create:{width:10,height:10,channels:3,background:'#ffffff'}}).png().toBuffer()).toString('base64');
 expect((await write(`${path}/image`,{revision:0,fileBase64},staff,'put')).status).toBe(403);
 expect((await write(`${path}/image`,{revision:0,fileBase64:'PHN2Zy8+'},owner,'put')).status).toBe(422);
 expect((await write(`${path}/image`,{revision:0,fileBase64},owner,'put')).status).toBe(200);
 expect((await get(`${path}/image`,foreign,other)).status).toBe(404);
 expect((await get(`${path}/image`,staff)).body.dataUrl).toMatch(/^data:image\/webp;base64,/);
 expect((await write(`${path}/image`,{revision:0,fileBase64:null},owner,'put')).status).toBe(409);
 expect((await write(`${path}/image`,{revision:1,fileBase64:null},owner,'put')).status).toBe(200);
 const pack=await write(`${path}/packs`,{name:'Old carton',baseQuantity:'12'});expect(pack.status).toBe(201);
 expect((await write(path,{revision:2,unit:'GRAM'},owner,'patch').expect(200)).body.unit).toBe('GRAM');
 expect((await write(`${path}/packs/${pack.body.id}/retire`,{confirm:true})).status).toBe(200);
 expect((await write(path,{revision:3,unit:'PIECE'},owner,'patch').expect(200)).body.unit).toBe('PIECE');
 expect((await get(`${path}/packs`)).body.items[0].retiredAt).toBeTruthy();
 expect((await write(`${path}/packs/${pack.body.id}/convert`,{quantity:'2'})).body.baseQuantity).toBe('24.0000');
});
it('enforces add and edit product grants independently at the API',async()=>{
 const creator=await actor('CASHIER');
 await db.membership.updateMany({where:{userId:creator.user.id,businessId:business},data:{permissionOverrides:{'catalogue.create':true,'catalogue.edit':false,'catalogue.cost':true}}});
 const made=await write('',input(`GRANT-${randomUUID().slice(0,8)}`,[]),creator);expect(made.status,made.text).toBe(201);
 expect((await write(`/${made.body.id}`,{revision:0,name:'Denied edit'},creator,'patch')).status).toBe(403);
 await db.membership.updateMany({where:{userId:creator.user.id,businessId:business},data:{permissionOverrides:{'catalogue.create':false,'catalogue.edit':true,'catalogue.cost':true}}});
 expect((await write('',input(`DENY-${randomUUID().slice(0,8)}`,[]),creator)).status).toBe(403);
 expect((await write(`/${made.body.id}`,{revision:0,name:'Allowed edit'},creator,'patch')).status).toBe(200);
});

it('separates product deactivation from editing and honors explicit delete denial',async()=>{
 const p=await db.product.create({data:{businessId:business,sku:`DEL-${randomUUID().toUpperCase()}`,name:'Deletion permission test',unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}});
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:manager.user.id}}});
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'catalogue.delete':false}}});
 try {
  const remove=()=>write('/'+p.id,{revision:0,confirm:true,onHand:'0'},manager,'delete');
  expect((await remove()).status).toBe(403);
  expect((await write(`/${p.id}`,{revision:0,active:false},manager,'patch')).status).toBe(403);
  await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'catalogue.delete':true,'locations.all':false}}});
  expect((await remove()).status).toBe(403);
  expect((await write(`/${p.id}`,{revision:0,name:'Still editable'},manager,'patch')).status).toBe(200);
  await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'catalogue.delete':true}}});
  expect((await write(`/${p.id}`,{revision:1,active:false},manager,'patch')).status).toBe(200);
  expect((await write('',{name:'STILL EDITABLE',purchasePrice:'1'})).body.error.code).toBe('PRODUCT_NAME_EXISTS');
  const otherProduct=await write('',{name:'Other active product',purchasePrice:'1'});
  expect(otherProduct.status).toBe(201);
  expect((await write('/'+p.id,{revision:2,active:true,name:'Other  ACTIVE product'},manager,'patch')).body.error.code).toBe('PRODUCT_NAME_EXISTS');
  expect((await write('/'+p.id,{revision:2,active:true},manager,'patch')).status).toBe(200);
 } finally {await db.membership.update({where:{id:member.id},data:{permissionOverrides:member.permissionOverrides!}});}
});

it('keeps records and image files isolated even when the caller owns both businesses',async()=>{
 const dual=await actor('OWNER');
 await db.membership.create({data:{businessId:other,userId:dual.user.id,role:'OWNER'}});
 const created=await write('',input(`PRIVATE-${randomUUID().slice(0,8)}`,[]),foreign,'post',other);
 expect(created.status,created.text).toBe(201);
 const id=created.body.id,sharp=(await import('sharp')).default;
 const fileBase64=(await sharp({create:{width:8,height:8,channels:3,background:'#123456'}}).png().toBuffer()).toString('base64');
 expect((await write(`/${id}/image`,{revision:0,fileBase64},foreign,'put',other)).status).toBe(200);
 const actual=await get(`/${id}/image`,dual,other);expect(actual.status).toBe(200);expect(actual.body.dataUrl).toMatch(/^data:image\/webp/);
 for(const who of [owner,dual]){
  for(const path of [`/${id}`,`/${id}/image`,`/${id}/packs`]){
   const denied=await get(path,who);expect(denied.status,denied.text).toBe(404);expect(denied.text).not.toContain(actual.body.dataUrl);
  }
  expect((await write(`/${id}`,{revision:1,name:'Injected tenant write'},who,'patch')).status).toBe(404);
  expect((await write(`/${id}/image`,{revision:1,fileBase64:null},who,'put')).status).toBe(409);
 }
 expect((await get(`/${id}`,dual,other)).body.product.name).toBe(created.body.name);
 expect((await get(`/${id}/image`,dual,other)).body.dataUrl).toBe(actual.body.dataUrl);
});

it('blocks existing cookies from files and records immediately after staff access changes',async()=>{
 const employee=await actor('OPERATIONS_MANAGER');
 const p=await db.product.create({data:{businessId:business,sku:`SESSION-${randomUUID().toUpperCase()}`,name:'Session protected record',unit:'PIECE',purchasePrice:'1',sellingPrice:'2'}});
 expect((await get(`/${p.id}`,employee)).status).toBe(200);
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:employee.user.id}}});
 const change=await request(app).patch(`/api/businesses/${business}/members/${member.id}`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:0,active:false});
 expect(change.status,change.text).toBe(200);
 for(const path of [`/${p.id}`,`/${p.id}/image`])expect((await get(path,employee)).status).toBe(401);
 expect((await write(`/${p.id}`,{revision:0,name:'Revoked write'},employee,'patch')).status).toBe(401);
 expect((await db.product.findUniqueOrThrow({where:{id:p.id}})).revision).toBe(0);
});

it('creates one product for simultaneous and later retries, preserving distinct intents and tenant scope', async()=>{
 const clientKey=randomUUID(), body={name:'Retry inventory item',purchasePrice:'0.0100',clientKey};
 const replies=await Promise.all([write('',body),write('',body)]);
 expect(replies.map(r=>r.status)).toEqual([201,201]);
 const id=replies[0].body.id;
 expect(replies[1].body.id).toBe(id);
 expect((await write('',body)).body.id).toBe(id);
 expect((await write('',{...body,purchasePrice:'2'})).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
 expect(await db.product.count({where:{businessId:business,name:body.name}})).toBe(1);
 expect(await db.authAudit.count({where:{businessId:business,targetId:id,action:'product.created'}})).toBe(1);
 expect((await write('',{...body,clientKey:randomUUID()})).body.error.code).toBe('PRODUCT_NAME_EXISTS');
 const independent=await write('',body,foreign,'post',other);
 expect(independent.status).toBe(201);
 expect(independent.body.id).not.toBe(id);
});

it('batch matches only active tenant products, preserves barcode zeros and redacts costs',async()=>{
 const first=await write('',{...input('BATCH-01',['000711']),name:'Batch lookup'});
 expect((await write('',{...input('BATCH-02',['000712']),name:'Batch lookup'})).body.error.code).toBe('PRODUCT_NAME_EXISTS');
 const keys=[{kind:'name',value:'batch LOOKUP'},{kind:'sku',value:'batch-01'},{kind:'barcode',value:'000711'},{kind:'barcode',value:'711'},{kind:'id',value:first.body.id}];
 const response=await write('/import-matches',{keys},staff);
 expect(response.status).toBe(200);
 expect(response.body.matches).toMatchObject([{product:{id:first.body.id}},{product:{id:first.body.id}},{product:{id:first.body.id}},{product:null},{product:{id:first.body.id}}]);
 expect(response.text).not.toContain('purchasePrice');
 expect((await write('/import-matches',{keys},foreign,'post',other)).body.matches).toEqual(keys.map(()=>({product:null})));
 await write('/'+first.body.id,{revision:0,active:false},owner,'patch');
 expect((await write('/import-matches',{keys})).body.matches.slice(1)).toEqual(keys.slice(1).map(()=>({product:null})));
});

it('adds missing receipt products once, returns per-row issues and enforces catalogue access',async()=>{
 const item={name:'Receipt batch item',unit:'PIECE',purchasePrice:'1.25',sellingPrice:'0'};
 const otherItem={...item,name:'Another receipt item',sku:'RCPT-NEW',barcode:'012307'};
 const payload={items:[item,item,otherItem,{...item,unit:'UNKNOWN',name:'Unknown receipt unit'},{...item,name:''}]};
 expect((await write('/receipt-items',payload,staff)).status).toBe(403);
 expect((await write('/receipt-items',payload,foreign)).status).toBe(403);
 const [a,b]=await Promise.all([write('/receipt-items',payload),write('/receipt-items',payload)]);
 expect([a.status,b.status]).toEqual([200,200]);
 for(const result of [a,b]){
  const [first,duplicate,second,badUnit,badName]=result.body.results;
  expect(first.product.id).toBe(duplicate.product.id);expect(duplicate.created).toBe(false);
  expect(second.product.barcodes).toEqual(['012307']);expect(badUnit.error).toBe('UNIT');expect(badName.error).toBe('CREATE_DETAILS');
 }
 expect(a.body.results[0].product.id).toBe(b.body.results[0].product.id);
 expect(await db.product.count({where:{businessId:business,name:item.name}})).toBe(1);
 expect(await db.stockMovement.count({where:{businessId:business,productId:a.body.results[0].product.id}})).toBe(0);
 const conflict=await write('/receipt-items',{items:[{...otherItem,sku:'OTHER-CODE'}]});
 expect(conflict.body.results).toEqual([{error:'AMBIGUOUS'}]);
 const collision=await write('/receipt-items',{items:[{...item,sku:'012307'}]});
 expect(collision.body.results).toEqual([{error:'AMBIGUOUS'}]);
});

it('rejects the same product name across categories, codes, edits, receipt batches and concurrent requests',async()=>{
 const name='سكرت شارم - فيكتوريا سكرت';
 const first=await write('',{name,category:'نسائي',purchasePrice:'1.25'});
 expect(first.status,first.text).toBe(201);
 const almost=' سـكرت   شارم - فيكتوريا\u200f سكرت ';
 const repeat=await write('',{...input('DIFFERENT',['9990001']),name:almost,category:'أخرى'});
 expect(repeat.status).toBe(409);expect(repeat.body.error.code).toBe('PRODUCT_NAME_EXISTS');
 const rename=await write('/'+productId,{name,revision:2},owner,'patch');
 expect(rename.body.error.code).toBe('PRODUCT_NAME_EXISTS');
 const payload={name,unit:'PIECE',purchasePrice:'1',sellingPrice:'2'};
 const batch=await write('/receipt-items',{items:[{...payload,sku:'OTHER-123'},{...payload,name:'Green Tea',sku:'TEA-1'},{...payload,name:'green  tea',sku:'TEA-2'}]});
 expect(batch.body.results).toMatchObject([{error:'PRODUCT_NAME_EXISTS'},{created:true},{error:'PRODUCT_NAME_EXISTS'}]);
 const results=await Promise.all(['New Coffee','NEW  COFFEE'].map(name=>write('',{name,purchasePrice:'1.2'})));
 expect(results.map(r=>r.status).sort()).toEqual([201,409]);
 expect(results.find(r=>r.status===409)?.body.error.code).toBe('PRODUCT_NAME_EXISTS');
});

it('deletes only the intended tenant product, preserves inactive records and reserves deleted names',async()=>{
 const body={...input('DELETED-01',['777001']),name:'Unique test product',clientKey:randomUUID()};
 const p=(await write('',body)).body;
 const path='/'+p.id,remove={revision:0,onHand:'0.0000',confirm:true};
 for(const who of [foreign,admin,staff])expect((await write(path,remove,who,'delete')).status).toBe(403);
 expect((await write(path,remove,foreign,'delete',other)).status).toBe(404);
 expect((await request(app).delete('/api/businesses/'+business+'/products'+path).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).send(remove)).status).toBe(403);
 expect((await write(path,{...remove,confirm:false},owner,'delete')).status).toBe(422);
 expect((await write(path,{...remove,revision:3},owner,'delete')).body.error.code).toBe('REVISION_CONFLICT');
 const response=await write(path,remove,owner,'delete');
 expect(response.status,response.text).toBe(200);
 expect((await write(path,remove,owner,'delete')).body).toEqual(response.body);
 for(const state of ['all','active','inactive']){
  for(const prefix of ['','/insights'])expect((await get(prefix+'?search=777001&state='+state)).body.total).toBe(0);
 }
 expect((await get('?state=inactive&search=SKU-01')).body.total).toBe(1);
 const archive=await get('?state=deleted&search=777001',staff);
 expect(archive.body).toMatchObject({total:1,items:[{id:p.id,active:false,deletedAt:response.body.deletedAt}]});
 expect(archive.text).not.toContain('purchasePrice');
 expect((await get('?state=deleted&search=777001',foreign,other)).body.total).toBe(0);
 for(const url of [path,path+'/image',path+'/packs','/barcode?value=777001'])expect((await get(url)).status).toBe(404);
 expect((await write('/insights/export',{productIds:[p.id]})).status).toBe(404);
 expect((await write(path,{revision:1,active:true},owner,'patch')).status).toBe(404);
 expect((await write('',body)).body.error.code).toBe('PRODUCT_DELETED');
 expect((await write('',{name:body.name,purchasePrice:'0'})).body.error.code).toBe('PRODUCT_NAME_EXISTS');
 expect(await db.authAudit.count({where:{businessId:business,targetId:p.id,action:'product.deleted'}})).toBe(1);
});
