import { workbenchLabels } from './studio-nav-labels.js';
import { auditActions } from './admin-workspace.js';
import { cardTitle } from './live-task-fields.js';
import { date, field, h, input, notice, panel, select } from './live-ui.js';
import { table } from './merchant-ui.js';

const states = { queued: '排队中', running: '执行中', succeeded: '成功', failed: '失败', cancelled: '已取消',
  opening: '接通中', active: '通话中', closing: '正在结束', closed: '已结束' };
const tones = { succeeded: 'success', failed: 'error', running: 'progress', active: 'progress' };
const noModel = { local: '本地处理', gateway: '网关执行（模型未记录）' };
const operations = { credit: '充入', transfer_in: '转入', transfer_out: '转出', reserve: '预占', settle: '结算', release: '释放' };
const scopes = { workspace: '工作区', identity: '账号与成员' };
const actionNames = { ...auditActions, 'platform.feature-availability': '变更平台功能管控' };
const taskPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const taskId = new RegExp('^' + taskPattern + '$');
const code = value => '<code class="platform-id">' + h(value) + '</code>';

function dayBoundary(value, nextDay = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return null;
  const time = new Date(value + 'T00:00:00');
  if (Number.isNaN(+time)) return null;
  if (nextDay) time.setDate(time.getDate() + 1);
  return time.toISOString();
}

function taskCells(task, pluginNames) {
  const billing = [[task.reserved, '冻结中'], [task.settled, '已扣'], [task.released, '已解冻']]
    .filter(([value]) => value > 0).map(([value, text]) => text + ' ' + h(value)).join('<br>');
  const stages = task.execution === 'voice-turn' && task.modelIds.length === 3 ? ['转写', '对话', '合成'] : [];
  const models = task.modelIds.map((id, index) => (stages[index] ? stages[index] + ' · ' : '') + h(id)).join('<br>');
  return [
    '<strong>' + h(cardTitle({ name: task.capabilityName })) + '</strong>' + notice(pluginNames.get(task.pluginId) ?? task.pluginId) + code(task.id),
    h(task.memberName),
    '<span class="tag" data-tone="' + (tones[task.state] ?? 'neutral') + '">' + h(states[task.state] ?? task.state) + '</span>' +
      (task.errorCode ? code(task.errorCode) : ''),
    models || h(noModel[task.execution] ?? '未记录'), billing || '无积分流水',
    h(date(task.createdAt)) + (task.updatedAt ? notice('更新于 ' + date(task.updatedAt)) : ''),
  ];
}

function activityFilter(ctx, plugins, baseRoute) {
  const control = (name, attrs) => input(name, attrs + ' value="' + h(ctx.search.get(name)) + '"');
  const applied = ['taskId', 'member', 'state', 'pluginId', 'modelId', 'start', 'end'].some(key => ctx.search.has(key));
  return '<form class="live-form merchant-filter platform-filter" data-form="activity-filter">' +
    field('任务编号', control('taskId', 'type="search" maxlength="36" pattern="' + taskPattern + '" title="输入完整任务编号"')) +
    field('状态', select('state', [['', '全部状态'], ...Object.entries(states)], ctx.search.get('state'))) +
    field('功能分类', select('pluginId', [['', '全部分类'], ...plugins.map(item => [item.id, item.name])], ctx.search.get('pluginId'))) +
    field('模型标识', control('modelId', 'maxlength="256"')) + field('成员姓名', control('member', 'maxlength="100"')) +
    field('提交日期起', control('start', 'type="date"')) + field('提交日期止', control('end', 'type="date"')) +
    '<div class="merchant-filter-actions"><button class="primary" type="submit">筛选</button>' +
    (applied ? ctx.link('清除筛选', baseRoute + '/activity') : '') + '</div></form>';
}

