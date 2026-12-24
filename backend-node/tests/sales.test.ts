import { summaryTotals } from '../src/reports/service.js';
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
let owner:AuthContext,cashier:AuthContext,secondCashier:AuthContext,unassigned:AuthContext,foreign:AuthContext,admin:AuthContext,business:string,other:string,source:string,destination:string,foreignLocation:string,planId:string,product:string,hash:string;
async function actor(role:'OWNER'|'CASHIER'|'SUPER_ADMIN',tenant=business,location?:string){
 const id=randomUUID();ids.push(id);const user=await db.authUser.create({data:{id,name:'Transfer tester',email:`${id}@example.test`,passwordHash:hash,emailVerifiedAt:new Date(),platformRole:role==='SUPER_ADMIN'?'SUPER_ADMIN':'USER',mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}});
 if(role!=='SUPER_ADMIN'){const member=await db.membership.create({data:{businessId:tenant,userId:id,role}});if(location)await db.locationAssignment.create({data:{businessId:tenant,membershipId:member.id,locationId:location}});}
 return auth.transaction(tx=>auth.makeSession(tx,user,true));
}
const cookie=(ctx:AuthContext)=>`pl_session=${ctx.token}`;
const get=(path='',who=owner,b=business)=>request(app).get(`/api/businesses/${b}/sales${path}`).set('Cookie',cookie(who));
const write=(path:string,body:object,who=owner,method:'post'|'patch'='post',b=business)=>request(app)[method](`/api/businesses/${b}/sales${path}`).set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token)).send(body);
const body=(extra:Record<string,unknown>={})=>({clientKey:randomUUID(),locationId:source,lines:[{productId:product,quantity:'2'}],...extra});
async function draft(extra:Record<string,unknown>={},who=owner){const r=await write('',body(extra),who);expect(r.status,r.text).toBe(201);return r.body;}
const checkoutBody=(doc:any,extra:Record<string,unknown>={})=>({clientKey:randomUUID(),revision:doc.revision,expectedTotal:doc.total,confirm:true,payment:{method:'CASH',received:doc.total},...extra});
const checkout=(doc:any,input=checkoutBody(doc),who=owner)=>write(`/${doc.id}/checkout`,input,who);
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
 owner=await actor('OWNER');cashier=await actor('CASHIER',business,source);secondCashier=await actor('CASHIER',business,source);unassigned=await actor('CASHIER');foreign=await actor('OWNER',other);admin=await actor('SUPER_ADMIN');
 planId=(await db.billingPlan.create({data:{code:`transfer-${randomUUID()}`,name:'Transfer test',nameAr:'اختبار',trialDays:14,maxMembers:20,maxWarehouses:10,maxShops:10}})).id;
 await db.businessSubscription.createMany({data:bids.map(businessId=>({businessId,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000)}))});
 product=await funded('1000');
});
afterAll(async()=>{
 await db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('ALTER TABLE stock_movements DISABLE TRIGGER stock_history_immutable');
  await tx.stockMovement.deleteMany({where:{businessId:{in:bids}}});
  await tx.$executeRawUnsafe('ALTER TABLE stock_movements ENABLE TRIGGER stock_history_immutable');
  for(const [table,trigger] of [['sale_payments','sale_payments_immutable'],['sale_lines','completed_sale_lines_immutable'],['sales','completed_sale_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  await tx.$queryRaw`SELECT set_config('profitlens.reset_business', ${business}, true)`;
  await tx.moneyEntry.deleteMany({where:{businessId:business}});
  await tx.adjustmentLine.deleteMany({where:{businessId:business}});await tx.adjustment.deleteMany({where:{businessId:business}});
  await tx.loyaltyReward.deleteMany({where:{businessId:{in:bids}}});await tx.loyaltyVisit.deleteMany({where:{businessId:{in:bids}}});
  await tx.salePayment.deleteMany({where:{businessId:{in:bids}}});await tx.saleLine.deleteMany({where:{businessId:{in:bids}}});await tx.sale.deleteMany({where:{businessId:{in:bids}}});
  for(const [table,trigger] of [['sale_payments','sale_payments_immutable'],['sale_lines','completed_sale_lines_immutable'],['sales','completed_sale_immutable']])await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
 });
 await db.customer.deleteMany({where:{businessId:{in:bids}}});
 await db.productBarcode.deleteMany({where:{businessId:{in:bids}}});await db.productPack.deleteMany({where:{businessId:{in:bids}}});
 await db.stockBalance.deleteMany({where:{businessId:{in:bids}}});await db.locationAssignment.deleteMany({where:{businessId:{in:bids}}});await db.location.deleteMany({where:{businessId:{in:bids}}});await db.product.deleteMany({where:{businessId:{in:bids}}});
 await db.authAudit.deleteMany({where:{businessId:{in:bids}}});await db.business.deleteMany({where:{id:{in:bids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});await db.billingPlan.delete({where:{id:planId}});await db.$disconnect();
});
it('enforces tenant, assignment, CSRF and location access and hides purchase costs',async()=>{
 const d=await draft();for(const who of [admin,foreign])expect((await get('',who)).status).toBe(403);
 expect((await get(`/${d.id}`,unassigned)).status).toBe(404);expect((await get(`/${d.id}`,foreign,other)).status).toBe(404);
 expect((await write('',body(),unassigned)).status).toBe(404);
 expect((await request(app).post(`/api/businesses/${business}/sales`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).send(body())).status).toBe(403);
 const warehouse=await db.location.create({data:{businessId:business,code:'WAREHOUSE',name:'Warehouse',kind:'WAREHOUSE'}});
 await db.stockBalance.create({data:{businessId:business,locationId:warehouse.id,productId:product,onHand:'5'}});
 expect((await get(`/products?locationId=${warehouse.id}`,cashier)).status).toBe(404);
 const warehouseProducts=await get(`/products?locationId=${warehouse.id}`);
 expect(warehouseProducts.body.items.find((item:{id:string})=>item.id===product)?.available).toBe('5.0000');
 const warehouseSale=await write('',body({locationId:warehouse.id}));
 expect(warehouseSale.status,warehouseSale.text).toBe(201);
 expect((await checkout(warehouseSale.body)).status).toBe(200);
 expect(await stock(warehouse.id)).toBe('3.0000');
 for(const response of [await get(`/${d.id}`,cashier),await get(`/products?locationId=${source}`,cashier)]){expect(response.status).toBe(200);expect(response.text).not.toContain('unitCost');expect(response.text).not.toContain('purchasePrice');expect(response.text).not.toContain('9.8765');}
});
it('quotes idempotently without stock and restricts edits to creator or manager',async()=>{
 const input=body(),before=await stock(source),rows=await Promise.all([write('',input,cashier),write('',input,cashier)]);expect(rows.map(r=>r.status)).toEqual([201,201]);expect(rows[0]!.body.id).toBe(rows[1]!.body.id);
 expect((await write('',{...input,notes:'changed'},cashier)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
 const d=rows[0]!.body;expect(await stock(source)).toBe(before);expect((await checkout(d,checkoutBody(d),secondCashier)).status).toBe(403);
 const update={revision:d.revision,lines:[{productId:product,quantity:'3'}]};expect((await write(`/${d.id}`,update,cashier,'patch')).status).toBe(200);expect((await write(`/${d.id}`,update,cashier,'patch')).body.error.code).toBe('REVISION_CONFLICT');
 expect((await write(`/${d.id}/cancel`,{revision:1,confirm:true},owner)).body).toMatchObject({status:'CANCELLED',invoiceStatus:'CANCELLED'});
 expect((await get('?invoiceStatus=CANCELLED')).body.items).toContainEqual(expect.objectContaining({id:d.id}));
 expect((await get('?invoiceStatus=FULLY_RETURNED')).body.items).not.toContainEqual(expect.objectContaining({id:d.id}));
 expect(await stock(source)).toBe(before);
});
it('refreshes stock only at authorized shops and discloses no cost data',async()=>{
 const productId=await funded('5');
 const data={locationId:source,productIds:[productId,productId]};
 const response=await write('/availability',data,cashier);
 expect(response.status,response.text).toBe(200);
 expect(response.body).toEqual({items:[{productId,available:'5.0000'}]});
 expect((await write('/availability',{...data,locationId:destination},cashier)).status).toBe(404);
 expect((await write('/availability',{...data,locationId:foreignLocation},owner)).status).toBe(404);
 expect((await write('/availability',data,foreign)).status).toBe(403);
 expect((await write('/availability',{...data,productIds:[]},owner)).status).toBe(422);
});
it('filters and paginates invoice dates in the business timezone together with status and location access',async()=>{
 const {invoiceDay:_day,...template}=await db.sale.findUniqueOrThrow({where:{id:(await draft()).id}});
 const original=await db.business.findUniqueOrThrow({where:{id:business},select:{timezone:true}});
 const localDay='2025-03-09'; // New York switches to daylight saving time on this day.
 const start=new Date('2025-03-09T05:00:00.000Z'),end=new Date('2025-03-10T04:00:00.000Z');
 function sale(at:Date, locationId=source){
  return {...template,timezone:'America/New_York',id:randomUUID(),reference:randomUUID(),clientKey:randomUUID(),locationId,createdAt:at};
 }
 const before=sale(new Date(+start-1)),after=sale(end),last=sale(new Date(+end-1));
 const completed={...sale(before.createdAt),status:'COMPLETED',completedAt:start,completedBy:owner.user.id,checkoutKey:randomUUID(),checkoutHash:'test'};
 const completedLater={...completed,id:randomUUID(),reference:randomUUID(),clientKey:randomUUID(),checkoutKey:randomUUID(),createdAt:start,completedAt:end};
 const branchSale={...completed,id:randomUUID(),reference:randomUUID(),clientKey:randomUUID(),checkoutKey:randomUUID(),locationId:destination,currency:'KWD',currencyDigits:3};
 await db.sale.createMany({data:[before,after,last,completed,completedLater,branchSale,sale(start,destination),...Array.from({length:25},()=>sale(start))]});
 await db.business.update({where:{id:business},data:{timezone:'America/New_York'}});
 try{
  const range='?from='+localDay+'&to='+localDay;
  const page=await get(range+'&status=DRAFT',cashier);
  expect(page.status,page.text).toBe(200);
  expect(page.body.total).toBe(26);
  expect(page.body.salesTotals).toEqual([{currency:'USD',currencyDigits:2,value:'0'}]);
  expect(page.body.items).toHaveLength(25);
  expect(page.body.items[0].id).toBe(last.id);
  expect((await get(range+'&status=DRAFT&page=2',cashier)).body.items).toHaveLength(1);
  const paidPage=await get(range+'&status=COMPLETED',cashier);
  expect(paidPage.body.items).toHaveLength(1);
  expect(paidPage.body.items[0]).toMatchObject({id:completed.id,completedAt:start.toISOString(),createdAt:before.createdAt.toISOString()});
  const cashierTotals=[{currency:completed.currency,currencyDigits:completed.currencyDigits,value:completed.total.toFixed()}];
  expect((await get(range,cashier)).body).toMatchObject({total:27,salesTotals:cashierTotals});
  expect((await get(range+'&page=2',cashier)).body.salesTotals).toEqual(cashierTotals);
  expect((await get(range,owner)).body.salesTotals).toEqual([{currency:'KWD',currencyDigits:3,value:branchSale.total.toFixed()},...cashierTotals]);
  expect((await get('?to='+localDay+'&status=DRAFT',cashier)).body.total).toBe(27);
  expect((await get('?from=2025-03-10&status=COMPLETED',cashier)).body.items.map((row:{id:string})=>row.id)).toContain(completedLater.id);
  expect((await get(range+'&locationId='+destination,cashier)).status).toBe(404);
  for(const invalid of ['?from=2025-02-30','?to=0000-01-01','?from=2025-03-10&to=2025-03-08']){
   expect((await get(invalid)).status).toBe(422);
  }
 }finally{await db.business.update({where:{id:business},data:original});}
});
it('filters edited drafts and paid invoices across the 25-hour New York business day',async()=>{
 const original=await db.business.findUniqueOrThrow({where:{id:business},select:{timezone:true,booksStartedAt:true}});
 async function datedDraft(invoiceDate:string){
  const doc=await draft();
  const response=await write('/'+doc.id+'/invoice-date',{revision:doc.revision,invoiceDate},owner,'patch');
  expect(response.status,response.text).toBe(200);
  return response.body;
 }
 await db.business.update({where:{id:business},data:{timezone:'America/New_York',booksStartedAt:new Date('2025-01-01T00:00:00Z')}});
 try{
  const start=await datedDraft('2025-11-02T00:00:00-04:00');
  const last=await datedDraft('2025-11-02T23:59:59.999-05:00');
  const next=await datedDraft('2025-11-03T00:00:00-05:00');
  const paid=await checkout(last);
  expect(paid.status,paid.text).toBe(200);
  expect(paid.body.payment.createdAt).toBe(paid.body.completedAt);
  const range='?from=2025-11-02&to=2025-11-02&locationId='+source;
  expect((await get(range,cashier)).body).toMatchObject({total:2,salesTotals:[{value:last.total}]});
  expect((await get(range+'&invoiceStatus=DRAFT',cashier)).body).toMatchObject({
   items:[{id:start.id}],salesTotals:[{value:'0'}],
  });
  expect((await get(range+'&invoiceStatus=COMPLETED',cashier)).body).toMatchObject({
   items:[{id:last.id,invoiceDate:'2025-11-03T04:59:59.999Z'}],salesTotals:[{value:last.total}],
  });
  expect((await get('?from=2025-11-03&to=2025-11-03',cashier)).body).toMatchObject({
   items:[{id:next.id}],salesTotals:[{value:'0'}],
  });
 }finally{await db.business.update({where:{id:business},data:original});}
});
it.each([
 ['GRAM','250.0000','50','200.0000'],
 ['KG','2.5000','0.25','2.2500'],
 ['LITRE','3.0000','1.5','1.5000'],
 ['METRE','4.7500','0.7501','3.9999'],
])('deducts only the measured %s quantity at checkout, including retries',async(unit,initial,quantity,left)=>{
 const productId=await funded(initial);
 await db.product.update({where:{id:productId},data:{unit}});
 const sale=await draft({lines:[{productId,quantity}]},cashier);
 const reopened=await get('/'+sale.id,cashier);
 expect(reopened.body.lines[0]).toMatchObject({unit,quantity,baseQuantity:quantity,available:initial});
 expect(await stock(source,productId)).toBe(initial);
 const payment=checkoutBody(sale);
 for(let i=0;i<2;i++){
  const result=await checkout(sale,payment,cashier);
  expect(result.status,result.text).toBe(200);
  expect(result.body.lines[0]).toMatchObject({unit,quantity});
  expect(await stock(source,productId)).toBe(left);
 }
 expect((await get('/'+sale.id,cashier)).body.lines[0]).not.toHaveProperty('available');
 expect(await db.stockMovement.count({where:{businessId:business,productId,type:'SALE'}})).toBe(1);
});
it('commits mixed pack/base quantities, cash change and exactly one payment on replay',async()=>{
 const p=await funded('30'),pack=await db.productPack.create({data:{businessId:business,productId:p,name:'Six pack',baseQuantity:'6'}});
 const d=await draft({lines:[{productId:p,packId:pack.id,quantity:'2'},{productId:p,quantity:'1.5'}]});expect(d.total).toBe('162');
 const input=checkoutBody(d,{payment:{method:'CASH',received:'200'}}),rows=await Promise.all([checkout(d,input),checkout(d,input)]);expect(rows.map(r=>r.status)).toEqual([200,200]);expect(rows[0]!.body.payment.change).toBe('38');expect(await stock(source,p)).toBe('16.5000');expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(1);expect(await db.stockMovement.count({where:{sourceId:d.id,type:'SALE'}})).toBe(2);
 expect((await checkout(d)).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
});
it('rejects malformed input, excessive discounts and unauthorized discounts',async()=>{
 for(const lines of [[],[{productId:product,quantity:'1e2'}],[{productId:product,quantity:'0'}],[{productId:product,quantity:'1',unitPrice:'1'}]])expect((await write('',body({lines}))).status).toBe(422);
 expect((await write('',body({lines:[{productId:product,quantity:'1',discount:'1',discountReason:'Customer promotion'}]}),cashier)).status).toBe(403);
 expect((await write('',body({lines:[{productId:product,quantity:'1',discount:'13',discountReason:'Customer promotion'}]}))).body.error.code).toBe('DISCOUNT_EXCEEDED');
 const fixedDiscount=await draft({lines:[{productId:product,quantity:'1',discount:'1'}]});
 expect(fixedDiscount.lines[0]).toMatchObject({discount:'1',discountReason:''});
});
it('rounds server line totals exactly and accepts currency precision only',async()=>{
 const p=await funded('10');await db.product.update({where:{id:p},data:{sellingPrice:'1.005'}});
 const d=await draft({lines:[{productId:p,quantity:'1',discount:'0.01',discountReason:'Round promotion'}]});expect(d.subtotal).toBe('1.01');expect(d.total).toBe('1');
 expect((await checkout(d,checkoutBody(d,{payment:{method:'CASH',received:'1.001'}}))).body.error.code).toBe('MONEY_PRECISION');
 expect((await checkout(d,checkoutBody(d,{expectedTotal:'0.99'}))).body.error.code).toBe('TOTAL_CHANGED');
 expect((await checkout(d)).status).toBe(200);
});
it('keeps the negotiated base-unit price through repricing, pack checkout and receipt replay',async()=>{
 const productId=await funded('20');
 const pack=await db.productPack.create({data:{businessId:business,productId,name:'Pair',baseQuantity:'2'}});
 const line={productId,packId:pack.id,quantity:'2',unitPriceOverride:'10.25'};
 const sale=await draft({lines:[line]});
 expect(sale.lines[0]).toMatchObject({catalogueUnitPrice:'12',unitPrice:'10.25',gross:'48',discount:'7',priceDiscountPercent:'14.5833',total:'41'});
 await db.product.update({where:{id:productId},data:{sellingPrice:'13'}});
 expect((await checkout(sale)).body.error.code).toBe('PRICE_CHANGED');
 const edited=await write('/'+sale.id,{revision:sale.revision,lines:[{...line,quantity:'3',discountPercent:'10',discountReason:'Loyal customer'}]},owner,'patch');
 expect(edited.status,edited.text).toBe(200);
 expect(edited.body).toMatchObject({subtotal:'61.5',discount:'6.15',total:'55.35'});
 expect(edited.body.lines[0]).toMatchObject({catalogueUnitPrice:'13',unitPrice:'10.25',baseQuantity:'6'});
 const report=()=>auth.transaction(tx=>summaryTotals(tx,business,{gte:new Date(0),lt:new Date(Date.now()+60000)},{locationId:source},2));
 const before=await report();
 const payment=checkoutBody(edited.body);
 for(let attempt=0;attempt<2;attempt++) {
  const paid=await checkout(edited.body,payment);
  expect(paid.status,paid.text).toBe(200);
  expect(paid.body.payment.amount).toBe('55.35');
 }
 const after=await report();
 expect(Number(after.saleSubtotal)-Number(before.saleSubtotal)).toBeCloseTo(78);
 expect(Number(after.salesDiscounts)-Number(before.salesDiscounts)).toBeCloseTo(22.65);
 expect(Number(after.negotiatedDiscounts)-Number(before.negotiatedDiscounts)).toBeCloseTo(16.50);
 expect(await stock(source,productId)).toBe('14.0000');
 expect((await db.product.findUniqueOrThrow({where:{id:productId}})).sellingPrice.toString()).toBe('13');
 expect((await get('/'+sale.id)).body.lines[0].unitPrice).toBe('10.25');
});
it('records the agreed price as a discount exactly once through review and checkout',async()=>{
 const productId=await funded('8');
 await db.product.update({where:{id:productId},data:{sellingPrice:'100000'}});
 const line={productId,quantity:'1',unitPriceOverride:'80000',discountPercent:'0'};
 const sale=await draft({lines:[line]});
 expect(sale).toMatchObject({subtotal:'100000',discount:'20000',total:'80000'});
 expect(sale.lines[0]).toMatchObject({unitPrice:'80000',catalogueUnitPrice:'100000',priceDiscountPercent:'20',discountReason:''});
 const updated=await write('/'+sale.id,{revision:sale.revision,lines:[{...line,quantity:'2'}]},owner,'patch');
 expect(updated.status,updated.text).toBe(200);
 expect(updated.body).toMatchObject({subtotal:'200000',discount:'40000',total:'160000'});
 const paid=await checkout(updated.body);
 expect(paid.status,paid.text).toBe(200);
 expect(paid.body.payment.amount).toBe('160000');
 expect((await get('/'+sale.id)).body.lines[0].priceDiscountPercent).toBe('20');
 expect((await db.product.findUniqueOrThrow({where:{id:productId}})).sellingPrice.toString()).toBe('100000');
});
it('uses the exact agreed amount when the displayed percentage or currency rounds',async()=>{
 const productId=await funded();
 await db.product.update({where:{id:productId},data:{sellingPrice:'0.335'}});
 const quote=(unitPriceOverride:string)=>draft({lines:[{productId,quantity:'3',unitPriceOverride}]});
 expect((await quote('0.334')).lines[0]).toMatchObject({gross:'1.01',discount:'0.01',total:'1',priceDiscountPercent:'0.2985'});
 expect((await quote('0')).lines[0]).toMatchObject({discount:'1.01',total:'0',priceDiscountPercent:'100'});
 for(const price of ['0.335','1'])expect((await quote(price)).lines[0]).toMatchObject({discount:'0',priceDiscountPercent:null});
});
it('enforces the business cashier pricing setting for drafts and at payment',async()=>{
 const configure=async(value:boolean,who=owner)=>request(app).patch('/api/businesses/'+business)
  .set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token))
  .send({revision:(await db.business.findUniqueOrThrow({where:{id:business}})).revision,allowCashierPriceChanges:value});
 const productId=await funded('8');
 const line={productId,quantity:'1'};
 const quote=(value:string)=>write('',body({lines:[{...line,unitPriceOverride:value}]}),cashier);
 for(const who of [cashier,foreign,admin])expect((await configure(true,who)).status).toBe(403);
 for(const price of ['0','13'])expect((await quote(price)).body.error.code).toBe('CASHIER_PRICES_LOCKED');
 const atList=await draft({lines:[line]},cashier);
 expect((await write('/'+atList.id,{revision:atList.revision,lines:[{...line,unitPriceOverride:'9'}]},cashier,'patch')).body.error.code).toBe('CASHIER_PRICES_LOCKED');
 expect((await checkout(atList,checkoutBody(atList),cashier)).status).toBe(200);
 try{
  expect((await configure(true)).body.allowCashierPriceChanges).toBe(true);
  expect((await request(app).get('/api/businesses/'+business).set('Cookie',cookie(cashier))).body.business.allowCashierPriceChanges).toBe(true);
  expect((await db.business.findUniqueOrThrow({where:{id:other}})).allowCashierPriceChanges).toBe(false);
  const paid=await draft({lines:[{...line,unitPriceOverride:'8.50'}]},cashier),payment=checkoutBody(paid);
  expect(paid.lines[0]).toMatchObject({gross:'12',discount:'3.5',priceDiscountPercent:'29.1667',total:'8.5'});
  expect((await checkout(paid,payment,cashier)).status).toBe(200);
  const negotiated=await draft({lines:[{...line,unitPriceOverride:'7'}]},cashier);
  await db.product.update({where:{id:productId},data:{sellingPrice:'0'}});
  const zeroPriced=await draft({lines:[{...line,unitPriceOverride:'5.125'}]},cashier);
  expect(zeroPriced.lines[0]).toMatchObject({unitPrice:'5.125',catalogueUnitPrice:'0'});
  expect((await configure(false)).status).toBe(200);
  expect((await checkout(paid,payment,cashier)).status).toBe(200);
  const stockBefore=await stock(source,productId);
  for(const stale of [zeroPriced,negotiated])expect((await checkout(stale,checkoutBody(stale),cashier)).body.error.code).toBe('CASHIER_PRICES_LOCKED');
  expect(await stock(source,productId)).toBe(stockBefore);
  const repriced=await write('/'+negotiated.id,{revision:negotiated.revision,lines:[line]},cashier,'patch');
  expect(repriced.body.total).toBe('0');
  expect((await checkout(repriced.body,checkoutBody(repriced.body),cashier)).status).toBe(200);
 }finally{await configure(false);}
 for(const unitPriceOverride of ['-1','1.00001','1e3','']){
  expect((await write('',body({lines:[{productId:product,quantity:'1',unitPriceOverride}]}))).status).toBe(422);
 }
});
it('requires sufficient payment and a reference for manually recorded card/transfer payments',async()=>{
 const d=await draft();for(const payment of [{method:'CASH',received:'1'},{method:'CARD',received:d.total},{method:'TRANSFER',received:'100',reference:'Bank 123'}])expect((await checkout(d,checkoutBody(d,{payment}))).body.error.code).toBe('PAYMENT_INVALID');
 const r=await checkout(d,checkoutBody(d,{payment:{method:'CARD',received:d.total,reference:'Terminal receipt 123'}}));expect(r.status,r.text).toBe(200);expect(r.body.payment.reference).toBe('Terminal receipt 123');
});
it('reprices expired and changed-price drafts before checkout',async()=>{
 const p=await funded(),d=await draft({lines:[{productId:p,quantity:'1'}]});await db.product.update({where:{id:p},data:{sellingPrice:'15'}});expect((await checkout(d)).body.error.code).toBe('PRICE_CHANGED');
 await db.sale.update({where:{id:d.id},data:{expiresAt:new Date(0)}});expect((await checkout(d)).body.error.code).toBe('QUOTE_EXPIRED');
 const r=await write(`/${d.id}`,{revision:0,lines:[{productId:p,quantity:'1'}]},owner,'patch');expect(r.status).toBe(200);expect(r.body.total).toBe('15');expect((await checkout(r.body)).status).toBe(200);
});
it('rolls back all stock and payment writes when any cart line lacks stock',async()=>{
 const a=await funded('10'),b=await funded('2'),d=await draft({lines:[{productId:a,quantity:'2'},{productId:b,quantity:'2'}]});await db.stockBalance.updateMany({where:{productId:b},data:{onHand:'1'}});expect((await checkout(d)).body.error.code).toBe('INSUFFICIENT_STOCK');expect(await stock(source,a)).toBe('10.0000');expect(await stock(source,b)).toBe('1.0000');expect(await db.stockMovement.count({where:{sourceId:d.id}})).toBe(0);expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(0);expect((await get(`/${d.id}`)).body.status).toBe('DRAFT');
});
it('prevents concurrent overselling and respects reserved stock',async()=>{
 const p=await funded('1'),a=await draft({lines:[{productId:p,quantity:'1'}]}),b=await draft({lines:[{productId:p,quantity:'1'}]});const rows=await Promise.all([checkout(a),checkout(b)]);expect(rows.map(r=>r.status).sort()).toEqual([200,409]);expect(await stock(source,p)).toBe('0.0000');
 const q=await funded('2');const d=await draft({lines:[{productId:q,quantity:'1'}]});await db.stockBalance.updateMany({where:{productId:q},data:{reserved:'2'}});expect((await checkout(d)).body.error.code).toBe('INSUFFICIENT_STOCK');
});
it('completed receipt snapshots and payments are immutable',async()=>{
 const p=await funded(),d=await draft({lines:[{productId:p,quantity:'1'}]});const done=await checkout(d);expect(done.status).toBe(200);
 await db.product.update({where:{id:p},data:{name:'Renamed product',sellingPrice:'99'}});expect((await get(`/${d.id}`)).body.lines[0].name).toBe(d.lines[0].name);
 await expect(db.sale.update({where:{id:d.id},data:{notes:'tamper'}})).rejects.toThrow();await expect(db.saleLine.update({where:{id:done.body.lines[0].id},data:{name:'tamper'}})).rejects.toThrow();await expect(db.salePayment.update({where:{id:done.body.payment.id},data:{reference:'tamper'}})).rejects.toThrow();
 expect((await write(`/${d.id}/cancel`,{revision:1,confirm:true})).body.error.code).toBe('SALE_STATE');
 expect((await write(`/${d.id}/delete`,{revision:done.body.revision,confirm:true})).body.error.code).toBe('SALE_STATE');
});
it('rechecks discount permission and active subscription at checkout',async()=>{
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:cashier.user.id}}});await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'sales.discount':true}}});
 const d=await draft({lines:[{productId:product,quantity:'1',discount:'1',discountReason:'Approved offer'}]},cashier);await db.membership.update({where:{id:member.id},data:{permissionOverrides:{}}});expect((await checkout(d,checkoutBody(d),cashier)).status).toBe(403);
 await db.businessSubscription.update({where:{businessId:business},data:{trialStartedAt:new Date(0),trialEndsAt:new Date(1)}});expect((await checkout(d)).body.error.code).toBe('SUBSCRIPTION_REQUIRED');await db.businessSubscription.update({where:{businessId:business},data:{trialEndsAt:new Date(Date.now()+86400000)}});
});
it('supports three-decimal currencies and rejects fractional pack stock',async()=>{
 const {lineGross,exactMoney,currencyDigits}=await import('../src/sales/money.js');
 expect(currencyDigits('KWD')).toBe(3);expect(currencyDigits('JOD')).toBe(3);expect(currencyDigits('USD')).toBe(2);
 expect(lineGross('1','1.2345',3)).toBe('1.2350');expect(lineGross('2.5','1.005',2)).toBe('2.5100');expect(exactMoney('1.234',3)).toBe(12340n);expect(()=>exactMoney('1.2345',3)).toThrow();expect(()=>lineGross('99999999999999','99999999999999',2)).toThrow();
 const pack=await db.productPack.create({data:{businessId:business,productId:product,name:'Tiny fraction',baseQuantity:'0.0001'}});expect((await write('',body({lines:[{productId:product,packId:pack.id,quantity:'0.1'}]}))).body.error.code).toBe('QUANTITY_PRECISION');
});
it('replays completed sales after expiry but still requires live location authorization',async()=>{
 const d=await draft({},cashier),input=checkoutBody(d);expect((await checkout(d,input,cashier)).status).toBe(200);
 await db.businessSubscription.update({where:{businessId:business},data:{trialStartedAt:new Date(0),trialEndsAt:new Date(1)}});
 try{
  expect((await write('/availability',{locationId:source,productIds:[product]},cashier)).body.error.code).toBe('SUBSCRIPTION_REQUIRED');
  expect((await checkout(d,input,cashier)).status).toBe(200);const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:cashier.user.id}}});await db.locationAssignment.deleteMany({where:{membershipId:member.id}});try{expect((await checkout(d,input,cashier)).status).toBe(404);}finally{await db.locationAssignment.create({data:{businessId:business,membershipId:member.id,locationId:source}});}}
 finally{await db.businessSubscription.update({where:{businessId:business},data:{trialEndsAt:new Date(Date.now()+86400000)}});}
});
it('rolls back payment, sale status and stock when the final audit write fails',async()=>{
 const p=await funded('5'),d=await draft({lines:[{productId:p,quantity:'1'}]}),suffix=randomUUID().replaceAll('-',''),fn=`reject_sale_${suffix}`;
 try{
  await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='sale.completed' AND NEW.target_id='${d.id}' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END $$`);
  await db.$executeRawUnsafe(`CREATE TRIGGER ${fn} BEFORE INSERT ON auth_audit FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  expect((await checkout(d)).status).toBe(500);expect(await stock(source,p)).toBe('5.0000');expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(0);expect((await get(`/${d.id}`)).body.status).toBe('DRAFT');expect(await db.stockMovement.count({where:{sourceId:d.id}})).toBe(0);
 }finally{await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${fn} ON auth_audit`);await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);}
});
it('blocks archiving a shop while its price quote is active',async()=>{
 const shop=await db.location.create({data:{businessId:business,code:'EMPTY-POS',name:'Empty shop',kind:'SHOP'}});await db.stockBalance.create({data:{businessId:business,locationId:shop.id,productId:product,onHand:'2'}});const d=await draft({locationId:shop.id});await db.stockBalance.updateMany({where:{locationId:shop.id},data:{onHand:'0'}});
 const archive=()=>request(app).patch(`/api/businesses/${business}/locations/${shop.id}`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:0,active:false});
 expect((await archive()).body.error.code).toBe('LOCATION_OPEN_SALES');await db.sale.update({where:{id:d.id},data:{expiresAt:new Date(0)}});expect((await archive()).status).toBe(200);expect((await checkout(d)).body.error.code).toBe('LOCATION_ARCHIVED');
});
it('rejects a payment request key used for another sale without deducting stock',async()=>{
 const a=await draft(),b=await draft(),input=checkoutBody(a);expect((await checkout(a,input)).status).toBe(200);const before=await stock(source);expect((await checkout(b,{...checkoutBody(b),clientKey:input.clientKey})).body.error.code).toBe('IDEMPOTENCY_CONFLICT');expect(await stock(source)).toBe(before);
});

it('marks a draft as deleted once, keeps it in its tenant history, and prevents checkout',async()=>{
 const d=await draft({},cashier), url=`/${d.id}/delete`, input={revision:d.revision,confirm:true};
 expect((await get('?status=DRAFT',cashier)).body.items.find((row:any)=>row.id===d.id)).toMatchObject({canDelete:true,revision:d.revision});
 expect((await get('?status=DRAFT',secondCashier)).body.items.find((row:any)=>row.id===d.id)).toMatchObject({canDelete:false});
 expect((await write(url,input,secondCashier)).status).toBe(403);
 expect((await write(url,input,foreign,'post',other)).status).toBe(404);
 expect((await write(url,{...input,revision:d.revision+1},cashier)).body.error.code).toBe('REVISION_CONFLICT');
 const before=await stock(source);
 const results=await Promise.all([write(url,input,cashier),write(url,input,cashier)]);
 for(const response of results)expect(response.body).toMatchObject({status:'DELETED',revision:d.revision+1,capabilities:{checkout:false,edit:false,cancel:false}});
 expect((await get(`/${d.id}`,cashier)).body.status).toBe('DELETED');
 expect((await get('?status=DELETED',cashier)).body.items).toEqual(expect.arrayContaining([expect.objectContaining({id:d.id,status:'DELETED',canDelete:false})]));
 expect((await get('?status=DRAFT',cashier)).body.items.some((row:any)=>row.id===d.id)).toBe(false);
 expect((await checkout(d,checkoutBody(d),cashier)).body.error.code).toBe('SALE_STATE');
 expect(await db.authAudit.count({where:{targetId:d.id,action:'sale.deleted'}})).toBe(1);
 expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(0);
 expect(await stock(source)).toBe(before);
});
it('requires a separate delete permission to cancel drafts while preserving edit access',async()=>{
 const d=await draft({},cashier);
 const member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:cashier.user.id}}});
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'sales.delete':false}}});
 try {
  const read=await get(`/${d.id}`,cashier);
  expect(read.body.capabilities.edit).toBe(true);expect(read.body.capabilities.cancel).toBe(false);
  expect((await write(`/${d.id}/cancel`,{revision:0,confirm:true},cashier)).status).toBe(403);
  expect((await write(`/${d.id}/delete`,{revision:0,confirm:true},cashier)).status).toBe(403);
  expect((await db.sale.findUniqueOrThrow({where:{id:d.id}})).status).toBe('DRAFT');
  await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'sales.delete':true}}});
  expect((await write(`/${d.id}/cancel`,{revision:0,confirm:true},cashier)).status).toBe(200);
 } finally {await db.membership.update({where:{id:member.id},data:{permissionOverrides:member.permissionOverrides!}});}
});

it('configures tax per business, validates access and snapshots discounted tax on quotes and receipts',async()=>{
 const configure=async(value:unknown,who=owner,bid=business,revision?:number)=>request(app).patch(`/api/businesses/${bid}`).set('Cookie',cookie(who)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token)).send({revision:revision??(await db.business.findUniqueOrThrow({where:{id:bid}})).revision,salesTaxRate:value});
 try{
  for(const who of [cashier,foreign,admin])expect((await configure('5',who)).status).toBe(403);
  for(const rate of ['-1','100.0001','1e2','5.12345','',5,null])expect((await configure(rate)).status).toBe(422);
  expect((await configure('5')).status).toBe(200);
  expect((await db.business.findUniqueOrThrow({where:{id:other}})).salesTaxRate.toString()).toBe('0');
  const p=await funded(),d=await draft({lines:[{productId:p,quantity:'2',discount:'4',discountReason:'Test discount'}]});
  expect(Number(d.subtotal)).toBe(24);expect(Number(d.tax)).toBe(1);expect(Number(d.total)).toBe(21);expect(Number(d.lines[0].tax)).toBe(1);
  const rev=(await db.business.findUniqueOrThrow({where:{id:business}})).revision;
  expect((await configure('10')).status).toBe(200);expect((await configure('15',owner,business,rev)).status).toBe(409);
  const completed=await checkout(d);expect(completed.status,completed.text).toBe(200);expect(Number(completed.body.taxRate)).toBe(5);expect(Number(completed.body.payment.amount)).toBe(21);
  const next=await draft({lines:[{productId:p,quantity:'1'}]});expect(Number(next.tax)).toBe(1.2);
  expect((await configure('0')).status).toBe(200);
  const refreshed=await write(`/${next.id}`,{revision:next.revision,lines:[{productId:p,quantity:'1'}]},owner,'patch');expect(refreshed.status).toBe(200);expect(Number(refreshed.body.tax)).toBe(0);expect(Number(refreshed.body.total)).toBe(12);
  expect(Number((await get(`/${d.id}`)).body.tax)).toBe(1);
 }finally{await configure('0');}
});

it('summarizes only the signed-in cashier’s posted payments and open drafts without costs',async()=>{
 const who=await actor('CASHIER',business,source),otherWho=await actor('CASHIER',business,source);
 const mine=await draft({},who);expect((await checkout(mine,checkoutBody(mine,{payment:{method:'CASH',received:'30'}}),who)).status).toBe(200);
 const theirs=await draft({},otherWho);expect((await checkout(theirs,checkoutBody(theirs),otherWho)).status).toBe(200);await draft({},who);
 const r=await get('/my-day',who);expect(r.status,r.text).toBe(200);expect(r.body.payments).toEqual([{method:'CASH',count:1,amount:'24.0000',received:'30.0000',change:'6.0000'}]);expect(r.body.draftCount).toBe(1);expect(r.text).not.toMatch(/unitCost|purchasePrice|estimatedProfit|costAmount/);
 expect((await get('/my-day?actorId='+otherWho.user.id,who)).status).toBe(422);
 expect((await get('/my-day',foreign)).status).toBe(403);expect((await get('/my-day',admin)).status).toBe(403);expect((await get('/my-day',unassigned)).body.payments).toEqual([]);
 const member=await db.membership.findFirstOrThrow({where:{businessId:business,userId:who.user.id}});await db.membership.update({where:{id:member.id},data:{disabledAt:new Date()}});expect((await get('/my-day',who)).status).toBe(403);
});
it('uses business-local day boundaries and drops revoked location access from personal totals',async()=>{
 const who=await actor('CASHIER',business,source),original=await db.business.findUniqueOrThrow({where:{id:business}}),timezone='America/New_York';
 try{
  await db.business.update({where:{id:business},data:{timezone}});
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const bounds=await db.$queryRaw<{start:Date;end:Date}[]>`SELECT (${day}::date)::timestamp AT TIME ZONE ${timezone} AS start,(${day}::date+1)::timestamp AT TIME ZONE ${timezone} AS end`;
  const template=await draft({},who),{invoiceDay:_day,...raw}=await db.sale.findUniqueOrThrow({where:{id:template.id}});
  const instants=[new Date(bounds[0]!.start.getTime()-1),bounds[0]!.start,new Date(bounds[0]!.end.getTime()-1),bounds[0]!.end];
  for(let i=0;i<instants.length;i++){
   const id=randomUUID(),amount=String((i+1)*10);await db.sale.create({data:{...raw,id,clientKey:randomUUID(),reference:'DAY-'+id,status:'COMPLETED',checkoutKey:randomUUID(),checkoutHash:randomUUID(),completedBy:who.user.id,completedName:who.user.name,completedAt:instants[i],subtotal:amount,discount:'0',tax:'0',total:amount}});
   await db.salePayment.create({data:{businessId:business,saleId:id,method:'CARD',amount,received:amount,change:'0',reference:'DAY-'+id,actorId:who.user.id,actorName:who.user.name,createdAt:instants[i]}});
  }
  const r=await get('/my-day',who);expect(r.status,r.text).toBe(200);expect(r.body.day).toBe(day);expect(r.body.timezone).toBe(timezone);expect(r.body.payments).toEqual([{method:'CARD',count:2,amount:'50.0000',received:'50.0000',change:'0.0000'}]);
  const member=await db.membership.findFirstOrThrow({where:{businessId:business,userId:who.user.id}});await db.locationAssignment.deleteMany({where:{businessId:business,membershipId:member.id}});
  const revoked=await get('/my-day',who);expect(revoked.status).toBe(200);expect(revoked.body.payments).toEqual([]);expect(revoked.body.draftCount).toBe(0);
 }finally{await db.business.update({where:{id:business},data:{timezone:original.timezone}});}
});

it('refreshes editable draft pack choices without leaking costs or changing receipt snapshots',async()=>{
 const p=await funded('100'),six=await db.productPack.create({data:{businessId:business,productId:p,name:'Six bottles',baseQuantity:'6'}}),dozen=await db.productPack.create({data:{businessId:business,productId:p,name:'Dozen bottles',baseQuantity:'12'}});
 const retired=await db.productPack.create({data:{businessId:business,productId:p,name:'Old carton',baseQuantity:'24',retiredAt:new Date()}});
 const packIds=(line:any)=>line.availablePacks.map((pack:any)=>pack.id).sort();
 const d=await draft({lines:[{productId:p,quantity:'1'}]},cashier);
 expect(packIds(d.lines[0])).toEqual([six.id,dozen.id].sort());expect(packIds(d.lines[0])).not.toContain(retired.id);
 for(const response of [await get(`/${d.id}`,cashier)]){expect(response.status).toBe(200);expect(packIds(response.body.lines[0])).toEqual([six.id,dozen.id].sort());expect(response.text).not.toMatch(/purchasePrice|unitCost|costAmount|9\.8765/);expect(response.body.lines[0]).not.toHaveProperty('product');}
 // A colleague may read the draft but must not receive edit-only catalogue metadata.
 const colleague=await get(`/${d.id}`,secondCashier);expect(colleague.status).toBe(200);expect(colleague.body.capabilities.edit).toBe(false);expect(colleague.body.lines[0]).not.toHaveProperty('availablePacks');
 const changed=await write(`/${d.id}`,{revision:d.revision,lines:[{productId:p,packId:six.id,quantity:'2'}]},cashier,'patch');expect(changed.status,changed.text).toBe(200);expect(changed.body.total).toBe('144');expect(packIds(changed.body.lines[0])).toEqual([six.id,dozen.id].sort());
 await db.productPack.update({where:{id:six.id},data:{retiredAt:new Date()}});
 const refreshed=await get(`/${d.id}`,cashier);expect(refreshed.status).toBe(200);expect(packIds(refreshed.body.lines[0])).toEqual([dozen.id]);expect(refreshed.body.lines[0].packId).toBe(six.id);expect(refreshed.body.lines[0].packName).toBe('Six bottles');
 expect((await write(`/${d.id}`,{revision:refreshed.body.revision,lines:[{productId:p,packId:six.id,quantity:'2'}]},cashier,'patch')).body.error.code).toBe('PACK_NOT_FOUND');
 const recovered=await write(`/${d.id}`,{revision:refreshed.body.revision,lines:[{productId:p,packId:dozen.id,quantity:'1'}]},cashier,'patch');expect(recovered.status,recovered.text).toBe(200);expect(recovered.body.total).toBe('144');
 const completed=await checkout(recovered.body,checkoutBody(recovered.body),cashier);expect(completed.status,completed.text).toBe(200);expect(completed.body.lines[0]).not.toHaveProperty('availablePacks');expect(completed.body.lines[0]).not.toHaveProperty('product');
 await db.productPack.update({where:{id:dozen.id},data:{name:'Renamed dozen',retiredAt:new Date()}});
 const receipt=await get(`/${d.id}`,cashier);expect(receipt.body.lines[0].packName).toBe('Dozen bottles');expect(receipt.body.lines[0]).not.toHaveProperty('availablePacks');expect(receipt.text).not.toMatch(/purchasePrice|unitCost|costAmount|9\.8765/);
});

it('returns structured client errors across operational API boundaries without mutating sales or stock',async()=>{
 const beforeSales=await db.sale.count({where:{businessId:business}}),beforePayments=await db.salePayment.count({where:{businessId:business}}),beforeStock=await stock(source);
 const paths=['sales','products','locations','transfers','operations/suppliers','operations/purchases',`operations/inventory?locationId=${source}`,'workflows/payments'];
 for(const path of paths)for(const page of ['0','10001','NaN','1&page=2']){
  const response=await request(app).get(`/api/businesses/${business}/${path}${path.includes('?')?'&':'?'}page=${page}`).set('Cookie',cookie(owner));
  expect(response.status,`${path} page=${page}: ${response.text}`).toBe(422);expect(response.body.error.code).toBe('VALIDATION_ERROR');expect(response.body.requestId).toBeTruthy();
 }
 for(const path of ['sales','transfers','operations/purchases','workflows/adjustments']){
  const invalid=await request(app).get(`/api/businesses/${business}/${path}/not-a-uuid`).set('Cookie',cookie(owner));expect(invalid.status,invalid.text).toBe(400);
  const malformed=await request(app).get(`/api/businesses/${business}/${path}/%E0%A4%A`).set('Cookie',cookie(owner));expect(malformed.status,malformed.text).toBe(400);expect(malformed.body.error.code).toBe('INVALID_URL');
 }
 for(const quantity of ['-1','0','1e3','NaN','100000000000000','0.00001']){const result=await write('',body({lines:[{productId:product,quantity}]}));expect(result.status,result.text).toBe(422);}
 expect(await db.sale.count({where:{businessId:business}})).toBe(beforeSales);expect(await db.salePayment.count({where:{businessId:business}})).toBe(beforePayments);expect(await stock(source)).toBe(beforeStock);
});

it('revokes an already-open cashier draft immediately and permits a single checkout only after access is restored',async()=>{
 const who=await actor('CASHIER',business,source),member=await db.membership.findUniqueOrThrow({where:{businessId_userId:{businessId:business,userId:who.user.id}}}),p=await funded('5');
 const d=await draft({lines:[{productId:p,quantity:'1'}]},who),input=checkoutBody(d);
 const unchanged=async()=>{expect(await stock(source,p)).toBe('5.0000');expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(0);expect(await db.stockMovement.count({where:{type:'SALE',sourceId:d.id}})).toBe(0);};
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{'sales.create':false}}});
 expect((await get(`/${d.id}`,who)).body.capabilities.checkout).toBe(false);expect((await checkout(d,input,who)).status).toBe(403);await unchanged();
 await db.membership.update({where:{id:member.id},data:{permissionOverrides:{}}});
 await db.locationAssignment.deleteMany({where:{membershipId:member.id}});expect((await get(`/${d.id}`,who)).status).toBe(404);expect((await checkout(d,input,who)).status).toBe(404);await unchanged();
 await db.locationAssignment.create({data:{businessId:business,locationId:source,membershipId:member.id}});
 await db.membership.update({where:{id:member.id},data:{disabledAt:new Date()}});expect((await checkout(d,input,who)).status).toBe(403);await unchanged();
 await db.membership.update({where:{id:member.id},data:{disabledAt:null}});
 const paid=await checkout(d,input,who);expect(paid.status,paid.text).toBe(200);expect((await checkout(d,input,who)).status).toBe(200);expect(await stock(source,p)).toBe('4.0000');expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(1);
});
it('blocks suspended businesses and inactive products without poisoning checkout retry keys',async()=>{
 const p=await funded('5'),d=await draft({lines:[{productId:p,quantity:'1'}]}),input=checkoutBody(d);
 try{
  await db.business.update({where:{id:business},data:{suspendedAt:new Date()}});expect((await checkout(d,input)).status).toBe(403);
 }finally{await db.business.update({where:{id:business},data:{suspendedAt:null}});}
 await db.product.update({where:{id:p},data:{active:false}});const inactive=await checkout(d,input);expect(inactive.status).toBe(409);expect(inactive.body.error.code).toBe('PRODUCT_INACTIVE');
 expect(await stock(source,p)).toBe('5.0000');expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(0);
 await db.product.update({where:{id:p},data:{active:true}});expect((await checkout(d,input)).status).toBe(200);expect(await stock(source,p)).toBe('4.0000');expect(await db.salePayment.count({where:{saleId:d.id}})).toBe(1);
});

it('prices percentage discounts server-side, persists rates and validates permissions and range',async()=>{
 for(const rate of ['-1','100.0001','101','١٠','1.23456'])expect((await write('',body({lines:[{productId:product,quantity:'1',discountPercent:rate}]}))).status).toBe(422);
 expect((await write('',body({lines:[{productId:product,quantity:'1',discountPercent:'10',discount:'1',discountReason:'Promotion discount'}]}))).status).toBe(422);
 expect((await write('',body({lines:[{productId:product,quantity:'1',discountPercent:'10',discountReason:'Promotion discount'}]}),cashier)).status).toBe(403);

 const p=await funded();
 const d=await draft({lines:[{productId:p,quantity:'2',discountPercent:'12.5'}]});
 expect(d.lines[0].discountReason).toBe('');
 expect(d.subtotal).toBe('24');expect(d.discount).toBe('3');expect(d.total).toBe('21');expect(d.lines[0].discountPercent).toBe('12.5');
 expect((await get(`/${d.id}`)).body.lines[0].discountPercent).toBe('12.5');
 const edited=await write(`/${d.id}`,{revision:d.revision,lines:[{productId:p,quantity:'4',discountPercent:'12.5',discountReason:'VIP'}]},owner,'patch');
 expect(edited.status).toBe(200);expect(edited.body.discount).toBe('6');expect(edited.body.total).toBe('42');expect(edited.body.lines[0].discountReason).toBe('VIP');
 const free=await draft({lines:[{productId:p,quantity:'1',discountPercent:'100',discountReason:''}]});expect(free.total).toBe('0');
 const original=await db.business.findUniqueOrThrow({where:{id:business}});
 try{
  for(const currency of ['USD','SYP']){
   await db.business.update({where:{id:business},data:{baseCurrency:currency}});
   const quoted=await draft({lines:[{productId:p,quantity:'1',discountPercent:'10',discountReason:'Promotion discount'}]});
   expect(quoted.lines[0].discountPercent).toBe('10');expect(quoted.discount).toBe(currency==='SYP'?'1':'1.2');expect(quoted.total).toBe(currency==='SYP'?'11':'10.8');
  }
 }finally{await db.business.update({where:{id:business},data:{baseCurrency:original.baseCurrency}});}
});

it('enforces country currencies and Syria zero tax on the server',async()=>{
 const configure=async(patch:object)=>request(app).patch(`/api/businesses/${business}`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:(await db.business.findUniqueOrThrow({where:{id:business}})).revision,...patch});
 try {
  const saved=await configure({countryCode:'SY',salesTaxRate:'15'});
  expect(saved.status,saved.text).toBe(200);expect(Number(saved.body.salesTaxRate)).toBe(0);
  expect(Number((await draft()).tax)).toBe(0);
  expect((await configure({salesTaxRate:'20'})).body.salesTaxRate).toBe('0');
  expect((await configure({countryCode:'ZZ'})).status).toBe(422);
  expect((await configure({baseCurrency:'SYP'})).body.error.code).toBe('CURRENCY_LOCKED');
  expect((await configure({baseCurrency:'AED'})).body.error.code).toBe('COUNTRY_CURRENCY_REQUIRED');
  await configure({baseCurrency:'USD'});
  await db.business.update({where:{id:business},data:{currencyLockedAt:new Date()}});
  expect((await configure({baseCurrency:'SYP'})).body.error.code).toBe('CURRENCY_LOCKED');
  for(const countryCode of ['AE','SA','QA','OM','JO','LB'])expect((await configure({countryCode,baseCurrency:'USD'})).status).toBe(200);
 } finally {await configure({countryCode:null,salesTaxRate:'0'});}
});

it('snapshots cashier/admin attribution and returns the checkout operator in lists and receipts',async()=>{
 const employee=await actor('CASHIER',business,source),boss=await actor('OWNER');
 await db.authUser.update({where:{id:employee.user.id},data:{name:'Mostafa'}});
 await db.authUser.update({where:{id:boss.user.id},data:{name:'Rabee'}});
 const p=await funded();
 const sale=await draft({lines:[{productId:p,quantity:'1'}]},employee);
 expect(sale).toMatchObject({actorName:'Mostafa',actorRole:'CASHIER',completedName:null,completedRole:null});
 const completed=await checkout(sale,checkoutBody(sale),boss);expect(completed.status,completed.text).toBe(200);
 expect(completed.body).toMatchObject({actorName:'Mostafa',actorRole:'CASHIER',completedName:'Rabee',completedRole:'OWNER'});
 await db.authUser.update({where:{id:employee.user.id},data:{name:'Renamed employee'}});
 await db.authUser.update({where:{id:boss.user.id},data:{name:'Renamed admin'}});
 await db.membership.update({where:{businessId_userId:{businessId:business,userId:employee.user.id}},data:{role:'VIEWER'}});
 expect((await get(`/${sale.id}`)).body).toMatchObject({actorName:'Mostafa',actorRole:'CASHIER',completedName:'Rabee',completedRole:'OWNER'});
 expect((await get()).body.items.find((row:{id:string})=>row.id===sale.id)).toMatchObject({actorName:'Mostafa',actorRole:'CASHIER',completedName:'Rabee',completedRole:'OWNER'});
 expect((await get(`/${sale.id}`,foreign,other)).status).toBe(404);
 const own=await draft({lines:[{productId:p,quantity:'1'}]},boss);
 expect(own).toMatchObject({actorName:'Renamed admin',actorRole:'OWNER'});
});
it('records cashier checkout and leaves unknown legacy roles unset',async()=>{
 const employee=await actor('CASHIER',business,source),p=await funded();
 const sale=await draft({lines:[{productId:p,quantity:'1'}]},employee);
 const completed=await checkout(sale,checkoutBody(sale),employee);
 expect(completed.status).toBe(200);expect(completed.body.completedRole).toBe('CASHIER');
 const legacy=await draft({lines:[{productId:p,quantity:'1'}]});
 await db.sale.update({where:{id:legacy.id},data:{actorRole:null}});
 expect((await get(`/${legacy.id}`)).body).toMatchObject({actorRole:null,actorName:legacy.actorName});
});

it('creates a customer with just a phone and reuses the same record on repeat entry',async()=>{
 await db.business.update({where:{id:business},data:{countryCode:'SY'}});
 const first=await write('/loyalty/customers',{phone:'٠٩٣٤ ٥٦٧ ٨٩٠'},cashier);
 expect(first.status,first.text).toBe(200);
 expect(first.body.customer).toMatchObject({phone:'+963934567890',name:'+963934567890'});
 const repeat=await write('/loyalty/customers',{phone:'+963934567890',name:'Another name'},cashier);
 expect(repeat.body.customer).toEqual(first.body.customer);
});

it('links a normalized customer, counts distinct local days and delivers each earned gift once',async()=>{
 const clock=Date.now(),zone='Asia/Dubai',today=new Date(clock).toISOString().slice(0,10);
 const start=new Date(today+'T20:05:00Z').getTime()-10*86400000;
 await db.businessSubscription.update({where:{businessId:business},data:{trialStartedAt:new Date(start-86400000),trialEndsAt:new Date(start+15*86400000)}});
 const customerPhone='٠٩١٢ ٣٤٥ ٦٧٨';
 const b=await db.business.update({where:{id:business},data:{countryCode:'SY',timezone:zone,booksStartedAt:new Date(start-86400000)}});
 const program={enabled:true,length:10,repeat:true,stages:[{step:5,name:'Fifth gift',productId:product},{step:10,name:'Final gift',productId:null}]};
 const configure=await request(app).put(`/api/businesses/${business}/sales/loyalty/program`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:b.revision,program});
 expect(configure.status,configure.text).toBe(200);
 const registered=await write('/loyalty/customers',{name:'Customer',phone:customerPhone},cashier);
 expect(registered.status,registered.text).toBe(200);
 const id=registered.body.customer.id;
 expect((await write('/loyalty/customers/lookup',{phone:'+963912345678'},cashier)).body.customer.id).toBe(id);
 expect((await get('/loyalty/customers/'+id,foreign,other)).status).toBe(404);
 const linked=()=>draft({customerId:id});
 let finalReward='',fifthSale:Awaited<ReturnType<typeof draft>>;
 try{
  for(let n=1;n<=11;n++){
   const at=start+(n-1)*86400000;
   vi.setSystemTime(at);
   await db.authSession.updateMany({where:{userId:{in:[owner.user.id,cashier.user.id]}},data:{lastSeenAt:new Date(at),expiresAt:new Date(at+86400000)}});
   const d=await linked(),input=checkoutBody(d);
   if(n===1){
    expect((await checkout(d,checkoutBody(d,{payment:{method:'CASH',received:'0'}}))).status).toBe(422);
    const walk=await draft();expect((await checkout(walk)).status).toBe(200);
    expect((await get('/loyalty/customers/'+id)).body.count).toBe(0);
   }
   const second=n===10?await draft({customerId:id},cashier):null;
   const paid=await Promise.all([checkout(d,input),...(second?[checkout(second,checkoutBody(second),cashier)]:[])]);
   for(const r of paid)expect(r.status,r.text).toBe(200);
   expect((await checkout(d,input)).status).toBe(200);
   const card=(await get('/loyalty/customers/'+id)).body;
   expect(card.progress).toBe(n%10);expect(card.count).toBe(n);expect(card.today).toBe(true);
   if(n===5){
    fifthSale=d;
    const gift=card.rewards[0];expect(gift.name).toBe('Fifth gift');
    const before=Number(await stock(source));
    const responses=await Promise.all([owner,cashier].map(who=>write('/loyalty/rewards/'+gift.id+'/redeem',{locationId:source},who)));
    for(const r of responses)expect(r.status,r.text).toBe(200);
    expect(Number(await stock(source))).toBe(before-1);
   }
   if(n===10){finalReward=card.rewards.find((r:{name:string})=>r.name==='Final gift').id;expect(card.cycle).toBe(2);}
   if(n===11)expect(card.rewards.find((r:{id:string})=>r.id===finalReward).redeemedAt).toBeNull();
  }
  const workflow=(suffix:string,payload:object)=>request(app).post(`/api/businesses/${business}/workflows/adjustments${suffix}`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send(payload);
  const returned=await workflow('',{clientKey:randomUUID(),kind:'CUSTOMER_RETURN',locationId:source,sourceId:fifthSale.id,reason:'Full loyalty test return',lines:fifthSale.lines.map((l:{id:string;productId:string;baseQuantity:string})=>({productId:l.productId,sourceLineId:l.id,quantity:l.baseQuantity}))});
  expect(returned.status,returned.text).toBe(201);
  const confirmed=await workflow('/'+returned.body.id+'/status',{revision:returned.body.revision,action:'confirm',confirm:true});
  expect(confirmed.status,confirmed.text).toBe(200);
  const afterReturn=(await get('/loyalty/customers/'+id)).body;
  expect(afterReturn.count).toBe(10);
  expect(afterReturn.rewards.find((r:{name:string})=>r.name==='Fifth gift')).toMatchObject({voided:true,redeemedBy:expect.any(String)});
  expect(afterReturn.rewards.find((r:{id:string})=>r.id===finalReward)).toMatchObject({voided:false,redeemedAt:null});
  const current=await db.business.findUniqueOrThrow({where:{id:business}});
  const replacementProgram={enabled:true,repeat:false,length:2,stages:[{name:'Replacement gift',step:2,productId:null}]};
  const configureAgain=await request(app).put(`/api/businesses/${business}/sales/loyalty/program`).set('Cookie',cookie(owner)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,owner.token)).send({revision:current.revision,program:replacementProgram});
  expect(configureAgain.status,configureAgain.text).toBe(200);
  expect((await get('/loyalty/customers/'+id)).body.rewards).toContainEqual(expect.objectContaining({id:finalReward,name:'Final gift',redeemedAt:null}));
  const cancelDoc=await linked();
  expect((await write('/'+cancelDoc.id+'/cancel',{revision:cancelDoc.revision,confirm:true})).status).toBe(200);
  expect((await get('/loyalty/customers/'+id)).body.count).toBe(10);
 }finally{vi.useRealTimers();await db.authSession.updateMany({where:{userId:{in:[owner.user.id,cashier.user.id]}},data:{lastSeenAt:new Date(),expiresAt:new Date(Date.now()+86400000)}});}
},60000);

it('validates milestone configuration and keeps an out-of-stock gift claimable on a non-renewing card',async()=>{
 const root='/loyalty',item=await funded('1');
 async function configure(program:object,who=owner){
  const {revision}=await db.business.findUniqueOrThrow({where:{id:business}});
  return request(app).put(`/api/businesses/${business}/sales/loyalty/program`).set('Cookie',cookie(who))
   .set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,who.token)).send({revision,program});
 }
 const gift={step:1,name:'Test gift',productId:item},program={length:1,repeat:false,enabled:true,stages:[gift]};
 expect((await configure(program,cashier)).status).toBe(403);
 for(const stages of [[],[gift,gift],[{...gift,step:2}],[{...gift,name:' '}],[{...gift,productId:randomUUID()}]]){
  expect((await configure({...program,stages})).status).toBe(422);
 }
 expect((await configure({...program,enabled:false})).status).toBe(200);
 expect((await write(root+'/customers',{phone:'abc',name:'Test'})).status).toBe(422);
 const reg=await write(root+'/customers',{phone:'+963933333333',name:'Nonrenewing customer'});
 expect(reg.status,reg.text).toBe(200);
 const customerId=reg.body.customer.id;
 const getCard=async()=>(await get(root+'/customers/'+customerId)).body;
 const duplicate=await write(root+'/customers',{phone:'٠٠٩٦٣ ٩٣٣٣٣٣٣٣٣',name:'Other name'});
 expect(duplicate.body.customer).toMatchObject({id:customerId,name:'Nonrenewing customer'});
 const first=await draft({customerId});
 expect((await checkout(first)).status).toBe(200);expect((await getCard()).count).toBe(0);
 expect((await configure(program)).status).toBe(200);
 const paid=await draft({customerId});expect((await checkout(paid)).status).toBe(200);
 const card=await getCard();expect(card).toMatchObject({progress:1,count:1,cycle:1});
 const rewardId=card.rewards[0].id;
 async function adjust(delta:string){await auth.transaction(tx=>postStock(tx,{businessId:business,locationId:source,productId:item,delta,type:'TEST_ADJUSTMENT',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'Test supply',actorId:owner.user.id,notes:''}));}
 const redeem=()=>write(root+'/rewards/'+rewardId+'/redeem',{locationId:source});
 await adjust('-1');expect((await redeem()).body.error.code).toBe('INSUFFICIENT_STOCK');
 expect((await getCard()).rewards[0].redeemedAt).toBeNull();
 await adjust('1');expect((await redeem()).status).toBe(200);expect(await stock(source,item)).toBe('0.0000');
 const tomorrow=new Date(Date.now()+86400000);
 await db.businessSubscription.update({where:{businessId:business},data:{trialEndsAt:new Date(tomorrow.getTime()+86400000)}});
 try{
  vi.setSystemTime(tomorrow);await db.authSession.updateMany({where:{userId:owner.user.id},data:{lastSeenAt:tomorrow,expiresAt:new Date(tomorrow.getTime()+86400000)}});
  const another=await draft({customerId});expect((await checkout(another)).status).toBe(200);
  const final=await getCard();expect(final).toMatchObject({progress:1,count:1,cycle:1});expect(final.rewards).toHaveLength(1);
 }finally{vi.useRealTimers();await db.authSession.updateMany({where:{userId:owner.user.id},data:{lastSeenAt:new Date(),expiresAt:new Date(Date.now()+86400000)}});}
});

it('finds an exact SKU or full length barcode for POS and exposes ambiguous codes for manual selection',async()=>{
 const item=await db.product.findUniqueOrThrow({where:{id:product}});
 const scan=(code:string)=>get(`/products?locationId=${source}&barcode=${encodeURIComponent(code)}`,cashier);
 const bySku=await scan(item.sku.toLowerCase());
 expect(bySku.status).toBe(200);
 expect(bySku.body.items.map((row:{id:string})=>row.id)).toEqual([product]);
 const otherItem=await funded('1'),longBarcode='0'.repeat(127)+'1';
 await db.productBarcode.createMany({data:[item.sku,longBarcode].map(value=>({businessId:business,productId:otherItem,value}))});
 expect((await scan(longBarcode)).body.items.map((row:{id:string})=>row.id)).toEqual([otherItem]);
 expect((await scan(item.sku)).body.items.map((row:{id:string})=>row.id).sort()).toEqual([product,otherItem].sort());
 expect((await scan(longBarcode.slice(0,100))).body.items).toEqual([]);
});

it('saves customer details and notes with the payment and replays the same receipt',async()=>{
 const customer=await write('/loyalty/customers',{phone:'+963955555551',name:'Review customer'});
 const doc=await draft({notes:'Old note'});
 const input=checkoutBody(doc,{customerDetails:{customerId:customer.body.customer.id,customerName:'',notes:'Delivery'}});
 const paid=await checkout(doc,input);
 expect(paid.status,paid.text).toBe(200);
 expect(paid.body).toMatchObject({customerId:customer.body.customer.id,customerName:'Review customer',notes:'Delivery'});
 const replay=await checkout(doc,input);
 expect(replay.body).toEqual(paid.body);
});

it('posts a full 100-line basket once, preserving mixed-pack rounding and reservation checks', async () => {
  const products = Array.from({ length: 99 }, (_, i) => ({
    id: randomUUID(), businessId: business, sku: 'BULK-' + i, name: 'Bulk item ' + i,
    unit: 'PIECE', purchasePrice: '0.005', sellingPrice: '2',
  }));
  const first = products[0]!.id;
  await db.product.createMany({ data: products });
  await db.stockBalance.createMany({ data: products.map(({ id }) => ({
    businessId: business, locationId: source, productId: id, onHand: id === first ? '4' : '1',
  })) });
  await db.stockBalance.create({ data: { businessId: business, locationId: destination, productId: first, onHand: '12' } });
  const pack = await db.productPack.create({ data: { businessId: business, productId: first, name: 'Three', baseQuantity: '3' } });
  const sale = await draft({ lines: [
    ...products.map(p => ({ productId: p.id, quantity: '1' })),
    { productId: first, packId: pack.id, quantity: '1' },
  ] });
  const payment = checkoutBody(sale);
  const key = { businessId: business, locationId: source, productId: first };
  await db.stockBalance.updateMany({ where: key, data: { reserved: '1' } });
  expect((await checkout(sale, payment)).body.error.code).toBe('INSUFFICIENT_STOCK');
  const where = { businessId: business, sourceId: sale.id };
  expect(await db.stockMovement.count({ where })).toBe(0);
  expect(await db.journalEntry.count({ where })).toBe(0);
  await db.stockBalance.updateMany({ where: key, data: { reserved: '0' } });
  for (let i = 0; i < 2; i++) {
    const result = await checkout(sale, payment);
    expect(result.status, result.text).toBe(200);
    expect(result.body.lines).toHaveLength(100);
  }
  const movements = await db.stockMovement.findMany({ where });
  expect(movements).toHaveLength(100);
  // 98 singles round to one cent each. Four units of the first product cost
  // two cents in total even when the three-pack is sold before the single.
  const costs = new Map(movements.map(m => [m.sourceLineId, m.costAmount!.toFixed(2)]));
  const lines = await db.saleLine.findMany({ where: { businessId: business, saleId: sale.id } });
  for (const line of lines) expect(line.costAmount!.toFixed(2)).toBe(costs.get(line.id));
  const entry = await db.journalEntry.findFirstOrThrow({ where, include: { lines: true } });
  expect(entry.lines.find(l => l.purpose === 'cost')!.amount.toFixed(2)).toBe('1.00');
  expect(await db.stockBalance.count({ where: {
    businessId: business, locationId: source, productId: { in: products.map(p => p.id) }, onHand: 0,
  } })).toBe(99);
  expect(await stock(destination, first)).toBe('12.0000');
});

it('keeps independent baskets and their payments separate during a cashier burst', async () => {
  const cashiers = [cashier, secondCashier, await actor('CASHIER', business, source), await actor('CASHIER', business, source)];
  const products = [];
  for (const person of cashiers) products.push({ person, productId: await funded('2') });
  const sales = await Promise.all(products.map(({ person, productId }) =>
    draft({ lines: [{ productId, quantity: '1' }] }, person)));
  const payments = sales.map(sale => checkoutBody(sale));
  const results = await Promise.all(sales.map((sale, i) => checkout(sale, payments[i], cashiers[i])));
  expect(results.map(r => r.status)).toEqual([200, 200, 200, 200]);
  const ids = sales.map(sale => sale.id);
  expect(await db.salePayment.count({ where: { businessId: business, saleId: { in: ids } } })).toBe(4);
  const postings = { businessId: business, sourceId: { in: ids } };
  expect(await db.stockMovement.count({ where: postings })).toBe(4);
  expect(await db.journalEntry.count({ where: postings })).toBe(4);
  for (const { productId } of products) expect(await stock(source, productId)).toBe('1.0000');
});
