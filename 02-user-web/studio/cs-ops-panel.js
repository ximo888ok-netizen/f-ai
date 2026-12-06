import { CS_PLATFORM_LABELS } from './cs-shops-panel.js';
import { date, field, form, h, input, select, textarea } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { describeError } from './studio-errors.js';

const RULE_NAMES = {
  blacklist: '黑名单', filter: '消息过滤', keyword: '关键词直答',
  product: '商品专属', transfer: '转人工词', handoff: '移交规则', default: '兜底回复',
};

export function csOpsPane() {
  return '<div class="shop-layout" data-cs-ops-root><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('tasks') + '<h2>规则、工单、记忆与知识库</h2></header>' +
    '<div class="cs-grid-2" style="margin-bottom:10px"><label>按店铺筛选<select name="opsShop"></select></label>' +
    '<div class="cs-subtabs" style="align-self:end">' +
    [['rules', '回复规则'], ['tickets', '客户工单'], ['memories', '人工记忆'], ['knowledge', '平台知识库'], ['risks', '风控日志']]
      .map(([k, t]) => '<button type="button" class="cs-subtab" data-cs-ops-tab="' + k + '" aria-pressed="' + (k === 'rules') + '">' + t + '</button>').join('') +
    '</div></div><div class="cs-op-list" data-cs-ops-list></div><p class="scene-hint" role="status" data-cs-ops-msg></p></section>' +
    '<section class="scene-sheet"><header class="scene-panel-title">' + studioIcon('copywriting') + '<h2 data-cs-ops-form-title>新增规则</h2></header>' +
    '<div data-cs-ops-forms>' +
    '<div data-cs-form-pane="rules">' + form('cs-add-rule',
      field('规则类型', select('ruleType', Object.entries(RULE_NAMES))) +
      '<div class="cs-grid-2">' + field('匹配方式', select('matchMode', [['contains', '包含'], ['exact', '精确'], ['regex', '正则']])) +
      field('优先级（越小越先）', input('priority', 'type="number" value="100" min="0" max="10000"')) + '</div>' +
      field('匹配关键词 / 买家UID（default 可留空）', input('pattern', 'maxlength="500" placeholder="例如：发货 / 投诉"')) +
      field('商品 ID（仅商品规则需填）', input('productId', 'maxlength="64"')) +
      field('命中回复文案', textarea('reply', 'rows="3" maxlength="4000"')) +
      '<label class="cs-inline-switch"><input type="checkbox" name="replyOnce"> 每个会话仅兜底回复一次</label>', '添加规则') + '</div>' +
    '<div data-cs-form-pane="memories" hidden>' + form('cs-add-memory',
      field('买家常见问法', input('customerQuestion', 'required maxlength="1000" placeholder="如：发什么快递？"')) +
      field('人工示范标准回答', textarea('humanReply', 'rows="4" required maxlength="2000" placeholder="如：默认发顺丰或圆通，24小时内发出。"')), '录入人工记忆') + '</div>' +
    '<div data-cs-form-pane="knowledge" hidden>' +
    '<div class="cs-actions" style="margin-bottom:10px">' +
    '<button type="button" class="cs-btn-sm" data-cs-kb-sync-prod>从选中店铺同步商品</button>' +
    '<button type="button" class="cs-btn-sm" data-cs-kb-ai-learn>AI 学习人工回复生成 FAQ</button></div>' +
    form('cs-add-kb',
      '<div class="cs-grid-2">' + field('所属平台', select('platform', [['pdd', '拼多多'], ['douyin', '抖店'], ['qianniu', '千牛']])) +
      field('条目类别', select('kind', [['faq', '售后/FAQ 知识'], ['product', '商品知识']])) + '</div>' +
      field('商品 ID（商品知识选填）', input('goodsId', 'maxlength="64"')) +
      field('标题', input('title', 'required maxlength="200" placeholder="例如：七天无理由退换货"')) +
      field('知识内容', textarea('content', 'rows="4" required maxlength="8000"')), '录入客服知识') +
    '<details class="scene-fold"><summary>批量导入知识（每行：标题[Tab]内容）</summary>' +
    form('cs-batch-kb', field('所属平台', select('platform', [['pdd', '拼多多'], ['douyin', '抖店'], ['qianniu', '千牛']])) +
      field('TSV 批量文本', textarea('tsv', 'rows="3" required placeholder="退换货说明\t签收 7 天内不影响二次销售支持退换"')), '批量写入') +
    '</details></div>' +
    '</div></section></div>';
}

