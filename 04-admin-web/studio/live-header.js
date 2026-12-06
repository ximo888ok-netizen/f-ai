import { bindAccountMenu } from './live-account-menu.js';
import { select } from './live-ui.js';

const roles = { owner: '所有者', admin: '管理员', member: '成员' };

export function bindWorkbenchHeader(updateNavigation, switchWorkspace, onError) {
  const updateAccount = bindAccountMenu(onError);
  const crumb = document.querySelector('#crumb');
  const queue = document.querySelector('#queueLink');

  return (route, ctx) => {
    updateNavigation(route, ctx);
    if (queue) queue.hidden = !ctx.account;
    crumb.hidden = !ctx.account || (ctx.workspaces?.length ?? 0) <= 1;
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
  };
}
