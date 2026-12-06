import { bindTaskRows, selectingTasks, taskRow } from './live-task-management.js';
import { cardTitle, platforms } from './live-task-fields.js';
import { getCatalog } from './live-catalog.js';
import { action, date, h, heading, item, link, list, notice, panel, path } from './live-ui.js';
import { bindCsShopsPanel, csShopsPane } from './cs-shops-panel.js';
import { platformLabel } from './desk-shops.js';
import { workbenchLabels } from './studio-nav-labels.js';

export const states = { queued:'排队中', running:'执行中', succeeded:'成功', failed:'失败', cancelled:'已取消',
  pending:'待派发', submitted:'已派发' };
export const pending = v => v.state === 'queued' || v.state === 'running';
const getManagersShops = async ctx => ctx.manager ? (await ctx.api('/v1/shops')).items : [];


export async function tasks(ctx) {
  const [id, filter, pageNumber] = ctx.args;
  if (id && !['state','archived','project'].includes(id)) {
    const { taskDetails } = await import('./live-task-details.js');
    if (ctx.active()) await taskDetails(ctx, id);
    return;
  }
  const allowed=['queued','running','succeeded','failed','cancelled'];
  const archived = id==='archived', project = id==='project' ? filter : null;
  const state = !project && allowed.includes(filter) ? filter : 'all';
  const page = /^\d{1,6}$/.test(pageNumber ?? '') ? Math.min(Number(pageNumber), 25000) : 0;
  const pageSize = 40;
  const query = new URLSearchParams({limit: String(pageSize + 1), offset: String(page * pageSize)});
  if (state !== 'all') query.set('state', state);
  if (archived) query.set('archived','true');
  if (project) query.set('groupProjectId',project);
  const endpoint = '/v1/tasks?' + query;
  const choices='<div class="live-row">'+link('全部任务','tasks')+allowed.map(k=>link(states[k],'tasks/state/'+k)).join('')+
    link('已归档','tasks/archived')+link('项目分组','projects')+'</div>';
  const [result, plugins, projects] = await Promise.all([ctx.api(endpoint),getCatalog(ctx),ctx.all('/v1/projects?state=all')]);
  const items = result.items.slice(0, pageSize);
  const pageRoute = project ? 'tasks/project/'+path(project)+'/' : 'tasks/'+(archived?'archived/':'state/')+state+'/';
  const pagination = '<div class="live-row">' +
    (page ? link('上一页', pageRoute + (page - 1)) : '') +
    (page < 25000 && result.items.length > pageSize ? link('下一页', pageRoute + (page + 1)) : '') + '</div>';
  const names = new Map(plugins.flatMap(plugin => plugin.capabilities.map(capability => [capability.id, cardTitle(capability)])));
  if (!ctx.active()) return;
  const records=items.map(task=>({...task,name:task.title||names.get(task.capabilityId)||task.capabilityId,
    detail:(states[task.state]??task.state)+' · '+date(task.createdAt)}));
  const projectName=projects.find(p=>p.id===project)?.name;
  ctx.html(heading(archived?'已归档任务':workbenchLabels.tasks) + choices +
    '<section class="card live-panel record-page" data-task-pane><div class="record-actions"><h2>'+h(projectName||'当前工作区任务')+'</h2>'+
    action('批量管理','record-enter')+'</div>'+list(records,task=>taskRow(task,task.name),'当前条件下没有任务。')+
    '<div data-record-toolbar></div>'+pagination+'</section>');
  bindTaskRows(ctx,document.querySelector('[data-task-pane]'),records,projects);
  const snapshot = data => data.items.map(task => task.id + task.state).join(',');
  if (items.some(pending)) watch(ctx, endpoint, snapshot, snapshot(result));
}

export function watch(ctx, endpoint, snapshot, original, onUpdate) {
  if (!ctx.active()) return;
  const check = async () => {
    if (!ctx.active()) return;
    try {
      const data = await ctx.api(endpoint);
      if (snapshot(data) !== original && !selectingTasks(ctx) && !document.querySelector('[data-pending],dialog[open],.record-menu[open]')) { ctx.reload(); return; }
      if (ctx.active()) onUpdate?.(data);
    } catch (error) { if (ctx.active()) ctx.notify(error.message, 'error'); }
    if (ctx.active()) timer = setTimeout(check, 2500);
  };
  let timer = setTimeout(check, 2500);
  ctx.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
}

export { schedules } from './live-schedule-list.js';

export async function shops(ctx) {
  const [plugins, shops] = await Promise.all([getCatalog(ctx), getManagersShops(ctx)]);
  const plugin = plugins.find(entry => entry.id === 'operations');
  const legacy = panel('工作区已授权店铺', !ctx.manager ? notice('需要工作区管理员权限。') :
    list(shops, shop => item(shop.name, platforms[shop.platform]+' · '+(shop.authorizedUntil?(Date.parse(shop.authorizedUntil)<=Date.now()?'授权已到期 · ':'授权至 ')+date(shop.authorizedUntil):'未登记到期日'),
      shop.capabilities.map(id => link(plugin?.capabilities.find(cap => cap.id === id)?.name ?? id, 'create/operations/' + id)).join(' ')),
    '当前工作区暂未配置旧版通道店铺档案。'));
  ctx.html(heading('店铺管理') +
    (ctx.manager ? csShopsPane() : notice('三平台店铺连接由工作区管理员管理。')) +
    legacy +
    '<div class="scene-related">' +
    (ctx.manager ? link(platformLabel('commerce', shops), 'commerce') : '') +
    link('AI 客服接待台', 'customer/live') +
    link('商品草稿', 'drafts') +
    '</div>');
  if (ctx.manager) bindCsShopsPanel(ctx);
}