export function bindCsOpsPanel(ctx) {
  const root = document.querySelector('[data-cs-ops-root]');
  if (!root || !ctx.active()) return null;
  let sub = 'rules';
  let shops = [];
  const shopSel = root.querySelector('[name="opsShop"]');
  const listEl = root.querySelector('[data-cs-ops-list]');
  const msgEl = root.querySelector('[data-cs-ops-msg]');
  const formTitle = root.querySelector('[data-cs-ops-form-title]');

  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };
  const shopName = id => shops.find(s => s.id === id)?.shopName || (id ? '指定店铺' : '全部店铺通用');

  async function load() {
    const shopId = shopSel.value;
    const qs = shopId ? '?shopId=' + encodeURIComponent(shopId) : '';
    const shopRes = await ctx.api('/v1/cs/shops');
    if (!ctx.active()) return;
    shops = shopRes.items || [];
    shopSel.innerHTML = '<option value="">全部店铺</option>' +
      shops.map(s => '<option value="' + h(s.id) + '">' + h((CS_PLATFORM_LABELS[s.platform] || s.platform) + ' · ' + s.shopName) + '</option>').join('');
    shopSel.value = shops.some(s => s.id === shopId) ? shopId : '';

    if (sub === 'rules') renderRules((await ctx.api('/v1/cs/rules' + qs)).items || []);
    else if (sub === 'tickets') renderTickets((await ctx.api('/v1/cs/tickets' + qs)).items || []);
    else if (sub === 'memories') renderMemories((await ctx.api('/v1/cs/memories' + qs)).items || []);
    else if (sub === 'knowledge') renderKnowledge((await ctx.api('/v1/cs/knowledge' + qs)).items || []);
    else renderRisks((await ctx.api('/v1/cs/risk-logs' + qs)).items || []);
  }

  function renderRules(items) {
    listEl.innerHTML = items.map(r => '<article class="cs-op-card"><div class="cs-row-head"><div>' +
      '<span class="cs-badge">' + h(RULE_NAMES[r.ruleType] || r.ruleType) + '</span> <strong>' + h(r.pattern || '(通用规则)') + '</strong></div>' +
      '<small>优先级 ' + h(r.priority) + ' · ' + h(shopName(r.shopId)) + '</small></div>' +
      (r.reply ? '<p class="scene-hint">' + h(r.reply) + '</p>' : '') +
      '<div class="cs-actions"><button type="button" class="cs-btn-sm" data-cs-rule-toggle="' + h(r.id) + '" data-enabled="' + r.enabled + '">' +
      (r.enabled ? '已启用（点击停用）' : '已停用（点击启用）') + '</button>' +
      '<button type="button" class="cs-btn-sm" data-cs-rule-del="' + h(r.id) + '">删除</button></div></article>').join('') ||
      '<p class="scene-hint">暂无规则，请在右侧添加黑名单、关键词或兜底回复规则。</p>';
  }

  function renderTickets(items) {
    listEl.innerHTML = items.map(t => '<article class="cs-op-card"><div class="cs-row-head">' +
      '<strong>#' + h(t.id) + ' · ' + h(t.issue) + '</strong>' +
      '<span class="cs-badge" data-state="' + h(t.status) + '">' + h(t.status) + '</span></div>' +
      '<small>买家：' + h(t.customerUid) + (t.orderSn ? ' · 订单：' + h(t.orderSn) : '') + ' · ' + h(date(t.createdAt)) + '</small>' +
      '<div class="cs-actions">' +
      (t.status !== 'resolved' ? '<button type="button" class="cs-btn-sm primary" data-cs-ticket="' + h(t.id) + '" data-status="resolved">标记已解决</button>' : '') +
      (t.status !== 'closed' ? '<button type="button" class="cs-btn-sm" data-cs-ticket="' + h(t.id) + '" data-status="closed">关闭</button>' : '') +
      '</div></article>').join('') || '<p class="scene-hint">暂无客服跟进工单。</p>';
  }

  function renderMemories(items) {
    listEl.innerHTML = items.map(m => '<article class="cs-op-card"><div class="cs-row-head">' +
      '<strong>客户问：' + h(m.customerQuestion) + '</strong><small>命中 ' + h(m.hitCount) + ' 次</small></div>' +
      '<p class="scene-hint">人工示范：' + h(m.humanReply) + '</p>' +
      '<div class="cs-actions"><button type="button" class="cs-btn-sm" data-cs-mem-toggle="' + h(m.id) + '" data-enabled="' + m.enabled + '">' +
      (m.enabled ? '已启用' : '已停用') + '</button><button type="button" class="cs-btn-sm" data-cs-mem-del="' + h(m.id) + '">删除</button></div></article>').join('') ||
      '<p class="scene-hint">人工接管回复后会自动提炼问答记忆，也可在右侧手动录入。</p>';
  }

  function renderKnowledge(items) {
    listEl.innerHTML = items.map(k => '<article class="cs-op-card"><div class="cs-row-head"><div>' +
      '<span class="cs-badge" data-platform="' + h(k.platform) + '">' + h(CS_PLATFORM_LABELS[k.platform] || k.platform) + '</span> ' +
      '<span class="cs-badge">' + (k.kind === 'product' ? '商品' : 'FAQ') + '</span> <strong>' + h(k.title) + '</strong></div>' +
      '<small>' + (k.goodsId ? '商品ID:' + h(k.goodsId) : '') + '</small></div>' +
      '<p class="scene-hint">' + h(k.content) + '</p>' +
      '<div class="cs-actions"><button type="button" class="cs-btn-sm" data-cs-kb-del="' + h(k.id) + '">删除</button></div></article>').join('') ||
      '<p class="scene-hint">暂无客服知识条目，请在右侧录入或同步店铺商品知识。</p>';
  }

  function renderRisks(items) {
    listEl.innerHTML = items.map(r => '<article class="cs-op-card"><div class="cs-row-head">' +
      '<span class="cs-badge">' + h(r.category) + '</span><strong>' + h(r.reason) + '</strong>' +
      '<small>' + h(date(r.createdAt)) + '</small></div>' +
      (r.detail ? '<p class="scene-hint">' + h(r.detail) + '</p>' : '') + '</article>').join('') ||
      '<p class="scene-hint">暂无风控或转人工触发记录。</p>';
  }

  function syncFormVisibility() {
    const target = sub === 'knowledge' ? 'knowledge' : sub === 'memories' ? 'memories' : 'rules';
    root.querySelectorAll('[data-cs-form-pane]').forEach(el => { el.hidden = el.dataset.csFormPane !== target; });
    formTitle.textContent = target === 'knowledge' ? '录入与同步平台知识' : target === 'memories' ? '新增人工示范记忆' : '新增规则';
  }

  ctx.submit('cs-add-rule', async data => {
    const f = root.querySelector('[data-form="cs-add-rule"]');
    await ctx.api('/v1/cs/rules', {
      method: 'POST',
      body: {
        shopId: shopSel.value || null, ruleType: data.get('ruleType'), matchMode: data.get('matchMode'),
        priority: Number(data.get('priority') || 100), pattern: data.get('pattern') || '',
        productId: data.get('productId') || '', reply: data.get('reply') || '', replyOnce: f.elements.replyOnce.checked,
      },
    });
    f.reset(); ctx.notify('规则已添加'); sub = 'rules'; syncFormVisibility(); await load();
  });

  ctx.submit('cs-add-memory', async data => {
    const shopId = shopSel.value || shops[0]?.id;
    if (!shopId) throw new Error('请先筛选或绑定一家店铺');
    await ctx.api('/v1/cs/memories', { method: 'POST', body: { shopId, customerQuestion: data.get('customerQuestion'), humanReply: data.get('humanReply') } });
    root.querySelector('[data-form="cs-add-memory"]').reset();
    ctx.notify('人工示范记忆已录入');
    sub = 'memories';
    syncFormVisibility();
    await load();
  });

  ctx.submit('cs-add-kb', async data => {
    await ctx.api('/v1/cs/knowledge', {
      method: 'POST',
      body: { shopId: shopSel.value || null, platform: data.get('platform'), kind: data.get('kind'), goodsId: data.get('goodsId') || '', title: data.get('title'), content: data.get('content') },
    });
    root.querySelector('[data-form="cs-add-kb"]').reset();
    ctx.notify('客服知识已录入'); sub = 'knowledge'; syncFormVisibility(); await load();
  });

  ctx.submit('cs-batch-kb', async data => {
    const rows = String(data.get('tsv') || '').split(/\r?\n/).map(line => line.split('\t')).filter(parts => parts.length >= 2 && parts[0].trim() && parts[1].trim())
      .map(([title, content]) => ({ title: title.trim(), content: content.trim(), kind: 'faq' }));
    if (!rows.length) throw new Error('请按「标题[Tab]内容」格式至少填写一行');
    const res = await ctx.api('/v1/cs/knowledge/batch', { method: 'POST', body: { shopId: shopSel.value || null, platform: data.get('platform'), kind: 'faq', items: rows } });
    root.querySelector('[data-form="cs-batch-kb"]').reset();
    ctx.notify(`已批量写入 ${res.count} 条知识`);
    await load();
  });

  root.addEventListener('click', async e => {
    const tab = e.target.closest('[data-cs-ops-tab]');
    if (tab) { sub = tab.dataset.csOpsTab; root.querySelectorAll('[data-cs-ops-tab]').forEach(b => b.setAttribute('aria-pressed', String(b === tab))); syncFormVisibility(); await load().catch(err => setMsg(describeError(err))); return; }
    if (e.target.closest('[data-cs-kb-sync-prod]')) {
      const shopId = shopSel.value || shops[0]?.id;
      if (!shopId) { setMsg('请先选择店铺'); return; }
      const r = await ctx.api('/v1/cs/knowledge/sync-products', { method: 'POST', body: { shopId } });
      setMsg(`已同步 ${r.synced} 个在售商品知识`);
      await load();
      return;
    }
    if (e.target.closest('[data-cs-kb-ai-learn]')) {
      const shopId = shopSel.value || shops[0]?.id;
      if (!shopId) { setMsg('请先选择店铺'); return; }
      const r = await ctx.api('/v1/cs/knowledge/ai-learn', { method: 'POST', body: { shopId } });
      setMsg(r.message || `AI 已学习生成 ${r.learned} 条 FAQ 知识`);
      await load();
      return;
    }
    const rTog = e.target.closest('[data-cs-rule-toggle]');
    if (rTog) { await ctx.api('/v1/cs/rules/' + rTog.dataset.csRuleToggle, { method: 'PATCH', body: { enabled: rTog.dataset.enabled !== 'true' } }); await load(); return; }
    const rDel = e.target.closest('[data-cs-rule-del]');
    if (rDel) { await ctx.api('/v1/cs/rules/' + rDel.dataset.csRuleDel, { method: 'DELETE' }); await load(); return; }
    const tBtn = e.target.closest('[data-cs-ticket]');
    if (tBtn) { await ctx.api('/v1/cs/tickets/' + tBtn.dataset.csTicket, { method: 'PATCH', body: { status: tBtn.dataset.status } }); await load(); return; }
    const mTog = e.target.closest('[data-cs-mem-toggle]');
    if (mTog) { await ctx.api('/v1/cs/memories/' + mTog.dataset.csMemToggle, { method: 'PATCH', body: { enabled: mTog.dataset.enabled !== 'true' } }); await load(); return; }
    const mDel = e.target.closest('[data-cs-mem-del]');
    if (mDel) { await ctx.api('/v1/cs/memories/' + mDel.dataset.csMemDel, { method: 'DELETE' }); await load(); return; }
    const kDel = e.target.closest('[data-cs-kb-del]');
    if (kDel) { await ctx.api('/v1/cs/knowledge/' + kDel.dataset.csKbDel, { method: 'DELETE' }); await load(); }
  });

  shopSel.onchange = () => void load().catch(err => setMsg(describeError(err)));
  syncFormVisibility();
  void load().catch(() => {});
  return { reload: load };
}
