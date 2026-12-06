import { workbenchLabels } from './studio-nav-labels.js';
import { date, field, h, input, panel, path, select, textarea } from './live-ui.js';
import { sectionTitle, table } from './merchant-ui.js';
import { activityPanel, auditPanel, ledgerPanel } from './platform-activity.js';

const kinds = { enterprise: '企业', personal: '个人', agent: '代理' };
const storage = { shared: '共享数据库', dedicated: '独立数据库' };
const databaseState = { ready: '可用', preparing: '准备中', unavailable: '暂不可用' };
const modelKinds = { text: '文本对话', image: '图像生成', video: '视频生成', embedding: '向量嵌入',
  transcription: '语音转写', speech: '语音合成', realtime: '实时语音', gateway: '工作区网关' };
const sections = { detail: ['工作区详情', detailPanels], commerce: ['店铺与 AI 运营', commercePanel], activity: [workbenchLabels.tasks, activityPanel],
  ledger: ['积分流水', ledgerPanel], audit: ['操作审计', auditPanel] };
const PLATFORMS = [['pdd', '拼多多独立区'], ['douyin', '抖店独立区'], ['qianniu', '千牛独立区']];

const badge = (label, tone) => '<span class="tag" data-tone="' + tone + '">' + h(label) + '</span>';
const code = value => '<code class="platform-id">' + h(value) + '</code>';
const empty = text => '<p class="live-muted merchant-empty" role="status">' + h(text) + '</p>';
const facts = pairs => '<dl class="live-facts">' + pairs.map(([label, value]) =>
  '<dt>' + h(label) + '</dt><dd>' + value + '</dd>').join('') + '</dl>';

export async function customersPage(ctx) {
  const query = ctx.search.get('query')?.slice(0, 120) ?? '';
  const requestedKind = ctx.search.get('kind');
  const kind = Object.hasOwn(kinds, requestedKind) ? requestedKind : '';
  const params = new URLSearchParams({ limit: ctx.pageSize, offset: ctx.offset });
  if (query) params.set('query', query);
  if (kind) params.set('kind', kind);
  const page = await ctx.api('/customers?' + params);
  const filters = '<form class="live-form merchant-filter platform-filter" data-form="customer-filter">' +
    field('工作区名称或编号', input('query', 'type="search" maxlength="120" value="' + h(query) + '"')) +
    field('工作区类型', select('kind', [['', '全部类型'], ...Object.entries(kinds)], kind)) +
    '<div class="merchant-filter-actions"><button class="primary" type="submit">搜索客户</button>' +
    (query || kind ? ctx.link('清除筛选', 'customers') : '') + '</div></form>';
  const rows = table('客户目录', ['工作区', '类型', '数据库', '创建时间', '操作'], page.items, workspace => [
    '<strong>' + h(workspace.name) + '</strong>' + code(workspace.id), h(kinds[workspace.kind] ?? workspace.kind),
    h(storage[workspace.storage] ?? workspace.storage), h(date(workspace.createdAt)),
    '<a class="smallbtn" href="' + ctx.href('customers/' + path(workspace.id)) + '" aria-label="查看详情：' + h(workspace.name) + '">查看详情</a>',
  ], query || kind ? '当前筛选条件下没有客户工作区。' : '暂无客户工作区。');
  ctx.html(sectionTitle('客户目录', '按工作区定位客户的前台功能、模型、任务和积分记录。') +
    panel('客户工作区', filters + rows + ctx.paging(page)));
  ctx.main.querySelector('[data-form="customer-filter"]')?.addEventListener('submit', event => {
    event.preventDefault();
    ctx.filters(event.currentTarget);
  });
}

export async function customerPage(ctx, id, requestedSection) {
  const section = Object.hasOwn(sections, requestedSection) ? requestedSection : 'detail';
  const endpoint = '/customers/' + path(id);
  const data = await ctx.api(endpoint);
  const { workspace } = data;
  const baseRoute = 'customers/' + path(workspace.id);
  const tabs = '<nav class="platform-tabs" aria-label="客户工作区页面">' + Object.entries(sections).map(([key, [label]]) =>
    '<a class="smallbtn" href="' + ctx.href(baseRoute + (key === 'detail' ? '' : '/' + key)) + '"' +
    (key === section ? ' aria-current="page"' : '') + '>' + h(label) + '</a>').join('') + '</nav>';
  const intro = '<div class="platform-breadcrumb">' + ctx.link('返回客户目录', ctx.directoryRoute) + '</div>' +
    sectionTitle(workspace.name, (kinds[workspace.kind] ?? workspace.kind) + '工作区', code(workspace.id)) + tabs;
  try {
    const { body, bind } = await sections[section][1](ctx, endpoint, data, baseRoute);
    if (ctx.signal.aborted) return;
    ctx.html(intro + body);
    bind?.();
  } catch (error) {
    if (ctx.signal.aborted) return;
    if ([401, 403].includes(error.status)) throw error;
    ctx.html(intro + panel(sections[section][0], '<p class="live-error" role="alert">' + h(ctx.errorMessage(error,
      data.database.state === 'ready' ? '暂无法读取此页记录，请重试。' : '工作区数据库暂不可用，请稍后重试。')) +
      '</p><button class="smallbtn" type="button" data-retry>重新读取</button>'));
  }
}

