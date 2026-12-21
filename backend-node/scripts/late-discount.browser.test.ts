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
import {
  setupRetail,
  auth,
  db,
  businessId,
  owner,
  staff,
  ok,
  product,
  day,
  shop,
  supplierId,
  reconcile,
} from '../tests/retail-fixture.js';

setupRetail();
const origin = 'http://localhost:3000';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
it.each([
  {
    currency: 'USD',
    quantity: '6',
    unitCost: '149',
    gross: '894',
    net: '804',
    rebate: '90',
    pct: '10.0671',
    tenPercent: '89.4',
  },
  {
    currency: 'SYP',
    quantity: '10',
    unitCost: '100',
    gross: '1000',
    net: '900',
    rebate: '100',
    pct: '10',
    tenPercent: '100',
  },
])(
  'posts a $currency supplier discount through the UI and hides actions from managers',
  async (example) => {
    const path = '/operations/purchases';
    const { currency, quantity, unitCost, gross, net, rebate } = example;
    await db.business.update({ where: { id: businessId }, data: { baseCurrency: currency } });
    const productId = await product(unitCost);
    const draft = await ok(path, {
      clientKey: randomUUID(),
      locationId: shop,
      supplierId,
      kind: 'RECEIPT',
      documentDate: day(-1),
      supplierReference: 'REF-001',
      paymentTerms: 'CASH',
      discount: '0',
      lines: [{ productId, quantity, unitCost }],
    });
    await ok(path + '/' + draft.id + '/status', { action: 'receive', revision: 0, confirm: true });
    if (currency === 'SYP') {
      // A real revaluation used to block the invoice-only discount.
      await ok(
        '/products/' + productId,
        {
          revision: 0,
          name: 'Renamed cycle item',
          purchasePrice: '110',
        },
        'patch',
      );
    }
    expect(await ok(path + '/' + draft.id)).toMatchObject({ currency, invoiceTotal: gross + '.0000' });
    const original = await ok(path + '/' + draft.id);
    const stockBefore = await ok('/operations/inventory?view=balances&locationId=' + shop);
    const shots =
      process.env.PURCHASE_SCREENSHOTS &&
      process.env.PURCHASE_SCREENSHOTS + (currency === 'SYP' ? '-syp' : '');
    const { session } = await staff('OPERATIONS_MANAGER', { 'locations.all': true, 'purchasing.view': true });
    const web = express();
    web.use(express.static(resolve('../frontend/build'), { index: false }));
    web.get('/business-v2', (_, res) => res.sendFile(resolve('../frontend/build/app.html')));
    web.use(createApp({ CORS_ORIGINS: [origin] }, pino({ level: 'silent' }), async () => {}, auth));
    const server = web.listen(3000, '127.0.0.1');
    await once(server, 'listening');
    const errors: string[] = [];
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    let active: Page | undefined;
    try {
      for (const [lang, width, isOwner] of [
        ['en', 1280, true],
        ['en', 390, true],
        ['ar', 1280, true],
        ['ar', 390, true],
        ['en', 1280, false],
      ] as const) {
        const ar = lang === 'ar';
        const context = await browser.newContext({ viewport: { width, height: 840 } });
        await context.addCookies([
          { name: 'pl_session', value: isOwner ? owner.token : session.token, url: origin, httpOnly: true },
        ]);
        await context.addInitScript((l) => localStorage.setItem('profitlens_lang', l), lang);
        await context.route('**/*', (r) =>
          new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
        );
        const page = (active = await context.newPage());
        page.setDefaultTimeout(5000);
        page.on('pageerror', (e) => errors.push(e.message));
        const open = async () => {
          await page.goto(origin + '/business-v2');
          await openSection(page, ar ? 'المشتريات' : 'Purchases');
          await button(page, ar ? 'فتح فاتورة' : 'Open invoice').waitFor();
        };
        await open();
        await button(page, ar ? 'فتح فاتورة' : 'Open invoice').click();
        await page.locator('time').first().waitFor();
        if (shots && isOwner)
          await page.screenshot({
            path: shots + '-' + lang + '-' + width + '.png',
            fullPage: true,
            animations: 'disabled',
          });
        expect(await button(page, ar ? 'خصم بعد اعتماد الفاتورة' : 'Discount after receipt').count()).toBe(0);
        const edit = button(page, ar ? 'تعديل الفاتورة' : 'Edit invoice');
        if (!isOwner) expect(await edit.count()).toBe(0);
        else {
          await edit.click();
          const dialog = page.getByRole('dialog');
          const amount = dialog.locator('#late-discount-amount'),
            pct = dialog.locator('#late-discount-percent');
          const total = dialog.locator('#late-discount-total');
          const reference = currency === 'SYP' ? 'REF-002' : 'REF-001';
          if (currency === 'SYP') await dialog.locator('#amend-supplierReference').fill(reference);
          await pct.fill('10');
          expect(await amount.inputValue()).toBe(example.tenPercent);
          await amount.fill(String(Number(gross) + 1));
          expect(await total.inputValue()).toBe('');
          await total.fill(net);
          expect(await amount.inputValue()).toBe(rebate);
          expect(await pct.inputValue()).toBe(example.pct);
          await dialog.locator('textarea').last().fill('Supplier rebate');
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          if (shots)
            await page.screenshot({
              path: shots + '-modal-' + lang + '-' + width + '.png',
              animations: 'disabled',
            });
          await button(page, ar ? 'مراجعة التعديلات' : 'Review changes').click();
          const submit = button(page, ar ? 'تأكيد التعديلات' : 'Confirm changes');
          await submit.waitFor();
          if (currency === 'SYP') await dialog.getByText(reference, { exact: true }).waitFor();
          if (ar && width === 390) {
            if (shots) await page.screenshot({ path: shots + '-review-ar.png', animations: 'disabled' });
            const response = page.waitForResponse(
              (r) => r.url().endsWith('/' + draft.id + '/discounts') && r.request().method() === 'POST',
            );
            await submit.click();
            const posted = await response;
            expect(posted.status(), await posted.text()).toBe(201);
            await dialog.waitFor({ state: 'hidden' });
            await page.getByText('الصافي بعد الخصم', { exact: true }).waitFor();
            await page.getByText(currency === 'SYP' ? '900 SYP' : '804.00 USD', { exact: true }).waitFor();
            if (shots)
              await page.screenshot({ path: shots + '-saved-ar.png', fullPage: true, animations: 'disabled' });
            await button(page, 'سجل التعديلات').click();
            await dialog.getByText('مستحق من المورد', { exact: true }).waitFor();
            expect(await dialog.locator('article').count()).toBe(1);
            expect(await ok(path + '/' + draft.id)).toMatchObject({
              invoiceTotal: net + '.0000',
              invoiceDiscount: rebate + '.0000',
              lines: original.lines,
              supplierReference: reference,
              revision: 2,
            });
            expect(await ok('/workflows/balances/' + draft.id + '?kind=SUPPLIER')).toMatchObject({
              currency,
              paid: gross + '.0000',
              outstanding: '0.0000',
              refundDue: rebate + '.0000',
            });
            const inventory = await ok('/operations/inventory?view=balances&locationId=' + shop);
            expect(inventory.stockValuation.total).toBe(stockBefore.stockValuation.total);
          }
        }
        await context.close();
      }
      expect(errors).toEqual([]);
      await reconcile();
    } catch (error) {
      if (active && !active.isClosed()) console.error((await active.locator('body').innerText()).slice(-700));
      throw error;
    } finally {
      await browser.close();
      server.close();
    }
  },
  60000,
);
