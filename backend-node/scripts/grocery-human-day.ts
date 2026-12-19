import { selectLocation, chooseSupplier } from './workflow-browser-helpers.js';
import type { Page } from 'playwright';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import type { createDatabase } from '../src/database.js';

async function choose(page: Page, label: string, name: string) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: new RegExp(name) })
    .click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}
async function action(page: Page, label: string) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}

const log = (message: string) => console.log('PASS:', message);

type Day = {
  page: Page;
  db: ReturnType<typeof createDatabase>;
  business: { id: string };
  artifacts: string;
  section(page: Page, name: string): Promise<void>;
  shot(page: Page, name: string): Promise<void>;
};

export async function createLocations({ page, section }: Pick<Day, 'page' | 'section'>) {
  await section(page, 'Warehouses & shops');
  for (const [name, action] of [
    ['Grocery main warehouse', 'Add warehouse'],
    ['Grocery neighbourhood shop', 'Add shop'],
  ] as const) {
    await page.getByRole('button', { name: action, exact: true }).click();
    await page.locator('#location-name').fill(name);
    await page.locator('#location-address').fill('Mock grocery premises');
    await page.getByRole('dialog').getByRole('button', { name: 'Save changes', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.getByRole('main').getByText(name, { exact: true }).first().waitFor();
  }
  log('Created grocery warehouse and shop through forms');
}

export async function groceryDay({ page, section, db, business, shot, artifacts }: Day) {
  const products = [
    {
      sku: 'GROC-RICE',
      name: 'Basmati rice 1 kg',
      unit: 'KG',
      cost: '4',
      price: '6',
      barcode: '6290000000011',
      qty: '100',
      transfer: '20',
    },
    {
      sku: 'GROC-MILK',
      name: 'Fresh milk 1 litre',
      unit: 'LITRE',
      cost: '2',
      price: '3',
      barcode: '6290000000028',
      qty: '60',
      transfer: '24',
    },
    {
      sku: 'GROC-OIL',
      name: 'Sunflower oil 1 litre',
      unit: 'LITRE',
      cost: '5',
      price: '8',
      barcode: '6290000000035',
      qty: '40',
      transfer: '12',
    },
  ];
  await section(page, 'Products');
  for (const item of products) {
    await page.getByRole('button', { name: 'Add product', exact: true }).first().click();
    await page.getByRole('dialog').getByText('Optional details', { exact: true }).click();
    for (const [field, value] of Object.entries({
      name: item.name,
      sku: item.sku,
      purchasePrice: item.cost,
      sellingPrice: item.price,
      minimumStock: '10',
      category: 'Grocery',
      barcodes: item.barcode,
    }))
      await page.locator(`#product-${field}`).fill(value);
    await page.locator('#product-unit').selectOption(item.unit);
    await page.getByRole('dialog').getByRole('button', { name: 'Save changes', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.getByText(item.sku, { exact: true }).waitFor();
  }
  await shot(page, '01-products');
  log('Created rice, milk and oil with barcode, cost, selling price and minimum stock');
  await section(page, 'Suppliers');
  await page.getByRole('button', { name: 'Add supplier', exact: true }).first().click();
  await page.getByPlaceholder('e.g. Gulf Food Supplies').fill('Mock Grocery Wholesale');
  await page.getByRole('dialog').getByRole('button', { name: 'Save changes', exact: true }).click();
  await page.getByText('Mock Grocery Wholesale', { exact: true }).first().waitFor();
  await section(page, 'Purchases');
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await selectLocation(page, 'Grocery main warehouse');
  await chooseSupplier(page, 'Mock Grocery Wholesale');
  await page.locator('input[value=CREDIT]').check();
  for (const item of products) {
    const scan = page.locator('#receipt-scan');
    await scan.fill(item.barcode);
    await scan.press('Enter');
    await page
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: item.name, exact: true }) })
      .locator('input[id^=line-quantity-]')
      .fill(item.qty);
  }
  await page.getByRole('button', { name: 'Review receipt', exact: true }).click();
  await page.getByRole('heading', { name: 'Receiving · Draft', exact: true }).waitFor();
  assert.equal(await db.stockMovement.count({ where: { businessId: business.id } }), 0);
  await page.getByRole('button', { name: 'Confirm & add stock', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm & add stock', exact: true }).click();
  await page.getByRole('heading', { name: 'Receiving · Completed', exact: true }).waitFor();
  const receipt = await db.purchaseDocument.findFirstOrThrow({ where: { businessId: business.id, kind: 'RECEIPT' } });
  await shot(page, '02-received-delivery');
  log('Received 100 rice, 60 milk, 40 oil; draft did not affect stock');
  await section(page, 'Stock transfers');
  await page.getByRole('button', { name: 'New transfer', exact: true }).click();
  await selectLocation(page, 'Grocery main warehouse', 'Choose source store');
  await selectLocation(page, 'Grocery neighbourhood shop', 'Choose destination store');
  for (const [i, item] of products.entries()) {
    const scan = page.locator('#transfer-scan');
    await scan.fill(item.barcode);
    await scan.press('Enter');
    await page.locator(`#transfer-quantity-${i}`).fill(item.transfer);
  }
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await page.getByRole('heading', { name: 'Stock transfers · Draft', exact: true }).waitFor();
  await action(page, 'Dispatch goods');
  await page.getByRole('heading', { name: 'Stock transfers · In transit', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Record arrival', exact: true }).click();
  for (const item of products)
    await page
      .getByRole('heading', { name: item.name, exact: true })
      .locator('..')
      .locator('input')
      .fill(item.transfer);
  await page.getByRole('button', { name: 'Review quantities', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByRole('heading', { name: 'Stock transfers · Closed', exact: true }).waitFor();
  await shot(page, '03-shop-restock');
  log('Dispatched and received 20 rice, 24 milk and 12 oil into shop');
  await section(page, 'Sales');
  await page.getByRole('button', { name: 'New sale', exact: true }).click();
  for (const [i, item] of products.entries()) {
    await page.locator('#pos-barcode').fill(item.barcode);
    await page.locator('#pos-barcode').press('Enter');
    await page
      .getByLabel(new RegExp(item.name))
      .and(page.locator('input[id^=sale-quantity-]'))
      .fill(['2', '3', '1'][i]!);
  }
  await page.getByRole('button', { name: 'Continue to payment', exact: true }).click();
  await page.locator('#sale-received').fill('50');
  await page.getByRole('button', { name: 'Record payment & complete sale', exact: true }).click();
  await page.getByRole('button', { name: 'Return items', exact: true }).waitFor();
  const sale = await db.sale.findFirstOrThrow({ where: { businessId: business.id } });
  assert.equal(sale.total.toFixed(2), '29.00');
  assert.equal((await db.salePayment.findFirstOrThrow({ where: { saleId: sale.id } })).change.toFixed(2), '21.00');
  await shot(page, '04-sale-receipt');
  log('Sold basket for $29; $50 cash yields $21 change');
  await page.getByRole('button', { name: 'Return items', exact: true }).click();
  await page.getByRole('checkbox', { name: /Fresh milk/ }).check();
  await page.locator('input[id^=return-quantity-]:enabled').fill('1');
  await page.locator('#return-reason').fill('Customer returned one unopened milk bottle');
  await page.getByRole('button', { name: 'Review refund and stock', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm return', exact: true }).click();
  const returned = page.waitForResponse(
    (r) => r.url().includes('/adjustments/') && r.url().endsWith('/status') && r.request().method() === 'POST',
  );
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  const refund = await db.moneyEntry.findFirstOrThrow({
    where: { businessId: business.id, kind: 'CUSTOMER_REFUND', sourceId: (await (await returned).json()).id },
  });
  assert.equal(refund.amount.toFixed(2), '3.00');
  log('Customer return restores one sellable milk bottle and refunds $3');
  for (const [kind, product, quantity] of [
    ['DAMAGE', 'Fresh milk', '2'],
    ['COUNT', 'Basmati rice', '79'],
  ] as const) {
    await section(page, kind === 'DAMAGE' ? 'Damaged stock' : 'Stock counts');
    await page
      .getByRole('button', { name: kind === 'DAMAGE' ? 'Record damaged stock' : 'New stock count', exact: true })
      .click();
    await selectLocation(page, 'Grocery main warehouse');
    const search = page.locator('main input[autocomplete=off]').first();
    await search.fill(product);
    await page.getByRole('button', { name: new RegExp(product) }).click();
    await page.locator('#adjust-quantity-0').fill(quantity);
    await page
      .locator('#adjust-reason')
      .fill(
        kind === 'DAMAGE'
          ? 'Two milk bottles damaged during warehouse handling'
          : 'Physical rice count found one missing unit',
      );
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await action(page, 'Approve & post');
    await page.getByRole('heading', { name: /Completed$/ }).waitFor();
  }
  log('Approved two damaged milk units and warehouse rice count of 79');
  async function payment(kind: string, amount: string, method: string, location: string, source?: string) {
    await section(page, 'Treasury');
    await page.getByRole('button', { name: 'Payment history', exact: true }).click();
    await page.getByRole('button', { name: 'Record payment', exact: true }).click();
    await page.locator('#money-kind').selectOption(kind);
    await selectLocation(page, location);
    if (source) await choose(page, 'Choose the supplier receipt', source);
    await page.locator('#money-amount').fill(amount);
    await page.locator('#money-method').selectOption(method);
    if (method !== 'CASH') await page.locator('#money-reference').fill('MOCK-BANK-001');
    await page.locator('#money-reason').fill('Grocery mock day reconciliation');
    await page.getByRole('button', { name: 'Review before saving', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save payment record', exact: true }).click();
    await page.getByRole('table').waitFor();
  }
  await payment('SUPPLIER_PAYMENT', '200', 'TRANSFER', 'Grocery main warehouse', receipt.reference);
  await payment('EXPENSE', '15', 'CASH', 'Grocery neighbourhood shop');
  await page.getByRole('button', { name: 'Daily cash closing', exact: true }).click();
  await selectLocation(page, 'Grocery neighbourhood shop');
  await page.locator('#cash-opening').fill('100');
  await page.locator('#cash-counted').fill('111');
  await page.locator('form:has(#cash-counted) button[type=submit]').click();
  const posted = page.waitForResponse((r) => r.url().endsWith('/workflows/cash') && r.request().method() === 'POST');
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm closing', exact: true }).click();
  assert((await posted).ok());
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await shot(page, '05-cash-closing');
  const close = await db.cashClose.findFirstOrThrow({ where: { businessId: business.id } });
  assert.equal(close.variance.toFixed(2), '0.00');
  log('Paid supplier $200 by transfer, refunded $3 cash, paid $15 expense; cash closes at $111 with zero variance');
  const balances = await db.stockBalance.findMany({
    where: { businessId: business.id },
    include: { product: true, location: true },
  });
  const expected: Record<string, string> = {
    'WAREHOUSE:GROC-RICE': '79',
    'WAREHOUSE:GROC-MILK': '34',
    'WAREHOUSE:GROC-OIL': '28',
    'SHOP:GROC-RICE': '18',
    'SHOP:GROC-MILK': '22',
    'SHOP:GROC-OIL': '11',
  };
  for (const b of balances) assert.equal(b.onHand.toFixed(0), expected[`${b.location.kind}:${b.product.sku}`]);
  assert.equal(balances.length, 6);
  log('All six final stock balances reconcile: 192 total units');
  await section(page, 'Dashboard & reports');
  await page.locator('#additional-reports').selectOption('summary');
  const subscription = await db.businessSubscription.findUniqueOrThrow({
    where: { businessId: business.id },
    include: { plan: true },
  });
  const showProfit = subscription.plan.tier === 'GROWTH' || subscription.plan.tier === 'PRO';
  const basic = [
    ['Sales after discounts, including tax', '29.00 USD'],
    ['Customer return credits', '3.00 USD'],
    ['Net sales including tax', '26.00 USD'],
    ['Recorded expenses', '15.00 USD'],
    ['Purchases received', '720.00 USD'],
  ] as const;
  const growth = [
    ['Estimated profit', '-14.00 USD'],
    ['Estimated net sale cost', '17.00 USD'],
    ['Recorded damage cost', '4.00 USD'],
    ['Inventory count gain / loss', '-4.00 USD'],
  ] as const;
  const metric = (label: string) =>
    page
      .locator('dl > div')
      .filter({ has: page.getByText(label, { exact: true }) })
      .locator('dd');
  for (const [label, value] of basic) assert.equal(await metric(label).innerText(), value);
  for (const [label, value] of growth) {
    if (showProfit) assert.equal(await metric(label).innerText(), value);
    else assert.equal(await metric(label).count(), 0, 'Restricted metric shown on base trial: ' + label);
  }
  await shot(page, '06-reports-summary');
  await page.locator('#additional-reports').selectOption('balances');
  await page.getByRole('table').waitFor();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  await (await download).saveAs(`${artifacts}/supplier-balances.csv`);
  const csv = await readFile(`${artifacts}/supplier-balances.csv`, 'utf8');
  assert(csv.includes('\"720.0000\",\"0.0000\",\"200.0000\",\"0.0000\",\"520.0000\"'));
  log('Report metrics reconcile and CSV shows $720 delivery, $200 paid, $520 outstanding');
  for (const lang of ['en', 'ar'])
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate((l) => localStorage.setItem('profitlens_lang', l), lang);
      await section(page, lang === 'ar' ? 'لوحة المتابعة والتقارير' : 'Dashboard & reports');
      await page.locator('#additional-reports').selectOption('summary');
      await metric(lang === 'ar' ? 'المصروفات المسجلة' : 'Recorded expenses').waitFor();
      assert.equal(await metric(lang === 'ar' ? 'الربح التقديري' : 'Estimated profit').count(), showProfit ? 1 : 0);
      await shot(page, `07-${lang}-${width}-reports`);
    }
}
