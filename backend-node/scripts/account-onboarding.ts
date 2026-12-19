import type { Page } from 'playwright';

// A new owner must configure the business before reaching the operational dashboard.
export async function completeOwnerSetup(page: Page) {
  await page.locator('#business-country').click();
  await page.getByRole('option', { name: /United States|الولايات المتحدة/ }).click();
  await page.getByRole('button', { name: /Get started|بدء العمل/ }).click();
  await page.waitForURL(url => url.searchParams.get('tab') === 'guidance');
  await page.goto(new URL('/business-v2?tab=dashboard', page.url()).href);
  await page.getByTestId('business-dashboard').waitFor();
}
