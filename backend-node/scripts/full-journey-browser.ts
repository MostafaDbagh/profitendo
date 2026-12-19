import {completeOwnerSetup} from './account-onboarding.js';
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
import { decrypt, totp } from '../src/auth/crypto.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!new URL(url).pathname.endsWith('_test'))throw new Error('Dedicated TEST_DATABASE_URL required');
const settings=readAuthSettings({AUTH_EMAIL_REQUIRED:'true', AUTH_WELCOME_EMAIL_ENABLED:'true', AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3200'}),db=createDatabase(url),auth=new AuthService(db,settings);
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
const server=await new Promise<ReturnType<typeof app.listen>>((resolve,reject)=>{const s=app.listen(0,'localhost',()=>resolve(s));s.on('error',reject);});
const port=(server.address() as {port:number}).port;
const browser=await chromium.launch({channel:'chrome',headless:true}),ids:string[]=[],bids:string[]=[],errors:string[]=[],artifacts='../tmp/full-business-journey';await mkdir(artifacts,{recursive:true});
let primaryPage:Page|undefined;
async function shot(page:Page,name:string){
 await page.evaluate(()=>document.fonts.ready);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);
 for(const dialog of await page.getByRole('dialog').all())assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),`${name} dialog overflow`);
 await page.screenshot({path:`${artifacts}/${name}.png`,fullPage:true,animations:'disabled'});
}
async function newPage(){
 const context=await browser.newContext({viewport:{width:1440,height:1100}});
 await context.route('http://localhost:4200/api/**',async route=>{const u=new URL(route.request().url());const response=await route.fetch({url:`http://localhost:${port}${u.pathname}${u.search}`});await route.fulfill({response});});
 const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{if(!localStorage.getItem('profitlens_lang'))localStorage.setItem('profitlens_lang','en');});return page;
}
const mailIds:string[]=[];
async function tokenFor(email:string,action:string){
 for(const row of await db.authMail.findMany({where:{deliveredAt:null},orderBy:{createdAt:'desc'}})){
  let payload;try{payload=JSON.parse(decrypt(settings.key,row.payload,`mail:${row.id}`));}catch{continue;}
  if(payload.to===email&&payload.text.includes(`action=${action}&`)){mailIds.push(row.id);return payload.text.match(/token=([A-Za-z0-9_-]{43})/)[1] as string;}
 }throw new Error('Expected local outbox token missing');
}
async function section(page:Page,name:string){if(!page.url().includes('/business')||await page.evaluate(()=>document.documentElement.lang!==localStorage.getItem('profitlens_lang')))await page.goto(`${settings.appOrigin}/business-v2`);const menu=page.getByRole('button',{name:/^(Navigation menu|قائمة التنقل)$/});await menu.or(page.getByRole('navigation')).first().waitFor();if(!await page.getByRole('navigation').isVisible())await menu.click();await page.getByRole('navigation').getByRole('button',{name,exact:true}).click();}
const log=(message:string)=>console.log('PASS:',message);
try{
 const email=`journey-${randomUUID()}@example.test`,pass='Local journey password 914!';
 const page=await newPage();primaryPage=page;
 await page.goto(settings.appOrigin+'/auth-v2');
 await page.getByRole('button',{name:'Create a business account',exact:true}).click();
 for(const [id,value] of Object.entries({name:'Journey Owner',businessName:'Journey Grocery','register-phone':'+963944123456',email,password:pass,confirmPassword:pass}))await page.locator(`#v2-${id}`).fill(value);
 await page.getByRole('button',{name:'Create business account',exact:true}).click();await page.getByRole('status').filter({hasText:'If eligible'}).waitFor();
 const user=await db.authUser.findUniqueOrThrow({where:{email}});ids.push(user.id);
 const membership=await db.membership.findFirstOrThrow({where:{userId:user.id}});bids.push(membership.businessId);const business=await db.business.findUniqueOrThrow({where:{id:membership.businessId}});
 await page.goto(`${settings.appOrigin}/auth-v2#action=verify&token=${await tokenFor(email,'verify')}`);await page.getByRole('button',{name:'Verify email',exact:true}).click();await page.getByRole('status').filter({hasText:'Email verified'}).waitFor();
 await page.locator('#v2-email').fill(email);await page.locator('#v2-password').fill(pass);await page.getByRole('button',{name:'Sign in',exact:true}).click();await completeOwnerSetup(page);await shot(page,'00a-new-account');
 await section(page,'Account security');const mfa=page.getByTestId('mfa-settings');await mfa.getByRole('button',{name:'Enable MFA',exact:true}).click();await page.locator('#mfa-password').fill(pass);await mfa.getByRole('button',{name:'Confirm',exact:true}).click();await page.locator('#mfa-secret').waitFor();const secret=await page.locator('#mfa-secret').inputValue();await page.locator('#mfa-code').fill(totp(secret,email).generate());await mfa.getByRole('button',{name:'I saved my recovery codes',exact:true}).click();
 await section(page,'Subscription');await page.getByText('Trial active',{exact:true}).first().waitFor();await shot(page,'00b-trial');
 log('New account, real verification token, login, real TOTP setup and trial activation through UI');
 await createLocations({page,section});
 await shot(page,'00c-locations');
 const staffEmail=`journey-staff-${randomUUID()}@example.test`;
 await section(page,'Team');await page.getByRole('button',{name:'Add team member',exact:true}).click();
 await page.locator('#add-member-name').fill('Journey Cashier');await page.locator('#add-member-email').fill(staffEmail);await page.locator('#add-member-password').fill(pass);await page.locator('#add-member-role').selectOption('CASHIER');await page.getByRole('checkbox',{name:/Grocery neighbourhood shop/}).check();await page.getByRole('dialog').getByRole('button',{name:'Add team member',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
 const staff=await newPage();await staff.goto(settings.appOrigin+'/auth-v2');
 ids.push((await db.authUser.findUniqueOrThrow({where:{email:staffEmail}})).id);
 await staff.locator('#v2-email').fill(staffEmail);await staff.locator('#v2-password').fill(pass);await staff.getByRole('button',{name:'Sign in',exact:true}).click();await staff.getByRole('alert').filter({hasText:'Verify your email before signing in'}).waitFor();
 const requested=staff.waitForResponse(r=>r.url().endsWith('/verification/request')&&r.request().method()==='POST');
 await staff.getByRole('button',{name:'Resend verification email',exact:true}).click();
 assert((await requested).ok());
 await staff.goto(`${settings.appOrigin}/auth-v2#action=verify&token=${await tokenFor(staffEmail,'verify')}`);
 await staff.getByRole('button',{name:'Verify email',exact:true}).click();
 await staff.getByRole('status').filter({hasText:'Email verified'}).waitFor();
 await staff.locator('#v2-email').fill(staffEmail);
 await staff.locator('#v2-password').fill(pass);
 await staff.getByRole('button',{name:'Sign in',exact:true}).click();
 await staff.getByRole('navigation').getByRole('button',{name:'Sales',exact:true}).waitFor();
 assert.equal((await db.authUser.findUniqueOrThrow({where:{email:staffEmail}})).emailVerifiedAt!==null,true);
 assert.equal(await staff.getByRole('navigation').getByRole('button',{name:'Subscription',exact:true}).count(),0);await shot(staff,'00d-staff-access');
 await section(page,'Warehouses & shops');const shopRow=page.getByRole('listitem').filter({hasText:'Grocery neighbourhood shop'});await shopRow.getByRole('button',{name:'Staff access',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Remove assignment · Journey Cashier',exact:true}).waitFor();await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});
 log('Created cashier account, signed in with limited navigation and assigned shop');

 await groceryDay({page,section,db,business,shot,artifacts});
 assert.deepEqual(errors,[]);log('Grocery day completed without browser runtime errors; AR/EN desktop/mobile checked');
}catch(error){if(primaryPage){await primaryPage.screenshot({path:`${artifacts}/failure.png`,fullPage:true}).catch(()=>{});console.error((await primaryPage.locator('body').innerText()).slice(-5000));}throw error;}

finally{
 for(const context of browser.contexts())await context.unrouteAll({behavior:'ignoreErrors'});
 await browser.close();await new Promise<void>(resolve=>server.close(()=>resolve()));
 if(ids[0]&&bids[0]){
  const owner=await db.authUser.findUniqueOrThrow({where:{id:ids[0]}});
  const session=await auth.transaction(tx=>auth.makeSession(tx,owner,true));
  await resetOperationalData(auth,session,bids[0],'Local journey password 914!');
 }
 await db.authMail.deleteMany({where:{id:{in:mailIds}}});
 await db.billingAudit.deleteMany({where:{actorId:{in:ids}}});
 const where={businessId:{in:bids}};
 await db.locationAssignment.deleteMany({where});
 await db.location.deleteMany({where});
 await db.authAudit.deleteMany({where});
 await db.business.deleteMany({where:{id:{in:bids}}});
 await db.authUser.deleteMany({where:{id:{in:ids}}});
 await db.$disconnect();
}