export async function activityPanel(ctx, endpoint, _data, baseRoute) {
  const params = new URLSearchParams({ limit: ctx.pageSize, offset: ctx.offset });
  for (const key of ['taskId', 'member', 'state', 'pluginId', 'modelId']) {
    const value = ctx.search.get(key);
    if (value) params.set(key, value);
  }
  const from = dayBoundary(ctx.search.get('start'));
  const until = dayBoundary(ctx.search.get('end'), true);
  if (from) params.set('from', from);
  if (until) params.set('until', until);
  const { items, totals, plugins } = await ctx.api(endpoint + '/activity?' + params);
  const names = new Map(plugins.map(plugin => [plugin.id, plugin.name]));
  const summary = '<dl class="platform-usage-summary">' + [
    ['任务或会话', totals.count], ['已扣积分', totals.settled], ['冻结积分', totals.reserved], ['已释放积分', totals.released],
  ].map(([label, count]) => '<div><dt>' + h(label) + '</dt><dd>' + h(count) + '</dd></div>').join('') + '</dl>';
  const list = table('任务与语音会话明细', ['功能与编号', '成员', '状态', '模型', '积分', '提交时间'], items,
    task => taskCells(task, names), '当前条件下没有任务或实时语音记录。');
  const hasMore = BigInt(ctx.offset + ctx.pageSize) < BigInt(totals.count);
  return {
    body: panel(workbenchLabels.tasks, activityFilter(ctx, plugins, baseRoute) + summary + list + ctx.paging({ items, hasMore })),
    bind() {
      const form = ctx.main.querySelector('[data-form="activity-filter"]');
      const end = form.elements.end;
      form.addEventListener('input', () => end.setCustomValidity(''));
      form.addEventListener('submit', event => {
        event.preventDefault();
        const start = form.elements.start.value;
        if (start && end.value && start > end.value) {
          end.setCustomValidity('结束日期应等于或晚于开始日期。');
          end.reportValidity();
          return;
        }
        ctx.filters(form);
      });
    },
  };
}

export async function ledgerPanel(ctx, endpoint, _data, baseRoute) {
  const params = new URLSearchParams({ limit: ctx.pageSize, offset: ctx.offset });
  const page = await ctx.api(endpoint + '/ledger?' + params);
  const list = table('积分流水', ['时间与编号', '账号编号', '操作', '积分', '流水后余额', '业务参考'], page.items, entry => [
    h(date(entry.createdAt)) + code(entry.id), code(entry.accountId), h(operations[entry.operation] ?? entry.operation),
    h(entry.amount), h(entry.balance), code(entry.reference) + (taskId.test(entry.reference) && ['reserve', 'settle', 'release'].includes(entry.operation)
      ? ctx.link('查看任务', baseRoute + '/activity?taskId=' + entry.reference) : ''),
  ], '该工作区暂无积分流水。');
  return { body: panel('积分流水', list + ctx.paging(page)) };
}

export async function auditPanel(ctx, endpoint, _data, baseRoute) {
  const params = new URLSearchParams({ limit: ctx.pageSize });
  const beforeAt = ctx.search.get('beforeAt');
  const beforeId = ctx.search.get('beforeId');
  if (beforeAt && beforeId) {
    params.set('beforeAt', beforeAt);
    params.set('beforeId', beforeId);
  }
  const { items, hasMore } = await ctx.api(endpoint + '/audit?' + params);
  const entries = table('操作审计', ['时间', '操作', '操作者', '作用范围', '对象编号', '理由'], items, entry => [
    h(date(entry.occurredAt)), h(entry.action === 'platform.feature-availability' && typeof entry.enabled === 'boolean'
      ? (entry.enabled ? '平台恢复前台功能' : '平台暂停前台功能') : actionNames[entry.action] ?? entry.action),
    h(entry.actorName) + code(entry.actorId), h(scopes[entry.scope] ?? entry.scope), code(entry.targetId),
    '<span>' + h(entry.reason ?? '—') + '</span>' + (entry.requestId ? '<details class="platform-audit-detail"><summary>查看请求</summary>' +
      code(entry.requestId) + (entry.revision == null ? '' : notice('管控版本 ' + entry.revision)) + '</details>' : ''),
  ], '该工作区暂无操作审计记录。');
  const route = baseRoute + '/audit';
  const last = items.at(-1);
  const first = beforeAt && beforeId ? ctx.link('返回最新', route) : '';
  const next = hasMore && last ? ctx.link('下一页', route + '?' + new URLSearchParams({ beforeAt: last.occurredAt, beforeId: last.id })) : '';
  const pagination = first || next ? '<nav class="merchant-page-nav" aria-label="审计记录分页">' + first + next + '</nav>' : '';
  return { body: panel('操作审计', entries + pagination) };
}