function featureCells(feature) {
  const version = feature.version === 'builtin' ? '部署内置版本' : feature.version;
  const rollout = feature.mode === 'trial' ? '指定成员试用 · ' + feature.trialCount + ' 人' : '全工作区';
  return [
    '<strong>' + h(feature.name) + '</strong>' + code(feature.id),
    badge(feature.platformDisabled ? '已暂停' : '允许开放', feature.platformDisabled ? 'warning' : 'neutral'),
    badge(feature.enabled === undefined ? '待刷新' : feature.enabled ? '已开放' : '已关闭', feature.enabled ? 'success' : 'neutral'),
    h(version), h(rollout),
    '<button class="smallbtn" type="button" data-platform-feature="' + h(feature.id) + '">' +
      (feature.platformDisabled ? '平台恢复' : '平台暂停') + '</button>',
  ];
}

function detailPanels(ctx, endpoint, { workspace, database, members, wallet, features, models }) {
  const details = panel('工作区信息', facts([
    ['数据库', h(storage[database.mode] ?? database.mode)],
    ['数据库状态', badge(databaseState[database.state] ?? database.state, database.state === 'ready' ? 'success' : 'warning')],
    ['创建时间', h(date(workspace.createdAt))],
    ['正常成员', h(members?.active ?? '暂无法读取')],
    ['停用成员', h(members?.suspended ?? '暂无法读取')],
  ]));
  const credit = panel('工作区积分', wallet ? facts([['总余额', h(wallet.balance)], ['冻结积分', h(wallet.reserved)],
    ['可用积分', h(wallet.available)]]) : empty('暂无法读取工作区积分。'));
  const capabilities = panel(workbenchLabels.library, features ? table(workbenchLabels.library, ['功能', '平台管控', '客户前台', '生效版本', '开放范围', '平台操作'],
    features, featureCells, '该工作区暂无前台功能。') : empty('暂无法读取前台功能。'));
  const channels = panel('模型通道', models ? table('模型通道', ['模型', '类型', '状态'], models, model => [
    '<strong>' + h(model.name) + '</strong>' + code(model.id), h(modelKinds[model.kind] ?? model.kind),
    badge(model.enabled ? '已启用' : '已停用', model.enabled ? 'success' : 'neutral'),
  ], '该工作区暂无模型通道。') : empty('暂无法读取模型通道。'));
  return {
    body: '<div class="live-grid platform-fact-grid">' + details + credit + '</div>' + capabilities + channels,
    bind() {
      if (!features?.length) return;
      ctx.main.addEventListener('click', event => {
        const button = event.target.closest('[data-platform-feature]');
        if (!button) return;
        const feature = features.find(item => item.id === button.dataset.platformFeature);
        if (feature) changeFeature(ctx, endpoint, workspace, feature, button);
      }, { signal: ctx.signal });
    },
  };
}

async function commercePanel(ctx, endpoint) {
  const res = await ctx.api(endpoint + '/commerce');
  if (!res.summary) {
    return { body: panel('三平台店铺与 AI 运营', empty('工作区数据库处于「' + (databaseState[res.database?.state] ?? '不可用') + '」状态，暂无法读取店铺明细。')) };
  }
  const s = res.summary;
  const stats = panel('AI 客服与 AI 运营指标', facts([
    ['已接入 / 已登录店铺', `${s.shopsTotal} / ${s.loggedInShops}`],
    ['客户会话 / 未读', `${s.sessions} / ${s.unread}`],
    ['待人工接管 / 工单', `${s.activeHandoffs} / ${s.openTickets}`],
    ['回复规则 / 知识库', `${s.rules} / ${s.knowledgeCount}`],
    ['未回评 / 待处理中差评', `${s.unrepliedReviews} / ${s.badPendingReviews}`],
    ['待邀评 / 报名 / 达人', `${s.pendingInvites} / ${s.enrollCount} / ${s.kolCount}`],
  ]));
  const platTables = PLATFORMS.map(([plat, label]) => {
    const items = (res.shops || []).filter(x => x.platform === plat);
    return panel(`${label}（${items.length} 家）`, table(label, ['店铺名称', '角色', '平台 ID', '登录态', 'AI 回复', '更新时间'], items, item => [
      '<strong>' + h(item.shopName) + '</strong>' + (item.accountName ? code(item.accountName) : ''),
      h(plat === 'pdd' ? (item.accountRole === 'ops' ? '运营号' : '客服号') : '标准'),
      code(item.platformShopId || '—'),
      badge(item.status === 'logged_in' ? '已登录' : item.status === 'expired' ? '已过期' : '未登录', item.status === 'logged_in' ? 'success' : 'warning'),
      badge(item.aiEnabled ? '开启' : '关闭', item.aiEnabled ? 'success' : 'neutral'),
      h(date(item.updatedAt)),
    ], `该工作区暂未接入${label}店铺。`));
  }).join('');
  return { body: stats + platTables };
}

