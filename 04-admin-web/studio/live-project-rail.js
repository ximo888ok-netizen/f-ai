import { action, date, h, link, notice, path } from './live-ui.js';
import { cardTitle } from './live-task-fields.js';
import { getCatalog } from './live-catalog.js';
import { taskStates } from './live-agent-tools.js';
import { bindTaskRows, taskRow } from './live-task-management.js';
import { openProjectFolder } from './live-project-folders.js';
import { agentSelectionKey, createAgentStore } from './live-agent-store.js';
import { describeError } from './studio-errors.js';

const scopeKey = ctx => 'f-ai.project-order.' + ctx.workspace.id + '.' + ctx.account.id;
const preferences = ctx => { try { return JSON.parse(localStorage.getItem(scopeKey(ctx)) || '{}') || {}; } catch { return {}; } };
const savePrefs = (ctx, changes) => { localStorage.setItem(scopeKey(ctx), JSON.stringify({ ...preferences(ctx), ...changes })); };

const CHEVRON = '<svg class="wb-rail-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const FOLDER_SVG = '<svg class="wb-rail-folder-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const FOLDER_PLUS_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 11v6M9 14h6"/><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const COLLAPSE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 20 5-5 5 5M7 4l5 5 5-5"/></svg>';
const MORE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';

function relativeTime(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 60) return '刚刚';
  if (sec < 3600) return Math.floor(sec / 60) + '分钟前';
  if (sec < 86400) return Math.floor(sec / 3600) + '小时前';
  if (sec < 86400 * 30) return Math.floor(sec / 86400) + '天前';
  const d = new Date(ms);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

export function projectOrder(ctx, items) {
  const { pins = [], order = [], sort = 'recent' } = preferences(ctx);
  const rank = id => order.includes(id) ? order.indexOf(id) : Infinity;
  return [...items].sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
    (sort === 'manual' ? rank(a.id) - rank(b.id) : 0) ||
    Date.parse(b.updatedAt ?? b.createdAt) - Date.parse(a.updatedAt ?? a.createdAt) || a.name.localeCompare(b.name));
}

export function projectMenu(ctx, project) {
  const pins = preferences(ctx).pins ?? [], manage = ctx.manager && !ctx.enterprise;
  return '<details class="record-menu" data-project-menu="' + h(project.id) + '"><summary aria-label="' + h(project.name) + '的分组操作">⋯</summary><div>' +
    action(pins.includes(project.id) ? '取消置顶' : '置顶', 'project-pin', project.id) +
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

export function bindProjectMenus(ctx, root) {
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
      ctx.reload();
    } catch (error) { if (ctx.active() && error.name !== 'AbortError') ctx.notify(error.message, 'error'); }
    finally { btn.disabled = false; }
  }, { signal });
}

function openCreateGroupModal(ctx, onCreated) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ui-dialog composer-group-dialog';
  dialog.setAttribute('aria-label', '新建分组');
  dialog.innerHTML = '<header class="ui-dialog-header"><h2>新建分组</h2>' +
    '<button type="button" class="ui-icon-button" data-close aria-label="关闭">&times;</button></header>' +
    '<form><div class="ui-dialog-body"><input type="text" maxlength="120" placeholder="输入分组名称" aria-label="分组名称">' +
    '<p role="status"></p></div><footer class="ui-dialog-footer">' +
    '<button type="button" class="plain" data-cancel>取消</button>' +
    '<button type="submit" class="primary" data-save disabled>创建</button></footer></form>';
  document.body.append(dialog);
  dialog.showModal();
  const form = dialog.querySelector('form'), nameInput = dialog.querySelector('input');
  const saveBtn = dialog.querySelector('[data-save]'), status = dialog.querySelector('[role=status]');
  const close = () => { if (dialog.open) dialog.close(); };
  ctx.signal.addEventListener('abort', close, { once: true });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.querySelector('[data-close]').onclick = close;
  dialog.querySelector('[data-cancel]').onclick = close;
  nameInput.oninput = () => { saveBtn.disabled = !nameInput.value.trim(); status.textContent = ''; };
  form.onsubmit = async event => {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name || saveBtn.disabled) return;
    saveBtn.disabled = true; status.textContent = '';
    try { await ctx.api('/v1/projects', { method: 'POST', body: { name } }); close(); await onCreated(); }
    catch (err) { status.textContent = describeError(err); saveBtn.disabled = !nameInput.value.trim(); }
  };
  nameInput.focus();
}

function renderThreadRow(item, activeId) {
  const title = item.title || '未命名对话';
  const rel = relativeTime(item.updatedAt || item.createdAt);
  return '<a class="wb-rail-thread" data-rail-thread="' + h(item.id) + '" data-active="' + String(item.id === activeId) +
    '" href="#chat/thread/' + path(item.id) + '" title="' + h(title) + '">' +
    '<span class="wb-rail-thread-title">' + h(title) + '</span>' +
    (rel ? '<time class="wb-rail-time">' + h(rel) + '</time>' : '') + '</a>';
}

