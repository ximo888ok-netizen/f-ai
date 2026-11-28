export const browserTest = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 180000 };
export const confirm = (dialog) => dialog.getByRole('button', { name: '确认', exact: true }).click();
export const dialogOf = (page) => page.locator('dialog.admin-dialog[open]');
export const panelOf = (page) => page.locator('.admin-shell');
export const openTab = async (page, id) => {
  await page.locator('.adm-tabs a[href="#admin/' + id + '"]').click();
  await page.locator('.adm-tabs [aria-current=page][href="#admin/' + id + '"]').waitFor();
};
