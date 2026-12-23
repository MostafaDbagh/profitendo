import { chooseDisplayLanguage } from './display-language.js';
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
import { resetOperationalData } from '../src/businesses/reset.js';
import { WorkflowService } from '../src/workflows/service.js';
import { postStock } from '../src/operations/inventory.js';
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated TEST_DATABASE_URL required');
const settings = readAuthSettings({
    AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    APP_ORIGIN: 'http://localhost:3200',
  }),
  db = createDatabase(url),
  auth = new AuthService(db, settings);
const app = createApp({ CORS_ORIGINS: [settings.appOrigin] }, pino({ level: 'silent' }), async () => {}, auth);
const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
  const s = app.listen(4304, 'localhost', () => resolve(s));
  s.on('error', reject);
});
const browser = await chromium.launch({ channel: 'chrome', headless: true }),
  ids: string[] = [],
  bids: string[] = [],
  errors: string[] = [],
  artifacts = new URL('../../tmp/deep-qa/fifo-browser', import.meta.url).pathname;
await mkdir(artifacts, { recursive: true });
let planId: string | undefined, primaryPage: Page | undefined;
let cleanBusiness: (() => Promise<void>) | undefined;
async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
  for (const dialog of await page.getByRole('dialog').all())
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), `${name} dialog overflow`);
  await page.screenshot({ path: `${artifacts}/${name}.png`, fullPage: true, animations: 'disabled' });
}
async function actor(role: 'OWNER' | 'CASHIER', businessId: string, locationId?: string) {
  const id = randomUUID();
  ids.push(id);
  const user = await db.authUser.create({
    data: {
      id,
      name: role === 'OWNER' ? 'Operations Owner' : locationId ? 'Location Employee' : 'Viewer',
      email: `${id}@example.test`,
      passwordHash: await passwordHash('Browser transfer password 194!'),
      emailVerifiedAt: new Date(),
      ...(role === 'OWNER' ? { mfaSecret: encrypt(settings.key, 'JBSWY3DPEHPK3PXP', `mfa:${id}`) } : {}),
    },
  });
  const member = await db.membership.create({ data: { userId: id, businessId, role } });
  if (locationId) await db.locationAssignment.create({ data: { businessId, locationId, membershipId: member.id } });
  const session = await auth.transaction((tx) => auth.makeSession(tx, user, true));
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  await context.addCookies([
    { name: settings.cookieName, value: session.token, url: 'http://localhost:4304', httpOnly: true, sameSite: 'Lax' },
  ]);
  await context.route('**/*', (route) =>
    ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await context.route('http://localhost:4200/**', async (route) => {
    const response = await route.fetch({ url: route.request().url().replace(':4200', ':4304') });
    await route.fulfill({ response });
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('http://127.0.0.1:8001/**', (r) =>
    r.fulfill({ status: 401, contentType: 'application/json', body: '{"detail":"Not authenticated"}' }),
  );
  await page.addInitScript(() => {
    if (!localStorage.getItem('profitlens_lang')) localStorage.setItem('profitlens_lang', 'en');
  });
  return { page, user, session };
}
async function open(page: Page, lang = 'en') {
  await page.goto(`${settings.appOrigin}/business-v2?tab=sales`);
  await page.getByRole('table').waitFor();
  assert.equal(await page.locator('html').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
}
async function scan(page: Page, value = '001234567890') {
  const input = page.locator('#pos-barcode');
  await input.fill(value);
  await input.press('Enter');
  await page.waitForFunction(
    () =>
      ['pos-barcode', 'sale-price-0'].includes(document.activeElement?.id ?? '') &&
      !!document.querySelector('#sale-quantity-0'),
  );
}
async function start(page: Page, lang = 'en') {
  await open(page, lang);
  await page.getByRole('button', { name: lang === 'ar' ? 'بيع جديد' : 'New sale', exact: true }).click();
  await page.locator('#pos-barcode:enabled').waitFor();
  assert((await page.locator('body').innerText()).includes('Downtown shop'));
}
try {
  const business = await db.business.create({ data: { name: 'Sales Browser Market', countryCode: 'US' } });
  bids.push(business.id);
  planId = (
    await db.billingPlan.create({
      data: {
        code: `browser-sales-${randomUUID()}`,
        name: 'Sales browser',
        priceMinor: 999,
        currency: 'USD',
        interval: 'MONTH',
        tier: 'PRO',
        archivedAt: new Date(),
        nameAr: 'اختبار',
        trialDays: 14,
        maxMembers: 10,
        maxWarehouses: 10,
        maxShops: 10,
      },
    })
  ).id;
  await db.businessSubscription.create({
    data: { businessId: business.id, planId, trialStartedAt: new Date(), trialEndsAt: new Date(Date.now() + 86400000) },
  });
  const shop = await db.location.create({
    data: { businessId: business.id, code: 'SHOP', name: 'Downtown shop', kind: 'SHOP' },
  });
  const product = await db.product.create({
    data: {
      businessId: business.id,
      sku: 'MILK-001',
      name: 'Fresh milk 1 litre bottle',
      unit: 'PIECE',
      purchasePrice: '9.8765',
      sellingPrice: '12',
    },
  });
  await db.productBarcode.create({ data: { businessId: business.id, productId: product.id, value: '001234567890' } });
  await db.productPack.create({
    data: { businessId: business.id, productId: product.id, name: 'Six bottles', baseQuantity: '6' },
  });
  const owner = await actor('OWNER', business.id),
    page = owner.page,
    cashier = (await actor('CASHIER', business.id, shop.id)).page;
  primaryPage = page;
  cleanBusiness = () => resetOperationalData(auth, owner.session, business.id, 'Browser transfer password 194!');
  const workflow = new WorkflowService(auth);
  const opening = await workflow.create(owner.session, business.id, {
    locationId: shop.id,
    clientKey: randomUUID(),
    kind: 'OPENING',
    reason: 'Initial inventory',
    lines: [{ productId: product.id, quantity: '100', condition: 'RESTOCK' }],
  });
  await workflow.transition(owner.session, business.id, opening.id, { action: 'confirm', revision: 0 });
  await page.goto(settings.appOrigin + '/business-v2?tab=settings');
  const costing = page.getByTestId('fifo-settings');
  await page.locator('details').filter({ has: costing }).locator('summary').click();
  await costing.getByRole('button').click();
  await page.getByRole('dialog').locator('input[id^=fifo-cost-]').fill('5.0000');
  await page.getByRole('dialog').getByRole('checkbox').check();
  // Same final quantity, different movement history: the old review must still be rejected.
  for (const delta of ['1', '-1'])
    await auth.transaction((tx) =>
      postStock(tx, {
        businessId: business.id,
        locationId: shop.id,
        productId: product.id,
        delta,
        type: 'TEST_REVIEW',
        sourceId: randomUUID(),
        sourceLineId: randomUUID(),
        reference: 'Review revision',
        actorId: owner.user.id,
        notes: '',
      }),
    );
  await page.getByRole('dialog').locator('button[type=submit]').click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  assert(!(await page.getByRole('dialog').getByRole('checkbox').isChecked()));
  await shot(page, 'fifo-stale-review');
  const refreshed = page.waitForResponse((r) => r.url().endsWith('/operations/fifo-review') && r.status() === 200);
  await page.getByRole('dialog').getByRole('button', { name: 'Reload latest', exact: true }).click();
  await refreshed;
  await page.getByRole('dialog').locator('input[id^=fifo-cost-]').waitFor();
  await page.getByRole('dialog').locator('input[id^=fifo-cost-]').fill('5.0000');
  await page.getByRole('dialog').getByRole('checkbox').check();
  await shot(page, 'fifo-reviewed-opening');
  await page.getByRole('dialog').locator('button[type=submit]').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert((await db.business.findUniqueOrThrow({ where: { id: business.id } })).fifoStartedAt);
  assert.equal(await db.authAudit.count({ where: { businessId: business.id, action: 'inventory.fifo_activated' } }), 1);
  assert.equal(
    (await db.fifoLayer.findFirstOrThrow({ where: { businessId: business.id } })).totalCost.toFixed(2),
    '500.00',
  );
  await start(page);
  await scan(page);
  await scan(page);
  await page.waitForFunction(
    () => Number((document.querySelector('#sale-quantity-0') as HTMLInputElement)?.value) === 2,
  );
  await page.locator('#sale-quantity-0').fill('13');
  await page.locator('button[aria-controls="line-details-0"]').click();
  const line = page.locator('#line-details-0');
  assert.equal(await line.getByRole('combobox').count(), 0);
  assert(await page.locator('#sale-discount-0').isEditable());
  // Apply a $4 discount to 13 base units at $12 each, rounded to cents.
  await page.locator('#sale-discount-0').fill(((4 / (13 * 12)) * 100).toFixed(4));
  await page.locator('#sale-reason-0').fill('Approved weekend promotion');
  for (const lang of ['en', 'ar'])
    for (const width of [320, 390, 768, 1024, 1440]) {
      if ((await page.evaluate(() => document.documentElement.lang)) !== lang) await chooseDisplayLanguage(page, lang);
      await page.setViewportSize({ width, height: width < 768 ? 844 : 1100 });
      await shot(page, `new-${lang}-${width}-editor`);
    }
  await chooseDisplayLanguage(page, 'en');
  await page.getByRole('button', { name: 'Continue to payment', exact: true }).click();
  await page.getByTestId('sale-receipt').waitFor();
  const doc = await db.sale.findFirstOrThrow({ where: { businessId: business.id } });
  assert.equal(doc.total.toFixed(2), '152.00');
  assert.equal(
    (
      await db.stockBalance.findFirstOrThrow({ where: { businessId: business.id, locationId: shop.id } })
    ).onHand.toFixed(4),
    '100.0000',
  );
  for (const lang of ['en', 'ar'])
    for (const width of [320, 390, 768, 1024, 1440]) {
      if ((await page.evaluate(() => document.documentElement.lang)) !== lang) await chooseDisplayLanguage(page, lang);
      await page.setViewportSize({ width, height: width < 768 ? 844 : 1100 });
      await shot(page, `new-${lang}-${width}-checkout`);
    }
  await chooseDisplayLanguage(page, 'en');
  await page.locator('#sale-received').fill('200');
  await page.getByRole('button', { name: 'Record payment & complete sale', exact: true }).click();
  await page.getByRole('button', { name: 'Print invoice', exact: true }).waitFor();
  assert.equal((await db.salePayment.findFirstOrThrow({ where: { saleId: doc.id } })).change.toFixed(2), '48.00');
  assert.equal(
    (
      await db.stockBalance.findFirstOrThrow({ where: { businessId: business.id, locationId: shop.id } })
    ).onHand.toFixed(4),
    '87.0000',
  );
  await shot(page, 'new-en-printable');
  await page.emulateMedia({ media: 'print' });
  assert(await page.locator('[data-print-invoice=true]').isVisible());
  await shot(page, 'new-en-print-media');
  await page.emulateMedia({ media: 'screen' });
  await start(cashier);
  await scan(cashier);
  assert.equal(await cashier.locator('#sale-discount-0').count(), 0);
  assert(!(await cashier.content()).includes('9.8765'));
  await cashier.locator('#sale-quantity-0').fill('1000');
  await cashier.getByRole('alert').filter({ hasText: 'Requested quantity exceeds available stock' }).waitFor();
  assert(await cashier.getByRole('button', { name: 'Continue to payment', exact: true }).isDisabled());
  await shot(cashier, 'new-en-insufficient-stock');
  assert.equal(await db.salePayment.count({ where: { businessId: business.id } }), 1);
  await cashier.locator('#sale-quantity-0').fill('1');
  await cashier.getByRole('button', { name: 'Continue to payment', exact: true }).click();
  await cashier.getByRole('button', { name: 'Edit order', exact: true }).click();
  await cashier.getByRole('button', { name: 'Update prices & review', exact: true }).click();
  await cashier.locator('#sale-method').selectOption('CARD');
  await cashier.locator('#sale-payment-reference').fill('Terminal 004521');
  await shot(cashier, 'new-en-card-checkout');
  await cashier.getByRole('button', { name: 'Record payment & complete sale', exact: true }).click();
  await cashier.getByRole('button', { name: 'Print invoice', exact: true }).waitFor();
  for (const lang of ['en', 'ar'])
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 1100 });
      await page.evaluate((l) => localStorage.setItem('profitlens_lang', l), lang);
      await open(page, lang);
      await shot(page, `new-${lang}-${width}-list`);
      await page
        .getByRole('button', { name: lang === 'ar' ? 'فتح فاتورة' : 'Open invoice', exact: true })
        .first()
        .click();
      await page.getByTestId('sale-receipt').waitFor();
      await shot(page, `new-${lang}-${width}-receipt`);
    }
  await start(page, 'ar');
  await scan(page);
  await page.getByRole('button', { name: 'المتابعة للدفع', exact: true }).click();
  await page.getByRole('button', { name: 'إلغاء الطلب', exact: true }).click();
  await shot(page, 'new-ar-cancel-dialog');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.textContent === 'إلغاء الطلب');
  await cashier.goto(settings.appOrigin + '/business-v2?tab=dashboard');
  await cashier.getByTestId('my-sales-day').waitFor();
  const mine = await cashier.getByTestId('my-sales-day').innerText();
  assert(mine.includes('$12.00'));
  assert(!mine.includes('$152.00'));
  await shot(cashier, 'cashier-real-day');
  const today = new Date().toISOString().slice(0, 10);
  const summary = await page.request.get(
    `http://localhost:4304/api/businesses/${business.id}/workflows/reports?view=summary&from=${today}&to=${today}`,
  );
  assert(summary.ok());
  const totals = await summary.json();
  assert.equal(totals.estimatedCost, '70.0000');
  assert.equal(totals.grossProfit, '94.0000');
  // One-time opening adjustment from 100 × 9.8765 to 100 × 5.
  assert.equal(totals.inventoryAdjustment, '-487.6500');
  assert.equal(totals.estimatedProfit, '-393.6500');
  const accounts = await page.request.get(`http://localhost:4304/api/businesses/${business.id}/books`);
  assert(accounts.ok());
  const statement = await accounts.json();
  assert.equal(statement.metrics.profit, totals.estimatedProfit);
  assert.equal(statement.trial.find((r: { purpose: string }) => r.purpose === 'inventory').balance, '430.0000');
  const stock = await page.request.get(
    `http://localhost:4304/api/businesses/${business.id}/workflows/reports?view=stock&from=${today}&to=${today}`,
  );
  assert.equal((await stock.json()).items[0].estimatedValue, '430.0000');
  await page.evaluate(() => localStorage.setItem('profitlens_lang', 'en'));
  await page.goto(settings.appOrigin + '/business-v2?tab=payments');
  await page.getByRole('button', { name: 'Daily cash closing', exact: true }).click();
  await page.getByRole('group').getByRole('button', { name: 'Downtown shop', pressed: true }).waitFor();
  await page.locator('aside > p').getByText('$152.00', { exact: true }).waitFor();
  await page.locator('#cash-opening').fill('0');
  await page.locator('#cash-counted').fill('152');
  await page.getByRole('status').filter({ hasText: 'The cash matches.' }).waitFor();
  await page.getByRole('button', { name: 'Review closing', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm closing', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const closed = await db.cashClose.findFirstOrThrow({ where: { businessId: business.id } });
  assert.equal(closed.expected.toFixed(2), '152.00');
  assert.equal(closed.variance.toFixed(2), '0.00');
  await shot(page, 'real-cash-close');
  assert.equal(errors.length, 0, errors.join('; '));
  console.log(
    'PASS: real FIFO opening review, stale review rejection, activation, cashier daily totals, report costs/profit/stock value, balanced cash closing, repeated scans, base-unit sales, owner discounts, cashier restrictions, draft stock unchanged, cash change, stock failure, external card record, print layout, AR/EN 320/390/768/1024/1440 and focus restore.',
  );
} catch (error) {
  if (primaryPage) {
    await primaryPage.screenshot({ path: `${artifacts}/failure.png`, fullPage: true }).catch(() => {});
    console.error((await primaryPage.locator('body').innerText()).slice(-5000));
  }
  throw error;
} finally {
  await browser.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (cleanBusiness) await cleanBusiness();
  await db.locationAssignment.deleteMany({ where: { businessId: { in: bids } } });
  await db.location.deleteMany({ where: { businessId: { in: bids } } });
  await db.product.deleteMany({ where: { businessId: { in: bids } } });
  await db.authAudit.deleteMany({ where: { businessId: { in: bids } } });
  await db.business.deleteMany({ where: { id: { in: bids } } });
  await db.authUser.deleteMany({ where: { id: { in: ids } } });
  if (planId) await db.billingPlan.delete({ where: { id: planId } });
  await db.$disconnect();
}
