import {openSection,selectLocation,chooseSupplier} from './workflow-browser-helpers.js';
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
const server=await new Promise<ReturnType<typeof app.listen>>((resolve,reject)=>{const s=app.listen(4300,'localhost',()=>resolve(s));s.on('error',reject);});
const browser=await chromium.launch({channel:'chrome',headless:true}),ids:string[]=[],bids:string[]=[],errors:string[]=[],artifacts='../tmp/operations-design';await mkdir(artifacts,{recursive:true});
let planId:string|undefined;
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
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://127.0.0.1:8001/**',r=>r.fulfill({status:401,contentType:'application/json',body:'{"detail":"Not authenticated"}'}));
 await page.addInitScript(()=>{if(!localStorage.getItem('profitlens_lang'))localStorage.setItem('profitlens_lang','en');});return page;
}
async function section(page:Page,name:string){await page.goto(`${settings.appOrigin}/business-v2`);await openSection(page,name);}
async function action(page:Page,label:string){await page.getByRole('button',{name:label,exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});}
try{
 const business=await db.business.create({data:{name:'Receiving Browser Market'}});bids.push(business.id);
 planId=(await db.billingPlan.create({data:{code:`browser-ops-${randomUUID()}`,name:'Operations browser',nameAr:'اختبار',priceMinor:999,tier:'PRO',archivedAt:new Date(),trialDays:14,maxMembers:10,maxWarehouses:10,maxShops:10}})).id;
 await db.businessSubscription.create({data:{businessId:business.id,planId,trialStartedAt:new Date(),trialEndsAt:new Date(Date.now()+86400000)}});
 const location=await db.location.create({data:{businessId:business.id,code:'WH-01',name:'Main warehouse',kind:'WAREHOUSE'}});
 const product=await db.product.create({data:{businessId:business.id,sku:'MILK-001',name:'Fresh milk 1 litre',unit:'LITRE',purchasePrice:'1.2345',sellingPrice:'2.5000',minimumStock:'10'}});
 await db.productBarcode.create({data:{businessId:business.id,productId:product.id,value:'001234567890'}});
 const page=await actor('OWNER',business.id,location.id),staff=await actor('WAREHOUSE_STAFF',business.id,location.id);
 await section(page,'Suppliers');await page.getByRole('table').waitFor();await shot(page,'new-en-suppliers-empty');
 await page.getByRole('button',{name:'Add supplier',exact:true}).click();
 await page.getByPlaceholder('e.g. Gulf Food Supplies').fill('Gulf Food Supplies');
 await page.getByLabel('Phone',{exact:true}).fill('+971 50 123 4567');
 await page.getByRole('dialog').getByRole('button',{name:'Save changes',exact:true}).click();
 await page.getByRole('dialog').waitFor({state:'hidden'});
 // The row header contains both the supplier name and the generated code.
 const supplierHeader=page.getByRole('rowheader').filter({has:page.getByText('Gulf Food Supplies',{exact:true})});
 await supplierHeader.waitFor();
 const supplier=await db.supplier.findFirstOrThrow({where:{businessId:business.id,name:'Gulf Food Supplies',phone:'+971 50 123 4567'}});
 await supplierHeader.getByText(supplier.code,{exact:true}).waitFor();
 await section(page,'Purchases');await page.getByRole('button',{name:'Receive stock',exact:true}).click();
 await selectLocation(page,'Main warehouse');await chooseSupplier(page,'Gulf Food Supplies');
 const scan=page.locator('#receipt-scan');
 await scan.fill('UNKNOWN');await scan.press('Enter');await page.getByText('No matching products').waitFor();
 await scan.fill('001234567890');await scan.press('Enter');await page.locator('#line-quantity-0').waitFor();await page.waitForFunction(()=>document.activeElement?.id==='line-quantity-0');await page.locator('#line-quantity-0').fill('5');
 await scan.fill('001234567890');await scan.press('Enter');
 await page.waitForFunction(()=>document.activeElement?.id==='line-quantity-0');
 assert.equal(await page.locator('#line-quantity-0').inputValue(),'5');
 await page.locator('#line-quantity-0').fill('7');
 await shot(page,'new-en-receipt-editor');
 await page.getByRole('button',{name:'Review receipt',exact:true}).click();await page.getByRole('heading',{name:'Receiving · Draft',exact:true}).waitFor();
 assert.equal(await db.stockMovement.count({where:{businessId:business.id}}),0);

 await section(staff,'Purchases');
 await staff.getByRole('button',{name:'Open invoice',exact:true}).click();
 await staff.getByRole('heading',{name:'Receiving · Draft',exact:true}).waitFor();
 await staff.getByRole('table').getByText(product.name,{exact:true}).waitFor();
 assert.equal(await staff.getByRole('button',{name:'Confirm & add stock',exact:true}).count(),0);
 assert(!(await staff.content()).includes('1.2345'));
 assert.equal(await staff.getByRole('columnheader',{name:'Cost per base unit',exact:true}).count(),0);
 await page.getByRole('button',{name:'Confirm & add stock',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Confirm & add stock',exact:true}).click();await page.getByRole('heading',{name:'Receiving · Completed',exact:true}).waitFor();
 assert.equal(await db.stockMovement.count({where:{businessId:business.id}}),1);
 assert.equal((await db.stockBalance.findFirstOrThrow({where:{businessId:business.id}})).onHand.toFixed(4),'7.0000');
 await shot(page,'new-en-completed-receipt');
 // Purchase order -> partial receipt, through real UI.
 await section(page,'Purchases');await page.getByRole('button',{name:'Order from supplier',exact:true}).click();await chooseSupplier(page,'Gulf Food Supplies');
 await page.getByPlaceholder('Scan a barcode or enter a name or SKU').fill('Fresh milk 1 litre');await page.locator('#planned-quantity-0').fill('10');await page.getByRole('button',{name:'Save draft',exact:true}).click();await page.getByRole('heading',{name:'Purchase orders · Draft',exact:true}).waitFor();
 await action(page,'Open purchase order');await page.getByRole('button',{name:'Receive remaining items',exact:true}).click();await page.locator('input[aria-describedby^=planned-product]').fill('Fresh milk');await page.getByRole('button',{name:/Fresh milk 1 litre/}).click();await page.locator('#line-quantity-0').fill('4');await page.getByRole('button',{name:'Review receipt',exact:true}).click();await page.getByRole('heading',{name:'Receiving · Draft',exact:true}).waitFor();await page.getByRole('button',{name:'Confirm & add stock',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Confirm & add stock',exact:true}).click();await page.getByRole('heading',{name:'Receiving · Completed',exact:true}).waitFor();
 assert.equal((await db.purchaseDocument.findFirstOrThrow({where:{businessId:business.id,kind:'ORDER'}})).status,'PARTIAL');
 assert.equal((await db.stockBalance.findFirstOrThrow({where:{businessId:business.id,locationId:location.id,productId:product.id}})).onHand.toFixed(4),'11.0000');
 for(const lang of ['en','ar'])for(const width of (process.env.BROWSER_QUICK==='1'?[320,390,1440]:[320,390,768,1024,1440])){
  await page.setViewportSize({width,height:width<768?844:1100});await page.evaluate(l=>localStorage.setItem('profitlens_lang',l),lang);
  // Apply the locale on the current tab. Visiting the dashboard before every
  // section exhausts the report quota and can leave reconciliation untested.
  await page.reload();
  const [reconciliation]=await Promise.all([
   page.waitForResponse(response=>response.request().method()==='GET'&&new URL(response.url()).pathname.endsWith('/products/movements/mismatches')),
   openSection(page,lang==='ar'?'المخزون':'Inventory'),
  ]);
  assert.equal(reconciliation.status(),200);
  assert.equal(new URL(reconciliation.url()).searchParams.get('locationId'),location.id);
  assert.equal((await reconciliation.json()).total,0);
  await page.getByRole('table').getByText(product.sku,{exact:true}).waitFor();
  await shot(page,`new-${lang}-${width}-stock`);
  await page.locator('#stock-view').selectOption('movements');
  for(const quantity of ['7','4'])await page.getByRole('cell',{name:quantity,exact:true}).waitFor();
  await shot(page,`new-${lang}-${width}-movements`);
  await openSection(page,lang==='ar'?'المشتريات':'Purchases');await page.getByRole('table').waitFor();await shot(page,`new-${lang}-${width}-documents`);
  await page.getByRole('button',{name:lang==='ar'?'فتح فاتورة':'Open invoice',exact:true}).first().click();await page.getByRole('table').waitFor();await shot(page,`new-${lang}-${width}-receipt`);
  await openSection(page,lang==='ar'?'الموردون':'Suppliers');await page.getByRole('button',{name:lang==='ar'?'تعديل المورد':'Edit supplier',exact:true}).click();await page.getByRole('dialog').waitFor();await shot(page,`new-${lang}-${width}-supplier-form`);await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await openSection(page,lang==='ar'?'المشتريات':'Purchases');await page.getByRole('button',{name:lang==='ar'?'استلام مخزون':'Receive stock',exact:true}).click();
  await selectLocation(page,'Main warehouse');await chooseSupplier(page,'Gulf Food Supplies');
  const localScan=page.locator('#receipt-scan');await localScan.fill('001234567890');await localScan.press('Enter');await page.locator('#line-quantity-0').waitFor();await shot(page,`new-${lang}-${width}-editor`);
 }
 assert.equal(errors.length,0,errors.join('; '));console.log(`PASS: supplier create, repeated scan preserves quantity, staff cost privacy, draft no stock, confirmed receipt, partial PO, AR/EN widths ${process.env.BROWSER_QUICK==='1'?'320/390/1440':'320/390/768/1024/1440'}.`);
}finally{
 await browser.close();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
 await db.$transaction(async tx=>{await tx.$executeRawUnsafe('ALTER TABLE stock_movements DISABLE TRIGGER stock_history_immutable');await tx.stockMovement.deleteMany({where:{businessId:{in:bids}}});await tx.$executeRawUnsafe('ALTER TABLE stock_movements ENABLE TRIGGER stock_history_immutable');});
 await db.stockBalance.deleteMany({where:{businessId:{in:bids}}});await db.purchaseLine.deleteMany({where:{businessId:{in:bids}}});await db.purchaseDocument.deleteMany({where:{businessId:{in:bids},kind:'RECEIPT'}});await db.purchaseDocument.deleteMany({where:{businessId:{in:bids}}});
 await db.supplier.deleteMany({where:{businessId:{in:bids}}});await db.locationAssignment.deleteMany({where:{businessId:{in:bids}}});await db.location.deleteMany({where:{businessId:{in:bids}}});await db.productBarcode.deleteMany({where:{businessId:{in:bids}}});await db.product.deleteMany({where:{businessId:{in:bids}}});await db.authAudit.deleteMany({where:{businessId:{in:bids}}});await db.business.deleteMany({where:{id:{in:bids}}});await db.authUser.deleteMany({where:{id:{in:ids}}});if(planId)await db.billingPlan.delete({where:{id:planId}});await db.$disconnect();
}
