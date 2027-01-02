// Build with REACT_APP_AUTH_API_URL=http://localhost:3000 and REACT_APP_B2B_PRIMARY=true.
import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { origin, startPurchaseBrowser } from './purchase-browser-fixture.js';
import { selectLocation } from './workflow-browser-helpers.js';
import { setupRetail, ok, auth, shop, owner, receive, db, businessId, warehouse, sell, day } from '../tests/retail-fixture.js';

setupRetail();

it.each([['en', 1440], ['ar', 390], ['en', 390], ['ar', 1440]] as const)(
  'retains intentional counts, costs and payment details and refreshes draft stock (%s %i)',
  async (lang, width) => {
    const ar = lang === 'ar';
    await db.location.update({ where: { id: warehouse }, data: { archivedAt: new Date() } });
    const item = await ok('/products', {
      sku: 'TEST-RICE', name: 'Test rice', unit: 'KG', purchasePrice: '12', sellingPrice: '15',
    });
    const purchase = await receive(item.id, '25', '12');
    const { browser, server } = await startPurchaseBrowser(auth);
    try {
      const page = await browser.newPage({ viewport: { width, height: 950 } });
      page.setDefaultTimeout(7500);
      const shot = async (stage: string) => {
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), stage).toBe(true);
        if (process.env.GUARD_SCREENSHOTS) await page.screenshot({
          path: process.env.GUARD_SCREENSHOTS + '/' + lang + '-' + width + '-' + stage + '.png',
          animations: 'disabled', fullPage: true,
        });
      };
      await page.context().addCookies([{ name: 'pl_session', value: owner.token, url: origin, httpOnly: true }]);
      await page.addInitScript(l => localStorage.setItem('profitlens_lang', l), lang);
      await page.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
      const open = (tab: string) => page.goto(origin + '/business-v2?tab=' + tab);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      // With actual invoice lines, only the table should scroll horizontally.
      await open('reports&action=balances');
      const receiptLink = page.locator('table').first().getByRole('button', {name: purchase.reference, exact: true});
      const source = page.waitForResponse(r => r.url().endsWith('/operations/purchases/' + purchase.id));
      await receiptLink.click();
      expect((await source).status()).toBe(200);
      const receipt = page.getByRole('dialog');
      await receipt.getByText(item.name, {exact: true}).waitFor();
      expect(await receipt.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await shot('balance-receipt');
      await page.keyboard.press('Escape');
      await receipt.waitFor({state: 'hidden'});

      await open('accounts');
      if (width < 640) await page.locator('#accounting-view').selectOption('journal');
      else await button(ar ? 'اليومية' : 'Journal').click();
      const ref = page.locator('summary').getByRole('button', {name: purchase.reference, exact: true});
      await ref.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('dialog').getByText(item.name, {exact: false}).waitFor();
      await shot('journal-source');
      await page.keyboard.press('Escape');

      await open('counts');
      await button(ar ? 'جرد جديد' : 'New stock count').click();
      await selectLocation(page, 'Shop');
      const count = page.locator('#count-' + item.id);
      await count.focus();
      await count.press('Tab');
      await page.locator('#adjust-reason').fill('Physical inventory review');
      const save = button(ar ? 'حفظ المسودة' : 'Save draft');
      expect.soft(await count.inputValue()).toBe('');
      expect.soft(await save.isDisabled()).toBe(true);
      await shot('count');
      await count.fill(ar ? '٥٫٢٥' : '5.25');
      expect(await count.inputValue()).toBe('5.25');
      await count.fill(ar ? '٠' : '0');
      expect(await count.inputValue()).toBe('0');
      expect(await save.isEnabled()).toBe(true);
      await count.fill('');
      await count.blur();

      await open('inventory');
      await page.getByRole('button', { name: /(?:Unit cost|تكلفة الوحدة).*Test rice/ }).click();
      const cost = page.locator('#stock-unit-cost');
      await cost.fill('');
      await cost.press('Tab');
      const confirm = button(ar ? 'تأكيد تعديل التكلفة' : 'Confirm cost change');
      expect.soft(await cost.inputValue()).toBe('');
      expect.soft(await confirm.isDisabled()).toBe(true);
      await shot('cost-empty');
      await cost.fill('0');
      await cost.press('Tab');
      expect(await confirm.isEnabled()).toBe(true);
      await shot('cost-zero');
      await page.keyboard.press('Escape');

      const create = () => ok('/sales', { locationId: shop, clientKey: randomUUID(), lines: [{ productId: item.id, quantity: '1' }] });
      const openDraft = async (reference: string, from?: string) => {
        await open('sales');
        if (from) await page.locator('#sales-from').fill(from);
        await page.getByRole('row').filter({ hasText: reference })
          .getByRole('button', { name: ar ? 'فتح فاتورة' : 'Open invoice', exact: true }).click();
        await page.locator('#sale-method').waitFor();
      };
      const order = await create();
      await openDraft(order.reference);
      const method = page.locator('#sale-method');
      await method.selectOption('CARD');
      await page.locator('#sale-payment-reference').fill('TEST-12345');
      await page.getByText(ar ? 'العميل والملاحظات' : 'Customer and notes', { exact: true }).click();
      await page.locator('#sale-customer').fill('Test buyer');
      await button(ar ? 'تعديل تاريخ الفاتورة' : 'Edit invoice date').click();
      const modal = page.getByRole('dialog');
      await modal.locator('input[type=datetime-local]').fill(day(-1) + 'T14:30');
      await modal.getByRole('button', { name: ar ? 'حفظ' : 'Save', exact: true }).click();
      await modal.waitFor({ state: 'hidden' });
      expect.soft(await method.inputValue()).toBe('CARD');
      await shot('date-edit');
      await openDraft(order.reference, day(-1));
      expect(await method.inputValue()).toBe('CARD');
      expect(await page.locator('#sale-payment-reference').inputValue()).toBe('TEST-12345');
      await button(ar ? 'تسجيل الدفع وإتمام البيع' : 'Record payment & complete sale').click();
      await button(ar ? 'طباعة الفاتورة' : 'Print invoice').waitFor();
      const paid = await db.sale.findFirstOrThrow({ where: { businessId, id: order.id }, include: { payment: true } });
      expect.soft(paid).toMatchObject({ customerName: 'Test buyer', payment: { method: 'CARD', reference: 'TEST-12345' } });

      // Follow the posted stock event to its receipt and change the invoice day.
      await open('productMovement');
      await page.getByRole('button', { name: /Test rice/ }).click();
      const purchaseRequest = page.waitForResponse(r => r.url().endsWith('/operations/purchases/' + purchase.id));
      await page.getByRole('button', { name: /RCV-/ }).click();
      expect((await purchaseRequest).status()).toBe(200);
      await page.getByRole('dialog').getByText('Test rice', { exact: true }).first().waitFor();
      await shot('purchase-source');
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'hidden' });
      const movement = page.getByRole('button', { name: new RegExp(order.reference) });
      await movement.click();
      await button(ar ? 'تعديل تاريخ الفاتورة' : 'Edit invoice date').click();
      const editor = page.getByRole('dialog', { name: ar ? 'تعديل تاريخ الفاتورة' : 'Edit invoice date' });
      await editor.locator('input[type=datetime-local]').fill(day() + 'T09:30');
      await editor.locator('#sale-date-reason').fill('Correct day from signed receipt');
      await shot('receipt-date');
      await editor.getByRole('button', { name: ar ? 'حفظ' : 'Save', exact: true }).click();
      await editor.waitFor({ state: 'hidden' });
      await page.getByTestId('sale-receipt').locator('time[datetime^="' + day() + '"]').waitFor();
      await page.keyboard.press('Escape');
      await movement.locator('xpath=..').locator('time[datetime="' + day() + '"]').waitFor();
      await shot('movement-corrected');
      const corrected = await db.sale.findUniqueOrThrow({ where: { id: order.id }, include: { payment: true } });
      expect(corrected.payment).toEqual(paid.payment);
      expect(corrected.completedAt).toEqual(paid.completedAt);
      expect(corrected.revision).toBe(paid.revision + 1);

      // An invoice from before the default ledger start requires the owner's
      // one-time confirmation. A refresh must not offer another confirmation.
      const earlier = day(-5);
      const editEarlier = async () => {
        await movement.click();
        await button(ar ? 'تعديل تاريخ الفاتورة' : 'Edit invoice date').click();
        await editor.locator('input[type=datetime-local]').fill(earlier + 'T13:16');
        await editor.locator('#sale-date-reason').fill('Earlier date on receipt');
      };
      await editEarlier();
      await editor.locator('#invoice-ledger-start').waitFor();
      await shot('before-ledger-start');
      await open('accounts');
      await page.getByTestId('ledger-start-edit').click();
      await page.locator('#ledger-start-day').fill(earlier);
      const lock = page.getByTestId('ledger-start-save');
      expect(await lock.isDisabled()).toBe(true);
      await page.getByTestId('ledger-start-approve').check();
      await shot('confirm-start');
      await lock.click();
      await page.getByTestId('ledger-start-locked').waitFor();
      await page.reload();
      await page.getByTestId('ledger-start-locked').waitFor();
      expect(await page.getByTestId('ledger-start-edit').count()).toBe(0);
      await shot('start-locked');
      await open('productMovement');
      await page.getByRole('button', { name: /Test rice/ }).click();
      await editEarlier();
      expect(await editor.locator('#invoice-ledger-start').count()).toBe(0);
      await editor.getByRole('button', { name: ar ? 'حفظ' : 'Save', exact: true }).click();
      await editor.waitFor({ state: 'hidden' });
      await page.getByTestId('sale-receipt').locator('time[datetime^="' + earlier + '"]').waitFor();
      const backdated = await db.sale.findUniqueOrThrow({ where: { id: order.id }, include: { payment: true } });
      expect(backdated.payment).toEqual(paid.payment);
      expect(backdated.completedAt).toEqual(paid.completedAt);

      const basket = await create();
      const edit = async () => {
        await openDraft(basket.reference);
        await button(ar ? 'تعديل الطلب' : 'Edit order').click();
        await page.locator('#sale-quantity-0').waitFor();
      };
      await edit();
      await page.locator('#sale-quantity-0').fill('4');
      await sell(item.id, '23');
      await edit();
      expect(await page.locator('#sale-quantity-0').inputValue()).toBe('4');
      expect.soft(await button(ar ? 'تحديث الأسعار والمراجعة' : 'Update prices & review').isDisabled()).toBe(true);
      await shot('restored');
    } finally {
      await browser.close();
      server.close();
    }
  }, 60000,
);
