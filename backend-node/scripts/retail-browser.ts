// Run with a local production build pointed at http://127.0.0.1:4315.
import express from 'express';
import { resolve } from 'node:path';
import { access, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { pino } from 'pino';
import { createDatabase } from '../src/database.js';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/auth/service.js';
import { readAuthSettings } from '../src/auth/settings.js';
import { csrfFor, encrypt, passwordHash } from '../src/auth/crypto.js';
import { resetOperationalData } from '../src/businesses/reset.js';
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated TEST_DATABASE_URL required');
const build = resolve(process.argv[2] || '../frontend/build');
await access(resolve(build, 'index.html'));
const shell = await access(resolve(build, 'app.html')).then(
  () => 'app.html',
  () => 'index.html',
);
const web = express();
web.use(express.static(build));
web.use((_req, res) => res.sendFile(shell, { root: build }));
const ui = web.listen(3215, '127.0.0.1');
const settings = readAuthSettings({
  AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  APP_ORIGIN: 'http://127.0.0.1:3215',
});
const db = createDatabase(url),
  auth = new AuthService(db, settings);
const app = createApp({ CORS_ORIGINS: [settings.appOrigin] }, pino({ level: 'silent' }), async () => {}, auth);
const server = app.listen(4315, '127.0.0.1');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const dir = '../tmp/deep-qa/year-ui/after';
await mkdir(dir, { recursive: true });
const businessId = randomUUID(),
  planId = randomUUID(),
  userId = randomUUID(),
  password = randomBytes(18).toString('hex');
const user = await db.authUser.create({
  data: {
    id: userId,
    name: 'Owner',
    email: userId + '@example.test',
    passwordHash: await passwordHash(password),
    emailVerifiedAt: new Date(),
    mfaSecret: encrypt(settings.key, 'JBSWY3DPEHPK3PXP', 'mfa:' + userId),
  },
});
const owner = await auth.transaction((tx) => auth.makeSession(tx, user, true));
const page = await browser.newPage();
const errors: string[] = [];
page.setDefaultTimeout(12000);
page.on('pageerror', (e) => errors.push(e.message));
try {
  await db.business.create({
    data: {
      id: businessId,
      name: 'Market',
      booksStartedAt: new Date(Date.now() - 4 * 86400000),
      countryCode: 'US',
      memberships: { create: { userId, role: 'OWNER' } },
    },
  });
  await db.billingPlan.create({
    data: {
      id: planId,
      priceMinor: 999,
      currency: 'USD',
      interval: 'MONTH',
      code: 'ui-' + planId,
      tier: 'PRO',
      name: 'Test',
      nameAr: 'اختبار',
      trialDays: 14,
      maxMembers: 10,
      maxWarehouses: 10,
      maxShops: 10,
      archivedAt: new Date(),
    },
  });
  await db.businessSubscription.create({
    data: { businessId, planId, trialStartedAt: new Date(), trialEndsAt: new Date(Date.now() + 86400000) },
  });
  await page
    .context()
    .addCookies([
      { name: settings.cookieName, value: owner.token, url: 'http://127.0.0.1:4315', httpOnly: true, sameSite: 'Lax' },
    ]);
  await page.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));

  const shop = (await db.location.create({ data: { businessId, code: 'SHOP', kind: 'SHOP', name: 'Market' } })).id;
  const supplierId = (await db.supplier.create({ data: { businessId, code: 'VEN', name: 'Vendor · المورد' } })).id;
  const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  async function ok(path: string, body?: object, method = body ? 'POST' : 'GET') {
    const res = await page.request.fetch('http://127.0.0.1:4315/api/businesses/' + businessId + path, {
      method,
      headers: { origin: settings.appOrigin, 'X-CSRF-Token': csrfFor(settings.key, owner.token) },
      data: body,
    });
    if (!res.ok()) throw Error(path + ' ' + res.status() + ' ' + (await res.text()).slice(0, 250));
    return res.json();
  }
  const product = async (purchasePrice: string, sellingPrice = '10') =>
    (
      await ok('/products', {
        sku: 'TEA-01',
        name: 'Tea · شاي',
        unit: 'PIECE',
        purchasePrice,
        sellingPrice,
      })
    ).id as string;
  async function receive(productId: string, quantity: string, unitCost: string, locationId = shop) {
    const doc = await ok('/operations/purchases', {
      kind: 'RECEIPT',
      clientKey: randomUUID(),
      supplierId,
      locationId,
      documentDate: day(),
      lines: [{ productId, quantity, unitCost }],
    });
    const path = '/operations/purchases/' + doc.id + '/status';
    const pending = await ok(path, { revision: 0, action: 'submit', confirm: true });
    return ok(path, { revision: pending.revision, action: 'confirm', confirm: true });
  }
  async function sell(productId: string, quantity: string, extra = {}) {
    const sale = await ok('/sales', {
      locationId: shop,
      clientKey: randomUUID(),
      lines: [{ productId, quantity }],
      ...extra,
    });
    const edited = await ok(
      '/sales/' + sale.id + '/invoice-date',
      { revision: 0, invoiceDate: day(-1) + 'T12:00:00.000Z' },
      'PATCH',
    );
    return ok('/sales/' + sale.id + '/checkout', {
      clientKey: randomUUID(),
      revision: edited.revision,
      confirm: true,
      expectedTotal: sale.total,
      payment: { method: 'CASH', received: sale.total },
    });
  }
  async function adjust(kind: string, line: object, sourceId?: string) {
    const draft = await ok('/workflows/adjustments', {
      kind,
      locationId: shop,
      sourceId,
      lines: [line],
      reason: 'Cycle reconciliation',
      clientKey: randomUUID(),
    });
    return ok('/workflows/adjustments/' + draft.id + '/status', { action: 'confirm', revision: 0, confirm: true });
  }
  await ok('/books', {
    action: 'open',
    currency: 'USD',
    cash: '100',
    bank: '25',
    card: '0',
    tax: '0',
    refund: '0',
    inventory: '0',
    supplier: '0',
    confirm: true,
  });
  const id = await product('5', '12');
  const receipt = await receive(id, '10', '5');
  await ok('/workflows/payments', {
    kind: 'SUPPLIER_PAYMENT',
    locationId: shop,
    sourceId: receipt.id,
    amount: '20',
    clientKey: randomUUID(),
    method: 'CASH',
    reason: 'Partial payment',
    confirm: true,
  });
  const sale = await sell(id, '6');
  for (const condition of ['RESTOCK', 'DAMAGED']) {
    await adjust(
      'CUSTOMER_RETURN',
      { productId: id, sourceLineId: sale.lines[0].id, quantity: '1', condition },
      sale.id,
    );
  }
  // Only the sellable return puts a unit back on the shelf.
  await adjust('DAMAGE', { productId: id, quantity: '1' });
  await adjust('SUPPLIER_RETURN', { productId: id, sourceLineId: receipt.lines[0].id, quantity: '1' }, receipt.id);
  const expense = {
    kind: 'EXPENSE',
    expenseCategory: 'transport',
    locationId: shop,
    amount: '4',
    clientKey: randomUUID(),
    method: 'CASH',
    reason: 'Delivery charge',
    confirm: true,
  };
  await ok('/workflows/payments', expense);

  // Cash = 100 opening - 20 paid + 72 sold - 24 refunded - 4 delivery.
  await ok('/workflows/cash', {
    locationId: shop,
    day: day(),
    opening: '100',
    expected: '124',
    counted: '124',
    confirm: true,
  });
  const root = settings.appOrigin + '/business-v2?tab=';
  await page.goto(root + 'sales', { waitUntil: 'domcontentloaded' });

  let count = 0;
  const ensure = async () => {
    const books = await ok('/books');
    const amount = (purpose: string) =>
      Number(books.trial.find((t: { purpose: string }) => t.purpose === purpose)?.balance || 0);
    assert.equal(amount('cash'), 124);
    assert.equal(amount('inventory'), 15);
    assert.equal(amount('supplier'), -25);
    assert.equal(amount('bank'), 25 - 1.25 * count);
    assert.equal(amount('utilities'), 1.25 * count);
    assert.equal(Number(books.metrics.expenses), 4 + 1.25 * count);
    assert.equal(Number(books.metrics.profit), 14 - 1.25 * count);
    assert.equal((await ok('/workflows/payments?kind=EXPENSE')).total, count + 1);
  };
  await ensure();
  for (const [lang, width] of [
    ['en', 1440],
    ['ar', 390],
    ['ar', 1440],
    ['en', 390],
  ] as const) {
    const ar = lang === 'ar',
      key = lang + '-' + width;
    const screenshot = async (name: string) => {
      await page.screenshot({ path: dir + '/' + key + '-' + name + '.png' });
    };
    await page.evaluate((l) => localStorage.setItem('profitlens_lang', l), lang);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    for (const tab of ['expenses', 'sales', 'purchases', 'inventory', 'returns', 'damage']) {
      await page.goto(root + tab, { waitUntil: 'networkidle' });
      assert.equal(await page.locator('html').getAttribute('dir'), ar ? 'rtl' : 'ltr');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      const body = (await page.locator('body').innerText()).replaceAll(/\s+/g, ' ');
      const txt = (name: string) => page.getByRole('button', { name, exact: true });
      const enabled = async (name: string) => assert.ok(await txt(name).first().isEnabled());
      if (tab === 'sales') {
        assert.equal(await page.locator('#sales-from').inputValue(), day());
        assert.ok(!body.includes(sale.reference));
        const ready = page.waitForResponse((r) => r.url().includes('/sales?') && r.url().includes('to=' + day(-1)));
        await page.locator('#sales-from').fill(day(-1));
        await page.locator('#sales-to').fill(day(-1));
        await ready;
        const row = page.getByRole('row').filter({ has: page.getByText(sale.reference, { exact: true }) });
        const invoiceTime = row.locator('time');
        await invoiceTime.waitFor({ state: 'visible' });
        const invoiceDay = day(-1);
        assert.equal(await invoiceTime.getAttribute('datetime'), invoiceDay + 'T12:00:00.000Z');
        assert.equal(await invoiceTime.innerText(), ar ? invoiceDay.split('-').reverse().join('/') : invoiceDay);
        assert.ok((await page.locator('body').innerText()).includes('72.00'));
        await enabled(ar ? 'فتح فاتورة' : 'Open invoice');
      } else if (tab === 'purchases') {
        assert.ok(body.includes('50.00 USD') && body.includes('Vendor'));
        await enabled(ar ? 'فتح فاتورة' : 'Open invoice');
      } else if (tab === 'inventory') {
        assert.ok(body.includes('15.00') && body.includes('TEA-01') && body.includes('3 0 3'));
        await enabled(ar ? 'بحث' : 'Search');
      } else if (tab === 'returns') {
        assert.equal((body.match(/CUSTOMER_RETURN-/g) || []).length, 2);
        assert.ok(body.includes(sale.reference));
        await enabled(ar ? 'فتح فاتورة' : 'Open invoice');
      } else if (tab === 'damage') {
        assert.equal((body.match(/DAMAGE-/g) || []).length, 1);
        await enabled(ar ? 'فتح فاتورة' : 'Open invoice');
      } else if (tab === 'expenses') {
        assert.ok(body.includes('Delivery charge') && body.includes('4 USD'));
        await screenshot('expense-list');
        await txt(ar ? 'تسجيل دفعة' : 'Record payment').click();
        const amount = page.locator('#money-amount'),
          reason = page.locator('#money-reason');
        const submit = page.locator('form').filter({ has: amount }).locator('button[type=submit]');
        await page.locator('#expense-category').selectOption('utilities');
        const description = ar ? 'فاتورة الكهرباء ' + width : 'Power charge ' + width;
        await reason.fill(description);
        await amount.fill('-1.25');
        await submit.click();
        assert.equal(await page.getByRole('dialog').count(), 0);
        assert.equal(await amount.evaluate((n: HTMLInputElement) => !n.validity.valid), true);
        await amount.fill('1.25');
        const save = async () => {
          await submit.click();
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          const info = await dialog.innerText();
          assert.ok(
            info.includes('1.25') &&
              info.includes(description) &&
              info.includes(ar ? 'كهرباء ومياه' : 'Electricity and water'),
          );
          await ensure();
          const done = page.waitForResponse(
            (r) => r.url().endsWith('/workflows/payments') && r.request().method() === 'POST',
          );
          await dialog
            .getByRole('button', { name: ar ? 'حفظ سجل المبلغ' : 'Save payment record', exact: true })
            .click();
          return done;
        };
        const rejected = await save();
        assert.equal((await rejected.json()).error.code, 'CASH_DAY_CLOSED');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert.equal(await amount.inputValue(), '1.25');
        assert.equal(await reason.inputValue(), description);
        await ensure();
        await screenshot('closed-cash');
        await page.locator('#money-method').selectOption('TRANSFER');
        const ref = page.locator('#money-reference');
        assert.equal(await ref.evaluate((n: HTMLInputElement) => n.required), false);
        if (width === 1440) await ref.fill('Bank-' + key);
        const posted = await save();
        assert.equal(posted.status(), 201);
        count++;
        await page.getByText(description, { exact: true }).first().waitFor({ state: 'visible' });
        await ensure();
      }
      await screenshot(tab);
      console.log(key, tab, 'OK');
    }
  }
  console.log('4 expense corrections, cash 124.00, bank 20.00, profit 9.00');
  assert.deepEqual(errors, []);
  console.log('UI finished');
} catch (error) {
  console.error((await page.locator('body').innerText()).slice(-1100));
  await page.screenshot({ path: dir + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  server.close();
  ui.close();
  await resetOperationalData(auth, owner, businessId, password);
  await db.supplier.deleteMany({ where: { businessId } });
  await db.location.deleteMany({ where: { businessId } });
  await db.authAudit.deleteMany({ where: { businessId } });
  await db.business.delete({ where: { id: businessId } });
  await db.authUser.delete({ where: { id: userId } });
  await db.billingPlan.deleteMany({ where: { id: planId } });
  await db.$disconnect();
}
