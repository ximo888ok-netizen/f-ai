import { cardTitle, platforms } from './live-task-fields.js';
import { getCatalog } from './live-catalog.js';
import { action, date, h, heading, item, link, list, notice, panel, path } from './live-ui.js';
import { platformLabel } from './desk-shops.js';
import { workbenchLabels } from './studio-nav-labels.js';

export const states = { queued:'排队中', running:'执行中', succeeded:'成功', failed:'失败', cancelled:'已取消',
  pending:'待派发', submitted:'已派发' };
export const pending = v => v.state === 'queued' || v.state === 'running';
const getManagersShops = async ctx => ctx.manager ? (await ctx.api('/v1/shops')).items : [];
const taskRoute = id => 'tasks/' + id;
const stateLine = (state, details) => '<p class="live-muted"><span class="task-state-dot" data-state="' +
  h(state) + '">' + h(states[state] ?? state) + '</span> · ' + h(details) + '</p>';

export async function tasks(ctx) {
  const [id, filter, pageNumber] = ctx.args;
  if (id && id !== 'state') {
    const { taskDetails } = await import('./live-task-details.js');
    if (ctx.active()) await taskDetails(ctx, id);
    return;
  }
  const allowed=['queued','running','succeeded','failed','cancelled'];
  const state = allowed.includes(filter) ? filter : 'all';
  const page = /^\d{1,6}$/.test(pageNumber ?? '') ? Math.min(Number(pageNumber), 25000) : 0;
  const pageSize = 40;
  const query = new URLSearchParams({limit: String(pageSize + 1), offset: String(page * pageSize)});
  if (state !== 'all') query.set('state', state);
  const endpoint = '/v1/tasks?' + query;
  const choices='<div class="live-row">'+link('全部任务','tasks')+allowed.map(k=>link(states[k],'tasks/state/'+k)).join('')+'</div>';
  const [result, plugins] = await Promise.all([ctx.api(endpoint), getCatalog(ctx)]);
  const items = result.items.slice(0, pageSize);
  const pageRoute = 'tasks/state/' + state + '/';
  const pagination = '<div class="live-row">' +
    (page ? link('上一页', pageRoute + (page - 1)) : '') +
    (page < 25000 && result.items.length > pageSize ? link('下一页', pageRoute + (page + 1)) : '') + '</div>';
  const names = new Map(plugins.flatMap(plugin => plugin.capabilities.map(capability => [capability.id, cardTitle(capability)])));
  ctx.html(heading(workbenchLabels.tasks) + choices + panel('当前工作区任务', list(items, task => item(names.get(task.capabilityId) ?? task.capabilityId,
    '', stateLine(task.state, date(task.createdAt)) + link('查看任务', taskRoute(task.id)))) + pagination));
  const snapshot = data => data.items.map(task => task.id + task.state).join(',');
  if (items.some(pending)) watch(ctx, endpoint, snapshot, snapshot(result));
}

export function watch(ctx, endpoint, snapshot, original, onUpdate) {
  if (!ctx.active()) return;
  const check = async () => {
    if (!ctx.active()) return;
    try {
      const data = await ctx.api(endpoint);
      if (snapshot(data) !== original && !document.querySelector('[data-pending]')) { ctx.reload(); return; }
      if (ctx.active()) onUpdate?.(data);
    } catch (error) { if (ctx.active()) ctx.notify(error.message, 'error'); }
    if (ctx.active()) timer = setTimeout(check, 2500);
  };
  let timer = setTimeout(check, 2500);
  ctx.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

export async function schedules(ctx) {
  const records = await ctx.all('/v1/schedules');
  ctx.html(heading('定时任务', '在创作表单选择定时运行时间即可创建计划。') + panel('执行计划', list(records, schedule =>
    item(schedule.request.capabilityId, '', stateLine(schedule.state, date(schedule.runAt) + (schedule.errorCode ? ' · ' + schedule.errorCode : '')) +
      (schedule.state === 'pending' ? action('取消计划', 'cancel-schedule', schedule.id) : '') +
      (schedule.taskId ? link('查看任务', taskRoute(schedule.taskId)) : '')))) + link('创建定时任务', 'create'));
  ctx.click('cancel-schedule', async id => { await ctx.api('/v1/schedules/' + path(id) + '/cancel', { method: 'POST' }); ctx.reload(); });
  if (records.some(record => record.state === 'pending')) watch(ctx, '/v1/schedules?limit=100',
    data => data.items.map(record => record.id + record.state).join(','), records.slice(0, 100).map(record => record.id + record.state).join(','));
}

export async function shops(ctx) {
  const [plugins, shops] = await Promise.all([getCatalog(ctx), getManagersShops(ctx)]);
  const plugin = plugins.find(entry => entry.id === 'operations');
  ctx.html(heading('店铺运营') + (ctx.manager ? link(platformLabel('commerce', shops), 'commerce') : '') + link(platformLabel('drafts', shops), 'drafts') + panel('已授权店铺', !ctx.manager ? notice('需要工作区管理员权限。') :
    list(shops, shop => item(shop.name, platforms[shop.platform]+' · '+(shop.authorizedUntil?(Date.parse(shop.authorizedUntil)<=Date.now()?'授权已到期 · ':'授权至 ')+date(shop.authorizedUntil):'未登记到期日'),
      shop.capabilities.map(id => link(plugin?.capabilities.find(cap => cap.id === id)?.name ?? id, 'create/operations/' + id)).join(' ')),
    '当前工作区没有已绑定的店铺。')) + link('查看运营能力', 'create/operations'));
}
