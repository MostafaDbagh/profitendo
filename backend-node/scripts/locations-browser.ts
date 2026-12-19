import { chromium, type Page } from 'playwright';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { encrypt, passwordHash } from '../src/auth/crypto.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!new URL(url).pathname.endsWith('_test'))throw new Error('Dedicated TEST_DATABASE_URL required');
const settings=readAuthSettings({AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3000'}),db=createDatabase(url),auth=new AuthService(db,settings);
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
const server=await new Promise<ReturnType<typeof app.listen>>((resolve,reject)=>{const s=app.listen(4000,'localhost',()=>resolve(s));s.on('error',reject);});
const browser=await chromium.launch({channel:'chrome',headless:true}),ids:string[]=[],bids:string[]=[],errors:string[]=[],artifacts='../tmp/location-design';await mkdir(artifacts,{recursive:true});
async function shot(page:Page,name:string){await page.evaluate(()=>document.fonts.ready);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);await page.screenshot({path:`${artifacts}/${name}.png`,fullPage:true,animations:'disabled'});}
async function actor(role:'OWNER'|'CASHIER',businessId:string){
 const id=randomUUID();ids.push(id);const user=await db.authUser.create({data:{id,name:role==='OWNER'?'Location Owner':'Shop Cashier',email:`${id}@example.test`,passwordHash:await passwordHash('Browser locations password 194!'),emailVerifiedAt:new Date(),...(role==='OWNER'?{mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}:{})}});
 await db.membership.create({data:{userId:id,businessId,role}});const session=await auth.transaction(tx=>auth.makeSession(tx,user,true));
 const context=await browser.newContext({viewport:{width:1440,height:1100}});await context.addCookies([{name:settings.cookieName,value:session.token,url:'http://localhost:4000',httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.route('http://127.0.0.1:8001/**',r=>r.fulfill({status:401,contentType:'application/json',body:'{"detail":"Not authenticated"}'}));await page.addInitScript(()=>{if(!localStorage.getItem('profitlens_lang'))localStorage.setItem('profitlens_lang','en');});return page;
}
async function open(page:Page,lang='en'){
 await page.goto(settings.appOrigin+'/business-v2?tab=locations');
 await page.getByRole('heading',{name:lang==='ar'?'المستودعات والمتاجر':'Warehouses & shops',exact:true}).waitFor();
}
const empty=(page:Page)=>page.getByRole('main').getByText('Nothing here yet.',{exact:true});
const entry=(page:Page,name:string)=>page.getByRole('main').getByRole('listitem').filter({has:page.getByText(name,{exact:true})});
const action=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const dialogAction=(page:Page,name:string)=>page.getByRole('dialog').getByRole('button',{name,exact:true});
const planId=randomUUID();
try{
 const business=await db.business.create({data:{name:'Location Browser Market'}});bids.push(business.id);
 await db.billingPlan.create({data:{id:planId,code:'locations-'+planId,name:'Locations',nameAr:'المواقع',trialDays:14,maxMembers:3,maxShops:1,maxWarehouses:1}});
 await db.businessSubscription.create({data:{businessId:business.id,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000)}});
 const page=await actor('OWNER',business.id),staff=await actor('CASHIER',business.id);
 await open(page);await empty(page).waitFor();await shot(page,'new-en-empty');
 await action(page,'Add warehouse').click();
 await page.getByRole('textbox',{name:'Warehouse name'}).fill('Main warehouse');
 await page.getByRole('textbox',{name:'Address (optional)'}).fill('Building 12, Dubai');
 await dialogAction(page,'Save changes').click();
 await entry(page,'Main warehouse').getByText('Building 12, Dubai').waitFor();
 assert.equal(await db.location.count({where:{businessId:business.id}}),1);
 const warehouse=await db.location.findFirstOrThrow({where:{businessId:business.id,kind:'WAREHOUSE'}});
 assert.match(warehouse.code,/^LOC-/);
 await action(page,'Add shop').click();
 await page.getByRole('textbox',{name:'Shop name'}).fill('City shop');
 await dialogAction(page,'Save changes').click();
 const shop=entry(page,'City shop');await shop.waitFor();
 const storedShop=await db.location.findFirstOrThrow({where:{businessId:business.id,kind:'SHOP'}});
 assert.notEqual(storedShop.code,warehouse.code);
 await open(staff);await empty(staff).waitFor();
 for(const name of ['Add shop','Add warehouse'])assert.equal(await action(staff,name).count(),0);
 await shop.getByRole('button',{name:'Staff access',exact:true}).click();
 await action(page,'Assign · Shop Cashier').click();
 await action(page,'Remove assignment · Shop Cashier').waitFor();
 await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
 await open(staff);await entry(staff,'City shop').waitFor();assert.equal(await entry(staff,'Main warehouse').count(),0);
 await shop.getByRole('button',{name:'Edit',exact:true}).click();
 await page.getByRole('textbox',{name:'Shop name'}).fill('City shop updated');
 await dialogAction(page,'Save changes').click();
 const updated=entry(page,'City shop updated');await updated.waitFor();
 await updated.getByRole('button',{name:'Archive',exact:true}).click();await dialogAction(page,'Confirm').click();
 await updated.getByRole('button',{name:'Reactivate',exact:true}).click();await dialogAction(page,'Confirm').click();
 await updated.getByRole('button',{name:'Archive',exact:true}).waitFor();
 await open(staff);await empty(staff).waitFor();
 for(const lang of ['en','ar']){
  await page.evaluate(l=>localStorage.setItem('profitlens_lang',l),lang);await open(page,lang);
  await updated.waitFor();
  for(const width of [320,390,768,1440]){
   await page.setViewportSize({width,height:width<768?844:1100});await shot(page,`new-${lang}-${width}-list`);
   await action(page,lang==='ar'?'إضافة متجر':'Add shop').click();
   await page.getByRole('dialog').waitFor();await shot(page,`new-${lang}-${width}-form`);
   await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
  }
 }
 // Location cards no longer expose codes or a search field. Verify code lookup
 // through the retained API using the browser's authenticated owner session.
 const url=`http://localhost:4000/api/businesses/${business.id}/locations`;
 const response=await page.request.get(url,{params:{search:warehouse.code}});
 assert.equal(response.status(),200);
 const found=await response.json();assert.equal(found.total,1);assert.equal(found.items[0].id,warehouse.id);
 await page.evaluate(()=>localStorage.setItem('profitlens_lang','en'));
 const pattern=url+'?page=*&state=all';
 await page.route(pattern,r=>r.fulfill({status:503,contentType:'application/json',body:'{"error":{"code":"failed"}}'}));
 await open(page);await page.getByRole('alert').waitFor();await page.unroute(pattern);
 await action(page,'Try again').click();await entry(page,'Main warehouse').waitFor();
 assert.equal(errors.length,0,errors.join('; '));console.log('PASS: real location creation/editing, staff assignments and isolation, archive/reactivation, API code search, error/retry and AR/EN responsive layouts.');
}finally{
 await browser.close();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await db.locationAssignment.deleteMany({where:{businessId:{in:bids}}});await db.location.deleteMany({where:{businessId:{in:bids}}});await db.authAudit.deleteMany({where:{businessId:{in:bids}}});await db.business.deleteMany({where:{id:{in:bids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});await db.billingPlan.deleteMany({where:{id:planId}});await db.$disconnect();
}
