import {createLocations,groceryDay} from './grocery-human-day.js';
import {resetOperationalData} from '../src/businesses/reset.js';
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
const settings=readAuthSettings({AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3300'}),db=createDatabase(url),auth=new AuthService(db,settings);
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
const server=await new Promise<ReturnType<typeof app.listen>>((resolve,reject)=>{const s=app.listen(0,'localhost',()=>resolve(s));s.on('error',reject);});
const port=(server.address() as {port:number}).port;
const browser=await chromium.launch({channel:'chrome',headless:true}),ids:string[]=[],bids:string[]=[],errors:string[]=[],artifacts='../tmp/grocery-human-test';await mkdir(artifacts,{recursive:true});
let planId:string|undefined, primaryPage:Page|undefined;
async function shot(page:Page,name:string){
 await page.evaluate(()=>document.fonts.ready);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);
 for(const dialog of await page.getByRole('dialog').all())assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),`${name} dialog overflow`);
 await page.screenshot({path:`${artifacts}/${name}.png`,fullPage:true,animations:'disabled'});
}
async function actor(role:'OWNER'|'WAREHOUSE_STAFF',businessId:string,locationId:string){
 const id=randomUUID();ids.push(id);const user=await db.authUser.create({data:{id,name:role==='OWNER'?'Warehouse Owner':'Receiving Employee',email:`${id}@example.test`,passwordHash:await passwordHash('Browser operations password 194!'),emailVerifiedAt:new Date(),...(role==='OWNER'?{mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}:{})}});
 const member=await db.membership.create({data:{userId:id,businessId,role}});
 if(role!=='OWNER')await db.locationAssignment.create({data:{businessId,locationId,membershipId:member.id}});
 const session=await auth.transaction(tx=>auth.makeSession(tx,user,true));
 const context=await browser.newContext({viewport:{width:1440,height:1100}});await context.addCookies([{name:settings.cookieName,value:session.token,url:'http://localhost:4300',httpOnly:true,sameSite:'Lax'}]);
 await context.route('http://localhost:4300/api/**',async route=>{const u=new URL(route.request().url());const response=await route.fetch({url:`http://localhost:${port}${u.pathname}${u.search}`});await route.fulfill({response});});const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://127.0.0.1:8001/**',r=>r.fulfill({status:401,contentType:'application/json',body:'{"detail":"Not authenticated"}'}));
 await page.addInitScript(()=>{if(!localStorage.getItem('profitlens_lang'))localStorage.setItem('profitlens_lang','en');});return page;
}
async function section(page:Page,name:string){if(!page.url().includes('/business')||await page.evaluate(()=>document.documentElement.lang!==localStorage.getItem('profitlens_lang')))await page.goto(`${settings.appOrigin}/business-v2`);const menu=page.getByRole('button',{name:/^(Navigation menu|قائمة التنقل)$/});await menu.or(page.getByRole('navigation')).first().waitFor();if(!await page.getByRole('navigation').isVisible())await menu.click();await page.getByRole('navigation').getByRole('button',{name,exact:true}).click();}
const log=(message:string)=>console.log('PASS:',message);
try{
 const business=await db.business.create({data:{name:'Mock Grocery — Warehouse & Shop',baseCurrency:'USD'}});bids.push(business.id);
 planId=(await db.billingPlan.create({data:{code:`grocery-${randomUUID()}`,name:'Grocery mock plan',nameAr:'خطة البقالة التجريبية',priceMinor:999,tier:'PRO',archivedAt:new Date(),trialDays:14,maxMembers:10,maxWarehouses:3,maxShops:3}})).id;
 await db.businessSubscription.create({data:{businessId:business.id,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000*14)}});
 const page=await actor('OWNER',business.id,'');primaryPage=page;
 // Only the account and entitlement are fixtures. Business records below use the UI.
 await createLocations({page,section});
 await groceryDay({page,section,db,business,shot,artifacts});
 assert.deepEqual(errors,[]);log('Grocery day completed without browser runtime errors; AR/EN desktop/mobile checked');
}catch(error){if(primaryPage){await primaryPage.screenshot({path:`${artifacts}/failure.png`,fullPage:true}).catch(()=>{});console.error((await primaryPage.locator('body').innerText()).slice(-5000));}throw error;}

finally{
 await browser.close();await new Promise<void>(resolve=>server.close(()=>resolve()));
 if(ids[0]&&bids[0]){
  const owner=await db.authUser.findUniqueOrThrow({where:{id:ids[0]}});
  const session=await auth.transaction(tx=>auth.makeSession(tx,owner,true));
  await resetOperationalData(auth,session,bids[0],'Browser operations password 194!');
 }
 const where={businessId:{in:bids}};
 await db.locationAssignment.deleteMany({where});
 await db.location.deleteMany({where});
 await db.authAudit.deleteMany({where});
 await db.business.deleteMany({where:{id:{in:bids}}});
 await db.authUser.deleteMany({where:{id:{in:ids}}});
 if(planId)await db.billingPlan.delete({where:{id:planId}});
 await db.$disconnect();
}
