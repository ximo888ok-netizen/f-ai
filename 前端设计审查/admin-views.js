import { h, date } from './live-ui.js';
import { connection, roles, modelKinds, contracts, hasCredential, workspaceContracts } from './admin-data.js';
import { money, number, workspaceRoles, badge, empty, actions, panel, table, toggle, subcard, options, connectionNames, control } from './admin-layout.js';
import { videoInputs } from './live-video-prompt-options.js';

export function userRows(data, filters) {
  const term = (filters.search || '').trim().toLowerCase();
  const users = data.users.filter(
    (u) =>
      (!filters.role || u.role === filters.role) &&
      (!filters.status || (u.enabled ? 'enabled' : 'disabled') === filters.status) &&
      [u.name, u.id, u.email].some((v) => String(v).toLowerCase().includes(term))
  );
  return table(
    ['用户 / ID', '邮箱', '角色', '积分', '启用', '操作'],
    users.map((u) => [
      '<strong>' + h(u.name) + '</strong><div class="adm-muted adm-mono">' + h(u.id) + '</div>',
      h(u.email),
      h((data.native ? workspaceRoles : roles)[u.role]),
      number(u.balance),
      !data.native || u.role === 'member' || (data.owner && u.role !== 'owner')
        ? toggle('user-status', u.id, u.enabled, '启用用户 ' + u.name)
        : badge(u.enabled ? '正常' : '已停用'),
      data.native ? actions(
        data.owner && u.role !== 'owner' ? control('member-role', '调整角色', u.id) : '',
        data.owner && u.id !== data.accountId && u.enabled ? control('adjust', '调积分', u.id) : ''
      ) : actions(
        control('user', '编辑', u.id),
        control('adjust', '调积分', u.id),
        control('user-delete', '删除', u.id, 'danger')
      )
    ]),
    '没有匹配的用户。'
  );
}
export function usersView(data, filters, invitation) {
  return panel(
    '用户管理',
    (invitation ? '<p><label>一次性邀请链接 <input class="adm-input" readonly data-invite-link value="' +
      h(invitation.url) + '"></label> <button type="button" class="adm-btn" data-admin-action="copy-invite">复制链接</button> <span>有效期至 ' +
      h(date(invitation.expiresAt)) + '</span></p>' : '') +
    '<div class="adm-toolbar"><input type="search" class="adm-input adm-search" data-filter="search" aria-label="搜索姓名、邮箱或 ID" placeholder="搜索姓名、邮箱或 ID" value="' +
      h(filters.search) +
      '">' +
      options('角色', 'role', data.native ? workspaceRoles : roles, filters.role) +
      options('状态', 'status', { enabled: '正常', disabled: '已禁用' }, filters.status) +
      '</div><div data-filter-results>' +
      userRows(data, filters) +
      '</div>',
    data.native ? control('invite', '邀请成员', '', 'primary') : control('user', '新增用户', '', 'primary')
  );
}
export function creditsView(data) {
  if (data.native) {
    const types = { credit: '平台发放', transfer_in: '调入', transfer_out: '调出', reserve: '预占', settle: '结算', release: '解除预占' };
    const adjustable = data.owner && data.users.some(user => user.enabled && user.id !== data.accountId);
    return panel('工作区积分钱包',
      '<p>当前账号可用积分 <strong>' + number(data.wallet.available) +
      '</strong> · 预占 ' + number(data.wallet.reserved) + '</p>' +
      empty('分配会将可用积分从所有者钱包转入成员钱包，收回会将积分转回所有者。'),
      adjustable ? control('adjust', '分配或收回积分', '', 'primary') : '') +
      panel('最近 30 条积分流水', table(['时间', '成员', '类型', '积分', '参考编号'],
        data.ledger.map(entry => [h(date(entry.at)), h(entry.userName), h(types[entry.operation]), number(entry.amount),
          '<span class="adm-mono">' + h(entry.reference) + '</span>']), '暂无积分流水。'));
  }
  return (
    panel(
      '充值档位',
      '<div class="adm-grid-3">' +
        data.tiers
          .map((t) =>
            subcard(
              t.name,
              '<span class="adm-price">' +
                money(t.priceCents) +
                '</span><p>' +
                number(t.base) +
                ' 基础积分 · ' +
                number(t.bonus) +
                ' 赠送积分</p>',
              actions(toggle('tier-status', t.id, t.enabled, '上架 ' + t.name), control('tier', '编辑档位', t.id))
            )
          )
          .join('') +
        '</div>',
      control('tier', '新增档位')
    ) +
    panel(
      '功能扣费倍率',
      table(
        ['功能', '积分倍率', '操作'],
        data.rules.map((r) => [h(r.name), h(r.multiplier) + '×', control('rule', '编辑倍率', r.id)]),
        '暂无扣费规则。'
      )
    ) +
    panel(
      '充值订单',
      table(
        ['入账时间', '订单号', '用户', '入账金额'],
        data.orders.map((o) => [h(date(o.at)), h(o.id), h(o.userName), money(o.amountCents)]),
        '暂无已入账订单。'
      )
    ) +
    panel(
      '积分流水',
      table(
        ['时间', '用户', '变动', '变动后余额', '原因'],
        data.ledger.map((l) => [
          h(date(l.at)),
          h(l.userName),
          h((l.delta > 0 ? '+' : '') + l.delta),
          number(l.balance),
          h(l.reason)
        ]),
        '暂无积分变动。'
      ),
      control('adjust', '手动调账', '', 'primary')
    )
  );
}
export function memberLimitsView(data) {
  return panel('成员任务额度', table(['成员', '可用积分', '累计消费上限', '操作'],
    data.users.map(user => [h(user.name) + '<div class="adm-muted">' + h(user.email) + '</div>', number(user.available), user.taskLimit === null ? '不限' : number(user.taskLimit),
      user.role === 'member' || (data.owner && user.role === 'admin') ? control('member-limit', '编辑额度', user.id) : '—'
    ]), '暂无成员。'));
}
export function subscriptionsView(data) {
  if (data.native) {
    return panel('订阅服务',
      empty('当前工作台服务没有接入会员订阅。接入自建计费后台后可以管理套餐、开通、续期和取消。') +
      '<a class="adm-btn" href="#admin/server">打开服务器配置</a>') +
      memberLimitsView(data);
  }
  return (
    panel(
      '订阅套餐',
      '<div class="adm-grid-3">' +
        data.plans
          .map((p) =>
            subcard(
              p.name,
              '<span class="adm-price">' +
                money(p.priceCents) +
                ' <small>/ 月</small></span>' +
                '<p>月赠 ' +
                number(p.monthlyCredits) +
                ' 积分 · ' +
                number(p.seats) +
                ' 个并发席位</p>',
              control('plan', '编辑套餐', p.id)
            )
          )
          .join('') +
        '</div>'
    ) +
    panel(
      '用户订阅',
      table(
        ['用户', '套餐', '到期时间', '状态', '操作'],
        data.subscriptions.map((s) => {
          const active = !s.cancelled && Date.parse(s.until) > Date.now();
          return [
            h(s.userName),
            h(data.plans.find((p) => p.id === s.planId)?.name),
            h(date(s.until)),
            badge(s.cancelled ? '已取消' : active ? '活跃' : '已到期'),
            s.cancelled
              ? '—'
              : actions(control('renew', '续费 30 天', s.id), control('cancel-sub', '取消订阅', s.id, 'danger'))
          ];
        }),
        '暂无订阅。'
      ),
      control('subscribe', '手动开通', '', 'primary')
    )
  );
}
const nativeModelKinds = { llm: '对话 / 文本', image: '图像', video: '视频', embedding: '向量', rerank: '重排序', speech: '语音合成', transcription: '语音转写' };
const configurationErrors = {
  MODEL_ALIAS_CONFLICT: '模型别名与部署配置冲突，请联系服务管理员。',
  MODEL_CONFIGURATION_UNAVAILABLE: '服务无法读取该模型配置，请联系服务管理员。',
};
function modelDetails(model) {
  const specs = Object.entries(model.videoOptions ?? {}).map(([mode, spec]) => {
    const seconds = spec.durations;
    const contiguous = seconds.length > 2 && seconds.every((value, index) => !index || value === seconds[index - 1] + 1);
    const durations = contiguous ? seconds[0] + '–' + seconds.at(-1) : seconds.join(' / ');
    return '<li>' + h([videoInputs[mode]?.label ?? mode, spec.ratios.join(' / '), spec.resolutions.join(' / '),
      durations && durations + ' 秒', spec.audio && '可配置声音'].filter(Boolean).join(' · ')) + '</li>';
  });
  return '<details><summary>模型能力与参数</summary><p>来源 ' + (model.source === 'merchant' ? '商户添加' : '服务部署') +
    '</p>' + (model.credentialRevision ? '<p>凭据版本 ' + h(model.credentialRevision) +
      (model.credentialsUpdatedAt ? ' · 更新时间 ' + h(date(model.credentialsUpdatedAt)) : '') + '</p>' : '') + '<p>协议 ' + h(model.protocol ?? '未声明') +
    '</p><p>支持的能力 ' + h(model.capabilities?.join('、') || '未声明') +
    '</p><p>当前账号可用能力 ' + h(model.visibleCapabilities.join('、') || '无') + '</p>' +
    (specs.length ? '<ul>' + specs.join('') + '</ul>' : '') + '</details>';
}
export function modelRows(data, filters) {
  if (data.native) {
    return table(['通道 / 模型', '类型', '工作区连接', '当前账号', '连通性', '操作'], data.models
      .filter(m => !filters.kind || (m.modelKind === 'text' ? 'llm' : m.modelKind) === filters.kind)
      .map(m => [
        '<strong>' + h(m.name) + '</strong><div class="adm-mono">' + h(m.name !== m.id ? m.id + ' · ' : '') +
          h(m.model || m.id) + '</div>' + modelDetails(m),
        h(nativeModelKinds[m.modelKind === 'text' ? 'llm' : m.modelKind] ?? m.modelKind),
        (data.owner ? toggle('model-status', m.id, m.enabled, '启用模型 ' + m.id, !m.enabled && !m.canEnable) + ' ' : '') +
          badge(m.enabled ? '已启用' : '已断开') + (m.configurationError ? empty(configurationErrors[m.configurationError] || '模型配置不可用。')
            : data.owner && !m.enabled && !m.canEnable ? empty('启用前请测试连通性。') : ''),
        badge(m.visibleCapabilities.length ? '工作台可选' : '工作台不可选'),
        badge(m.canCheck ? { reachable: '连通', failed: '失败', unverified: '未验证' }[m.checkState] : '未验证（无探测接口）') +
          (m.checkedAt ? '<div class="adm-muted">' + h(date(m.checkedAt)) + '</div>' : ''),
        actions(data.owner && m.canCheck ? control('model-test', '测试连通性', m.id) : '',
          data.owner && filters.credentials && m.source === 'merchant' && !m.configurationError
            ? control('model-rotate','轮换凭据',m.id) : '')
      ]), data.models.length ? '没有匹配的已配置模型通道。' : '当前工作区尚未配置模型。');
  }
  const models = data.models.filter((m) => !filters.kind || m.kind === filters.kind);
  return table(
    ['Provider / Model ID', '类型', '服务地址', 'API Key', '倍率', '启用', '操作'],
    models.map((m) => [
      '<strong>' +
        h(m.name) +
        '</strong><div class="adm-mono">' +
        h(m.modelId) +
        '</div>' +
        (m.isDefault ? badge('默认路由') : ''),
      h(modelKinds[m.kind]),
      h(m.baseUrl),
      m.hasKey ? '••••••••' : '未设置',
      h(m.multiplier) + '×',
      toggle('model-status', m.id, m.enabled, '启用模型 ' + m.modelId),
      actions(
        control('model-test', '测试连通性', m.id),
        control('model', '编辑', m.id),
        control('model-delete', '移除', m.id, 'danger')
      )
    ]),
    '没有匹配的模型通道。'
  );
}
export function modelsView(data, filters) {
  return panel(
    '模型通道',
    '<div class="adm-toolbar">' +
      options('类型', 'kind', data.native ? nativeModelKinds : modelKinds, filters.kind) +
      '</div><div data-filter-results>' +
      modelRows(data, filters) +
      '</div>',
    data.native ? empty('已启用的模型可供工作区成员按权限选择。')
      : control('model', '新增模型', '', 'primary')
  );
}
export function serverView(ctx) {
  const conf = connection(ctx);
  const native = conf.mode === 'workspace';
  return (
    panel(
      '服务器配置',
      '<dl class="live-facts"><dt>运行模式</dt><dd>' +
        h(connectionNames[conf.mode]) +
        '</dd><dt>Base URL</dt><dd>' +
        h(native ? location.origin : conf.baseUrl || '未设置') +
        '</dd><dt>鉴权方式</dt><dd>' +
        h(native ? '工作台登录会话' : conf.auth === 'bearer' ? 'Bearer JWT' : 'X-Admin-Secret') +
        '</dd><dt>管理凭据</dt><dd>' +
        h(native ? '使用当前工作区权限' : hasCredential(ctx) ? '已在本次登录中设置' : '未设置') +
        '</dd><dt>支付回调 Webhook</dt><dd>' +
        h(conf.webhook || '未设置') +
        '</dd><dt>请求超时</dt><dd>' +
        number(conf.timeout) +
        ' 毫秒</dd></dl>' +
        actions(
          control('config', '编辑连接配置', '', 'primary'),
          control('health', native ? '检查服务和数据库' : '检查 /health'),
          control('export', '导出配置 JSON')
        )
    ) +
    panel(
      '后端接口约定',
      '<ul class="adm-feature-list">' +
        Object.values(native ? workspaceContracts : contracts)
          .map((s) => '<li><code>' + h(s) + '</code></li>')
          .join('') +
        '</ul>'
    )
  );
}
