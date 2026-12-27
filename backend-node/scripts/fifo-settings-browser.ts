// Start the dev UI on 127.0.0.1:3215 with REACT_APP_AUTH_API_URL=http://127.0.0.1:4315.
import { chromium } from 'playwright';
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
import { PurchasingService } from '../src/operations/purchasing.js';
import { postStock } from '../src/operations/inventory.js';
import { WorkflowService } from '../src/workflows/service.js';

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated TEST_DATABASE_URL required');
const settings = readAuthSettings({
  AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  APP_ORIGIN: 'http://127.0.0.1:3215',
});
const db = createDatabase(url),
  auth = new AuthService(db, settings);
const app = createApp({ CORS_ORIGINS: [settings.appOrigin] }, pino({ level: 'silent' }), async () => {}, auth);
const server = app.listen(4315, '127.0.0.1');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const baseline = process.env.BASELINE === 'true';
const dir = '../tmp/deep-qa/accounting-cycle/' + (baseline ? 'before' : 'after');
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
    data: { id: businessId, name: 'Market', countryCode: 'US', memberships: { create: { userId, role: 'OWNER' } } },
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
  const shop = await db.location.create({ data: { businessId, code: 'SHOP', name: 'Market', kind: 'SHOP' } });
  const item = await db.product.create({
    data: { businessId, sku: 'MILK-001', name: 'Milk · حليب', unit: 'LITRE', purchasePrice: '5', sellingPrice: '10' },
  });
  const workflow = new WorkflowService(auth);
  const draft = await workflow.create(owner, businessId, {
    kind: 'OPENING',
    clientKey: randomUUID(),
    locationId: shop.id,
    lines: [{ productId: item.id, quantity: '2', condition: 'RESTOCK' }],
    reason: 'Initial stock',
  });
  await workflow.transition(owner, businessId, draft.id, { action: 'confirm', revision: 0 });
  await page
    .context()
    .addCookies([
      { name: settings.cookieName, value: owner.token, url: 'http://127.0.0.1:4315', httpOnly: true, sameSite: 'Lax' },
    ]);
  await page.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
  await page.goto(settings.appOrigin + '/business-v2?tab=settings', { waitUntil: 'domcontentloaded' });
  const card = page.getByTestId('fifo-settings'),
    dialog = page.getByRole('dialog');
  if (process.env.RECEIPTS_ONLY !== 'true')
    for (const active of [false, true]) {
      for (const lang of ['ar', 'en']) {
        await page.evaluate((l) => localStorage.setItem('profitlens_lang', l), lang);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('details').filter({ has: card }).locator('summary').click();
        await card.waitFor();
        assert.equal(await page.locator('html').getAttribute('dir'), lang === 'ar' ? 'rtl' : 'ltr');
        if (active) await card.getByRole('status').waitFor();
        for (const width of [320, 390, 768, 1024, 1440]) {
          await page.setViewportSize({ width, height: width < 768 ? 850 : 1050 });
          await page.evaluate(() => document.fonts.ready);
          await card.evaluate((e) => e.scrollIntoView({ block: 'center' }));
          const path = dir + '/' + lang + '-' + width;
          assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth), 'card overflow ' + path);
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            'page overflow ' + path,
          );
          if (!baseline) {
            const text = await card.innerText();
            assert(!text.includes('FIFO'));
            assert(text.includes('9 − 5 = 4') && text.includes('9 − 7 = 2'));
          }
          await card.screenshot({ path: path + (active ? '-active.png' : '-settings.png'), animations: 'disabled' });
          if (active) continue;
          await card.getByRole('button').click();
          await dialog.locator('input[id^=fifo-cost-]').waitFor();
          assert(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth), 'dialog overflow ' + path);
          const submit = dialog.locator('button[type=submit]');
          assert(await submit.isDisabled());
          await dialog.getByRole('checkbox').check();
          assert(await submit.isEnabled());
          const field = dialog.locator('input[id^=fifo-cost-]');
          await field.fill((await field.inputValue()) === '6.5' ? '7.5' : '6.5');
          assert.match(await field.inputValue(), /^[67]\.5$/);
          if (!baseline) {
            const review = await dialog.innerText();
            assert(!review.includes('FIFO'));
            assert(review.includes('10.00 USD'));
            assert(review.includes((await field.inputValue()) === '6.5' ? '13.00 USD' : '15.00 USD'));
          }
          assert(await submit.isDisabled());
          await dialog.screenshot({ path: path + '-review.png', animations: 'disabled' });
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
        }
      }
      if (!active) {
        await card.getByRole('button').click();
        await dialog.locator('input[id^=fifo-cost-]').fill('6');
        await dialog.getByRole('checkbox').check();
        if (!baseline) {
          // Same quantity, but the reviewed movement history is now out of date.
          await auth.transaction(async (tx) => {
            for (const delta of ['1', '-1'])
              await postStock(tx, {
                businessId,
                locationId: shop.id,
                productId: item.id,
                delta,
                type: 'TEST_REVIEW',
                sourceId: randomUUID(),
                sourceLineId: randomUUID(),
                reference: 'Stock review',
                actorId: userId,
                notes: '',
              });
          });
          const rejected = page.waitForResponse((r) => r.url().endsWith('/operations/fifo-activate'));
          await dialog.locator('button[type=submit]').click();
          assert.equal((await rejected).status(), 409);
          await dialog.getByRole('alert').waitFor();
          assert(!(await dialog.getByRole('checkbox').isChecked()));
          assert.equal(await db.fifoLayer.count({ where: { businessId } }), 0);
          const refreshed = page.waitForResponse((r) => r.url().endsWith('/operations/fifo-review'));
          await dialog.getByRole('button', { name: 'Reload latest', exact: true }).click();
          assert.equal((await refreshed).status(), 200);
          await dialog.locator('input[id^=fifo-cost-]').fill('6');
          await dialog.getByRole('checkbox').check();
        }
        await dialog.locator('button[type=submit]').click();
        await dialog.waitFor({ state: 'hidden' });
        await card.getByRole('status').waitFor();
        assert.equal(await db.journalEntry.count({ where: { businessId, source: 'FIFO_ACTIVATION' } }), 1);
        if (!baseline) {
          assert(await page.locator('#business-currency').isDisabled());
          const form = page.locator('form').filter({ has: page.locator('#business-name') });
          const [saved] = await Promise.all([
            page.waitForResponse(
              (r) => r.request().method() === 'PATCH' && r.url().endsWith('/businesses/' + businessId),
            ),
            form.getByRole('button', { name: 'Save changes', exact: true }).click(),
          ]);
          assert.equal(saved.status(), 200);
        }
      }
    }
  const second = await db.product.create({
    data: { businessId, sku: 'TEA-002', name: 'Tea · شاي', unit: 'PIECE', purchasePrice: '1.005', sellingPrice: '3' },
  });
  const purchasing = new PurchasingService(auth);
  const supplier = await db.supplier.create({ data: { businessId, code: 'VEN', name: 'Market supplier' } });
  for (const complete of [true, false]) {
    const doc = await purchasing.create(owner, businessId, {
      kind: 'RECEIPT',
      locationId: shop.id,
      supplierId: supplier.id,
      paymentTerms: 'CREDIT',
      clientKey: randomUUID(),
      supplierReference: '',
      notes: '',
      documentDate: new Date().toISOString().slice(0, 10),
      lines: [item, second].map((p) => ({ productId: p.id, quantity: '1', unitCost: '1.005' })),
    });
    if (complete) await purchasing.transition(owner, businessId, doc.id, { revision: 0, action: 'receive' });
  }
  for (const lang of ['en', 'ar']) {
    await page.evaluate((l) => localStorage.setItem('profitlens_lang', l), lang);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 960 });
      const save = async (name: string) => {
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
        await page.screenshot({
          path: dir + '/' + lang + '-' + width + '-' + name + '.png',
          animations: 'disabled',
          fullPage: true,
        });
      };
      await page.goto(settings.appOrigin + '/business-v2?tab=purchases', { waitUntil: 'domcontentloaded' });
      const rows = page.getByRole('row').filter({ hasText: supplier.name });
      const open = rows
        .filter({ has: page.getByText(lang === 'ar' ? 'مسودة' : 'Draft', { exact: true }) })
        .getByRole('button', { name: lang === 'ar' ? 'فتح فاتورة' : 'Open invoice', exact: true });
      await open.waitFor();
      const amount = baseline ? '2.01 USD' : '2.02 USD';
      assert.equal(await rows.count(), 2);
      assert.equal(await rows.getByText(amount, { exact: true }).count(), 2);
      await save('purchases');
      await open.click();
      const edit = page.getByRole('button', { name: lang === 'ar' ? 'تعديل المسودة' : 'Edit draft', exact: true });
      await edit.waitFor();
      assert((await page.locator('body').innerText()).includes(amount));
      await save('receipt');
      await edit.click();
      await page.locator('#line-cost-0').waitFor();
      assert((await page.locator('body').innerText()).includes(amount));
      await save('editor');
      if (process.env.RECEIPTS_ONLY === 'true') continue;
      await page.goto(settings.appOrigin + '/business-v2?tab=accounts', { waitUntil: 'domcontentloaded' });
      if (width < 640) await page.locator('#accounting-view').selectOption('journal');
      else await page.getByRole('button', { name: lang === 'ar' ? 'اليومية' : 'Journal', exact: true }).click();
      const record = page
        .locator('details summary')
        .filter({
          hasText: baseline
            ? '#'
            : lang === 'ar'
              ? 'بدء اعتماد تكلفة الدفعة الأقدم أولاً'
              : 'Started using the oldest purchase cost first',
        })
        .first();
      await record.click();
      if (!baseline) {
        await page
          .getByRole('button', { name: lang === 'ar' ? 'العملية الأصلية' : 'Source transaction', exact: true })
          .click();
        await page.getByText('5 → 6 USD', { exact: true }).waitFor();
        assert(!(await page.locator('body').innerText()).includes('FIFO'));
      }
      await save('journal');
      await page.goto(settings.appOrigin + '/business-v2?tab=reports', { waitUntil: 'domcontentloaded' });
      await page.locator('#additional-reports').selectOption('summary');
      await page.locator('dl dt').first().waitFor();
      await save('report');
    }
  }
  assert.deepEqual(errors, []);
  console.log('Passed purchase totals in English and Arabic.');
  if (process.env.RECEIPTS_ONLY !== 'true')
    console.log(
      'Passed cost review, activation and reload at five widths, plus the journal and report on mobile and desktop.',
    );
} catch (error) {
  console.error((await page.locator('body').innerText()).slice(-1100));
  await page.screenshot({ path: dir + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  server.close();
  await resetOperationalData(auth, owner, businessId, password);
  await db.location.deleteMany({ where: { businessId } });
  await db.authAudit.deleteMany({ where: { businessId } });
  await db.business.delete({ where: { id: businessId } });
  await db.authUser.delete({ where: { id: userId } });
  await db.billingPlan.deleteMany({ where: { id: planId } });
  await db.$disconnect();
}