export async function mountProjectRail(ctx, root, count) {
  const [{ preferences: appPrefs }, recent, projects, catalog] = await Promise.all([
    ctx.api('/v1/settings'),
    ctx.api('/v1/tasks?limit=5'),
    ctx.all('/v1/projects'),
    getCatalog(ctx),
  ]);
  if (!ctx.active()) return;

  const remember = appPrefs?.rememberConversations !== false;
  const sync = appPrefs?.syncAgentConversations === true;
  const store = createAgentStore(ctx, remember, sync, 'chat');
  let conversations = await store.list();
  if (!ctx.active()) return;

  const names = new Map(catalog.flatMap(p => p.capabilities.map(c => [c.id, cardTitle(c)])));
  const describe = t => ({ ...t, name: t.title || names.get(t.capabilityId) || t.capabilityId, detail: (taskStates[t.state] ?? t.state) + ' · ' + date(t.updatedAt) });
  const tasks = recent.items.map(describe);
  let activeId = ctx.args[0] === 'thread' && ctx.args[1] ? ctx.args[1] : '';
  if (!activeId && remember) {
    try { activeId = sessionStorage.getItem(agentSelectionKey(ctx)) || ''; } catch {}
  }

  function orderedThreads(list) {
    return [...list].filter(c => !c.archived)
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0));
  }

  async function loadFolderTasks(btn, container) {
    if (container.dataset.loaded === 'true') return;
    btn.disabled = true;
    try {
      const page = await ctx.api('/v1/tasks?groupProjectId=' + path(btn.dataset.expandProject) + '&limit=6');
      if (!ctx.active()) return;
      const rows = page.items.slice(0, 5).map(describe);
      const taskBox = container.querySelector('[data-group-task-list]');
      if (taskBox) {
        taskBox.innerHTML = rows.map(t => taskRow(t, t.name, true)).join('') +
          (rows.length ? '' : notice('暂无任务')) + link('查看分组任务', 'tasks/project/' + path(btn.dataset.expandProject));
        bindTaskRows(ctx, taskBox, rows, projects);
      }
      container.dataset.loaded = 'true';
    } catch (error) {
      const taskBox = container.querySelector('[data-group-task-list]');
      if (ctx.active() && taskBox) taskBox.textContent = error.message;
    } finally { btn.disabled = false; }
  }

  function render() {
    const pref = preferences(ctx);
    const manual = pref.sort === 'manual';
    const recentOpen = pref.recentOpen !== false;
    const groupsOpen = pref.groupsOpen !== false;
    const activeConv = conversations.filter(c => !c.archived);
    const ungrouped = orderedThreads(activeConv.filter(c => !c.projectId));
    count.textContent = String(activeConv.length || tasks.length);

    const recentBody = ungrouped.map(c => renderThreadRow(c, activeId)).join('') +
      tasks.map(t => taskRow(t, t.name, true)).join('') +
      (!ungrouped.length && !tasks.length ? '<div class="wb-rail-empty">暂无最近对话</div>' : '') +
      '<div data-record-toolbar></div>';

    const folderNodes = projectOrder(ctx, projects).map((p, i) => {
      const inGroup = orderedThreads(activeConv.filter(c => c.projectId === p.id));
      const autoExpand = inGroup.some(c => c.id === activeId);
      return '<section class="wb-rail-folder" data-project-row="' + h(p.id) + '">' +
        '<div class="record-group wb-rail-folder-row">' +
          '<button type="button" data-expand-project="' + h(p.id) + '" aria-expanded="' + String(autoExpand) + '">' +
          FOLDER_SVG + '<span class="wb-rail-folder-name">' + h(p.name) + '</span></button>' +
          '<a href="#chat/new/project/' + path(p.id) + '" title="新建任务" aria-label="在' + h(p.name) + '新建任务">＋</a>' +
          projectMenu(ctx, p) +
        '</div>' +
        (manual ? '<div class="record-actions"><button type="button" data-project-move="' + h(p.id) + '" data-delta="-1" ' + (i ? '' : 'disabled') + '>上移</button>' +
          '<button type="button" data-project-move="' + h(p.id) + '" data-delta="1" ' + (i === projects.length - 1 ? 'disabled' : '') + '>下移</button></div>' : '') +
        '<div class="wb-rail-folder-items" data-group-tasks' + (autoExpand ? '' : ' hidden') + '>' +
          '<div data-group-threads>' + inGroup.map(c => renderThreadRow(c, activeId)).join('') + '</div>' +
          '<div data-group-task-list></div>' +
        '</div></section>';
    }).join('');

    root.innerHTML =
      '<div class="wb-rail-section">' +
        '<div class="wb-rail-head"><button type="button" class="wb-rail-toggle" data-toggle-recent aria-expanded="' + String(recentOpen) + '"><span>最近</span>' + CHEVRON + '</button></div>' +
        '<div data-rail-recent' + (recentOpen ? '' : ' hidden') + '>' + recentBody + '</div>' +
      '</div>' +
      '<div class="wb-rail-section">' +
        '<div class="wb-rail-head wb-rail-groups-head">' +
          '<button type="button" class="wb-rail-toggle" data-toggle-groups aria-expanded="' + String(groupsOpen) + '"><span>分组</span>' + CHEVRON + '</button>' +
          '<div class="wb-rail-head-actions">' +
            (ctx.manager ? '<button type="button" class="wb-rail-ico" data-rail-create-group title="新建分组" aria-label="新建分组">' + FOLDER_PLUS_SVG + '</button>' : '') +
            '<button type="button" class="wb-rail-ico" data-rail-collapse-all title="折叠或展开全部分组" aria-label="折叠或展开全部分组">' + COLLAPSE_SVG + '</button>' +
            projectSorting(ctx) +
          '</div>' +
        '</div>' +
        '<div class="wb-rail-groups-body" data-groups-body' + (groupsOpen ? '' : ' hidden') + '>' +
          (folderNodes || '<div class="wb-rail-empty">暂无分组</div>') +
        '</div>' +
      '</div>';

    bindTaskRows(ctx, root.querySelector('[data-rail-recent]'), tasks, projects);
    root.querySelector('[data-toggle-recent]').onclick = e => {
      const next = e.currentTarget.getAttribute('aria-expanded') !== 'true';
      e.currentTarget.setAttribute('aria-expanded', String(next));
      root.querySelector('[data-rail-recent]').hidden = !next;
      savePrefs(ctx, { recentOpen: next });
    };
    root.querySelector('[data-toggle-groups]').onclick = e => {
      const next = e.currentTarget.getAttribute('aria-expanded') !== 'true';
      e.currentTarget.setAttribute('aria-expanded', String(next));
      root.querySelector('[data-groups-body]').hidden = !next;
      savePrefs(ctx, { groupsOpen: next });
    };
    root.querySelector('[data-rail-create-group]')?.addEventListener('click', () => {
      openCreateGroupModal(ctx, () => mountProjectRail(ctx, root, count));
    });
    root.querySelector('[data-rail-collapse-all]').onclick = () => {
      const btns = [...root.querySelectorAll('[data-expand-project]')];
      const anyOpen = btns.some(b => b.getAttribute('aria-expanded') === 'true');
      for (const btn of btns) {
        const box = btn.closest('section').querySelector('[data-group-tasks]');
        btn.setAttribute('aria-expanded', String(!anyOpen));
        box.hidden = anyOpen;
        if (!anyOpen) void loadFolderTasks(btn, box);
      }
    };
    root.querySelectorAll('[data-expand-project]').forEach(btn => {
      const container = btn.closest('section').querySelector('[data-group-tasks]');
      if (btn.getAttribute('aria-expanded') === 'true') void loadFolderTasks(btn, container);
      btn.onclick = async () => {
        const open = btn.getAttribute('aria-expanded') !== 'true';
        btn.setAttribute('aria-expanded', String(open));
        container.hidden = !open;
        if (open) await loadFolderTasks(btn, container);
      };
    });
  }

  render();
  bindProjectMenus(ctx, root);

  root.addEventListener('click', event => {
    const linkEl = event.target.closest('[data-rail-thread]');
    if (!linkEl) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (location.hash === '#chat' || location.hash.startsWith('#chat/new') || location.hash.startsWith('#chat/thread')) {
      event.preventDefault();
      document.dispatchEvent(new CustomEvent('studio-select-conversation', { detail: { id: linkEl.dataset.railThread } }));
    }
  }, { signal: ctx.signal });

  document.addEventListener('studio-conversations-changed', event => {
    if (!ctx.active() || event.detail?.assistant) return;
    if (Array.isArray(event.detail.entries)) conversations = event.detail.entries;
    if (event.detail.activeId) activeId = event.detail.activeId;
    render();
  }, { signal: ctx.signal });

  document.addEventListener('studio-active-conversation', event => {
    if (!ctx.active() || event.detail?.assistant) return;
    activeId = event.detail.activeId || '';
    for (const el of root.querySelectorAll('[data-rail-thread]')) {
      const active = el.dataset.railThread === activeId;
      el.dataset.active = String(active);
      if (active) {
        const sec = el.closest('[data-project-row]');
        const btn = sec?.querySelector('[data-expand-project]');
        const box = sec?.querySelector('[data-group-tasks]');
        if (btn && box && box.hidden) {
          btn.setAttribute('aria-expanded', 'true');
          box.hidden = false;
        }
      }
    }
  }, { signal: ctx.signal });
}
