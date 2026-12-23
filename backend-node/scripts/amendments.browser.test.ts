// Build frontend with REACT_APP_AUTH_API_URL=http://localhost:3000 before running.
import { it, expect } from 'vitest';
import type { Page } from 'playwright';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { origin, startPurchaseBrowser } from './purchase-browser-fixture.js';
import { openSection } from './workflow-browser-helpers.js';
import { setupRetail, auth, password, owner, staff, ok, product, day, shop, supplierId, db, businessId, report, reconcile } from '../tests/retail-fixture.js';

setupRetail();
const button = (page: Page, name: string) => page.getByRole('button', {name, exact:true});
it('persists owner corrections through the production UI and hides actions from managers', async () => {
  const path = '/operations/purchases';
  const draft = await ok(path, {clientKey:randomUUID(),locationId:shop, supplierId, kind:'RECEIPT',
    documentDate:day(-1), supplierReference:'REF-001', paymentTerms:'CASH', discount:'2',
    lines:[{productId:await product('10'), quantity:'4', unitCost:'10'}]});
  await ok(path+'/'+draft.id+'/status',{action:'receive',revision:0,confirm:true});
  const {session} = await staff('OPERATIONS_MANAGER', {'locations.all':true,'purchasing.view':true});
  const { browser, server } = await startPurchaseBrowser(auth);
  const errors:string[]=[];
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
      const edit=button(page,ar?'تصحيح الفاتورة':'Correct invoice');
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

it.each([
  {lang:'ar', width:390, create:false, name:'شركة الورد'},
  {lang:'en', width:1280, create:true, name:'Rose Company'},
])('links a missing credit supplier through the UI and checks their statement after reload ($lang)', async ({lang,width,create,name})=>{
  const ar = lang==='ar';
  const path = '/operations/purchases';
  if (!create) {
    await db.supplier.update({where:{id:supplierId},data:{name}});
    await db.supplier.create({data:{name,businessId,code:'OTHER'}});
  }
  const draft = await ok(path, {clientKey:randomUUID(), locationId:shop, supplierId, kind:'RECEIPT',
    documentDate:day(-1), supplierReference:name, paymentTerms:'CREDIT',
    lines:[{productId:await product('8.75'), quantity:'2', unitCost:'8.75'}]});
  const url = path+'/'+draft.id;
  await ok(url+'/status',{action:'receive',revision:0,confirm:true});
  await ok('/workflows/payments',{kind:'SUPPLIER_PAYMENT',sourceId:draft.id,locationId:shop,method:'CARD',
    clientKey:randomUUID(),amount:'5',reference:'P-1',reason:'Partial settlement',confirm:true});
  // Reproduce a legacy invoice. The reference contains a name but the supplier link is missing.
  await db.purchaseDocument.update({where:{id:draft.id},data:{supplierId:null,supplierName:''}});
  const financialState = () => Promise.all([
    db.journalEntry.findMany({where:{businessId},orderBy:{number:'asc'}}),
    db.stockMovement.findMany({where:{businessId}}),
    db.stockBalance.findMany({where:{businessId}}),
    db.moneyEntry.findMany({where:{businessId}}),
  ]);
  const before = await financialState();
  expect((await report('balances')).items).toMatchObject([{supplier:'',outstanding:'12.5000'}]);

  const {browser,server} = await startPurchaseBrowser(auth);
  const page = await browser.newPage({viewport:{width,height:840}});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(6000);
  const shot = async (stage:string) => {
    if(process.env.PURCHASE_SCREENSHOTS) await page.screenshot({
      path:process.env.PURCHASE_SCREENSHOTS+'-supplier-'+lang+'-'+stage+'.png',animations:'disabled',
    });
  };
  try {
    await page.context().addCookies([{name:'pl_session',value:owner.token,url:origin,httpOnly:true}]);
    await page.addInitScript(l=>localStorage.setItem('profitlens_lang',l),lang);
    await page.route('**/*', r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await page.goto(origin+'/business-v2');
    await openSection(page,ar?'المشتريات':'Purchases');
    await button(page,ar?'فتح فاتورة':'Open invoice').click();
    const edit = button(page,ar?'تصحيح الفاتورة':'Correct invoice');
    await edit.waitFor();
    await shot('before');
    await edit.click();
    const dialog=page.getByRole('dialog');
    const search=dialog.getByPlaceholder(ar?'ابحث باسم المورد':'Search by supplier name');
    expect(await search.inputValue()).toBe('');
    expect(await dialog.locator('#amend-supplierReference').inputValue()).toBe(name);
    const reason=ar?'نسيت اختيار المورد':'Missing supplier';
    await dialog.locator('textarea').last().fill(reason);
    const review=button(page,ar?'مراجعة التعديلات':'Review changes');
    expect(await review.isDisabled()).toBe(true);
    if(create){
      await button(page,'Add supplier').click();
      await page.locator('#supplier-name').fill(name);
      await page.locator('#supplier-name').press('Enter');
      await page.locator('#supplier-name').waitFor({state:'hidden'});
    } else {
      await search.fill(name);
      const matches=dialog.getByRole('button',{name,exact:true});
      await matches.nth(1).waitFor();
      const option=matches.filter({hasText:'VEN'});
      await search.press('Enter');
      expect(await review.isDisabled()).toBe(true);
      await option.click();
    }
    expect(await search.inputValue()).toBe(name);
    await review.click();
    await dialog.getByText(name,{exact:true}).waitFor();
    if (!create) await dialog.getByText('VEN',{exact:true}).waitFor();
    expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await shot('review');
    const saved=page.waitForResponse(r=>r.url().endsWith('/amendments')&&r.request().method()==='POST');
    await button(page,ar?'تأكيد التعديلات':'Confirm changes').click();
    expect((await saved).status()).toBe(201);
    await dialog.waitFor({state:'hidden'});
    await page.locator('dl dd').first().getByText(name,{exact:true}).waitFor();
    await shot('saved');

    await page.reload();
    await openSection(page,ar?'الموردون':'Suppliers');
    const rowsByName=page.getByRole('row').filter({hasText:name});
    const row=create?rowsByName:rowsByName.filter({hasText:'VEN'});
    await row.getByRole('button',{name:ar?'سجل المشتريات':'Purchase history',exact:true}).click();
    const invoice=page.getByRole('row').filter({hasText:name});
    await invoice.getByText(/17\.50/).waitFor();
    expect(await invoice.count()).toBe(1);
    await shot('statement');
    await invoice.getByRole('button',{name:ar?'فتح فاتورة':'Open invoice',exact:true}).click();
    await button(page,ar?'سجل التعديلات':'Change history').click();
    await dialog.getByText(name,{exact:true}).waitFor();
    await dialog.getByText(reason,{exact:true}).waitFor();
    expect(await dialog.locator('article').count()).toBe(1);
    await page.goto(origin+'/business-v2?tab=reports');
    await page.locator('#additional-reports').selectOption('balances');
    const balanceRow = page.getByRole('row').filter({hasText:draft.reference}).filter({hasText:name});
    await balanceRow.getByText(/12\.50/).waitFor();
    await balanceRow.scrollIntoViewIfNeeded();
    await shot('balance');
    const download = page.waitForEvent('download');
    await button(page,ar?'تصدير CSV':'Export CSV').click();
    const csv = await readFile(await (await download).path(),'utf8');
    const rows = csv.split(/\r?\n/).filter(line=>line.includes(draft.reference));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(name);
    expect(rows[0]).toContain('12.5000');
    const vendor=await db.supplier.findFirstOrThrow({where:{businessId,name,...(!create&&{id:supplierId})}});
    expect(await ok(url)).toMatchObject({supplierId:vendor.id,supplierName:name,supplierReference:name,revision:2});
    expect((await report('balances')).items).toMatchObject([{
      supplier:name,total:'17.5000',paid:'5.0000',outstanding:'12.5000',
    }]);
    expect(await financialState()).toEqual(before);
    await reconcile();
    expect(errors).toEqual([]);
  } catch(error) {
    await shot('failure');
    console.error((await page.locator('body').innerText()).slice(-700));
    throw error;
  } finally {
    await browser.close();
    server.close();
  }
},45000);
