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
import { setupRetail, auth, owner, ok, product, day, shop, warehouse, supplierId, db, businessId, reconcile } from '../tests/retail-fixture.js';

setupRetail();
const origin = 'http://localhost:3000';
const button = (page: Page, name: string) => page.getByRole('button', {name, exact:true});
it('selects all remaining supplier quantities from the active shop', async () => {
  const path = '/operations/purchases';
  const draft = await ok(path, {clientKey:randomUUID(),locationId:shop, supplierId, kind:'RECEIPT',
    documentDate:day(-1), supplierReference:'REF-001', paymentTerms:'CASH', discount:'2',
    lines:[{productId:await product('10'), quantity:'4', unitCost:'10'},{productId:await product('5'),quantity:'2.5',unitCost:'5'}]});
  await ok(path+'/'+draft.id+'/status',{action:'receive',revision:0,confirm:true});
  const other = await ok(path, {clientKey:randomUUID(),locationId:warehouse, supplierId, kind:'RECEIPT',
    documentDate:day(), supplierReference:'OTHER-SHOP', lines:[{productId:await product('1'),quantity:'1',unitCost:'1'}]});
  await ok(path+'/'+other.id+'/status',{action:'receive',revision:0,confirm:true});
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
    for (const [lang,width] of [['en',1280],['ar',390]] as const) {
      const ar = lang==='ar';
      const context = await browser.newContext({viewport:{width,height:840}});
      await context.addCookies([{name:'pl_session', value:owner.token,url:origin,httpOnly:true}]);
      await context.addInitScript(l=>localStorage.setItem('profitlens_lang',l),lang);
      await context.route('**/*', r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      const page = active = await context.newPage();
      page.setDefaultTimeout(5000);
      page.on('pageerror', e=>errors.push(e.message));
      await page.goto(origin+'/business-v2');
      await openSection(page,ar?'المرتجعات':'Returns');
      await page.locator('#adjust-kind').click();
      await page.getByRole('option',{name:ar?'مرتجع مشتريات':'Purchase return',exact:true}).click();
      await page.getByRole('heading',{name:ar?'سجل المرتجعات':'Return history',exact:true}).waitFor();
      expect(await button(page,ar?'تسجيل مرتجع':'Record return').count()).toBe(0);
      const full=button(page,ar?'إرجاع الفاتورة كاملة':'Return entire invoice');
      const partial=button(page,ar?'إرجاع جزئي':'Partial return');
      const change=button(page,ar?'اختيار فاتورة أخرى':'Choose another invoice');
      await page.getByText('REF-001',{exact:true}).waitFor();
      expect(await page.getByText('OTHER-SHOP').count()).toBe(0);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      expect(await page.getByText(/اختر المتجر|Choose location/).count()).toBe(0);
      if(process.env.RETURN_SCREENSHOTS)await page.screenshot({path:process.env.RETURN_SCREENSHOTS+'-list-'+lang+'.png',animations:'disabled'});
      if (!ar) {
        const header=page.locator('#active-business');
        await header.selectOption('location:'+warehouse);
        await page.getByText('OTHER-SHOP',{exact:true}).waitFor();
        expect(await page.getByText('REF-001',{exact:true}).count()).toBe(0);
        await header.selectOption('location:'+shop);
        await page.getByText('REF-001',{exact:true}).waitFor();
      }
      const ref=page.locator('#purchase-invoices-reference');
      const from=page.locator('#purchase-invoices-from');
      const to=page.locator('#purchase-invoices-to');
      const empty=page.getByText(ar?'لا توجد فواتير مطابقة للبحث.':'No matching purchase invoices.');
      await ref.fill('RCV-999999');
      await empty.waitFor();
      await ref.fill(draft.reference.toLowerCase());
      await full.waitFor();
      await from.fill(day());
      await empty.waitFor();
      await to.fill(day(-1));
      await page.locator('#purchase-invoices-date-error').waitFor();
      await from.fill(day(-1));
      await full.waitFor();
      expect(await page.locator('#adjustments-from').inputValue()).toBe('');
      await partial.click();
      await page.locator('#adjust-quantity-0').waitFor();
      await change.click();
      expect(await ref.inputValue()).toBe(draft.reference.toLowerCase());
      expect(await to.inputValue()).toBe(day(-1));
      await full.click();
      const save=button(page,ar?'حفظ المسودة':'Save draft');
      await save.waitFor();
      expect(await save.isEnabled()).toBe(true);
      expect(await page.locator('#adjust-reason').inputValue()).toBe(ar?'إرجاع الفاتورة كاملة':'Return entire invoice');
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      if(process.env.RETURN_SCREENSHOTS)await page.screenshot({path:process.env.RETURN_SCREENSHOTS+'-full-'+lang+'.png',fullPage:true,animations:'disabled'});
      const saved = page.waitForResponse(r=>r.url().endsWith('/adjustments')&&r.request().method()==='POST');
      await save.click();
      const response=await saved;
      expect(response.status()).toBe(201);
      const adjustment=await response.json();
      expect(adjustment).toMatchObject({status:'DRAFT',locationId:shop,sourceId:draft.id});
      expect(adjustment.lines.map((line:{quantity:string})=>Number(line.quantity)).sort()).toEqual([2.5,4]);
      expect(Number(adjustment.total)).toBe(50.5);
      expect(await db.stockMovement.count({where:{businessId,type:'SUPPLIER_RETURN'}})).toBe(0);
      await context.close();
    }
    expect(errors).toEqual([]);
    await reconcile();
  } catch(error) {
    if(active && !active.isClosed()) console.error((await active.locator('body').innerText()).slice(-700));
    throw error;
  } finally {
    await browser.close();
    server.close();
  }
},60000);
