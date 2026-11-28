export function confirmation(page, act) {
  return async (label, trigger, request) => {
    await trigger.click();
    const confirm = page.locator('dialog.ui-dialog[open] button[value="confirm"]');
    await confirm.waitFor();
    return act(label, confirm, request);
  };
}