function changeFeature(ctx, endpoint, workspace, feature, trigger) {
  const enabled = feature.platformDisabled;
  const title = enabled ? '恢复前台功能' : '暂停前台功能';
  const transition = enabled ? '客户设置继续决定前台是否开放。' : '客户前台将关闭此功能。';
  const dialog = document.createElement('dialog');
  dialog.className = 'ui-dialog platform-policy-dialog';
  dialog.setAttribute('aria-labelledby', 'platform-dialog-title');
  dialog.setAttribute('aria-describedby', 'platform-dialog-scope');
  dialog.innerHTML = '<form class="live-form" data-form="platform-feature"><header class="ui-dialog-header">' +
    '<h2 id="platform-dialog-title">' + h(title) + '</h2></header><div class="ui-dialog-body">' +
    '<p id="platform-dialog-scope">仅应用于工作区 <strong>' + h(workspace.name) + '</strong> 的 <strong>' + h(feature.name) +
    '</strong>。' + h(transition) + code(workspace.id) + '</p>' +
    field('操作理由（必填）', textarea('reason', 'required maxlength="500" rows="3" autofocus')) +
    '<p class="live-error" role="alert"></p></div><footer class="ui-dialog-footer">' +
    '<button class="primary" type="submit">确认' + (enabled ? '恢复' : '暂停') + '</button>' +
    '<button class="plain" type="button" data-cancel>取消</button></footer></form>';
  const form = dialog.querySelector('form');
  const reasonInput = form.elements.reason;
  const errorBox = dialog.querySelector('[role="alert"]');
  const submit = dialog.querySelector('[type="submit"]');
  const cancel = dialog.querySelector('[data-cancel]');
  const row = trigger.closest('tr');
  let saving = false;
  const paintRow = () => {
    row.innerHTML = featureCells(feature).map(cell => '<td>' + cell + '</td>').join('');
  };
  const focusTrigger = () => row.querySelector('[data-platform-feature]')?.focus();
  const abort = () => dialog.remove();
  ctx.signal.addEventListener('abort', abort, { once: true });
  dialog.addEventListener('close', () => {
    ctx.signal.removeEventListener('abort', abort);
    dialog.remove();
    if (!ctx.signal.aborted) focusTrigger();
  }, { once: true });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  cancel.addEventListener('click', () => dialog.close());
  reasonInput.addEventListener('input', () => reasonInput.setCustomValidity(''));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const reason = reasonInput.value.trim();
    if (!reason) {
      reasonInput.setCustomValidity('请填写操作理由。');
      reasonInput.reportValidity();
      return;
    }
    saving = true;
    form.setAttribute('aria-busy', 'true');
    reasonInput.readOnly = submit.disabled = cancel.disabled = true;
    errorBox.textContent = '';
    try {
      const saved = await ctx.api(endpoint + '/features/' + path(feature.id), {
        method: 'PUT', body: { enabled, revision: feature.revision, reason },
      });
      if (ctx.signal.aborted) return;
      Object.assign(feature, { platformDisabled: !saved.enabled, enabled: saved.enabled ? undefined : false, revision: saved.revision });
      try {
        const latest = (await ctx.api(endpoint)).features?.find(item => item.id === feature.id);
        if (latest) Object.assign(feature, latest);
      } catch (refreshError) {
        if (ctx.accessLost(refreshError)) return;
      }
      if (ctx.signal.aborted) return;
      paintRow();
      dialog.close();
      ctx.notify('已' + (enabled ? '恢复' : '暂停') + workspace.name + '的' + feature.name + '。');
    } catch (error) {
      if (ctx.accessLost(error)) return;
      errorBox.textContent = ctx.errorMessage(error, '保存失败，请重试。');
      if (error.code === 'PLATFORM_POLICY_CHANGED') {
        try {
          const latest = (await ctx.api(endpoint)).features?.find(item => item.id === feature.id);
          if (ctx.signal.aborted || !latest) return;
          Object.assign(feature, latest);
          paintRow();
          if (feature.platformDisabled !== enabled) errorBox.textContent = '该操作已由其他平台操作者完成。';
        } catch (refreshError) {
          ctx.accessLost(refreshError);
        }
      }
    } finally {
      saving = false;
      if (!ctx.signal.aborted && dialog.open) {
        form.removeAttribute('aria-busy');
        reasonInput.readOnly = cancel.disabled = false;
        submit.disabled = feature.platformDisabled !== enabled;
        reasonInput.focus();
      }
    }
  });
  ctx.main.append(dialog);
  dialog.showModal();
}
