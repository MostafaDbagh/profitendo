// Build frontend with REACT_APP_AUTH_API_URL=http://localhost:3000 before running.
import { it, expect } from 'vitest';
import { chromium, type Page } from 'playwright';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { openSection } from './workflow-browser-helpers.js';
import { setupRetail, auth, password, owner, staff, ok, product, day, shop, supplierId, db, businessId, reconcile } from '../tests/retail-fixture.js';

setupRetail();
const origin = 'http://localhost:3000';
const button = (page: Page, name: string) => page.getByRole('button', {name, exact:true});
it('persists owner corrections through the production UI and hides actions from managers', async () => {
  const path = '/operations/purchases';
  const draft = await ok(path, {clientKey:randomUUID(),locationId:shop, supplierId, kind:'RECEIPT',
    documentDate:day(-1), supplierReference:'REF-001', paymentTerms:'CASH', discount:'2',
    lines:[{productId:await product('10'), quantity:'4', unitCost:'10'}]});
  await ok(path+'/'+draft.id+'/status',{action:'receive',revision:0,confirm:true});
  const {session} = await staff('OPERATIONS_MANAGER', {'locations.all':true,'purchasing.view':true});
  const web = express();
  web.use(express.static(resolve('../frontend/build'),{index:false}));
  web.get('/business-v2', (_,res)=>res.sendFile(resolve('../frontend/build/app.html')));
  web.use(createApp({CORS_ORIGINS:[origin]},pino({level:'silent'}),async()=>{},auth));
  const server = web.listen(3000,'127.0.0.1');
  await once(server,'listening');
  const errors:string[]=[];
  const browser = await chromium.launch({channel:'chrome',headless:true});
  let active: Page | undefined;
  try {
    for (const [lang,width,isOwner] of [['en',1280,true],['ar',390,true],['en',1280,false]] as const) {
      const ar = lang==='ar';
      const context = await browser.newContext({viewport:{width,height:840}});
      await context.addCookies([{name:'pl_session', value:isOwner?owner.token:session.token,url:origin,httpOnly:true}]);
      await context.addInitScript(l=>localStorage.setItem('profitlens_lang',l),lang);
      await context.route('**/*', r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      const page = active = await context.newPage();
      page.setDefaultTimeout(5000);
      page.on('pageerror', e=>errors.push(e.message));
      const open = async () => {
        await page.goto(origin+'/business-v2');
        await openSection(page,ar?'المشتريات':'Purchases');
        await button(page,ar?'فتح فاتورة':'Open invoice').waitFor();
      };
      await open();
      if (isOwner && process.env.PURCHASE_SCREENSHOTS) {
        await page.screenshot({path:process.env.PURCHASE_SCREENSHOTS+'-'+lang+'-'+width+'.png',fullPage:true,animations:'disabled'});
      }
      const from = page.locator('#purchases-from');
      const to = page.locator('#purchases-to');
      const receiptDate = day(isOwner ? (ar ? -2 : -1) : -3);
      await from.fill(day());
      await button(page,ar?'فتح فاتورة':'Open invoice').waitFor({state:'hidden'});
      await from.fill(receiptDate);
      await to.fill(receiptDate);
      if (ar) {
        const dmy = receiptDate.split('-').reverse().join('/');
        expect(await from.inputValue()).toBe(receiptDate);
        expect(await page.locator('#purchases-from + span').textContent()).toBe(dmy);
        await page.locator('tbody time').filter({hasText:dmy}).first().waitFor();
        if (process.env.PURCHASE_SCREENSHOTS) {
          await page.screenshot({path:process.env.PURCHASE_SCREENSHOTS+'-filtered.png',animations:'disabled'});
        }
      }
      await button(page,ar?'فتح فاتورة':'Open invoice').waitFor();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await button(page,ar?'مسح التواريخ':'Clear dates').click();
      expect(await from.inputValue()).toBe('');
      expect(await to.inputValue()).toBe('');
      const edit=button(page,ar?'تعديل الفاتورة':'Edit invoice');
      const history=button(page,ar?'سجل التعديلات':'Change history');
      if(!isOwner) {
        expect(await edit.count()+await history.count()).toBe(0);
        await button(page,'Open invoice').click();
        await page.locator('time').first().waitFor();
        expect(await edit.count()+await history.count()).toBe(0);
        await context.close();
        continue;
      }
      const ref=ar?'REF-003':'REF-002';
      const reason=ar?'تصحيح رقم المورد':'Correct reference';
      const dialog=page.getByRole('dialog');
      await edit.click();
      if (!ar) {
        await dialog.locator('#amend-supplierReference').fill('DISCARDED');
        await dialog.getByRole('button',{name:'Cancel', exact:true}).click();
        await dialog.waitFor({state:'hidden'});
        await edit.click();
        expect(await dialog.locator('#amend-supplierReference').inputValue()).toBe('REF-001');
        await dialog.locator('input[type=date]').fill(day(2));
        await dialog.locator('textarea').last().fill('Invalid date');
        await button(page,'Review changes').click();
        const rejected = page.waitForResponse(r=>r.url().endsWith('/amendments')&&r.request().method()==='POST');
        await button(page,'Confirm changes').click();
        expect((await rejected).status()).toBe(422);
        await dialog.getByText('Choose today or an earlier date.').waitFor();
        expect(await db.purchaseAmendment.count({where:{businessId}})).toBe(0);
        await dialog.getByRole('button',{name:'Back',exact:true}).click();
        await dialog.locator('textarea').last().fill('');
      }
      await dialog.locator('input[type=date]').fill(day(ar?-3:-2));
      await dialog.locator('#amend-supplierReference').fill(ref);
      await dialog.locator('#amend-notes').fill(ar?'مراجعة':'Reviewed');
      const review=button(page,ar?'مراجعة التعديلات':'Review changes');
      expect(await review.isDisabled()).toBe(true);
      await dialog.locator('textarea').last().fill(reason);
      await review.click();
      await dialog.getByText(ref,{exact:true}).waitFor();
      expect(await dialog.locator('dt').count()).toBe(3);
      expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      // A newly enabled PIN must be enforced even if the editor is already open.
      if (ar) {
        await ok('/owner-pin',{password,pin:'654321'},'put');
        await button(page,'تأكيد التعديلات').click();
        await dialog.locator('#owner-pin-unlock').fill('654321');
        expect(await db.purchaseAmendment.count({where:{businessId}})).toBe(1);
        await dialog.getByText(ref,{exact:true}).waitFor();
      }
      const response=page.waitForResponse(r=>r.url().endsWith('/amendments')&&r.request().method()==='POST');
      await button(page,ar?'تأكيد التعديلات':'Confirm changes').click();
      expect((await response).status()).toBe(201);
      await dialog.waitFor({state:'hidden'});
      await page.getByText(ref,{exact:true}).waitFor();
      await open();
      await history.click();
      await dialog.getByText(ref,{exact:true}).waitFor();
      await dialog.getByText(reason,{exact:true}).waitFor();
      expect(await dialog.locator('article').count()).toBe(ar?2:1);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await context.close();
    }
    expect(errors).toEqual([]);
    expect(await db.purchaseAmendment.count({where:{businessId}})).toBe(2);
    expect(await ok(path+'/'+draft.id)).toMatchObject({supplierReference:'REF-003',notes:'مراجعة',documentDate:day(-3),invoiceTotal:'38.0000'});
    await reconcile();
  } catch(error) {
    if(active && !active.isClosed()) console.error((await active.locator('body').innerText()).slice(-700));
    throw error;
  } finally {
    await ok('/owner-pin',{password,pin:null},'put');
    await browser.close();
    server.close();
  }
},60000);
