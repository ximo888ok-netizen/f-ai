import { merchantLabels } from './studio-nav-labels.js';
import { cardTitle } from './live-task-fields.js';
import { action, date, field, h, input, notice, panel, select } from './live-ui.js';
import { filterActions, sectionTitle, table } from './merchant-ui.js';

const states = { queued: '排队中', running: '执行中', succeeded: '成功', failed: '失败', cancelled: '已取消',
  opening: '接通中', active: '通话中', closing: '正在结束', closed: '已结束' };
const tones = { succeeded: 'success', failed: 'error', running: 'progress', active: 'progress' };
const noModel = { local: '本地处理', gateway: '网关执行（模型未记录）' };
const limit = 25;
const taskIdPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

function filtersForm(filters, plugins) {
  const control = (name, attrs) => input(name, attrs + ' value="' + h(filters[name]) + '"');
  return '<form class="merchant-filter" data-form="activity-filter">' +
    field('成员姓名', control('member', 'maxlength="100"')) +
    field('状态', select('state', [['', '全部状态'], ...Object.entries(states)], filters.state)) +
    field('功能分类', select('pluginId', [['', '全部分类'], ...plugins.map(p => [p.id, p.name])], filters.pluginId)) +
    field('模型标识', control('modelId', 'maxlength="256"')) +
    field('任务编号', control('taskId', 'type="search" maxlength="36" pattern="' + taskIdPattern + '" title="输入完整任务编号"')) +
    field('提交日期起', control('start', 'type="date"')) + field('提交日期止', control('end', 'type="date"')) +
    filterActions('筛选','activity-reset',Object.values(filters).some(Boolean)) + '</form>';
}

function dayBoundary(value, nextDay = false) {
  const time = new Date(value + 'T00:00:00');
  if (nextDay) time.setDate(time.getDate() + 1);
  return time.toISOString();
}

function taskCells(task, pluginNames) {
  const billing = [[task.settled, '已扣'], [task.reserved, '冻结中'], [task.released, '已解冻']]
    .filter(([value]) => value > 0).map(([value, label]) => label + ' ' + h(value)).join('<br>');
  const stages = task.execution === 'voice-turn' && task.modelIds.length === 3 ? ['转写', '对话', '合成'] : [];
  const models = task.modelIds.map((id, index) => (stages[index] ? stages[index] + ' · ' : '') + h(id)).join('<br>');
  const duration = task.startedAt && task.updatedAt && ['succeeded', 'failed', 'cancelled'].includes(task.state)
    ? '耗时 ' + ((Date.parse(task.updatedAt) - Date.parse(task.startedAt)) / 1000).toLocaleString('zh-CN') + ' 秒' : '';
  return [
    '<strong>' + h(cardTitle({ name: task.capabilityName })) + '</strong>' + notice(pluginNames.get(task.pluginId) ?? task.pluginId) +
      '<details><summary>记录编号</summary><code>' + h(task.id) + '</code></details>',
    h(task.memberName),
    '<span class="tag" data-tone="' + (tones[task.state] ?? 'neutral') + '">' + h(states[task.state]) + '</span>' +
      (task.errorCode ? notice(task.errorCode) : ''),
    models || h(noModel[task.execution] ?? '未记录'),
    billing || '无积分流水',
    h(date(task.createdAt)) + (task.updatedAt ? notice('更新于 ' + date(task.updatedAt)) : '') + (duration ? notice(duration) : ''),
  ];
}

export async function activityPage(ctx) {
  const linkedTaskId = ctx.args[0];
  const filters = linkedTaskId ? { taskId: linkedTaskId } : ctx.state.activityFilters ?? {};
  const offset = linkedTaskId ? 0 : ctx.state.activityOffset ?? 0;
  const { start, end, ...apiFilters } = filters;
  const query = new URLSearchParams({ ...apiFilters, limit, offset });
  if (start) query.set('from', dayBoundary(start));
  if (end) query.set('until', dayBoundary(end, true));
  const { items, totals, plugins } = await ctx.api('/v1/merchant/activity?' + query);
  const pluginNames = new Map(plugins.map(plugin => [plugin.id, plugin.name]));
  const summary = '共 ' + totals.count + ' 条记录 · 已扣 ' + totals.settled + ' 积分 · 冻结中 ' + totals.reserved +
    ' 积分 · 已解冻 ' + totals.released + ' 积分';
  const records = items.length ? table('任务与语音会话明细', ['功能', '成员', '状态', '分配模型', '积分', '提交时间'],
    items, item => taskCells(item, pluginNames)) : notice('当前条件下没有任务或实时语音记录。');
  const nav = '<div class="merchant-page-nav">' +
    (offset ? action('上一页', 'activity-page', Math.max(0, offset - limit)) : '') +
    (BigInt(offset + limit) < BigInt(totals.count) ? action('下一页', 'activity-page', offset + limit) : '') + '</div>';
  ctx.html(sectionTitle(merchantLabels.activity, '积分按整项任务或实时语音会话统计。', action('刷新', 'refresh-activity')) +
    panel('使用明细', filtersForm(filters, plugins) + notice(summary) + records + nav));
  ctx.form('activity-filter', data => {
    const next = Object.fromEntries([...data].map(([name, value]) => [name, value.trim()]).filter(([, value]) => value));
    if (next.start && next.end && next.start > next.end) { ctx.notify('结束日期应等于或晚于开始日期。'); return; }
    ctx.state.activityFilters = next;
    ctx.state.activityOffset = 0;
    ctx.go('activity');
  });
  ctx.click('activity-reset', () => { ctx.state.activityFilters = {}; ctx.state.activityOffset = 0; ctx.go('activity'); });
  ctx.click('activity-page', value => { ctx.state.activityOffset = Number(value); ctx.reload(); });
  ctx.click('refresh-activity', () => ctx.reload());
}
