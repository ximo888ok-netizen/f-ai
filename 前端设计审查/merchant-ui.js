import { action, date, h, heading, item, list, panel } from './live-ui.js';
import { auditActions } from './admin-workspace.js';

export const roleNames = { owner: '企业所有者', admin: '企业管理员', member: '普通成员' };
export const merchantGroups = [
  ['工作台', ['overview', 'workbench', 'activity', 'schedules']],
  ['生产与资源', ['models', 'features', 'knowledge', 'library', 'copy-review', 'rights']],
  ['店铺经营', ['shops', 'products', 'draft-reviews', 'commerce', 'roi', 'customer', 'feishu']],
  ['企业管理', ['members', 'projects', 'credits', 'connections', 'feedback', 'audit']],
];
export const merchantIcons = {
  overview:'operations', workbench:'desk', activity:'tasks', schedules:'tasks', models:'connections', credits:'lines',
  knowledge:'book', library:'capabilities', 'copy-review':'document', rights:'document', shops:'products',
  'draft-reviews':'document', commerce:'operations', roi:'operations', customer:'service', feishu:'service',
  projects:'data', feedback:'service', audit:'tasks',
};
const statusTone = { active: 'success', suspended: 'warning', pending: 'progress', reachable: 'success', failed: 'error' };
const statusText = {
  active: '启用', suspended: '已停用', pending: '待接受', accepted: '已接受', revoked: '已撤回', expired: '已过期',
  unverified: '待验证', reachable: '连接检查通过', failed: '连接检查失败',
};
export const badge = status => '<span class="tag" data-tone="' + (statusTone[status] ?? 'neutral') + '">' + h(statusText[status] ?? status) + '</span>';
export const rowActions = (...items) => '<div class="merchant-actions">' + items.join('') + '</div>';
export const formShortcut = (label, formName) =>
  '<button type="button" class="smallbtn" data-focus-form="' + h(formName) + '">' + h(label) + '</button>';

export function bindFormShortcuts(main) {
  main.addEventListener('click', event => {
    const trigger = event.target.closest('[data-focus-form]');
    if (!trigger) return;
    const form = main.querySelector('[data-form="' + CSS.escape(trigger.dataset.focusForm) + '"]');
    form?.querySelector('input:not([type=hidden]):not(:disabled),select:not(:disabled),textarea:not(:disabled)')?.focus();
  });
}

export function showFormError(form, detail) {
  const message = document.createElement('p');
  message.className = 'live-error';
  message.dataset.merchantFormError = '';
  message.setAttribute('role','alert');
  message.textContent = detail;
  form.append(message);
}

export function labelScrollableTables(main) {
  for (const frame of main.querySelectorAll('.adm-table-wrap')) {
    frame.tabIndex = 0;
    frame.setAttribute('role','region');
    frame.setAttribute('aria-label',frame.closest('.adm-panel')?.querySelector('h2')?.textContent || '数据表');
  }
}

export function sectionTitle(title, detail, controls = '') {
  return '<div class="merchant-heading">' + heading(title, detail) +
    (controls ? '<div class="merchant-heading-tools">' + controls + '</div>' : '') + '</div>';
}

export function filterActions(title, reset, applied) {
  return '<div class="merchant-filter-actions"><button class="smallbtn" type="submit">' + h(title) + '</button>' +
    (applied ? action('清除筛选', reset) : '') + '</div>';
}

export function table(label, headers, items, render, empty = '暂无记录。') {
  if (!items.length) return '<p class="live-muted merchant-empty" role="status">' + h(empty) + '</p>';
  return '<div class="ui-table-scroll" role="region" tabindex="0" aria-label="' + h(label) + '"><table class="live-table merchant-table"><thead><tr>' +
    headers.map(column => '<th scope="col">' + h(column) + '</th>').join('') +
    '</tr></thead><tbody>' + items.map(value => '<tr>' + render(value).map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}

export async function listPage(ctx, endpoint, offset, filters = {}) {
  const limit = 25;
  const query = new URLSearchParams({ limit: limit + 1, offset });
  for (const [key,value] of Object.entries(filters)) if (value) query.set(key,value);
  const {items} = await ctx.api(endpoint + '?' + query);
  return {items:items.slice(0,limit), hasMore:items.length > limit, offset, limit};
}

export function paging({offset, limit, hasMore, items}, control = 'page') {
  if (!offset && !hasMore) return '';
  return '<div class="merchant-page-nav">' +
    (offset > 0 ? action('上一页', control, Math.max(0, offset - limit)) : '') +
    (hasMore ? action('下一页', control, offset + limit) : '') +
    (items.length ? '<small>第 ' + (offset + 1) + '–' + (offset + items.length) + ' 条</small>' : '') + '</div>';
}

export function logs(items, next) {
  return panel('操作记录', list(items, event => item(auditActions[event.action] ?? event.action,
    date(event.occurredAt) + ' · 操作者 ' + event.actorName,
    '<details><summary>查看详情</summary><p class="live-muted">操作 ' + h(event.action) + ' · 对象 ' + h(event.targetId) + ' · 请求 ' + h(event.requestId) +
      '</p><pre class="live-result">' + h(JSON.stringify(event.detail, null, 2)) + '</pre></details>'), '暂无操作记录。') + next);
}
