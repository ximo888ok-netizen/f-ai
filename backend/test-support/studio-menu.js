export async function openSettings(page) {
  const drawer = page.locator('.settings-drawer');
  if (!await drawer.evaluate(panel => panel.matches(':popover-open'))) {
    await page.locator('button.menu-settings:visible').click();
  }
  await drawer.waitFor();
  return drawer;
}

export async function closeSettings(page) {
  const button = page.locator('.settings-drawer:popover-open [popovertargetaction="hide"]');
  if (await button.isVisible()) await button.click();
}

// Return the real control for the last click, so API assertions observe the navigation itself.
export async function menuLink(page, shell, group, route) {
  if (group === 'settings') return (await openSettings(page)).locator('a[href="#' + route + '"]');
  const nav = page.locator({workbench:'#workbenchNav', merchant:'#merchantNav', platform:'#platformPrimary'}[shell]);
  const category = nav.locator('[data-nav="' + group + '"]');
  if (await category.getAttribute('aria-current') !== 'page') {
    if (shell === 'workbench' && await nav.evaluate(node => Boolean(node.closest('[inert]')))) {
      await page.locator('#studioMenu').click();
    }
    if (await category.getAttribute('href') === '#' + route) return category;
    await category.click();
  }
  const tabs = page.locator({workbench:'#workbenchTabs', merchant:'#merchantTabs', platform:'#platformNav'}[shell]);
  return tabs.locator('a[href="#' + route + '"]');
}
