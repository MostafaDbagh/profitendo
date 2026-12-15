import type { Page } from 'playwright';

export async function chooseDisplayLanguage(page: Page, language: string) {
  const control = page.locator('[data-testid="display-language"]:visible');
  const menu = page.getByRole('button', { name: /^(Navigation menu|قائمة التنقل)$/ });
  await control.or(menu).first().waitFor();
  const openDrawer = !(await control.isVisible());
  if (openDrawer) await menu.click();
  if (await control.evaluate((el) => el.tagName === 'SELECT')) await control.selectOption(language);
  else {
    await control.click();
    await page.getByRole('menuitemradio', { name: language === 'ar' ? 'العربية' : 'English', exact: true }).click();
  }
  await page.waitForFunction((lang) => document.documentElement.lang === lang, language);
  if (openDrawer) await page.keyboard.press('Escape');
}
