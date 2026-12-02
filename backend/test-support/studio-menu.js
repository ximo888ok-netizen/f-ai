export async function openSettings(page) {
  const drawer = page.locator('.settings-drawer');
  if (!await drawer.evaluate(panel => panel.matches(':popover-open'))) {
    const sidebar = page.locator('#appSidebar');
    if (await sidebar.count() && await sidebar.evaluate(el => !el.hidden && el.inert)) {
      await page.locator('#studioMenu').click();
    }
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
  if (shell === 'merchant') {
    if (route === 'workbench') return page.locator('#merchantDirectoryLink');
    const link = page.locator('#merchantNav a[href="#' + route + '"]');
    const domain = page.locator('#merchantNav details').filter({has: page.locator('a[href="#' + route + '"]')});
    if (!await domain.evaluate(node => node.open)) await domain.locator('summary').click();
    return link;
  }
  if (group === 'settings') return (await openSettings(page)).locator('a[href="#' + route + '"]');
  const nav = page.locator(shell === 'workbench' ? '#workbenchNav' : '#platformPrimary');
  if (shell === 'workbench') {
    if (await nav.evaluate(node => Boolean(node.closest('[inert]')))) await page.locator('#studioMenu').click();
    const more = page.locator('.workbench-more');
    if (!await more.evaluate(node => node.open)) await more.locator('summary').click();
  }
  const category = nav.locator('[data-nav="' + group + '"]');
  if (await category.getAttribute('aria-current') !== 'page') {
    if (await category.getAttribute('href') === '#' + route) return category;
    await category.click();
  }
  const tabs = page.locator(shell === 'workbench' ? '#workbenchTabs' : '#platformNav');
  return tabs.locator('a[href="#' + route + '"]');
}
