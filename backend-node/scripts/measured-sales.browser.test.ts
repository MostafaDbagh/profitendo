// Build with REACT_APP_AUTH_API_URL=http://localhost:4300 and REACT_APP_B2B_PRIMARY=true.
import { it, expect } from 'vitest';
import { chromium, type Page } from 'playwright';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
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
  ok,
  receive,
  books,
  reconcile,
  warehouse,
} from '../tests/retail-fixture.js';

setupRetail();
const origin = 'http://localhost:3000';
const api = 'http://localhost:4300';
const build = resolve(process.env.MEASURED_BUILD || '../frontend/build');
const shots = process.env.MEASURED_SCREENSHOTS;
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });

async function inspect(page: Page, lang: string, stage: string) {
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 1050 });
    await page.evaluate(() => document.fonts.ready);
    const label = lang + '-' + width + '-' + stage;
    expect(await page.evaluate(() => document.documentElement.dir)).toBe(lang === 'ar' ? 'rtl' : 'ltr');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label).toBe(true);
    for (const el of await page
      .locator('.sale-unit-price, .sale-line-grid, [data-testid=sale-receipt] table')
      .all()) {
      expect(await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), label).toBe(true);
    }
    if (shots)
      await page.screenshot({ path: shots + '/' + label + '.png', fullPage: true, animations: 'disabled' });
  }
}

