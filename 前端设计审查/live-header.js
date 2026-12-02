import { bindAccountMenu } from './live-account-menu.js';
import { select } from './live-ui.js';

const roles = { owner: '所有者', admin: '管理员', member: '成员' };

export function bindWorkbenchHeader(updateNavigation, switchWorkspace, onError) {
  const updateAccount = bindAccountMenu(onError);
  const credit = document.querySelector('[data-shell-credit]');
  const inbox = document.querySelector('[data-shell-inbox]');
  const crumb = document.querySelector('#crumb');
  const queue = document.querySelector('#queueLink');

  return (route, ctx) => {
    updateNavigation(route, ctx);
    credit.hidden = inbox.hidden = crumb.hidden = queue.hidden = !ctx.account;
    updateAccount(ctx, roles[ctx.workspace?.role]);
    if (!ctx.workspace) { crumb.replaceChildren(); return; }
    crumb.innerHTML = select('workspace', ctx.workspaces.map(entry => [entry.id, entry.name]), ctx.workspace.id,
      'id="workspace-selector" aria-label="当前工作区"');
    const selector = crumb.firstElementChild;
    selector.title = ctx.workspace.name;
    selector.addEventListener('change', async () => {
      const selected = selector.value;
      selector.value = ctx.workspace.id;
      selector.disabled = true;
      selector.closest(':popover-open')?.hidePopover();
      try { await switchWorkspace(selected); }
      catch (error) { if (ctx.active()) { selector.value = ctx.workspace.id; onError(error); } }
      finally { selector.disabled = false; }
    });
    const number = credit.querySelector('#topCreditText');
    number.textContent = '…';
    const badge = inbox.querySelector('.badge-dot');
    badge.hidden = true;
    ctx.api('/v1/credits/wallet').then(wallet => {
      if (ctx.active()) number.textContent = wallet.available.toLocaleString('zh-CN');
    }).catch(() => { if (ctx.active()) number.textContent = '查看'; });
    ctx.api('/v1/notifications?limit=1').then(info => {
      if (!ctx.active()) return;
      badge.hidden = !info.unread;
      inbox.setAttribute('aria-label', '消息中心，' + info.unread + ' 条未读');
    }).catch(() => { if (ctx.active()) inbox.setAttribute('aria-label', '打开消息中心'); });
  };
}
