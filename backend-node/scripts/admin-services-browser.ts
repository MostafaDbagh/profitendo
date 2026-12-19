import {chooseDisplayLanguage} from './display-language.js';
import { chromium } from 'playwright';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {pino} from 'pino';
import assert from 'node:assert/strict';
import {createDatabase} from '../src/database.js';
import {createApp} from '../src/app.js';
import {AuthService} from '../src/auth/service.js';
import {readAuthSettings} from '../src/auth/settings.js';
import {encrypt,passwordHash} from '../src/auth/crypto.js';
const url=process.env.TEST_DATABASE_URL;if(!url||!new URL(url).pathname.endsWith('_test'))throw new Error('Dedicated TEST_DATABASE_URL required');
const db=createDatabase(url),settings=readAuthSettings({AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3100'}),auth=new AuthService(db,settings);
const provider={scope:'browser-'+randomUUID()} as import('../src/billing/paypal/client.js').PayPalProvider;
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth,provider);
const server=await new Promise<ReturnType<typeof app.listen>>((resolve,reject)=>{const s=app.listen(4100,'localhost',()=>resolve(s));s.on('error',reject);});
const browser=await chromium.launch({channel:'chrome',headless:true}),ids:string[]=[],bids:string[]=[],pids:string[]=[],ticketIds:string[]=[],artifacts=new URL('../../tmp/admin-services-design/',import.meta.url).pathname;await mkdir(artifacts,{recursive:true});
const errors:string[]=[];
async function actor(admin=false){const id=randomUUID();ids.push(id);const u=await db.authUser.create({data:{id,name:admin?'Platform Operator':'Test Customer',email:`${id}@example.test`,passwordHash:await passwordHash('Browser password 123!'),emailVerifiedAt:new Date(),platformRole:admin?'SUPER_ADMIN':'USER',mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}});const session=await auth.transaction(tx=>auth.makeSession(tx,u,true));const page=await browser.newPage({viewport:{width:1440,height:1000}});await page.context().addCookies([{name:settings.cookieName,value:session.token,url:'http://localhost:4100',httpOnly:true,sameSite:'Lax'}]);await page.addInitScript(()=>{if(!localStorage.getItem('profitlens_lang'))localStorage.setItem('profitlens_lang','en');});page.on('pageerror',e=>errors.push(e.message));return {id,page};}
try{
 const admin=await actor(true),customer=await actor();const b=await db.business.create({data:{name:'Approval Test Shop'}});bids.push(b.id);await db.membership.create({data:{businessId:b.id,userId:customer.id,role:'OWNER'}});
 await admin.page.goto(settings.appOrigin+'/platform-v2');await admin.page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
 if(process.env.BASELINE){for(const [lang,width] of [['en',1440],['ar',390]] as const){await admin.page.evaluate(l=>localStorage.setItem('profitlens_lang',l),lang);await admin.page.reload();await admin.page.getByRole('navigation').waitFor();await admin.page.setViewportSize({width,height:1000});await admin.page.screenshot({path:`${artifacts}/before-${lang}-${width}.png`,fullPage:true});}}
 else {

  const paid=await db.billingPlan.create({data:{code:'browser-'+randomUUID(),name:'Business Monthly',nameAr:'خطة الأعمال الشهرية',priceMinor:2900,currency:'USD',interval:'MONTH',maxMembers:10,maxWarehouses:2,maxShops:3,published:true}});pids.push(paid.id);
  const button=(page:typeof admin.page,name:string)=>page.getByRole('button',{name,exact:true});
  async function requestPlan(){
    await customer.page.getByRole('button',{name:/^Business Monthly/}).click();
    await customer.page.locator('label').filter({has:customer.page.locator('input[value="PAYPAL"]')}).click();
    const request=customer.page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/approvals'));
    await button(customer.page,'Confirm subscription').click();
    assert((await request).ok());
    await customer.page.getByRole('region',{name:'Subscription requests'}).getByRole('row').filter({hasText:'Business Monthly'}).waitFor();
  }
  await customer.page.goto(settings.appOrigin+'/billing-v2');await requestPlan();
  await button(admin.page,'Paid subscription approvals').click();const approvalRow=admin.page.getByRole('row').filter({hasText:'Approval Test Shop'});await approvalRow.getByRole('button',{name:'Reject',exact:true}).click();await admin.page.getByLabel('Decision reason').fill('Please confirm your business details.');await admin.page.getByRole('dialog').getByRole('button',{name:'Reject',exact:true}).click();await admin.page.getByRole('dialog').waitFor({state:'hidden'});
  await customer.page.reload();await customer.page.getByText('Rejected',{exact:true}).waitFor();await requestPlan();
  await button(admin.page,'Overview').click();await button(admin.page,'Paid subscription approvals').click();await approvalRow.getByRole('button',{name:'Approve',exact:true}).click();const activation=admin.page.getByRole('dialog');
  await activation.getByRole('textbox',{name:'Payment reference',exact:true}).fill('Local-'+randomUUID());
  await activation.getByRole('checkbox').check();
  await activation.getByRole('button',{name:'Confirm payment & activate',exact:true}).click();await admin.page.getByRole('dialog').waitFor({state:'hidden'});
  await customer.page.reload();await customer.page.getByText('Approved',{exact:true}).waitFor();assert.equal(await db.manualSubscriptionPayment.count({where:{businessId:b.id}}),1);
  await customer.page.goto(settings.appOrigin+'/contact');await customer.page.getByLabel('Business',{exact:true}).selectOption(b.id);await customer.page.getByRole('textbox',{name:'Subject',exact:true}).fill('Browser support enquiry');await customer.page.getByRole('textbox',{name:'Message',exact:true}).fill('Please help with subscription billing.');await button(customer.page,'Send request').click();await customer.page.getByRole('cell',{name:'Browser support enquiry',exact:true}).waitFor();
  await button(admin.page,'Contact Us inbox').click();const supportRow=admin.page.getByRole('row').filter({hasText:'Browser support enquiry'});await supportRow.getByRole('button',{name:'View conversation',exact:true}).click();await admin.page.getByRole('textbox',{name:'Reply',exact:true}).fill('Your request is approved. Payment setup will follow.');await button(admin.page,'Send reply').click();await admin.page.getByText('Your request is approved. Payment setup will follow.',{exact:true}).waitFor();await button(admin.page,'Resolved').click();await button(admin.page,'Reopen request').count();
  await customer.page.getByRole('row').filter({hasText:'Browser support enquiry'}).getByRole('button',{name:'View conversation',exact:true}).click();await customer.page.getByText('Your request is approved. Payment setup will follow.',{exact:true}).waitFor();
  const guest=await browser.newPage();await guest.addInitScript(()=>localStorage.setItem('profitlens_lang','en'));await guest.goto(settings.appOrigin+'/contact');await guest.getByRole('textbox',{name:'Your name',exact:true}).fill('Guest Visitor');await guest.getByRole('textbox',{name:'Email',exact:true}).fill(`guest-${randomUUID()}@example.test`);await guest.getByRole('textbox',{name:'Subject',exact:true}).fill('Public contact enquiry');await guest.getByRole('textbox',{name:'Message',exact:true}).fill('How can I try the warehouse system?');await button(guest,'Send request').click();await guest.getByLabel('Private tracking link').waitFor();const tracking=await guest.getByLabel('Private tracking link').inputValue();ticketIds.push(new URLSearchParams(new URL(tracking).hash.slice(1)).get('ticket')!);assert(!guest.url().includes('token='));await guest.goto(tracking);await guest.getByRole('heading',{name:'Public contact enquiry'}).waitFor();
  const checkout=await db.billingCheckout.create({data:{businessId:b.id,planId:paid.id,scope:provider.scope,providerPlanId:'P-123456789012345678901234'}});await db.billingReceipt.create({data:{checkoutId:checkout.id,scope:provider.scope,transactionId:'BROWSER-RECEIPT',eventId:'browser-event',amountMinor:2900,currency:'USD',paidAt:new Date()}});
  const draft=await db.billingPlan.create({data:{code:'editable-'+randomUUID(),name:'Editable draft',nameAr:'مسودة قابلة للتعديل',priceMinor:3900,currency:'USD',interval:'YEAR',maxMembers:5,maxWarehouses:1,maxShops:1}});pids.push(draft.id);
  await button(admin.page,'Subscription plans').click();await button(admin.page,'Actions: Editable draft').click();await admin.page.getByRole('menuitem',{name:'Edit plan',exact:true}).click();await admin.page.locator('#plan-price').fill('49.00');await admin.page.locator('#plan-maxMembers').fill('15');await admin.page.getByRole('dialog').getByRole('button',{name:'Save changes',exact:true}).click();await admin.page.getByRole('dialog').waitFor({state:'hidden'});assert.equal((await db.billingPlan.findUniqueOrThrow({where:{id:draft.id}})).priceMinor,4900);
  await button(admin.page,'Billing activity').click();await admin.page.getByRole('row').filter({hasText:'Draft plan updated'}).getByText('Before',{exact:false}).first().waitFor();
  const labels={en:['Paid subscription approvals','Subscription revenue','All subscriptions','Contact Us inbox','Subscription plans','Billing activity'],ar:['طلبات الاشتراك المدفوع','إيرادات الاشتراكات','جميع الاشتراكات','صندوق تواصل معنا','خطط الاشتراك','سجل الاشتراكات']};
  for(const lang of ['en','ar'] as const)for(const width of [320,390,768,1024,1440]){
   await admin.page.evaluate(l=>localStorage.setItem('profitlens_lang',l),lang);await admin.page.goto(settings.appOrigin+'/platform-v2');await admin.page.setViewportSize({width,height:1000});await admin.page.getByRole('navigation').waitFor();
   for(let i=0;i<labels[lang].length;i++){await button(admin.page,labels[lang][i]!).click();await admin.page.locator('main table').waitFor();await admin.page.evaluate(()=>document.fonts.ready);assert(await admin.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await admin.page.screenshot({path:`${artifacts}/after-${lang}-${width}-${i}.png`,fullPage:true});}
   await guest.setViewportSize({width,height:1000});if((await guest.evaluate(()=>document.documentElement.dir))!==(lang==='ar'?'rtl':'ltr'))await chooseDisplayLanguage(guest,lang);await guest.screenshot({path:`${artifacts}/contact-${lang}-${width}.png`,fullPage:true});assert(await guest.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  console.log('PASS: paid approval reject/resubmit/approve, manual payment activation, signed and public contact tracking, admin reply/resolve, and AR/EN layouts at five widths.');

 }
 assert.deepEqual(errors,[]);
}finally{await browser.close();await new Promise<void>(resolve=>server.close(()=>resolve()));await db.supportTicket.deleteMany({where:{OR:[{userId:{in:ids}},{id:{in:ticketIds}}]}});await db.manualSubscriptionPayment.deleteMany({where:{businessId:{in:bids}}});await db.billingReceipt.deleteMany({where:{scope:provider.scope}});await db.billingCheckout.deleteMany({where:{businessId:{in:bids}}});await db.billingAudit.deleteMany({where:{actorId:{in:ids}}});await db.authAudit.deleteMany({where:{userId:{in:ids}}});await db.business.deleteMany({where:{id:{in:bids}}});await db.billingPlan.deleteMany({where:{id:{in:pids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});await db.$disconnect();}
