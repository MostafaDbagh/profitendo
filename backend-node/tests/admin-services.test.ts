import {paymentDetailsKey} from '../src/billing/payment-details.js';
import {randomBytes,randomUUID} from 'node:crypto';
import {beforeAll,afterAll,it,expect} from 'vitest';
import request from 'supertest';
import {pino} from 'pino';
import {createDatabase} from '../src/database.js';
import {createApp} from '../src/app.js';
import {AuthService,type AuthContext} from '../src/auth/service.js';
import {readAuthSettings} from '../src/auth/settings.js';
import {csrfFor,encrypt,passwordHash} from '../src/auth/crypto.js';
import {billingState} from '../src/billing/entitlements.js';
import {CheckoutService} from '../src/billing/paypal/checkout.js';
import type {PayPalProvider} from '../src/billing/paypal/client.js';
const url=process.env.TEST_DATABASE_URL;if(!url||!new URL(url).pathname.endsWith('_test'))throw new Error('Dedicated TEST_DATABASE_URL required');
const db=createDatabase(url),settings=readAuthSettings({AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3100'}),auth=new AuthService(db,settings),scope=randomUUID();
const provider={scope,getPlan:async()=>{throw new Error('Must not call provider before approval');}} as unknown as PayPalProvider;
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth,provider);
const ids:string[]=[],bids:string[]=[],pids:string[]=[],tickets:string[]=[];let admin:AuthContext,owner:AuthContext,other:AuthContext,bid:string,planId:string,hash:string;
const cookie=(c:AuthContext)=>`pl_session=${c.token}`;
function get(path:string,c=admin){return request(app).get('/api'+path).set('Cookie',cookie(c));}
function write(path:string,body:object,c=admin,method:'post'|'patch'|'put'='post'){return request(app)[method]('/api'+path).set('Cookie',cookie(c)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,c.token)).send(body);}
async function actor(role:'SUPER_ADMIN'|'USER'='USER'){const id=randomUUID();ids.push(id);const u=await db.authUser.create({data:{id,name:'Test Subscriber',email:`${id}@example.test`,passwordHash:hash,emailVerifiedAt:new Date(),platformRole:role,mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}});return auth.transaction(tx=>auth.makeSession(tx,u,true));}
beforeAll(async()=>{hash=await passwordHash('Admin test passphrase 123!');admin=await actor('SUPER_ADMIN');owner=await actor();other=await actor();const b=await db.business.create({data:{name:'Subscriber test '+scope}});bid=b.id;bids.push(bid);await db.membership.create({data:{businessId:bid,userId:owner.user.id,role:'OWNER'}});const plan=await db.billingPlan.create({data:{code:'test-'+scope,name:'Monthly',nameAr:'شهري',priceMinor:1900,currency:'USD',interval:'MONTH',trialDays:0,maxMembers:5,maxWarehouses:2,maxShops:3,published:true}});planId=plan.id;pids.push(planId);});
const paymentDefaults={SHAM_CASH:'Test wallet 001',BANK_TRANSFER:'Test bank\nAccount 002',CASH:'Test office',PAYPAL:'billing@example.test'};
let originalDetails:string|undefined;
beforeAll(async()=>{
 const where={key:paymentDetailsKey};
 originalDetails=(await db.systemMetadata.findUnique({where}))?.value;
 const value=JSON.stringify({revision:1,...paymentDefaults});
 await db.systemMetadata.upsert({where,create:{...where,value},update:{value}});
});
afterAll(async()=>{
 const where={key:paymentDetailsKey};
 if(originalDetails!==undefined)await db.systemMetadata.update({where,data:{value:originalDetails}});
 else await db.systemMetadata.deleteMany({where});
 await db.location.deleteMany({where:{businessId:{in:bids}}});await db.manualSubscriptionPayment.deleteMany({where:{businessId:{in:bids}}});await db.supportTicket.deleteMany({where:{id:{in:tickets}}});await db.billingReceipt.deleteMany({where:{checkout:{businessId:{in:bids}}}});await db.billingCheckout.deleteMany({where:{businessId:{in:bids}}});await db.billingAudit.deleteMany({where:{actorId:{in:ids}}});await db.authAudit.deleteMany({where:{userId:{in:ids}}});await db.business.deleteMany({where:{id:{in:bids}}});await db.billingPlan.deleteMany({where:{id:{in:pids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});await db.$disconnect();});
it('allows trial immediately and denies unapproved paid checkout before any provider call',async()=>{
 const trial=await db.billingPlan.create({data:{code:'trial-'+scope,name:'Trial',nameAr:'تجربة',priceMinor:null,trialDays:7,maxMembers:5,maxWarehouses:1,maxShops:1,published:true}});pids.push(trial.id);
 expect((await write(`/billing/businesses/${bid}/trial`,{planId:trial.id},owner)).status).toBe(201);
 expect((await get('/businesses/'+bid,owner)).body.subscriptionAccess.features).toEqual({growth:false,pro:false});
 await expect(new CheckoutService(auth,provider).create(owner,bid,planId,'P-123456789012345678901234')).rejects.toMatchObject({code:'PAID_APPROVAL_REQUIRED'});
 expect((await auth.transaction(tx=>billingState(tx,bid))).active).toBe(true);
 expect((await write(`/billing/businesses/${bid}/approvals`,{planId},other)).status).toBe(403);
});
it('reviews a request with revisions, reason and audit; approval itself does not create paid access',async()=>{
 const path=`/billing/businesses/${bid}/approvals`;const first=await write(path,{planId},owner);expect(first.status).toBe(201);const id=first.body.id;
 expect((await write(path,{planId},owner)).body.id).toBe(id);
 expect((await get('/billing/approvals',owner)).status).toBe(403);
 expect((await write('/billing/approvals/'+id,{status:'APPROVED',reason:'Reviewed account',revision:0},owner,'patch')).status).toBe(403);
 const valid={status:'REJECTED',reason:'Please clarify business information',revision:0};
 expect((await request(app).patch('/api/billing/approvals/'+id).set('Cookie',cookie(admin)).set('Origin',settings.appOrigin).send(valid)).status).toBe(403);
 expect((await write('/billing/approvals/'+id,{...valid,reason:''},admin,'patch')).status).toBe(422);
 expect((await write('/billing/approvals/'+id,valid,admin,'patch')).status).toBe(200);
 expect((await auth.transaction(tx=>billingState(tx,bid))).status).toBe('TRIAL');
 expect((await get(path,owner)).body[0].reason).toBe(valid.reason);
 const retried=await write(path,{planId},owner);expect(retried.body.status).toBe('PENDING');
 expect((await write('/billing/approvals/'+id,{...valid,status:'APPROVED'},admin,'patch')).status).toBe(409);
 expect((await write('/billing/approvals/'+id,{...valid,status:'APPROVED',revision:retried.body.revision},admin,'patch')).status).toBe(200);
 expect((await auth.transaction(tx=>billingState(tx,bid))).status).toBe('TRIAL');expect(await db.billingCheckout.count({where:{businessId:bid}})).toBe(0);
 expect(await db.billingAudit.count({where:{businessId:bid,action:'approval.approved'}})).toBe(1);
});
it('reports verified receipts only for the current provider and month, separating currencies',async()=>{
 const c=await db.billingCheckout.create({data:{businessId:bid,planId,scope,providerPlanId:'P-123456789012345678901234'}});
 for(const [currency,amountMinor,receiptScope,paidAt] of [['USD',1900,scope,'2026-11-10'],['EUR',2500,scope,'2026-11-11'],['USD',9999,'other-scope','2026-11-10'],['USD',5000,scope,'2026-10-10']] as const)await db.billingReceipt.create({data:{checkoutId:c.id,scope:receiptScope,transactionId:randomUUID(),eventId:randomUUID(),currency,amountMinor,paidAt:new Date(paidAt)}});
 const result=await get('/platform/revenue?month=2026-11');expect(result.status).toBe(200);expect(result.body.total).toBe(2);expect(result.body.totals).toEqual(expect.arrayContaining([expect.objectContaining({currency:'USD',amountMinor:1900}),expect.objectContaining({currency:'EUR',amountMinor:2500})]));
 for(const path of ['/platform/revenue','/platform/subscribers'])expect((await get(path,owner)).status).toBe(403);
 expect((await get('/platform/revenue?month=bad')).status).toBe(422);
 await db.billingCheckout.update({where:{id:c.id},data:{paidFrom:new Date(Date.now()-10000),paidUntil:new Date(Date.now()+86400000),providerStatus:'ACTIVE',paidTransaction:'fixture-paid',activatedTransaction:'fixture-paid'}});
 expect((await auth.transaction(tx=>billingState(tx,bid))).status).toBe('ACTIVE');
 await db.paidApproval.updateMany({where:{businessId:bid},data:{status:'REJECTED'}});
 expect((await auth.transaction(tx=>billingState(tx,bid))).status).toBe('TRIAL');
});
it('keeps signed-in conversations private and lets admins reply/resolve with stale-write protection',async()=>{
 const r=await write('/support/tickets',{subject:'Billing question',body:'Please help with my plan.',category:'BILLING',businessId:bid},owner);expect(r.status).toBe(201);const id=r.body.id;tickets.push(id);
 expect((await get('/support/tickets/'+id,other)).status).toBe(404);expect((await get('/support/admin/tickets',owner)).status).toBe(403);
 expect((await write('/support/tickets/'+id+'/messages',{body:'Intrusion'},other)).status).toBe(404);
 expect((await write('/support/admin/tickets/'+id+'/messages',{body:'We can help you choose.'})).status).toBe(200);
 const thread=await get('/support/tickets/'+id,owner);expect(thread.body.messages).toHaveLength(2);expect(thread.body.messages[1].fromAdmin).toBe(true);expect(thread.body).not.toHaveProperty('guestTokenHash');
 expect((await write('/support/admin/tickets/'+id,{revision:0,status:'RESOLVED'},admin,'patch')).status).toBe(409);
 expect((await write('/support/admin/tickets/'+id,{revision:thread.body.revision,status:'RESOLVED'},admin,'patch')).status).toBe(200);
 expect((await write('/support/tickets/'+id+'/messages',{body:'One more question'},owner)).status).toBe(200);
 expect((await get('/support/tickets/'+id,owner)).body.status).toBe('NEW');
 expect((await write('/support/tickets',{subject:'Fake business',category:'GENERAL',body:'Hello',businessId:randomUUID()},owner)).status).toBe(403);
});
it('protects public conversations with a private hashed token and validates input',async()=>{
 const input={name:'Visitor',email:`visitor-${scope}@example.test`,subject:'Subscription enquiry',category:'GENERAL',body:'Please explain the plans.'};
 const send=(data:object)=>request(app).post('/api/support/public').set('Origin',settings.appOrigin).send(data);
 expect((await send({...input,fromAdmin:true})).status).toBe(422);
 const r=await send(input);expect(r.status).toBe(201);tickets.push(r.body.id);expect(r.body.token).toHaveLength(43);
 const path='/api/support/public/'+r.body.id;expect((await request(app).get(path)).status).toBe(404);expect((await request(app).get(path).set('X-Support-Token','x'.repeat(43))).status).toBe(404);
 expect((await request(app).get(path).set('X-Support-Token',r.body.token)).status).toBe(200);
 const stored=await db.supportTicket.findUniqueOrThrow({where:{id:r.body.id}});expect(stored.guestTokenHash).not.toBe(r.body.token);
 expect((await get('/support/tickets',owner)).body.items.some((t:{id:string})=>t.id===r.body.id)).toBe(false);
 expect((await write('/support/admin/tickets/'+r.body.id+'/messages',{body:'Hello visitor'})).status).toBe(200);
 const reply=await request(app).get(path).set('X-Support-Token',r.body.token);expect(reply.body.messages[1].body).toBe('Hello visitor');
});

it('edits only unused drafts and records precise before/after terms',async()=>{
 const input={code:'draft-'+randomUUID(),name:'Draft annual',nameAr:'خطة سنوية',priceMinor:9900,currency:'USD',interval:'YEAR',trialDays:0,maxMembers:10,maxWarehouses:2,maxShops:5};
 const created=await write('/billing/plans',input);expect(created.status).toBe(201);pids.push(created.body.id);
 const path='/billing/plans/'+created.body.id+'/draft',next={...input,priceMinor:12900,maxMembers:20,revision:0};
 expect((await write(path,next,owner,'put')).status).toBe(403);
 expect((await write(path,next,admin,'put')).status).toBe(200);
 expect((await write(path,next,admin,'put')).status).toBe(409);
 const audit=await db.billingAudit.findFirstOrThrow({where:{planId:created.body.id,action:'plan.updated'}});
 expect(audit.changes).toMatchObject({before:{priceMinor:9900,maxMembers:10},after:{priceMinor:12900,maxMembers:20}});
 await db.paidApproval.create({data:{businessId:bid,planId:created.body.id,requestedBy:owner.user.id}});
 expect((await write(path,{...next,revision:1},admin,'put')).body.error.code).toBe('PLAN_IN_USE');
 const history=await get('/billing/audit');expect(history.body.items.some((r:{businessName?:string})=>r.businessName?.startsWith('Subscriber test'))).toBe(true);
});
it('reports payment and renewal separately, and hides renewal after cancellation',async()=>{
 const renewal=new Date(Date.now()+86400000);
 await db.billingCheckout.update({where:{businessId:bid},data:{providerStatus:'ACTIVE',nextBillingAt:renewal}});
 let list=await get('/platform/subscribers?q='+encodeURIComponent('Subscriber test '+scope));
 expect(list.status).toBe(200);expect(list.body.items[0]).toMatchObject({renewalAt:renewal.toISOString(),paymentStatus:'PAYMENT_RECEIVED',owners:[{email:owner.user.email}]});
 await db.billingCheckout.update({where:{businessId:bid},data:{providerStatus:'CANCELLED'}});
 list=await get('/platform/subscribers?q='+encodeURIComponent('Subscriber test '+scope));expect(list.body.items[0].renewalAt).toBeNull();
 await db.billingCheckout.update({where:{businessId:bid},data:{accessHold:true}});
 list=await get('/platform/subscribers?q='+encodeURIComponent('Subscriber test '+scope));expect(list.body.items[0].paymentStatus).toBe('PAYMENT_REVIEW');
});
it('lists new signups, contacts, remaining trial days and disabled owners',async()=>{
 const email=`new-signup-${randomUUID()}@example.test`;
 await auth.register({email,password:'Registration audit password 512!',name:'New Signup Owner',businessName:'New Signup '+scope,phone:'+971501234567'});
 const user=await db.authUser.findUniqueOrThrow({where:{email}});ids.push(user.id);
 const member=await db.membership.findFirstOrThrow({where:{userId:user.id}});bids.push(member.businessId);
 let list=await get('/platform/subscribers?q='+encodeURIComponent(email));expect(list.status).toBe(200);expect(list.body.total).toBe(1);
 const trialPath='/platform/subscribers?view=trials&q='+encodeURIComponent(email);
 expect((await get(trialPath)).body.total).toBe(0);
 expect((await get(trialPath,owner)).status).toBe(403);
 const row=list.body.items[0];expect(row).toMatchObject({id:member.businessId,status:'NOT_STARTED',paymentStatus:'NO_PAYMENTS',trialDaysRemaining:null,owners:[{name:'New Signup Owner',email,phone:'+971501234567',phoneVerified:false}]});
 expect(row.owners[0]).not.toHaveProperty('pendingPhone');expect(row.owners[0]).not.toHaveProperty('passwordHash');expect(row.createdAt).toBeTruthy();
 const plan=await db.billingPlan.findFirstOrThrow({where:{code:'trial-'+scope}});
 await db.businessSubscription.create({data:{businessId:member.businessId,planId:plan.id,trialStartedAt:new Date(Date.now()-86400000),trialEndsAt:new Date(Date.now()+2.5*86400000)}});
 list=await get('/platform/subscribers?q='+encodeURIComponent(email));expect(list.body.items[0]).toMatchObject({status:'TRIAL',trialDaysRemaining:3,paymentStatus:'NO_PAYMENTS'});
 expect((await get(trialPath)).body.items[0]).toMatchObject({id:member.businessId,status:'TRIAL'});
 await db.businessSubscription.update({where:{businessId:member.businessId},data:{trialEndsAt:new Date(Date.now()-1000)}});
 list=await get('/platform/subscribers?q='+encodeURIComponent(email));expect(list.body.items[0]).toMatchObject({status:'EXPIRED',trialDaysRemaining:null});
 expect((await get(trialPath)).body.items[0]).toMatchObject({id:member.businessId,status:'EXPIRED'});
 await db.membership.update({where:{id:member.id},data:{disabledAt:new Date()}});
 list=await get('/platform/subscribers?q='+encodeURIComponent('New Signup Owner'));expect(list.body.items.some((r:any)=>r.id===member.businessId&&r.owners[0].disabled)).toBe(true);
 expect((await get('/platform/subscribers?q='+encodeURIComponent(email),owner)).status).toBe(403);
});
it('confirms external payments with audit, entitlements, revenue and retry protection',async()=>{
 const b=await db.business.create({data:{name:'Manual payment '+scope}});bids.push(b.id);
 await db.membership.create({data:{businessId:b.id,userId:other.user.id,role:'OWNER'}});
 const path=`/platform/subscribers/${b.id}/payments`,input={requestKey:randomUUID(),planId,method:'SHAM_CASH',reference:'cash-'+scope,confirmed:true};
 expect((await write(path,input,other)).status).toBe(403);
 expect((await request(app).post('/api'+path).set('Cookie',cookie(admin)).set('Origin',settings.appOrigin).send(input)).status).toBe(403);
 expect((await write(path,{...input,confirmed:false})).status).toBe(422);
 const first=await write(path,input);expect(first.status).toBe(201);
 const retry=await write(path,input);expect(retry.status).toBe(201);expect(retry.body.id).toBe(first.body.id);
 expect((await write(path,{...input,requestKey:randomUUID()})).status).toBe(409);
 expect(await db.manualSubscriptionPayment.count({where:{businessId:b.id}})).toBe(1);
 expect(await auth.transaction(tx=>billingState(tx,b.id))).toMatchObject({status:'ACTIVE',active:true});
 expect((await get('/platform/subscribers?q='+encodeURIComponent('Manual payment '+scope))).body.items[0]).toMatchObject({status:'ACTIVE',paymentStatus:'PAYMENT_RECEIVED',trialDaysRemaining:null,lastPayment:{amountMinor:1900,currency:'USD'}});
 const audit=await db.billingAudit.findFirstOrThrow({where:{businessId:b.id,action:'subscription.manually_activated'}});expect(audit.actorId).toBe(admin.user.id);
 const revenue=await get('/platform/revenue?month='+new Date().toISOString().slice(0,7));expect(revenue.body.items.some((r:any)=>r.reference===input.reference)).toBe(true);
 const second=await write(path,{...input,requestKey:randomUUID(),reference:input.reference+'-renewal'});expect(second.status).toBe(201);expect(second.body.startsAt).toBe(first.body.endsAt);
 expect((await write(`/platform/subscribers/${bid}/payments`,{...input,requestKey:randomUUID(),reference:'blocked-'+scope})).status).toBe(409);
 await db.manualSubscriptionPayment.updateMany({where:{businessId:b.id},data:{startsAt:new Date(Date.now()-86400000*40),endsAt:new Date(Date.now()-1000)}});
 expect(await auth.transaction(tx=>billingState(tx,b.id))).toMatchObject({status:'EXPIRED',active:false});
});
it('requires Super Admin confirmation for each verified PayPal payment',async()=>{
 const b=await db.business.create({data:{name:'Provider activation '+scope}});bids.push(b.id);
 await db.paidApproval.create({data:{businessId:b.id,planId,requestedBy:owner.user.id,status:'APPROVED'}});
 const txid='provider-'+randomUUID(),until=new Date(Date.now()+86400000*30);
 const checkout=await db.billingCheckout.create({data:{businessId:b.id,planId,scope,providerPlanId:'P-TEST',providerStatus:'ACTIVE',paidFrom:new Date(Date.now()-1000),paidUntil:until,paidTransaction:txid}});
 await db.billingReceipt.create({data:{checkoutId:checkout.id,scope,transactionId:txid,eventId:randomUUID(),amountMinor:1900,currency:'USD',paidAt:new Date()}});
 expect(await auth.transaction(tx=>billingState(tx,b.id))).toMatchObject({active:false,status:'AWAITING_ACTIVATION'});
 const path=`/platform/subscribers/${b.id}/activate`,input={revision:0,transactionId:txid,confirmed:true};
 expect((await write(path,input,owner)).status).toBe(403);
 expect((await request(app).post('/api'+path).set('Cookie',cookie(admin)).set('Origin',settings.appOrigin).send(input)).status).toBe(403);
 expect((await write(path,{...input,revision:99})).status).toBe(409);
 await db.paidApproval.updateMany({where:{businessId:b.id,planId},data:{paymentMethod:'BANK_TRANSFER'}});
 expect((await write(path,input)).body.error.code).toBe('PAYMENT_METHOD_MISMATCH');
 await db.paidApproval.updateMany({where:{businessId:b.id,planId},data:{paymentMethod:'PAYPAL'}});
 await db.location.createMany({data:[1,2,3,4].map(n=>({businessId:b.id,kind:'SHOP',code:'S'+n,name:'Shop '+n}))});
 expect((await write(path,input)).body.error.code).toBe('PLAN_CAPACITY_EXCEEDED');
 expect(await auth.transaction(tx=>billingState(tx,b.id))).toMatchObject({active:false,status:'AWAITING_ACTIVATION'});
 await db.location.updateMany({where:{businessId:b.id,code:'S4'},data:{archivedAt:new Date()}});
 expect((await write(path,input)).status).toBe(200);expect((await write(path,input)).status).toBe(200);
 expect(await db.billingAudit.count({where:{businessId:b.id,action:'subscription.payment_activated'}})).toBe(1);
 expect(await auth.transaction(tx=>billingState(tx,b.id))).toMatchObject({active:true,status:'ACTIVE'});
 await db.billingCheckout.update({where:{id:checkout.id},data:{paidTransaction:txid+'-next',revision:{increment:1}}});
 expect(await auth.transaction(tx=>billingState(tx,b.id))).toMatchObject({active:false,status:'AWAITING_ACTIVATION'});
 expect((await write(path,{...input,revision:2,transactionId:txid+'-next'})).status).toBe(409);
});
it('replaces active and prepaid periods immediately without losing history or reviving old access',async()=>{
 const b=await db.business.create({data:{name:'Switch '+scope}});bids.push(b.id);
 const annual=await db.billingPlan.create({data:{code:'annual-'+scope,name:'Annual',nameAr:'سنوية',priceMinor:20000,currency:'USD',interval:'YEAR',trialDays:0,maxMembers:10,maxWarehouses:5,maxShops:10,published:true}});pids.push(annual.id);
 const path=`/platform/subscribers/${b.id}/payments`;
 const pay=(plan:string,extra:object={})=>({method:'SHAM_CASH',confirmed:true,planId:plan,requestKey:randomUUID(),reference:randomUUID(),...extra});
 const first=await write(path,pay(annual.id));expect(first.status).toBe(201);
 const renewal=await write(path,pay(annual.id,{expectedPaymentId:first.body.id}));expect(renewal.status).toBe(201);
 const input=pay(planId,{expectedPaymentId:renewal.body.id,replaceActivePlan:true});
 expect((await write(path,{...input,replaceActivePlan:false})).status).toBe(409);
 expect((await write(path,input,owner)).status).toBe(403);
 const before=Date.now(),changed=await write(path,input);expect(changed.status).toBe(201);
 expect(new Date(changed.body.startsAt).getTime()).toBeGreaterThanOrEqual(before);
 const duration=new Date(changed.body.endsAt).getTime()-new Date(changed.body.startsAt).getTime();expect(duration).toBeGreaterThanOrEqual(28*86400000);expect(duration).toBeLessThanOrEqual(31*86400000);
 expect(changed.body.amountMinor).toBe(1900);expect((await write(path,input)).body.id).toBe(changed.body.id);
 expect((await write(path,pay(annual.id,{expectedPaymentId:renewal.body.id,replaceActivePlan:true}))).status).toBe(409);
 const old=await db.manualSubscriptionPayment.findUniqueOrThrow({where:{id:first.body.id}});expect(old.endsAt.toISOString()).toBe(first.body.endsAt);expect(old.amountMinor).toBe(20000);expect(old.supersededAt).not.toBeNull();
 expect(await db.manualSubscriptionPayment.count({where:{businessId:b.id,supersededAt:{not:null}}})).toBe(2);
 expect(await auth.transaction(tx=>billingState(tx,b.id))).toMatchObject({active:true,subscription:{planId}});
 expect(await auth.transaction(tx=>billingState(tx,b.id,new Date(new Date(changed.body.endsAt).getTime()+1)))).toMatchObject({active:false});
 const audit=await db.billingAudit.findFirstOrThrow({where:{businessId:b.id,action:'subscription.plan_changed'}});expect(audit.actorId).toBe(admin.user.id);expect(audit.changes).toMatchObject({creditMinor:0,paymentId:changed.body.id});
 expect((await write(path,pay(annual.id,{reference:input.reference,expectedPaymentId:changed.body.id,replaceActivePlan:true}))).status).toBe(409);
 expect((await db.manualSubscriptionPayment.findUniqueOrThrow({where:{id:changed.body.id}})).supersededAt).toBeNull();
 const competing=await Promise.all([write(path,pay(annual.id,{expectedPaymentId:changed.body.id,replaceActivePlan:true})),write(path,pay(annual.id,{expectedPaymentId:changed.body.id,replaceActivePlan:true}))]);expect(competing.map(r=>r.status).sort()).toEqual([201,409]);
 expect(await db.manualSubscriptionPayment.count({where:{businessId:b.id}})).toBe(4);
 const winner=competing.find(r=>r.status===201)!;const yearDays=(new Date(winner.body.endsAt).getTime()-new Date(winner.body.startsAt).getTime())/86400000;expect(yearDays).toBeGreaterThanOrEqual(365);expect(yearDays).toBeLessThanOrEqual(366);
 const revenue=await get('/platform/revenue?month='+new Date().toISOString().slice(0,7));expect(revenue.body.items.filter((r:any)=>[first.body.reference,renewal.body.reference,input.reference,winner.body.reference].includes(r.reference))).toHaveLength(4);
});
it('rejects a downgrade below people, pending invitations, stores or warehouses',async()=>{
 const b=await db.business.create({data:{name:'Capacity '+scope}});bids.push(b.id);
 const small=await db.billingPlan.create({data:{code:'small-'+scope,name:'Small',nameAr:'صغيرة',priceMinor:100,currency:'USD',interval:'MONTH',trialDays:0,maxMembers:1,maxWarehouses:0,maxShops:0,published:true}});pids.push(small.id);
 await db.membership.create({data:{businessId:b.id,userId:owner.user.id,role:'OWNER'}});
 const path=`/platform/subscribers/${b.id}/payments`,initial=await write(path,{requestKey:randomUUID(),reference:randomUUID(),planId,method:'SHAM_CASH',confirmed:true});expect(initial.status).toBe(201);
 const input={requestKey:randomUUID(),reference:randomUUID(),planId:small.id,method:'SHAM_CASH',confirmed:true,expectedPaymentId:initial.body.id,replaceActivePlan:true};
 const member=await db.membership.create({data:{businessId:b.id,userId:other.user.id,role:'VIEWER'}});
 expect((await write(path,input)).body.error.code).toBe('PLAN_CAPACITY_EXCEEDED');await db.membership.delete({where:{id:member.id}});
 const invitation=await db.invitation.create({data:{businessId:b.id,email:'reserved@example.test',tokenHash:randomUUID(),role:'VIEWER',invitedBy:owner.user.id,expiresAt:new Date(Date.now()+86400000)}});
 expect((await write(path,input)).body.error.code).toBe('PLAN_CAPACITY_EXCEEDED');await db.invitation.delete({where:{id:invitation.id}});
 for(const kind of ['SHOP','WAREHOUSE'] as const){const location=await db.location.create({data:{businessId:b.id,name:kind,code:kind,kind}});expect((await write(path,input)).body.error.code).toBe('PLAN_CAPACITY_EXCEEDED');await db.location.delete({where:{id:location.id}});}
 expect(await db.manualSubscriptionPayment.count({where:{businessId:b.id}})).toBe(1);expect((await write(path,input)).status).toBe(201);
});

it('routes service and feature requests to platform support and scopes customer history',async()=>{
 const created:string[]=[];
 for(const category of ['SERVICE','FEATURE']){
  const result=await write('/support/tickets',{businessId:bid,category,subject:'Request '+category,body:'Please add a monthly profit export.'},owner);
  expect(result.status,result.text).toBe(201);tickets.push(result.body.id);created.push(result.body.id);
  expect((await get('/support/admin/tickets/'+result.body.id)).body.category).toBe(category);
  expect((await get('/support/tickets/'+result.body.id,other)).status).toBe(404);
 }
 const list=await get(`/support/tickets?businessId=${bid}&requestOnly=true`,owner);
 expect(list.status).toBe(200);expect(list.body.items.map((r:{id:string})=>r.id).sort()).toEqual(created.sort());
 expect((await get(`/support/tickets?businessId=${bid}&requestOnly=true`,other)).body.items).toEqual([]);
 expect((await get(`/support/tickets?businessId=${randomUUID()}&requestOnly=true`,owner)).body.items).toEqual([]);
 expect((await write('/support/tickets',{businessId:bid,category:'FEATURE',subject:' ',body:' '},owner)).status).toBe(422);
 expect((await write('/support/tickets',{businessId:bid,category:'SERVICE',subject:'Unauthorized request',body:'Test request'},other)).status).toBe(403);
});

it('limits malformed contact bursts even when forwarded IP headers change',async()=>{
 let last;
 for(let i=0;i<11;i++)last=await request(app).post('/api/support/public').set('Origin',settings.appOrigin).set('X-Forwarded-For',`198.51.100.${i}`).send({website:'bot-filled'});
 expect(last!.status).toBe(429);
 // The per-process window starts on the first public request in the suite.
 const remaining=Number(last!.headers['retry-after']);
 expect(Number.isInteger(remaining)).toBe(true);
 expect(remaining).toBeGreaterThan(0);
 expect(remaining).toBeLessThanOrEqual(60);
});

it('handles offline requests, instructions, payment confirmation, renewal and access controls',async()=>{
 const business=await db.business.create({data:{name:'Manual billing fixture'}});
 bids.push(business.id);
 await db.membership.create({data:{businessId:business.id,userId:owner.user.id,role:'OWNER'}});
 const path=`/billing/businesses/${business.id}`, payments=`/platform/subscribers/${business.id}/payments`;
 const submit=(method:string)=>write(path+'/approvals',{method,planId},owner);
 expect((await write(path+'/approvals',{method:'CASH'},owner)).status).toBe(422);
 expect((await write(path+'/approvals',{method:'CASH',planId:randomUUID()},owner)).status).toBe(409);
 expect((await write(path+'/approvals',{method:'CASH'},other)).status).toBe(403);
 const [first,replay]=await Promise.all([submit('PAYPAL'),submit('PAYPAL')]);
 expect(replay.body.id).toBe(first.body.id);
 expect(first.body).toMatchObject({kind:'SUBSCRIBE',paymentMethod:'PAYPAL',status:'PENDING',requestedPlanId:planId});

 expect((await get(path+'/approvals',owner)).body[0].plan.id).toBe(planId);
 expect((await get('/billing/approvals?status=PENDING')).body.items.find((r:{id:string})=>r.id===first.body.id).plan.id).toBe(planId);
 const decision='/billing/approvals/'+first.body.id;
 const details={revision:0,instructions:'Send the agreed amount to billing@example.test'};
 expect((await write(decision+'/instructions',details,owner,'patch')).status).toBe(403);
 expect((await write(decision+'/instructions',details,admin,'patch')).status).toBe(200);
 expect((await get(path+'/approvals',owner)).body[0].instructions).toBe(details.instructions);
 expect((await get(path+'/approvals',other)).status).toBe(403);
 const payment={approvalId:first.body.id,requestKey:first.body.id,approvalRevision:1,planId,method:'PAYPAL',reference:randomUUID(),confirmed:true};
 expect((await write(payments,{...payment,approvalRevision:0})).status).toBe(409);
 expect((await write(payments,{...payment,method:'CASH'})).status).toBe(409);
 expect(await db.manualSubscriptionPayment.count({where:{businessId:business.id}})).toBe(0);
 expect((await write(payments,{...payment,planId:randomUUID()})).status).toBe(409);
 expect((await get(path+'/approvals',owner)).body[0].status).toBe('PENDING');
 const activated=await write(payments,payment);
 expect(activated.status,activated.text).toBe(201);
 expect((await write(payments,payment)).body.id).toBe(activated.body.id);
 const renewal=await submit('BANK_TRANSFER');
 expect(renewal.body.kind).toBe('RENEW');
 const renewed=await write(payments,{...payment,approvalId:renewal.body.id,requestKey:renewal.body.id,approvalRevision:0,method:'BANK_TRANSFER',reference:randomUUID()});
 expect(renewed.body.startsAt).toBe(activated.body.endsAt);
 expect((await get(path,owner)).body.paidUntil).toBe(renewed.body.endsAt);
 expect((await get(path+'/payments',owner)).body.total).toBe(2);
 const access=(revision:number,active:boolean,blocked:boolean)=>write(`/platform/businesses/${business.id}/status`,{revision,active,blocked,reason:'Access control test'},admin,'patch');
 expect((await access(business.revision,false,false)).status).toBe(200);
 expect((await submit('CASH')).status).toBe(201);
 expect((await access(business.revision+1,false,true)).status).toBe(200);
 expect((await submit('CASH')).status).toBe(403);
 expect((await access(business.revision+2,true,false)).status).toBe(200);
 expect((await get(path,owner)).body.accessStatus.suspendedAt).toBeNull();
 const pending=(await get(path+'/approvals',owner)).body[0];
 const withdraw={kind:'request',id:pending.id,revision:pending.revision};
 expect((await write(path+'/cancel-manual',withdraw,other)).status).toBe(403);
 expect((await write(path+'/cancel-manual',{...withdraw,revision:99},owner)).status).toBe(409);
 expect((await write(path+'/cancel-manual',withdraw,owner)).status).toBe(200);
 expect((await write(path+'/cancel-manual',withdraw,owner)).status).toBe(200);
 expect((await get(path+'/approvals',owner)).body[0].status).toBe('CANCELLED');
 expect((await write(payments,{...payment,approvalId:pending.id,requestKey:pending.id,approvalRevision:pending.revision,reference:randomUUID()})).status).toBe(409);
 expect((await write(path+'/cancel-manual',{kind:'subscription',id:activated.body.id},owner)).status).toBe(409);
 const cancel={kind:'subscription',id:renewed.body.id};
 expect((await write(path+'/cancel-manual',cancel,other)).status).toBe(403);
 expect((await write(path+'/cancel-manual',cancel,owner)).status).toBe(200);
 expect((await get(path,owner)).body).toMatchObject({status:'CANCELLED_PAID',paidUntil:renewed.body.endsAt,active:true});

});

it('publishes both terms for each subscription tier and preserves requests across admin edits and deletion',async()=>{
 const offers=(await get(`/billing/businesses/${bid}`,owner)).body.plans;
 const catalogue=await request(app).get('/api/billing/public-plans');
 expect(catalogue.status,catalogue.text).toBe(200);
 expect(catalogue.body.plans).toHaveLength(6);
 for(const [tier,monthly,yearly,maxShops,maxMembers] of [['STARTER',999,9900,1,2],['GROWTH',2499,19900,3,5],['PRO',4999,39900,10,15]]){
  for(const [interval,priceMinor] of [['MONTH',monthly],['YEAR',yearly]]){
   const includedFeatures={growth:tier!=='STARTER',pro:tier==='PRO'};
   const expected=expect.objectContaining({tier,priceMinor,currency:'USD',interval,maxShops,maxMembers,includedFeatures});
   expect(offers).toContainEqual(expected);
   expect(catalogue.body.plans).toContainEqual(expected);
  }
 }
 expect(offers).not.toContainEqual(expect.objectContaining({code:'business-basic-monthly'}));
 expect(catalogue.body.plans[0]).not.toHaveProperty('id');
 const input={code:'catalog-'+randomUUID(),name:'Catalog test',nameAr:'خطة اختبار',priceMinor:2000,currency:'USD',interval:'MONTH',trialDays:0,maxMembers:10,maxWarehouses:2,maxShops:3};
 const first=await write('/billing/plans',input);pids.push(first.body.id);
 const path='/billing/plans/'+first.body.id;
 await write(path,{revision:0,published:true},admin,'patch');
 const catalogOwner=await actor();
 const business=await db.business.create({data:{name:'Catalog owner'}});bids.push(business.id);
 await db.membership.create({data:{businessId:business.id,userId:catalogOwner.user.id,role:'OWNER'}});
 const approval=await write(`/billing/businesses/${business.id}/approvals`,{method:'CASH',planId:first.body.id},catalogOwner);
 expect(approval.status).toBe(201);
 expect((await write(path,{...input,revision:1},owner,'put')).status).toBe(403);
 const edited=await write(path,{...input,priceMinor:5000,revision:1},admin,'put');
 expect(edited.status,edited.text).toBe(200);pids.push(edited.body.id);
 expect(edited.body.id).not.toBe(first.body.id);
 expect(edited.body.published).toBe(true);
 const pay=await write(`/platform/subscribers/${business.id}/payments`,{planId:first.body.id,method:'CASH',reference:randomUUID(),confirmed:true,approvalId:approval.body.id,requestKey:approval.body.id,approvalRevision:0});
 expect(pay.status,pay.text).toBe(201);expect(pay.body.amountMinor).toBe(2000);
 const remove=(actor:AuthContext)=>request(app).delete('/api/billing/plans/'+edited.body.id).set('Cookie',cookie(actor)).set('Origin',settings.appOrigin).set('X-CSRF-Token',csrfFor(settings.key,actor.token)).send({revision:0});
 expect((await remove(owner)).status).toBe(403);expect((await remove(admin)).status).toBe(200);
 const state=(await get(`/billing/businesses/${business.id}`,catalogOwner)).body;
 expect(state.plans.some((p:{code:string})=>p.code===input.code)).toBe(false);
 expect(state.subscription.plan.priceMinor).toBe(2000);
});

it('updates the pending request payment method without creating a second request',async()=>{
 const customer=await actor(),business=await db.business.create({data:{name:'Payment preference test'}});
 bids.push(business.id);
 await db.membership.create({data:{businessId:business.id,userId:customer.user.id,role:'OWNER'}});
 const path=`/billing/businesses/${business.id}/approvals`;
 const created=await write(path,{planId,method:'SHAM_CASH'},customer);
 expect(created.status).toBe(201);
 await db.paidApproval.createMany({data:Array.from({length:26},()=>({
   businessId:business.id,requestedBy:customer.user.id,kind:'SUBSCRIBE',paymentMethod:'CASH',requestedPlanId:planId,
   status:'CANCELLED',decidedBy:customer.user.id,decidedAt:new Date(),createdAt:new Date(Date.now()+60000)
 }))});
 const history=(await get(path+'?page=1',customer)).body;
 expect(history).toMatchObject({pageSize:25,total:27,pending:{id:created.body.id}});
 expect(history.items).toHaveLength(25);
 const second=(await get(path+'?page=2',customer)).body;
 expect(second.items).toHaveLength(2);
 expect(second.items[1].id).toBe(created.body.id);
 expect((await get(path+'?page=2',other)).status).toBe(403);
 await db.paidApproval.deleteMany({where:{businessId:business.id,status:'CANCELLED'}});
 const change=path+'/'+created.body.id+'/method';
 expect((await write(change,{method:'CASH',revision:0},other,'patch')).status).toBe(403);
 expect((await write('/billing/approvals/'+created.body.id+'/instructions',{revision:0,instructions:'Original wallet account'},admin,'patch')).status).toBe(200);
 expect((await write(change,{method:'PAYPAL',revision:0},customer,'patch')).status).toBe(409);
 expect((await write(change,{method:'PAYPAL',revision:1},customer,'patch')).status).toBe(200);
 expect((await get(path,customer)).body).toMatchObject([{id:created.body.id,paymentMethod:'PAYPAL',instructions:'',revision:2}]);
 expect((await write(`/billing/businesses/${business.id}/cancel-manual`,{kind:'request',id:created.body.id,revision:2},customer)).status).toBe(200);
 expect((await write(change,{method:'CASH',revision:3},customer,'patch')).status).toBe(409);
});

for (const [tier, shops, seats, monthly, yearly] of [
 ['STARTER',1,2,999,9900], ['GROWTH',3,5,2499,19900], ['PRO',10,15,4999,39900],
] as const) for (const interval of ['MONTH','YEAR']) {
 it(`enforces ${tier} ${interval} terms, concurrent capacity, reporting and expiry`,async()=>{
  const plan=await db.billingPlan.findFirstOrThrow({where:{tier,interval,published:true,archivedAt:null}});
  const tenant=await db.business.create({data:{name:`Tier test ${scope} ${tier} ${interval}`}});
  bids.push(tenant.id);
  const businessId=tenant.id, path=`/businesses/${businessId}`;
  const subscriber=await actor();
  await db.membership.create({data:{businessId,userId:subscriber.user.id,role:'OWNER'}});
  const payment=await write(`/platform/subscribers/${businessId}/payments`,{
   planId:plan.id,method:'CASH',confirmed:true,requestKey:randomUUID(),reference:randomUUID(),
  });
  expect(payment.status,payment.text).toBe(201);
  const term=await db.manualSubscriptionPayment.findUniqueOrThrow({where:{id:payment.body.id}});
  expect(term.amountMinor).toBe(interval==='MONTH'?monthly:yearly);
  const days=(+term.endsAt- +term.startsAt)/86400000;
  expect(days).toBeGreaterThanOrEqual(interval==='MONTH'?28:365);
  expect(days).toBeLessThanOrEqual(interval==='MONTH'?31:366);
  const branch=(n:number)=>write(path+'/locations',{name:'Shop '+n,kind:'SHOP',code:'SHOP-'+n,address:''},subscriber);
  for(let i=1;i<shops;i++)expect((await branch(i)).status).toBe(201);
  expect((await Promise.all([branch(shops),branch(shops+1)])).map(r=>r.status).sort()).toEqual([201,409]);

  const disabled=[];
  for(let i=0;i<seats;i++){
   const userId=randomUUID();ids.push(userId);
   await db.authUser.create({data:{id:userId,email:userId+'@example.test',name:'Seat test',passwordHash:hash}});
   const disabledAt=i>=seats-2?new Date():null;
   const member=await db.membership.create({data:{businessId,userId,role:'VIEWER',disabledAt}});
   if(disabledAt)disabled.push(member.id);
  }
  const results=await Promise.all(disabled.map(id=>write(path+'/members/'+id,{active:true,revision:0},subscriber,'patch')));
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);
  expect(results.find(r=>r.status===409)?.body.error.code).toBe('MEMBER_LIMIT_REACHED');
  expect(await db.membership.count({where:{businessId,disabledAt:null}})).toBe(seats);

  const reports=path+'/workflows/reports/', range='?from=2025-01-01&to=2025-01-31';
  const insights=reports+'plan-insights'+range;
  for(const stranger of [admin,other])expect((await get(insights,stranger)).status).toBe(403);
  const report=await get(insights,subscriber);
  expect(report.status,report.text).toBe(tier==='STARTER'?403:200);
  if(tier!=='STARTER'){
   expect(report.body.branches).toHaveLength(shops);
   const branch=report.body.branches[0];
   expect(branch).toHaveProperty('margin');
   for(const field of ['expenses','cost','damage','transferLoss'])expect(field in branch).toBe(tier==='PRO');
   expect((await get(reports+'plan-insights?from=2025-01-01&to=2025-02-01',subscriber)).status).toBe(422);
  }
  for(const view of ['summary','profit']){
   const url=path+'/workflows/reports'+range+'&view='+view;
   const result=await get(url,subscriber);
   const csv=await get(url+'&export=true',subscriber);
   if(tier==='STARTER'&&view==='profit'){
    expect(result.status).toBe(403);
    expect(csv.status).toBe(403);
    continue;
   }
   expect(result.status,result.text).toBe(200);
   expect(csv.status,csv.text).toBe(200);
   expect('estimatedProfit' in result.body).toBe(tier!=='STARTER');
   for(const field of ['estimatedCost','stockProfitImpact','damageCost','transferLossCost','supplierReturnAdjustment','countAdjustmentValue',...(view==='profit'?['expenses']:[])]){
    expect(field in result.body).toBe(tier==='PRO');
    expect(csv.body.csv.includes(field)).toBe(tier==='PRO');
   }
  }
  expect(!!report.body.consolidated).toBe(tier==='PRO');
  if(tier==='PRO')expect(Object.keys(report.body).sort()).toEqual(['branches','consolidated','from','products','to']);
  if(tier!=='PRO'){
   expect((await write(path+'/workflows/report-delivery/settings',{revision:0,enabled:true,language:'ar',reportTypes:['SALES']},subscriber,'put')).status).toBe(403);
  }
  expect((await auth.transaction(tx=>billingState(tx,businessId,new Date(+term.endsAt-1)))).active).toBe(true);
  expect((await auth.transaction(tx=>billingState(tx,businessId,term.endsAt))).active).toBe(false);
 });
}

it('keeps unclassified paid subscriptions on basic access across reports and exports',async()=>{
 const tenant=await db.business.create({data:{name:'Legacy '+scope}});
 const businessId=tenant.id;
 bids.push(businessId);
 await db.membership.create({data:{businessId,userId:owner.user.id,role:'OWNER'}});
 const payment=await write('/platform/subscribers/'+businessId+'/payments',{
  planId,method:'CASH',confirmed:true,requestKey:randomUUID(),reference:randomUUID(),
 });
 expect(payment.status,payment.text).toBe(201);
 const path='/businesses/'+businessId;
 const context=await get(path,owner);
 expect(context.body.subscriptionAccess).toMatchObject({active:true,features:{growth:false,pro:false}});
 const query='?from=2025-01-01&to=2025-01-31';
 const reports=path+'/workflows/reports';
 for(const suffix of ['/plan-insights'+query,query+'&view=profit',query+'&view=profit&export=true']){
  expect((await get(reports+suffix,owner)).body.error.code).toBe('PLAN_FEATURE_REQUIRED');
 }
 const summary=await get(reports+query+'&view=summary',owner);
 expect(summary.status).toBe(200);
 expect(summary.body).not.toHaveProperty('estimatedProfit');
 expect(summary.body).not.toHaveProperty('estimatedCost');
 expect((await write(path+'/workflows/report-delivery/settings',{revision:0,enabled:true,language:'en',reportTypes:['SALES']},owner,'put')).status).toBe(403);
});

it('restricts payment destinations to Super Admin and checks configured methods for owner requests',async()=>{
 const settings='/billing/payment-details', path='/billing/approvals?page=1';
 const customer=await actor(), business=await db.business.create({data:{name:'Payment details test'}});
 bids.push(business.id);
 await db.membership.create({data:{businessId:business.id,userId:customer.user.id,role:'OWNER'}});
 const approvals='/billing/businesses/'+business.id+'/approvals';
 const initial=(await get(path)).body.paymentDetails;
 const update={...initial,SHAM_CASH:'  Updated wallet  ',PAYPAL:'  '};
 expect((await write(settings,update,customer,'patch')).status).toBe(403);
 expect((await write(settings,{...update,CASH:'x'.repeat(1001)},admin,'patch')).status).toBe(422);
 const saved=await write(settings,update,admin,'patch');
 expect(saved.status,saved.text).toBe(200);
 expect(saved.body).toEqual({...initial,revision:initial.revision+1,SHAM_CASH:'Updated wallet',PAYPAL:''});
 expect((await write(settings,update,admin,'patch')).status).toBe(409);
 expect((await get(path)).body.paymentDetails).toEqual(saved.body);
 expect((await get(approvals+'?page=1',customer)).body.paymentDetails).toEqual(saved.body);
 expect((await get(approvals+'?page=1',other)).status).toBe(403);
 expect((await request(app).get('/api/billing/public-plans')).body).not.toHaveProperty('paymentDetails');
 expect((await write(approvals,{planId,method:'PAYPAL'},customer)).body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
 expect((await write(approvals,{planId,method:'SHAM_CASH',detailsRevision:initial.revision},customer)).body.error.code).toBe('REVISION_CONFLICT');
 const created=await write(approvals,{planId,method:'BANK_TRANSFER',detailsRevision:saved.body.revision},customer);
 expect(created.status).toBe(201);
 expect((await write(approvals+'/'+created.body.id+'/method',{method:'PAYPAL',revision:0},customer,'patch')).body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
 const audit=await db.billingAudit.findFirstOrThrow({where:{actorId:admin.user.id,action:'billing.payment_details_updated'}});
 expect(audit.changes).toEqual({methods:['SHAM_CASH','PAYPAL'],revision:saved.body.revision});
});

for(const interval of ['MONTH','YEAR']) it('credits the full paid '+interval+' plan and preserves the renewal date',async()=>{
 const business=await db.business.create({data:{name:'Upgrade '+scope}});
 const businessId=business.id,customer=await actor();
 bids.push(businessId);
 await db.membership.create({data:{businessId,userId:customer.user.id,role:'OWNER'}});
 async function offer(priceMinor:number,currency='USD'){
  const p=await db.billingPlan.create({data:{code:randomUUID(),name:'Upgrade',nameAr:'ترقية',priceMinor,currency,interval,trialDays:0,maxMembers:5,maxWarehouses:2,maxShops:3,published:true}});
  pids.push(p.id);return p;
 }
 const basic=await offer(2000),higher=await offer(10000),top=await offer(15000),foreign=await offer(12000,'EUR');
 const path='/billing/businesses/'+businessId,payments='/platform/subscribers/'+businessId+'/payments';
 const pay=(id:string)=>({planId:id,method:'CASH',confirmed:true,reference:randomUUID(),requestKey:randomUUID()});
 const first=await write(payments,pay(basic.id));
 expect(first.status,first.text).toBe(201);
 const quote={paymentId:first.body.id,creditMinor:2000,amountMinor:8000,endsAt:first.body.endsAt};
 const ownerPlans=(await get(path,customer)).body.plans;
 const adminPlans=(await get('/platform/activation-plans?businessId='+businessId)).body;
 for(const plans of [ownerPlans,adminPlans]){
  expect(plans).toContainEqual(expect.objectContaining({id:higher.id,upgrade:quote}));
  for(const id of [basic.id,foreign.id])expect(plans.find((p:{id:string})=>p.id===id)).not.toHaveProperty('upgrade');
 }
 const input={planId:higher.id,method:'CASH',expectedAmountMinor:8000,expectedPaymentId:first.body.id};
 expect((await write(path+'/approvals',{...input,expectedAmountMinor:1},customer)).status).toBe(409);
 const approval=await write(path+'/approvals',input,customer);
 expect(approval.status,approval.text).toBe(201);
 expect(approval.body.upgrade).toEqual(quote);
 expect((await get(path+'/approvals?page=1',customer)).body.pending.upgrade).toEqual(quote);
 expect((await get(path,customer)).body.subscription.planId).toBe(basic.id);
 const confirm={...pay(higher.id),...input,requestKey:approval.body.id,approvalId:approval.body.id,approvalRevision:0,replaceActivePlan:true};
 expect((await write(payments,{...confirm,expectedAmountMinor:10000})).status).toBe(409);
 const result=await write(payments,confirm);
 expect(result.status,result.text).toBe(201);
 expect(result.body).toMatchObject({amountMinor:8000,endsAt:first.body.endsAt,planId:higher.id});
 expect((await write(payments,confirm)).body.id).toBe(result.body.id);
 expect((await get(path,customer)).body.subscription.planId).toBe(higher.id);
 const audit=await db.billingAudit.findFirstOrThrow({where:{businessId,action:'subscription.plan_changed'}});
 expect(audit.changes).toMatchObject({creditMinor:2000,amountMinor:8000});
 const next=await write(payments,{...pay(top.id),expectedAmountMinor:5000,expectedPaymentId:result.body.id,replaceActivePlan:true});
 expect(next.body).toMatchObject({amountMinor:5000,endsAt:first.body.endsAt});
 const renewal=await write(payments,pay(top.id));
 expect(renewal.body).toMatchObject({amountMinor:15000,startsAt:first.body.endsAt});
});

it('rejects an expired upgrade request even if the administrator submits the full price',async()=>{
 const business=await db.business.create({data:{name:'Expired upgrade '+scope}});
 const businessId=business.id,customer=await actor();
 bids.push(businessId);
 await db.membership.create({data:{businessId,userId:customer.user.id,role:'OWNER'}});
 const target=await db.billingPlan.findFirstOrThrow({where:{tier:'PRO',interval:'MONTH',published:true}});
 const payments='/platform/subscribers/'+businessId+'/payments';
 const first=await write(payments,{planId,method:'CASH',requestKey:randomUUID(),reference:randomUUID(),confirmed:true});
 const approval=await write('/billing/businesses/'+businessId+'/approvals',{planId:target.id,method:'CASH',expectedPaymentId:first.body.id,expectedAmountMinor:3099},customer);
 expect(approval.status).toBe(201);
 await db.manualSubscriptionPayment.update({where:{id:first.body.id},data:{startsAt:new Date(Date.now()-86400000),endsAt:new Date(Date.now()-1000)}});
 const result=await write(payments,{planId:target.id,method:'CASH',confirmed:true,requestKey:approval.body.id,approvalId:approval.body.id,approvalRevision:0,reference:randomUUID(),expectedAmountMinor:4999,expectedPaymentId:first.body.id});
 expect(result.status).toBe(409);
 expect((await db.paidApproval.findUniqueOrThrow({where:{id:approval.body.id}})).status).toBe('PENDING');
 expect(await db.manualSubscriptionPayment.count({where:{businessId}})).toBe(1);
});

for(const interval of ['MONTH','YEAR']) it('charges each remaining prepaid '+interval+' period, including after another upgrade',async()=>{
 const {id:businessId}=await db.business.create({data:{name:'Prepaid '+scope}});
 bids.push(businessId);
 const customer=await actor();
 await db.membership.create({data:{businessId,userId:customer.user.id,role:'OWNER'}});
 async function offer(priceMinor:number){
  const plan=await db.billingPlan.create({data:{code:randomUUID(),name:'Prepaid',nameAr:'اشتراك',priceMinor,currency:'USD',interval,trialDays:0,maxMembers:5,maxWarehouses:2,maxShops:3,published:true}});
  pids.push(plan.id);return plan.id;
 }
 const basic=await offer(2000),higher=await offer(10000),top=await offer(15000);
 const path='/billing/businesses/'+businessId,payments='/platform/subscribers/'+businessId+'/payments';
 const pay=(planId:string)=>({planId,method:'CASH',confirmed:true,reference:randomUUID(),requestKey:randomUUID()});
 const first=await write(payments,pay(basic));
 const last=await write(payments,pay(basic));
 expect(last.body.startsAt).toEqual(first.body.endsAt);
 const quote={paymentId:last.body.id,periods:2,creditMinor:4000,amountMinor:16000,endsAt:last.body.endsAt,validUntil:first.body.endsAt};
 for(const plans of [(await get(path,customer)).body.plans,(await get('/platform/activation-plans?businessId='+businessId)).body]){
  expect(plans).toContainEqual(expect.objectContaining({id:higher,upgrade:quote}));
 }
 const input={planId:higher,method:'CASH',expectedPaymentId:last.body.id};
 expect((await write(path+'/approvals',input,customer)).status).toBe(409);
 expect((await write(path+'/approvals',{...input,expectedAmountMinor:8000},customer)).status).toBe(409);
 const approval=await write(path+'/approvals',{...input,expectedAmountMinor:16000},customer);
 expect(approval.body.upgrade).toEqual(quote);
 expect((await write(path+'/approvals',{...input,method:'PAYPAL',expectedAmountMinor:16000},customer)).status).toBe(409);
 const confirm={...pay(higher),...input,approvalId:approval.body.id,requestKey:approval.body.id,approvalRevision:0,replaceActivePlan:true};
 expect((await write(payments,{...confirm,expectedAmountMinor:8000})).status).toBe(409);
 const upgraded=await write(payments,{...confirm,expectedAmountMinor:16000});
 expect(upgraded.body).toMatchObject({amountMinor:16000,endsAt:last.body.endsAt});
 const again=await write(payments,{...pay(top),expectedPaymentId:upgraded.body.id,replaceActivePlan:true,expectedAmountMinor:10000});
 expect(again.body).toMatchObject({amountMinor:10000,endsAt:last.body.endsAt});
});

it('accepts all manual payment requests before setup and honors subsequent Super Admin changes',async()=>{
 const where={key:paymentDetailsKey},owner=await actor();
 const saved=await db.systemMetadata.findUniqueOrThrow({where});
 const business=await db.business.create({data:{name:'First payment configuration'}});
 bids.push(business.id);
 await db.membership.create({data:{businessId:business.id,userId:owner.user.id,role:'OWNER'}});
 const path='/billing/businesses/'+business.id+'/approvals';
 try{
  await db.systemMetadata.delete({where});
  const setup=(await get(path+'?page=1',owner)).body;
  const initial=setup.paymentDetails;
  expect(setup).not.toHaveProperty('paymentPreview');
  expect((await get('/billing/approvals?page=1')).body.paymentDetails).toEqual(initial);
  expect(initial).toMatchObject({revision:0,PAYPAL:'mostafadbagh52@gmail.com'});
  for(const method of ['SHAM_CASH','BANK_TRANSFER','CASH','PAYPAL']){
   if(method!=='PAYPAL')expect(initial[method]).toMatch(/انتظر.*\nWait for the administrator/);
   const submitted=await write(path,{planId,method,detailsRevision:0},owner);
   expect(submitted.body).toMatchObject({paymentMethod:method,status:'PENDING',requestedPlanId:planId});
   const cancelled=await write('/billing/businesses/'+business.id+'/cancel-manual',
    {kind:'request',id:submitted.body.id,revision:submitted.body.revision},owner);
   expect(cancelled.status,cancelled.text).toBe(200);
  }
  const live=await write('/billing/payment-details',{...initial,SHAM_CASH:'',PAYPAL:'edited@example.test'},admin,'patch');
  expect((await write(path,{planId,method:'SHAM_CASH',detailsRevision:1},owner)).body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
  expect(live.status,live.text).toBe(200);
  expect((await get(path+'?page=1',owner)).body).not.toHaveProperty('paymentPreview');
  expect((await get(path+'?page=1',owner)).body.paymentDetails.PAYPAL).toBe('edited@example.test');
  expect((await write('/billing/payment-details',{...live.body,PAYPAL:''},admin,'patch')).status).toBe(200);
  expect((await get(path+'?page=1',owner)).body.paymentDetails.PAYPAL).toBe('');
 }finally{
  await db.systemMetadata.upsert({where,create:saved,update:{value:saved.value}});
 }
});
