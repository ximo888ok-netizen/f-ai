import { bindSettingsDrawer } from './studio-menus.js';
import { describeError } from './studio-errors.js';

export function bindAccountMenu(onError) {
  const trigger = document.querySelector('#profile');
  const panel = document.querySelector('#account-menu');
  const name = panel.querySelector('[data-account-name]');
  const scope = panel.querySelector('[data-account-scope]');
  const close = bindSettingsDrawer(panel);
  const guest = document.querySelector('#guestSettings');
  const logout = panel.querySelector('[data-account-logout]');
  let merchant;
  let current;

  panel.addEventListener('toggle', async event => {
    const ctx = current;
    if (event.newState !== 'open' || !ctx?.account) return;
    const balance = panel.querySelector('#topCreditText');
    try {
      const wallet = await ctx.api('/v1/credits/wallet');
      if (ctx === current) balance.textContent = wallet.available.toLocaleString('zh-CN');
    } catch (error) {
      if (ctx === current) balance.textContent = describeError(error);
    }
  });

  logout.addEventListener('click', async () => {
    if (!current?.account) return;
    logout.disabled = true;
    try {
      await current.logout();
    } catch (error) {
      onError(error);
    } finally {
      logout.disabled = false;
    }
  });

  return (ctx, role) => {
    current = ctx;
    close();
    guest.hidden = Boolean(ctx.account);
    for (const section of panel.querySelectorAll('[data-account-only]')) section.hidden = !ctx.account;
    panel.querySelector('[data-manager-tools]').hidden = !ctx.manager;
    trigger.hidden = !ctx.account;
    trigger.dataset.initial = Array.from(ctx.account?.displayName ?? '')[0] ?? '';
    name.textContent = ctx.account?.displayName ?? '';
    trigger.querySelector('.account-avatar').textContent = trigger.dataset.initial;
    trigger.title = [ctx.account?.displayName, ctx.workspace?.name].filter(Boolean).join(' · ');
    scope.textContent = ctx.workspace ? ctx.workspace.name + ' · ' + role : '';
    if (ctx.enterprise && ctx.manager) {
      if (!merchant) {
        merchant = document.createElement('a');
        merchant.href = '/merchant';
        merchant.textContent = '商家后台';
        logout.before(merchant);
      }
    } else if (merchant) {
      merchant.remove();
      merchant = undefined;
    }
  };
}
