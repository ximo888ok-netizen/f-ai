import { bindSettingsDrawer } from './studio-menus.js';
import { bindSettingsModal } from './live-settings-modal.js';
import { bindSidebarInbox } from './live-inbox-modal.js';
import { describeError } from './studio-errors.js';
import { shortcutEnabled } from './live-settings-shortcuts.js';
import { h, item, list, notice } from './live-ui.js';

export function bindAccountMenu(onError) {
  const trigger = document.querySelector('#profile');
  const panel = document.querySelector('#account-menu');
  const name = panel.querySelector('[data-account-name]');
  const scope = panel.querySelector('[data-account-scope]');
  const avatar = panel.querySelector('[data-account-avatar]');
  const plan = panel.querySelector('[data-account-plan]');
  const balance = panel.querySelector('[data-account-balance]');
  const quotaError = panel.querySelector('[data-account-quota-error]');
  const quota = balance.closest('.wb-acc-quota');
  const close = bindSettingsDrawer(panel);
  const settingsModal = bindSettingsModal(onError);
  const syncInbox = bindSidebarInbox(onError);
  const guest = document.querySelector('#guestSettings');
  const logout = panel.querySelector('[data-account-logout]');
  let current;
  trigger.addEventListener('click', event => {
    if (!current?.desktopGuest) return;
    event.preventDefault();
    current.openLogin();
  });

  function bindActivity(selector, render) {
    const toggle = panel.querySelector(selector), body = toggle?.querySelector('div');
    if (!toggle || !body) return;
    toggle.addEventListener('toggle', async () => {
      const ctx = current;
      if (!toggle.open || !ctx?.account) return;
      body.textContent = '正在读取…';
      try {
        const html = await render(ctx);
        if (ctx === current && toggle.open) body.innerHTML = html;
      } catch (error) {
        if (ctx === current && toggle.open) body.textContent = describeError(error);
      }
    });
  }

  bindActivity('[data-account-growth]', async ctx => {
    const { items } = await ctx.api('/v1/settings/activity');
    const sum = items.reduce((count, d) => count + d.complete, 0);
    return notice('近一年共有 ' + items.length + ' 个任务活跃日，已完成 ' + sum + ' 个任务。按 UTC 日期统计。') +
      '<div style="max-height:12rem;overflow:auto">' + list(items, d => item(d.day, d.tasks + ' 个任务 · 已完成 ' + d.complete), '暂无任务活动。') + '</div>';
  });

  bindActivity('[data-account-fuel]', async ctx => {
    const [wallet, entries] = await Promise.all([ctx.api('/v1/credits/wallet'), ctx.api('/v1/credits/ledger?limit=5')]);
    const incoming = entries.items.filter(e => e.operation === 'credit' || e.operation === 'transfer_in');
    return item('当前可用', wallet.available + ' 积分') +
      (incoming.length ? notice('最近流水中的入账 · ' + incoming.map(e => '+' + e.amount).join('、')) : '') +
      '<a href="#account">' + h(wallet.localTestFunding ? '打开本机测试积分账户' : '查看积分流水') + '</a>';
  });

  panel.addEventListener('click', event => {
    const target = event.target.closest('[data-open-settings]');
    if (!target || !current?.account) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    close();
    settingsModal.open(target.dataset.openSettings || 'general');
  });

  document.addEventListener('keydown', event => {
    if (current?.account && event.key === ',' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
      !event.isComposing && !document.querySelector('dialog[open]') && shortcutEnabled(current, 'settings')) {
      event.preventDefault();
      settingsModal.open('general');
    }
  });

  function positionCard() {
    const anchor = !trigger.hidden ? trigger : !guest.hidden ? guest : null;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(8, Math.min(rect.left, vw - panel.offsetWidth - 8));
    panel.style.left = Math.round(left) + 'px';
    if (anchor === trigger) {
      panel.style.top = 'auto';
      panel.style.bottom = Math.round(vh - rect.top + 8) + 'px';
      panel.style.maxHeight = Math.max(0, Math.floor(rect.top - 16)) + 'px';
      panel.style.setProperty('--account-enter', '4px');
    } else {
      panel.style.bottom = 'auto';
      panel.style.top = Math.round(rect.bottom + 8) + 'px';
      panel.style.maxHeight = Math.max(0, Math.floor(vh - rect.bottom - 16)) + 'px';
      panel.style.setProperty('--account-enter', '-4px');
    }
    panel.dataset.accountPositioned = '';
  }

  panel.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') delete panel.dataset.accountPositioned;
  });
  window.addEventListener('resize', () => {
    if (panel.matches(':popover-open')) positionCard();
  });

  panel.addEventListener('toggle', async event => {
    const ctx = current;
    if (event.newState !== 'open') return;
    positionCard();
    panel.scrollTop = 0;
    if (!ctx?.account) return;
    quotaError.hidden = true;
    quotaError.replaceChildren();
    quota.setAttribute('aria-busy', 'true');
    plan.textContent = '…';
    balance.textContent = '…';
    try {
      const wallet = await ctx.api('/v1/credits/membership');
      if (ctx === current) {
        balance.textContent = Number(wallet.available).toLocaleString('zh-CN');
        plan.textContent = wallet.plan;
      }
    } catch (error) {
      if (ctx === current) {
        balance.textContent = '—';
        plan.textContent = '—';
        quotaError.hidden = false;
        quotaError.textContent = describeError(error);
      }
    } finally {
      if (ctx === current) quota.removeAttribute('aria-busy');
    }
  });

  logout.addEventListener('click', async () => {
    if (!current?.account) return;
    logout.disabled = true;
    try { await current.logout(); }
    catch (error) { onError(error); }
    finally { logout.disabled = false; }
  });

  return (ctx, role) => {
    current = ctx;
    settingsModal.update(ctx);
    syncInbox(ctx);
    for (const details of panel.querySelectorAll('details')) { details.open = false; details.querySelector('[role=status]')?.replaceChildren(); }
    close();
    guest.hidden = Boolean(ctx.account) || ctx.desktopGuest;
    for (const section of panel.querySelectorAll('[data-account-only]')) section.hidden = !ctx.account;
    panel.querySelector('[data-manager-tools]').hidden = !ctx.manager;
    trigger.hidden = !ctx.account && !ctx.desktopGuest;
    if (ctx.desktopGuest) {
      trigger.removeAttribute('popovertarget');
      trigger.setAttribute('aria-label', '用户登录');
    } else {
      trigger.setAttribute('popovertarget', panel.id);
      trigger.removeAttribute('aria-label');
    }
    const initial = Array.from(ctx.account?.displayName ?? '')[0] ?? 'U';
    trigger.dataset.initial = initial;
    name.textContent = ctx.account?.displayName ?? '';
    if (avatar) avatar.textContent = initial;
    plan.textContent = '…';
    trigger.querySelector('.account-avatar').textContent = initial;
    trigger.querySelector('.account-name').textContent = ctx.desktopGuest ? '用户登录' : ctx.workspace?.name ?? '';
    trigger.querySelector('.account-sub').textContent = ctx.desktopGuest ? '本机工作区' : [name.textContent, role].filter(Boolean).join(' · ');
    trigger.title = ctx.desktopGuest ? '用户登录' : [ctx.account?.displayName, ctx.workspace?.name].filter(Boolean).join(' · ');
    scope.textContent = ctx.workspace ? ctx.workspace.name + (role ? ' · ' + role : '') : '';
  };
}