it.each(['en', 'ar'])(
  'reconciles weighed goods, mixed units, litres and metres through the %s POS',
  async (lang) => {
    const ar = lang === 'ar';
    await db.location.update({ where: { id: warehouse }, data: { archivedAt: new Date() } });
    for (const [unit, sku, name, qty, purchasePrice, sellingPrice] of [
      ['GRAM', 'TEA', 'Mint tea', '2000', '0.008', '0.0125'],
      ['KG', 'RICE', 'Rice', '2', '8', '12.5'],
    ] as const) {
      const item = await ok('/products', { sku, name, unit, purchasePrice, sellingPrice, barcodes: [sku] });
      await receive(item.id, qty, purchasePrice);
    }
    const web = express();
    web.use(express.static(build, { index: false }));
    web.get('/business-v2', (_, res) =>
      res.sendFile(resolve(build, existsSync(resolve(build, 'app.html')) ? 'app.html' : 'index.html')),
    );
    const app = createApp({ CORS_ORIGINS: [origin] }, pino({ level: 'silent' }), async () => {}, auth);
    const browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--host-resolver-rules=MAP localhost 127.0.0.1'],
    });
    const ui = web.listen(3000, '127.0.0.1');
    const backend = app.listen(4300, '127.0.0.1');
    const errors: string[] = [];
    let page: Page | undefined;
    try {
      await Promise.all([once(ui, 'listening'), once(backend, 'listening')]);
      const context = await browser.newContext({ viewport: { width: 1440, height: 1050 } });
      await context.addCookies([{ name: 'pl_session', value: owner.token, url: origin, httpOnly: true }]);
      await context.addInitScript((l) => localStorage.setItem('profitlens_lang', l), lang);
      await context.route('**/*', (r) =>
        [origin, api].includes(new URL(r.request().url()).origin) ? r.continue() : r.abort(),
      );
      const p = (page = await context.newPage());
      p.on('pageerror', (e) => errors.push(e.message));
      p.setDefaultTimeout(10000);
      await p.goto(origin + '/business-v2?tab=catalogue');
      const row = p.getByRole('row').filter({ hasText: 'Mint tea' });
      await row.waitFor();
      await inspect(p, lang, 'catalogue');
      expect.soft(await row.innerText()).toContain('0.0125');
      expect.soft(await row.innerText()).toContain('0.008');
      await openSection(p, ar ? 'المبيعات' : 'Sales');
      await button(p, ar ? 'بيع جديد' : 'New sale').click();
      const scanner = p.locator('#pos-barcode');
      await scanner.fill('Mint tea');
      const tea = p.locator('#sale-products-panel li button').filter({ hasText: 'Mint tea' });
      await tea.waitFor();
      await inspect(p, lang, 'search');
      expect.soft(await tea.innerText()).toMatch(/0\.0125|٠٫٠١٢٥/);
      await tea.click();
      const input = p.locator('#sale-quantity-0');
      const next = button(p, ar ? 'المتابعة للدفع' : 'Continue to payment');
      expect(await next.isDisabled()).toBe(true);
      await input.fill('2000.0001');
      await p.getByRole('alert').waitFor();
      expect(await next.isDisabled()).toBe(true);
      await input.fill(ar ? '٢٥٠' : '250');
      const scan = async (code: string) => {
        await scanner.fill(code);
        await scanner.press('Enter');
        await p.waitForFunction(() => document.activeElement?.id === 'sale-quantity-0');
      };
      await scan('TEA');
      expect(await input.inputValue()).toBe('250');
      expect(await p.locator('#sale-measure-info-0').innerText()).toContain('1750');
      expect.soft(await p.locator('.sale-unit-price').innerText()).toMatch(/0\.0125|٠٫٠١٢٥/);
      await scan('RICE');
      await input.fill(ar ? '١٫٢٥' : '1.25');
      expect(await input.inputValue()).toBe('1.25');
      expect(await p.locator('#sale-measure-info-0').innerText()).toContain('0.75');
      await inspect(p, lang, 'basket');
      await p.setViewportSize({ width: ar ? 390 : 1440, height: 900 });
      await next.click();
      const receipt = p.getByTestId('sale-receipt');
      await receipt.waitFor();
      const balances = async () =>
        (await db.stockBalance.findMany({ where: { businessId }, orderBy: { onHand: 'asc' } })).map((b) =>
          b.onHand.toString(),
        );
      expect(await balances()).toEqual(['2', '2000']);
      expect(await db.salePayment.count({ where: { businessId } })).toBe(0);
      await p.locator('#sale-received').fill('20');
      const pay = button(p, ar ? 'تسجيل الدفع وإتمام البيع' : 'Record payment & complete sale');
      const mint = await db.product.findFirstOrThrow({ where: { businessId, sku: 'TEA' } });
      await ok('/products/' + mint.id, { revision: mint.revision, unit: 'KG' }, 'patch');
      await pay.click();
      await p.getByText(ar ? /تغيّرت وحدة أحد المنتجات/ : /product’s unit changed/).waitFor();
      expect(await balances()).toEqual(['2', '2000']);
      expect(await db.salePayment.count({ where: { businessId } })).toBe(0);
      if (shots) await p.screenshot({ path: shots + '/' + lang + '-unit-changed.png', fullPage: true });
      await ok('/products/' + mint.id, { revision: mint.revision + 1, unit: 'GRAM' }, 'patch');
      await pay.click();
      await button(p, ar ? 'طباعة الفاتورة' : 'Print invoice').waitFor();
      await inspect(p, lang, 'paid');
      await p.emulateMedia({ media: 'print' });
      for (const [name, qty, unit, amount] of [
        ['Mint tea', '250', ar ? 'غرام' : 'g', '3.13'],
        ['Rice', '1.25', ar ? 'كيلوغرام' : 'kg', '15.63'],
      ] as const) {
        const cells = receipt.locator('tbody tr').filter({ hasText: name }).locator('td');
        expect((await cells.nth(1).innerText()).replace(/\s/g, '')).toBe(qty + unit);
        expect(await cells.nth(2).innerText()).toContain(amount);
      }
      if (shots) await p.screenshot({ path: shots + '/' + lang + '-print.png', fullPage: true });
      const payment = await db.salePayment.findFirstOrThrow({ where: { businessId } });
      expect([payment.amount.toString(), payment.change.toString()]).toEqual(['18.76', '1.24']);
      expect(await balances()).toEqual(['0.75', '1750']);
      expect((await books()).metrics).toMatchObject({ sales: '18.7600', cost: '12.0000', gross: '6.7600' });
      await reconcile();

      // Both lines below draw from the same KG balance. The named pack converts grams.
      await p.emulateMedia({ media: 'screen' });
      const rice = await db.product.findFirstOrThrow({ where: { businessId, sku: 'RICE' } });
      const pack = await ok('/products/' + rice.id + '/packs', { name: 'Gram', baseQuantity: '0.001' });
      await p.goto(origin + '/business-v2?tab=sales');
      await button(p, ar ? 'بيع جديد' : 'New sale').click();
      await scan('RICE');
      await p.locator('#sale-unit-0').selectOption(pack.id);
      await input.fill(ar ? '٢٥٠' : '250');
      await scan('RICE');
      await input.fill('0.5001');
      expect(await next.isDisabled()).toBe(true);
      await input.fill(ar ? '٠٫٢٥' : '0.25');
      expect(await p.locator('#sale-measure-info-0').innerText()).toContain('0.25');
      await p.getByText(ar ? 'السعر لكل كيلوغرام' : 'Price per kg', { exact: true }).waitFor();
      await inspect(p, lang, 'mixed');
      await next.click();
      await p.locator('#sale-method').selectOption('CARD');
      await p.locator('#sale-payment-reference').fill('Synthetic terminal 7');
      await pay.click();
      await button(p, ar ? 'طباعة الفاتورة' : 'Print invoice').waitFor();
      expect(await receipt.innerText()).toContain('Gram');
      expect(await balances()).toEqual(['0.25', '1750']);
      const card = await db.salePayment.findFirstOrThrow({ where: { businessId, method: 'CARD' } });
      // Two half-cent lines round independently to 3.13 each.
      expect(card.amount.toString()).toBe('6.26');
      await reconcile();

      for (const [unit, sku, name, qty, sellingPrice] of [
        ['LITRE', 'OIL', 'Olive oil', '3', '2.5'],
        ['METRE', 'CLOTH', 'Cotton', '4.75', '4'],
      ] as const) {
        const item = await ok('/products', { sku, name, unit, purchasePrice: '2', sellingPrice, barcodes: [sku] });
        await receive(item.id, qty, '2');
      }
      await p.goto(origin + '/business-v2?tab=sales');
      await button(p, ar ? 'بيع جديد' : 'New sale').click();
      await scan('OIL');
      await input.fill(ar ? '١٫٥' : '1.5');
      await scan('CLOTH');
      await input.fill(ar ? '٠٫٧٥٠١' : '0.7501');
      expect(await p.locator('#sale-measure-info-0').innerText()).toContain('3.9999');
      await next.click();
      await p.locator('#sale-method').selectOption('TRANSFER');
      await p.locator('#sale-payment-reference').fill('Synthetic transfer 8');
      await pay.click();
      await button(p, ar ? 'طباعة الفاتورة' : 'Print invoice').waitFor();
      const quantities = await receipt.locator('tbody tr td:nth-child(2)').allInnerTexts();
      expect(quantities.map((q) => q.replace(/\s/g, '')).sort()).toEqual(
        ar ? ['0.7501متر', '1.5لتر'] : ['0.7501m', '1.5L'],
      );
      expect(await balances()).toEqual(['0.25', '1.5', '3.9999', '1750']);
      const transfer = await db.salePayment.findFirstOrThrow({ where: { businessId, method: 'TRANSFER' } });
      expect(transfer.amount.toString()).toBe('6.75');
      if (shots) await p.screenshot({ path: shots + '/' + lang + '-litres-metres.png', fullPage: true });
      await reconcile();
      expect(errors).toEqual([]);
    } catch (e) {
      if (page) console.error((await page.locator('body').innerText()).slice(-950), errors);
      throw e;
    } finally {
      await browser.close();
      backend.close();
      ui.close();
    }
  },
  90000,
);
