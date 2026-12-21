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
it('posts a supplier discount through the production UI and hides actions from managers', async () => {
  const path = '/operations/purchases';
  const draft = await ok(path, {
    clientKey: randomUUID(),
    locationId: shop,
    supplierId,
    kind: 'RECEIPT',
    documentDate: day(-1),
    supplierReference: 'REF-001',
    paymentTerms: 'CASH',
    discount: '0',
    lines: [{ productId: await product('149'), quantity: '6', unitCost: '149' }],
  });
  await ok(path + '/' + draft.id + '/status', { action: 'receive', revision: 0, confirm: true });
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
      if (process.env.PURCHASE_SCREENSHOTS)
        await page.screenshot({
          path: process.env.PURCHASE_SCREENSHOTS + '-' + lang + '-' + width + '.png',
          fullPage: true,
          animations: 'disabled',
        });
      const action = button(page, ar ? 'خصم بعد اعتماد الفاتورة' : 'Discount after receipt');
      if (!isOwner) expect(await action.count()).toBe(0);
      else {
        await action.click();
        const amount = page.locator('#late-discount-amount'),
          pct = page.locator('#late-discount-percent');
        const total = page.locator('#late-discount-total');
        await pct.fill('10');
        expect(await amount.inputValue()).toBe('89.4');
        await amount.fill('895');
        expect(await total.inputValue()).toBe('');
        await total.fill('804');
        expect(await amount.inputValue()).toBe('90');
        expect(await pct.inputValue()).toBe('10.0671');
        await page.locator('#late-discount-reason').fill('Supplier rebate');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (process.env.PURCHASE_SCREENSHOTS)
          await page.screenshot({
            path: process.env.PURCHASE_SCREENSHOTS + '-modal-' + lang + '.png',
            animations: 'disabled',
          });
        await button(page, ar ? 'مراجعة التعديلات' : 'Review changes').click();
        const submit = button(page, ar ? 'اعتماد الخصم' : 'Confirm discount');
        await submit.waitFor();
        if (ar) {
          const response = page.waitForResponse((r) => r.url().endsWith('/discounts'));
          await submit.click();
          expect((await response).status()).toBe(201);
          await button(page, 'سجل التعديلات').click();
          await page.getByText('مستحق من المورد', { exact: true }).waitFor();
          expect((await ok(path + '/' + draft.id)).invoiceTotal).toBe('804.0000');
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
}, 60000);
