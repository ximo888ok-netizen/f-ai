import { getCatalog } from './live-catalog.js';
import { cardTitle } from './live-task-fields.js';
import { confirmDialog, date, h, link, notice, path, select } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { scheduleEditor } from './live-schedule-editor.js';

const sourceNames = { all: '全部来源', local: '本地', project: '项目', cloud: '云端' };
const stateNames = { all: '全部', pending: '进行中', paused: '已暂停', submitted: '已派发', cancelled: '已取消', failed: '派发失败' };
const coreStates = new Set(['all', 'pending', 'paused']);
const stateOf = s => (s.state === 'pending' && s.paused ? 'paused' : s.state);
const pageSize = 24;
const compactDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const iconPaths = {
  filter: '<path d="M3 5h18l-7 8v5l-4 2v-7z"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 8.5a7 7 0 0 1 12-2l2.5 3M4 14l2.5 3a7 7 0 0 0 12-2"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  cloud: '<path d="M6 18h12a4 4 0 1 0-.5-8 6 6 0 0 0-11.5-1A4.5 4.5 0 0 0 6 18Z"/>',
};
const icon = name => (iconPaths[name] ? '<svg class="studio-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + iconPaths[name] + '</svg>' : studioIcon(name));

function frequency(r) {
  if (!r) return '单次';
  if (r.kind === 'daily') return '每天';
  if (r.kind === 'weekly') return '每周';
  return r.minutes % 60 === 0 ? '每 ' + r.minutes / 60 + ' 小时' : '每 ' + r.minutes + ' 分钟';
}

function summaryText(request) {
  const p = request.parameters ?? {};
  const last = p.messages?.findLast(m => m.role === 'user')?.content;
  const prompt = Array.isArray(last) ? last.filter(part => part.type === 'text').map(part => part.text).join(' ') : last;
  const text = [prompt, p.prompt, p.instructions, p.content, p.product, p.query, p.input, p.description].find(t => typeof t === 'string' && t.trim());
  if (text) return text.trim().replace(/\s+/g, ' ').slice(0, 280);
  return p.assetIds?.length ? p.assetIds.length + ' 份关联素材' : '';
}

function rowAction(label, glyph, attr, value, isLink = false) {
  const tag = isLink ? 'a' : 'button';
  return '<' + tag + (isLink ? '' : ' type="button"') + ' ' + attr + '="' + h(value) + '" aria-label="' + h(label) + '" title="' + h(label) + '">' + icon(glyph) + '</' + tag + '>';
}

function card(entry, batch, selected) {
  const { record: r, title, source, summary } = entry, state = stateOf(r);
  const check = batch ? '<input type="checkbox" data-schedule-select="' + h(r.id) + '" aria-label="选择 ' + h(title) + '"' + (selected.has(r.id) ? ' checked' : '') + '>' : '';
  const actions = (r.state === 'pending' ? rowAction('编辑', 'copywriting', 'href', '#schedules/edit/' + path(r.id), true) + rowAction('取消计划', 'stop', 'data-cancel-schedule', r.id) : '') +
    (r.taskId || r.lastTaskId ? rowAction('查看任务', 'arrow', 'href', '#tasks/' + path(r.taskId || r.lastTaskId), true) : '');
  const toggle = r.state === 'pending' ? `<button type="button" class="wb-switch" role="switch" aria-checked="${!r.paused}" data-toggle-schedule="${h(r.id)}" aria-label="${r.paused ? '恢复' : '暂停'}" title="${r.paused ? '恢复' : '暂停'}"><span class="wb-switch-thumb"></span></button>` : '';
  return `<article class="schedule-card wb-schedule-card" data-plan-state="${state}" data-selected="${selected.has(r.id)}">` +
    `<div class="schedule-card-heading">${check}<h2>${h(title)}</h2>` +
    (!batch ? `${actions ? `<div class="schedule-row-actions">${actions}</div>` : ''}${toggle}` : '') +
    `</div><div class="schedule-card-body">${summary ? '<p>' + h(summary) + '</p>' : ''}${r.errorCode ? notice(r.errorCode) : ''}</div>` +
    `<div class="schedule-card-meta"><span class="schedule-when" title="${h(date(r.runAt))}">${icon('clock')}${h(frequency(r.recurrence))} <time datetime="${h(r.runAt)}">${h(compactDate.format(new Date(r.runAt)))}</time> · ${h(source)}</span>` +
    `<span class="schedule-status">${h(stateNames[state])}</span></div></article>`;
}

export async function schedules(ctx) {
  const [view, id] = ctx.args;
  if (view === 'edit') {
    const entry = await ctx.api('/v1/schedules/' + path(id));
    return scheduleEditor(ctx, entry, entry.request.projectId);
  }
  const projectId = id && id !== 'all' ? id : null;
  if (view === 'new') return scheduleEditor(ctx, null, projectId);
  const [records, projects, catalog] = await Promise.all([ctx.all('/v1/schedules'), ctx.all('/v1/projects?state=all'), getCatalog(ctx)]);
  if (!ctx.active()) return;
  const names = new Map(catalog.flatMap(plugin => plugin.capabilities.map(c => [c.id, cardTitle(c)])));
  const projectNames = new Map(projects.map(p => [p.id, p.name]));
  const group = view === 'project' ? projectId : null;
  if (group && !projectNames.has(group)) throw new Error('项目不存在或当前账号无权访问。');
  const asEntries = items => items.filter(r => !group || r.request.projectId === group).map(record => ({
    record, title: record.title || names.get(record.request.capabilityId) || record.request.capabilityId,
    source: projectNames.get(record.request.projectId) ?? sourceNames[record.source], summary: summaryText(record.request),
  }));
  let entries = asEntries(records);
  const create = 'schedules/new' + (group ? '/' + path(group) : '');
  const projectNav = group ? '<nav class="schedule-project-nav" aria-label="项目导航">' + link('全部计划', 'schedules') + '<span aria-hidden="true">/</span>' + link(projectNames.get(group), 'projects/' + path(group)) + '</nav>' : '';
  ctx.html('<section class="schedule-board wb-schedule-board" data-schedule-pane>' + projectNav + '<div class="schedule-heading"><h1>定时任务</h1>' +
    '<div class="schedule-tools"><label class="schedule-search">' + icon('search') + '<input name="scheduleQuery" aria-label="搜索计划" type="search" maxlength="160" placeholder="搜索"></label>' +
    '<label class="schedule-source">' + icon('filter') + select('scheduleSource', Object.entries(sourceNames), 'all', 'aria-label="筛选来源"') + '</label>' +
    rowAction('刷新', 'refresh', 'data-schedule-refresh', '') + '<button type="button" class="schedule-manage" data-schedule-manage aria-pressed="false">' + icon('tasks') + '<span>批量管理</span></button>' +
    '<a class="schedule-create btn btn-primary" aria-label="创建定时任务" href="#' + create + '">' + icon('plus') + '新建</a></div></div>' +
    '<nav class="schedule-states" aria-label="按运行状态筛选">' + Object.entries(stateNames).map(([k, v]) =>
      '<button type="button" data-schedule-state="' + k + '" aria-controls="schedule-cards">' + h(v) + ' (<span>0</span>)</button>').join('') + '</nav>' +
    '<div id="schedule-cards" data-schedule-results></div><nav class="schedule-pages" data-schedule-pages hidden aria-label="计划分页">' +
    '<button type="button" data-step="-1">上一页</button><span aria-live="polite"></span><button type="button" data-step="1">下一页</button></nav>' +
    '<div class="schedule-batch" data-schedule-batch hidden><label><input type="checkbox" data-schedule-all> 全选本页</label>' +
    '<span aria-live="polite" data-selected-count></span><button type="button" data-schedule-remove>删除</button></div></section>');
  const pane = document.querySelector('[data-schedule-pane]'), search = pane.querySelector('[name=scheduleQuery]'), source = pane.querySelector('[name=scheduleSource]');
  const batchBar = pane.querySelector('[data-schedule-batch]'), all = batchBar.querySelector('input'), manage = pane.querySelector('[data-schedule-manage]');
  const pages = pane.querySelector('[data-schedule-pages]'), selected = new Set();
  let state = 'all', page = 0, batch = false, shown = [];
  function syncSelection() {
    for (const box of pane.querySelectorAll('[data-schedule-select]')) {
      box.checked = selected.has(box.dataset.scheduleSelect);
      box.closest('article').dataset.selected = String(box.checked);
    }
    const count = shown.filter(e => selected.has(e.record.id)).length;
    all.checked = count > 0 && count === shown.length; all.indeterminate = count > 0 && count < shown.length; all.disabled = !shown.length;
    batchBar.querySelector('[data-selected-count]').textContent = '已选中 ' + selected.size + ' 项';
    batchBar.querySelector('[data-schedule-remove]').disabled = !selected.size;
  }
  function display() {
    const query = search.value.trim().toLocaleLowerCase();
    const searched = entries.filter(e => !query || [e.title, e.source, e.record.request.capabilityId, e.summary].join(' ').toLocaleLowerCase().includes(query));
    for (const option of source.options) {
      const count = searched.filter(e => option.value === 'all' || option.value === e.record.source).length;
      option.textContent = sourceNames[option.value] + ' (' + count + ')';
    }
    const fromSource = searched.filter(e => source.value === 'all' || source.value === e.record.source);
    const filtered = fromSource.filter(e => state === 'all' || stateOf(e.record) === state);
    for (const tab of pane.querySelectorAll('[data-schedule-state]')) {
      const key = tab.dataset.scheduleState;
      const cnt = key === 'all' ? fromSource.length : fromSource.filter(e => stateOf(e.record) === key).length;
      tab.hidden = !coreStates.has(key) && cnt === 0 && key !== state;
      tab.setAttribute('aria-pressed', String(key === state));
      tab.querySelector('span').textContent = String(cnt);
    }
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.max(0, Math.min(page, totalPages - 1));
    shown = filtered.slice(page * pageSize, (page + 1) * pageSize);
    pages.hidden = totalPages === 1; pages.querySelector('span').textContent = (page + 1) + ' / ' + totalPages;
    pages.firstElementChild.disabled = page === 0; pages.lastElementChild.disabled = page === totalPages - 1;
    pane.querySelector('[data-schedule-results]').innerHTML = shown.length ? shown.map(e => card(e, batch, selected)).join('') :
      '<div class="schedule-empty">' + icon('clock') + '<p>' + (entries.length ? '没有匹配的定时任务。' : '暂无定时任务。') + '</p>' +
      (!entries.length ? link('创建定时任务', create) : '<button type="button" data-reset-schedule>清除筛选</button>') + '</div>';
    batchBar.hidden = !batch;
    manage.setAttribute('aria-pressed', String(batch)); manage.querySelector('span').textContent = batch ? '退出批量管理' : '批量管理';
    syncSelection();
    ctx.click('toggle-schedule', async rid => {
      const { record } = shown.find(e => e.record.id === rid);
      await ctx.api('/v1/schedules/' + path(rid) + '/pause', { method: 'POST', body: { paused: !record.paused, revision: record.revision } });
      ctx.reload();
    });
    ctx.click('cancel-schedule', async rid => { await ctx.api('/v1/schedules/' + path(rid) + '/cancel', { method: 'POST' }); ctx.reload(); });
    ctx.click('reset-schedule', () => { search.value = ''; source.value = 'all'; state = 'all'; page = 0; display(); search.focus(); });
  }
  pane.addEventListener('change', e => {
    if (e.target === source) { page = 0; display(); return; }
    const ids = e.target === all ? shown.map(e => e.record.id) : e.target.matches('[data-schedule-select]') ? [e.target.dataset.scheduleSelect] : [];
    if (e.target.checked && new Set([...selected, ...ids]).size > 100) ctx.notify('每次最多选择 100 项。', 'error');
    else for (const rid of ids) if (e.target.checked) selected.add(rid); else selected.delete(rid);
    syncSelection();
  });
  search.addEventListener('input', () => { page = 0; display(); });
  ctx.click('schedule-state', value => { state = value; page = 0; display(); });
  pages.addEventListener('click', event => { const btn = event.target.closest('[data-step]'); if (btn) { page += Number(btn.dataset.step); display(); } });
  ctx.click('schedule-manage', () => { batch = !batch; selected.clear(); display(); });
  ctx.click('schedule-refresh', () => ctx.reload());
  ctx.click('schedule-remove', async () => {
    if (!await confirmDialog('删除定时任务', '删除选中的 ' + selected.size + ' 项计划，并停止今后的派发？', '删除', '取消', { focusCancel: true })) return;
    await ctx.api('/v1/schedules/delete', { method: 'POST', body: { ids: [...selected] } }); ctx.reload();
  });
  display();
  const snapshot = items => items.map(r => r.id + ':' + r.revision).join(',');
  let previous = snapshot(records), timer;
  async function poll() {
    try {
      const next = await ctx.all('/v1/schedules');
      if (!ctx.active()) return;
      const current = snapshot(next);
      if (current !== previous) {
        previous = current; entries = asEntries(next);
        const ids = new Set(entries.map(e => e.record.id));
        for (const rid of selected) if (!ids.has(rid)) selected.delete(rid);
        display();
      }
    } catch (error) { if (ctx.active()) ctx.notify(error.message, 'error'); }
    if (ctx.active() && entries.some(e => stateOf(e.record) === 'pending')) timer = setTimeout(poll, 5000);
  }
  if (entries.some(e => stateOf(e.record) === 'pending')) timer = setTimeout(poll, 5000);
  ctx.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}
