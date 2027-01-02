import {SalesService} from '../src/sales/service.js';
import {PurchasingService} from '../src/operations/purchasing.js';
import { chromium, type Page } from 'playwright';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { resetOperationalData } from '../src/businesses/reset.js';
import { selectLocation } from './workflow-browser-helpers.js';
import { csrfFor, encrypt, passwordHash } from '../src/auth/crypto.js';
import { postStock } from '../src/operations/inventory.js';
const url=process.env.TEST_DATABASE_URL;
if(!url||!new URL(url).pathname.endsWith('_test'))throw new Error('Dedicated TEST_DATABASE_URL required');
const settings=readAuthSettings({AUTH_ENCRYPTION_KEY:randomBytes(32).toString('hex'),APP_ORIGIN:'http://localhost:3300'}),db=createDatabase(url),auth=new AuthService(db,settings);
const app=createApp({CORS_ORIGINS:[settings.appOrigin]},pino({level:'silent'}),async()=>{},auth);
const server=await new Promise<ReturnType<typeof app.listen>>((resolve,reject)=>{const s=app.listen(4300,'localhost',()=>resolve(s));s.on('error',reject);});
const browser=await chromium.launch({channel:'chrome',headless:true}),ids:string[]=[],bids:string[]=[],errors:string[]=[],artifacts='../tmp/completion-design';await mkdir(artifacts,{recursive:true});
let planId:string|undefined,primaryPage:Page|undefined,ownerSession:Awaited<ReturnType<typeof auth.makeSession>>|undefined;
const password=randomBytes(24).toString('hex');
async function shot(page:Page,name:string){
 await page.evaluate(()=>document.fonts.ready);
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.waitForTimeout(200);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name);
 for(const dialog of await page.getByRole('dialog').all())assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),`${name} dialog overflow`);
 await page.screenshot({path:`${artifacts}/${name}.png`,fullPage:true,animations:'disabled'});
}
async function actor(role:'OWNER'|'CASHIER',businessId:string,locationId?:string){
 const id=randomUUID();ids.push(id);const user=await db.authUser.create({data:{id,name:role==='OWNER'?'Operations Owner':locationId?'Location Employee':'Viewer',email:`${id}@example.test`,passwordHash:await passwordHash(password),emailVerifiedAt:new Date(),...(role==='OWNER'?{mfaSecret:encrypt(settings.key,'JBSWY3DPEHPK3PXP',`mfa:${id}`)}:{})}});
 const member=await db.membership.create({data:{userId:id,businessId,role}});
 if(locationId)await db.locationAssignment.create({data:{businessId,locationId,membershipId:member.id}});
 const session=await auth.transaction(tx=>auth.makeSession(tx,user,true));
 const context=await browser.newContext({viewport:{width:1440,height:1100}});await context.addCookies([{name:settings.cookieName,value:session.token,url:'http://localhost:4300',httpOnly:true,sameSite:'Lax'}]);
 const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://127.0.0.1:8001/**',r=>r.fulfill({status:401,contentType:'application/json',body:'{"detail":"Not authenticated"}'}));
 await page.addInitScript(()=>{if(!localStorage.getItem('profitlens_lang'))localStorage.setItem('profitlens_lang','en');});return {page,user,session};
}
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
type Section='returns'|'counts'|'damage'|'payments'|'reports'|'suppliers';
async function open(page:Page,section:Section,lang:'en'|'ar'='en'){
 await page.goto(settings.appOrigin+'/business-v2?tab='+section);
 await page.waitForFunction(language=>document.documentElement.lang===language,lang);
 if(section==='payments')await button(page,lang==='ar'?'سجل الدفعات':'Payment history').click();
 if(section==='reports'){
  await button(page,lang==='ar'?'تقرير الأرباح':'Profit report').click();
  await page.getByText(lang==='ar'?'الربح التقديري':'Estimated profit',{exact:true}).waitFor();
 }
}
async function choose(page:Page,label:string,match:string){
 await button(page,label).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByRole('button').filter({hasText:match}).click();
 await dialog.waitFor({state:'hidden'});
}
async function approve(page:Page,label='Approve & post'){
 await button(page,label).click();
 const dialog=page.getByRole('dialog');
 await dialog.waitFor();
 await shot(page,'new-en-approval-dialog');
 const response=page.waitForResponse(r=>r.url().includes('/adjustments/')&&r.url().endsWith('/status')&&r.request().method()==='POST');
 await dialog.getByRole('button',{name:'Confirm',exact:true}).click();
 const approved=await (await response).json();
 assert.equal(approved.status,'COMPLETED');
 await page.getByRole('heading',{name:/Completed$/}).waitFor();
 return approved;
}
async function returnItems(page:Page,sale:string,arabic=false){
 await choose(page,arabic?'اختر فاتورة البيع الأصلية':'Choose the original sale',sale);
 await page.getByRole('checkbox',{name:/Fresh milk/}).check();
 await page.locator('#return-quantity-0').fill(arabic?'1':'2');
 if(arabic)await page.locator('#return-condition-0').selectOption('DAMAGED');
 await page.locator('#return-reason').fill(arabic?'عبوة تالفة أعادها العميل':'Customer returned two unopened bottles');
}
async function savePayment(page:Page){
 const dialog=page.getByRole('dialog');
 await button(page,'Review before saving').click();
 await dialog.getByRole('button',{name:'Save payment record',exact:true}).click();
 await dialog.waitFor({state:'hidden'});
 await page.getByRole('table').waitFor();
}
try{
 const business=await db.business.create({data:{name:'Completion Pilot Market'}});bids.push(business.id);planId=(await db.billingPlan.create({data:{code:`completion-${randomUUID()}`,name:'Pilot',nameAr:'تجربة',priceMinor:999,tier:'PRO',archivedAt:new Date(),trialDays:14,maxMembers:20,maxWarehouses:10,maxShops:10}})).id;await db.businessSubscription.create({data:{businessId:business.id,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000)}});
 const shop=await db.location.create({data:{businessId:business.id,code:'SHOP',name:'Downtown shop',kind:'SHOP'}}),product=await db.product.create({data:{businessId:business.id,sku:'MILK-001',name:'Fresh milk 1 litre',unit:'LITRE',purchasePrice:'10',sellingPrice:'12'}}),opening=await db.product.create({data:{businessId:business.id,sku:'OPEN-001',name:'Opening rice',unit:'KG',purchasePrice:'2',sellingPrice:'3'}});
 const owner=await actor('OWNER',business.id),page=owner.page,cashier=(await actor('CASHIER',business.id,shop.id)).page;primaryPage=page;ownerSession=owner.session;
 await auth.transaction(tx=>postStock(tx,{businessId:business.id,locationId:shop.id,productId:product.id,delta:'100',type:'TEST_OPENING',sourceId:randomUUID(),sourceLineId:randomUUID(),reference:'Pilot opening',actorId:owner.user.id,notes:''}));
 const sales=new SalesService(auth),sale=await sales.create(owner.session,business.id,{clientKey:randomUUID(),locationId:shop.id,customerName:'Pilot customer',notes:'',lines:[{productId:product.id,packId:null,quantity:'5',discount:'0',discountReason:''}]});await sales.checkout(owner.session,business.id,sale.id,{clientKey:randomUUID(),revision:0,expectedTotal:sale.total.toFixed(2),confirm:true,payment:{method:'CARD',received:sale.total.toFixed(2),reference:'Pilot terminal'}});
 const supplier=await db.supplier.create({data:{businessId:business.id,code:'SUP-001',name:'Pilot supplier'}}),purchases=new PurchasingService(auth),receipt=await purchases.create(owner.session,business.id,{clientKey:randomUUID(),kind:'RECEIPT',locationId:shop.id,supplierId:supplier.id,documentDate:'2026-11-11',supplierReference:'Pilot delivery',notes:'',lines:[{productId:product.id,quantity:'10',unitCost:'10'}]});const pending=await purchases.transition(owner.session,business.id,receipt.id,{revision:0,action:'submit'});await purchases.transition(owner.session,business.id,receipt.id,{revision:pending.revision,action:'confirm'});
 const stock=async()=>(await db.stockBalance.findFirstOrThrow({where:{businessId:business.id,productId:product.id}})).onHand.toFixed(4);
 await open(page,'returns');
 await returnItems(page,sale.reference);
 await shot(page,'new-en-return-editor');
 await button(page,'Review refund and stock').click();
 const returned=await approve(page,'Confirm return');
 assert.equal(await stock(),'107.0000');

 for(const [section,label,quantity] of [['counts','New stock count','106'],['damage','Record damaged stock','1']] as const){
  await open(page,section);
  await button(page,label).click();
  await selectLocation(page,shop.name);
  if(section==='counts'){
   const field=page.locator('#count-'+product.id);
   assert.equal(await field.inputValue(),'');
   await field.fill(quantity);
  }else{
   const search=page.getByPlaceholder('Name, SKU or exact barcode');
   await search.fill(product.sku);
   await search.press('Enter');
   await page.getByRole('button',{name:/Fresh milk/}).click();
   await page.locator('#adjust-quantity-0').fill(quantity);
  }
  await page.locator('#adjust-reason').fill('Physical inspection verified with manager');
  await shot(page,'new-en-'+section+'-editor');
  await button(page,'Save draft').click();
  await approve(page);
  await shot(page,'new-en-'+section+'-detail');
 }
 assert.equal(await stock(),'105.0000');
 await open(page,'returns');
 await page.locator('#adjust-kind').click();
 await page.getByRole('option',{name:'Purchase return',exact:true}).click();
 await page.getByRole('group',{name:receipt.reference,exact:true}).getByRole('button',{name:'Partial return'}).click();
 await page.locator('#adjust-quantity-0').fill('1');
 await page.locator('#adjust-reason').fill('One unopened bottle sent back to supplier');
 await button(page,'Save draft').click();
 const supplierReturn=await approve(page);
 assert.equal(await stock(),'104.0000');
 await open(page,'suppliers');
 await button(page,'Purchase history').click();
 await button(page,'Purchase return').click();
 await page.getByRole('row').filter({hasText:supplierReturn.reference}).waitFor();
 await shot(page,'new-en-supplier-return-history');

 await open(page,'payments');
 await button(page,'Record payment').click();
 await choose(page,'Choose the supplier receipt',receipt.reference);
 assert.equal(Number(await page.locator('#money-amount').inputValue()),90);
 await page.locator('#money-amount').fill('50');
 await page.locator('#money-reason').fill('Partial payment for the pilot delivery');
 await button(page,'Review before saving').click();
 await shot(page,'new-en-payment-review');
 await page.keyboard.press('Escape');
 await page.getByRole('dialog').waitFor({state:'hidden'});
 await page.waitForFunction(()=>document.activeElement?.textContent==='Review before saving');
 await savePayment(page);
 await button(page,'Record payment').click();
 await page.locator('#money-kind').selectOption('CUSTOMER_REFUND');
 await choose(page,'Choose the customer return',returned.reference);
 assert.equal(Number(await page.locator('#money-amount').inputValue()),24);
 await page.locator('#money-method').selectOption('CARD');
 await page.locator('#money-reference').fill('Refund terminal 0001');
 await page.locator('#money-reason').fill('Refund for two returned bottles');
 await savePayment(page);

 await button(page,'Daily cash closing').click();
 await page.locator('#cash-opening').fill('100');
 await page.locator('#cash-counted').fill('49');
 await page.locator('#cash-reason').fill('Recounted after a one unit cash difference');
 await shot(page,'new-en-cash-form');
 await button(page,'Review closing').click();
 await button(page,'Confirm closing').click();
 await page.getByText('Cash drawer closed',{exact:true}).waitFor();
 assert.equal((await db.cashClose.findFirstOrThrow({where:{businessId:business.id}})).variance.toFixed(2),'-1.00');
 await open(page,'reports');
 await page.locator('#additional-reports').selectOption('balances');
 await page.getByRole('row').filter({hasText:receipt.reference}).waitFor();
 const download=page.waitForEvent('download');
 await button(page,'Export CSV').click();
 const file=artifacts+'/supplier-balances.csv';
 await (await download).saveAs(file);
 const csv=await readFile(file,'utf8');
 assert(csv.includes(receipt.reference)&&csv.includes('40.0000'));

 // Opening-stock migration is exposed by the API, outside the workspace tabs.
 const migration='http://localhost:4300/api/businesses/'+business.id+'/workflows/migration';
 const headers={origin:settings.appOrigin,'X-CSRF-Token':csrfFor(settings.key,owner.session.token)};
 const preview=await page.request.post(migration+'/preview',{headers,data:{clientKey:randomUUID(),locationId:shop.id,reason:'Pilot approved opening allocation',rows:[{sku:opening.sku,quantity:'8'}]}});
 assert.equal(preview.status(),201);
 assert.equal(await db.stockBalance.count({where:{productId:opening.id}}),0);
 const posted=await page.request.post(migration+'/'+(await preview.json()).id+'/confirm',{headers,data:{confirm:true}});
 assert.equal((await posted.json()).status,'COMPLETED');
 assert.equal((await db.stockBalance.findFirstOrThrow({where:{productId:opening.id}})).onHand.toFixed(4),'8.0000');
 assert.equal((await (await page.request.get(migration,{headers})).json()).stockLedgerMismatches,0);

 await open(cashier,'returns');
 await button(cashier,'Open invoice').click();
 await cashier.getByRole('heading',{name:/Completed$/}).waitFor();
 for(const label of ['Stock counts','Damaged stock','Treasury','Confirm return','Approve & post'])assert.equal(await button(cashier,label).count(),0);

 for(const lang of ['en','ar'] as const)for(const width of (process.env.BROWSER_QUICK?[320,390,1440]:[320,390,768,1024,1440])){
  await page.setViewportSize({width,height:width<768?844:1100});
  await page.evaluate(l=>localStorage.setItem('profitlens_lang',l),lang);
  for(const section of ['returns','counts','damage','payments','reports'] as const){
   await open(page,section,lang);
   if(section!=='reports')await page.getByRole('table').waitFor();
   await shot(page,'new-'+lang+'-'+width+'-'+section);
  }
 }

 for(const width of [320,390,1440]){
  await page.setViewportSize({width,height:width<768?844:1100});
  await open(page,'returns','ar');
  await returnItems(page,sale.reference,true);
  await shot(page,'new-ar-'+width+'-return-editor');
  await button(page,'مراجعة المبلغ والمخزون').click();
  await button(page,'تأكيد الإرجاع').click();
  await page.getByRole('dialog').waitFor();
  await shot(page,'new-ar-'+width+'-approval-dialog');
  await page.keyboard.press('Escape');
  await open(page,'payments','ar');
  await button(page,'تسجيل دفعة').click();
  await page.locator('#money-kind').selectOption('EXPENSE');
  await page.locator('#money-amount').fill('5');
  await page.locator('#money-method').selectOption('CARD');
  await page.locator('#money-reference').fill('BANK-123');
  await page.locator('#money-reason').fill('مصروف مستلزمات المتجر');
  await shot(page,'new-ar-'+width+'-payment-form');
  await button(page,'مراجعة قبل الحفظ').click();
  await page.getByRole('dialog').waitFor();
  await shot(page,'new-ar-'+width+'-payment-review');
  await page.keyboard.press('Escape');
 }
 assert.equal(errors.length,0,errors.join('; '));console.log('PASS: returns, count and damage approval, partial supplier payment, customer refund, cash variance closing, report export, API opening preview/post, cashier boundaries, modal focus and AR/EN responsive layouts.');
}catch(e){if(primaryPage){await primaryPage.screenshot({path:`${artifacts}/failure.png`,fullPage:true}).catch(()=>{});console.error((await primaryPage.locator('body').innerText()).slice(-5000));}throw e;}
finally{
 await browser.close();await new Promise<void>(resolve=>server.close(()=>resolve()));
 if(ownerSession&&bids[0])await resetOperationalData(auth,ownerSession,bids[0],password);
 const where={businessId:{in:bids}};
 await db.locationAssignment.deleteMany({where});
 await db.location.deleteMany({where});
 await db.authAudit.deleteMany({where});
 await db.business.deleteMany({where:{id:{in:bids}}});
 await db.authUser.deleteMany({where:{id:{in:ids}}});
 if(planId)await db.billingPlan.delete({where:{id:planId}});
 await db.$disconnect();
}
