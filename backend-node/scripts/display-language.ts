import type {Page} from 'playwright';

export async function chooseDisplayLanguage(page:Page, language:string) {
 const control=page.locator('[data-testid="display-language"]:visible');
 const menu=page.getByRole('button',{name:/^(Navigation menu|قائمة التنقل)$/});
 await control.or(menu).first().waitFor();
 const openDrawer=!(await control.isVisible());
 if(openDrawer)await menu.click();
 await control.selectOption(language);
 if(openDrawer)await page.keyboard.press('Escape');
}
