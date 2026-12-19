import type {Page} from 'playwright';

// Location chips include an accessible "Default" badge for a single location.
export async function selectLocation(page: Page, name: string, label?: string) {
  const group = label ? page.getByRole('group', {name:label}) : page.locator('main');
  const chip = group.locator('button[aria-pressed]').filter({has:page.getByText(name,{exact:true})});
  await chip.waitFor();
  if (await chip.getAttribute('aria-pressed') !== 'true') await chip.click();
  await group.locator('button[aria-pressed="true"]').getByText(name,{exact:true}).waitFor();
}

export async function chooseSupplier(page:Page,name:string) {
  const input = page.getByPlaceholder(/Search by supplier name|ابحث باسم المورد/);
  // A saved local draft can restore the previous selection on re-entry.
  if (await input.inputValue() === name && await input.getAttribute('readonly') !== null) return;
  await input.fill(name);
  await page.getByRole('button',{name,exact:true}).click();
}

export async function openSection(page:Page, name:string) {
  const menu = page.getByRole('button', {name:/^(Navigation menu|قائمة التنقل)$/});
  const navigation = page.getByRole('navigation');
  await menu.or(navigation).first().waitFor();
  if (await menu.isVisible()) await menu.click();
  await navigation.getByRole('button',{name,exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
}
