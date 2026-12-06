import { action, h, link, path } from './live-ui.js';
import { openProjectFolder } from './live-project-folders.js';
import { studioIcon } from './studio-icons.js';
import { railAction, railMenu } from './live-rail-menu.js';

const scopeKey = ctx => 'f-ai.project-order.' + ctx.workspace.id + '.' + ctx.account.id;
export const preferences = ctx => { try { return JSON.parse(localStorage.getItem(scopeKey(ctx)) || '{}') || {}; } catch { return {}; } };
export const savePrefs = (ctx, changes) => { localStorage.setItem(scopeKey(ctx), JSON.stringify({ ...preferences(ctx), ...changes })); };

const MORE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';

export function projectOrder(ctx, items) {
  const { pins = [], order = [], sort = 'recent' } = preferences(ctx);
  const rank = id => order.includes(id) ? order.indexOf(id) : Infinity;
  return [...items].sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
    (sort === 'manual' ? rank(a.id) - rank(b.id) : 0) ||
    Date.parse(b.updatedAt ?? b.createdAt) - Date.parse(a.updatedAt ?? a.createdAt) || a.name.localeCompare(b.name));
}

export function projectMenu(ctx, project, sidebar=false) {
  const pins = preferences(ctx).pins ?? [], manage = ctx.manager && !ctx.enterprise;
  const pin=pins.includes(project.id) ? '取消置顶' : '置顶';
  if(sidebar){
    const id=h(project.id);
    return railMenu(project.name+'的分组操作',
      railAction(pin,'pin','data-project-pin="'+id+'"')+
      railAction('打开文件夹','data','data-project-folder="'+id+'"')+
      '<a href="#projects/'+path(project.id)+'/folders">'+studioIcon('copywriting')+'<span>编辑分组</span></a>'+
      (manage && !project.archivedAt ? '<hr>'+railAction('移除分组','trash','data-project-remove="'+id+'" data-danger') : ''));
  }
  return '<details class="record-menu" data-project-menu="' + h(project.id) + '"><summary aria-label="' + h(project.name) + '的分组操作">⋯</summary><div>' +
    action(pin, 'project-pin', project.id) +
    action('打开文件夹', 'project-folder', project.id) +
    link('编辑分组', 'projects/' + path(project.id) + '/folders') +
    (manage && !project.archivedAt ? action('移除分组', 'project-remove', project.id) : '') + '</div></details>';
}

export function projectSorting(ctx) {
  const manual = preferences(ctx).sort === 'manual';
  return '<details class="record-menu"><summary aria-label="分组更多操作">' + MORE_SVG + '</summary><div>' +
    action((manual ? '' : '✓ ') + '更新时间排序', 'project-order', 'recent') +
    action((manual ? '✓ ' : '') + '手动排序', 'project-order', 'manual') +
    link('管理全部分组', 'projects') + '</div></details>';
}

export function bindProjectMenus(ctx, root, refresh=ctx.reload) {
  const signal = ctx.signal;
  root.addEventListener('contextmenu', event => {
    const menu = event.target.closest('[data-project-row]')?.querySelector('[data-project-menu]');
    if (!menu || event.target.closest('[data-task-row]')) return;
    event.preventDefault(); menu.open = true;
  }, { signal });
  root.addEventListener('click', async event => {
    const btn = event.target.closest('button');
    if (!btn || btn.disabled) return;
    const { projectPin, projectFolder, projectRemove, projectOrder: sort, projectMove } = btn.dataset;
    if (![projectPin, projectFolder, projectRemove, sort, projectMove].some(Boolean)) return;
    btn.disabled = true;
    try {
      if (projectPin) {
        const pins = preferences(ctx).pins ?? [];
        savePrefs(ctx, { pins: pins.includes(projectPin) ? pins.filter(p => p !== projectPin) : [projectPin, ...pins] });
      } else if (sort) savePrefs(ctx, { sort });
      else if (projectMove) {
        const list = [...root.querySelectorAll('[data-project-row]')].map(n => n.dataset.projectRow);
        const index = list.indexOf(projectMove), next = index + Number(btn.dataset.delta);
        if (next < 0 || next >= list.length) return;
        [list[index], list[next]] = [list[next], list[index]];
        savePrefs(ctx, { order: list, sort: 'manual' });
      } else if (projectFolder) { await openProjectFolder(ctx, projectFolder); return; }
      else {
        const { confirmDialog } = await import('./live-ui.js');
        if (!await confirmDialog('移除分组', '归档该项目并移出进行中的分组？项目详情仍可从项目清单恢复。', '归档', '取消', { focusCancel: true })) return;
        await ctx.api('/v1/projects/' + path(projectRemove), { method: 'PATCH', body: { state: 'archived' } });
      }
      await refresh(Boolean(projectRemove));
    } catch (error) { if (ctx.active() && error.name !== 'AbortError') ctx.notify(error.message, 'error'); }
    finally { btn.disabled = false; }
  }, { signal });
}
