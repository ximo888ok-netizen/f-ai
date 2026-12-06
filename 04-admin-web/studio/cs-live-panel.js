import { bindCsInspector, csInspectorMarkup } from './cs-live-inspector.js';
import { openCsSettingsDialog } from './cs-shop-login-modals.js';
import { CS_PLATFORM_LABELS, getActiveShopId, setActiveShopId } from './cs-shops-panel.js';
import { h } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { studioIcon } from './studio-icons.js';

const ROLE_LABELS = { in: '买家', keyword: '关键词', product: '商品', ai: 'AI 客服', handoff: '转人工', default: '兜底', manual: '人工客服' };
const RUN_LABELS = { running: '接管中', starting: '启动中', reconnecting: '重连中', 'login-required': '需重登', stopped: '已停止' };

export function csLivePane() {
  return '<div class="cs-live-shell" data-cs-live-root>' +
    '<div class="cs-topbar">' +
    '<div class="cs-topbar-left">' +
    '<div class="cs-pills" data-cs-live-platforms>' +
    [['', '全部'], ['pdd', '拼多多'], ['douyin', '抖店'], ['qianniu', '千牛']]
      .map(([v, t]) => '<button type="button" class="cs-pill" data-cs-live-plat="' + v + '" aria-pressed="' + (v === '') + '">' + t + '</button>').join('') +
    '</div>' +
    '<select class="cs-shop-select" name="csLiveShop" aria-label="当前店铺"></select>' +
    '<span class="cs-badge" data-cs-csinfo hidden></span>' +
    '</div>' +
    '<div class="cs-topbar-right">' +
    '<span class="cs-badge" data-cs-live-conn>未启动</span>' +
    '<label class="cs-inline-switch"><input type="checkbox" data-cs-live-ai> AI 自动回复</label>' +
    '<button type="button" class="cs-btn-sm" data-cs-live-settings>AI 提示词</button>' +
    '<button type="button" class="cs-btn-sm" data-cs-sync-shop>同步会话</button>' +
    '<button type="button" class="cs-btn-sm primary" data-cs-toggle-run>启动客服</button>' +
    '</div></div>' +
    '<div class="inbox-layout cs-workspace-3col">' +
    '<aside class="inbox-rail"><header class="scene-panel-title">' + studioIcon('service') + '<h2>会话列表</h2>' +
    '<button type="button" class="cs-btn-sm" data-cs-refresh-live title="刷新会话">刷新</button></header>' +
    '<input type="search" class="cs-search-input" data-cs-conv-search placeholder="搜索客户或消息…" maxlength="80">' +
    '<div class="inbox-filter"><button type="button" data-cs-live-handoff="all" aria-pressed="true">全部会话</button>' +
    '<button type="button" data-cs-live-handoff="only" aria-pressed="false">待人工</button></div>' +
    '<div class="inbox-list" data-cs-conv-list></div></aside>' +
    '<section class="inbox-chat"><header class="inbox-head" data-cs-live-head></header>' +
    '<div class="cs-handoff-banner" data-cs-handoff-banner hidden></div>' +
    '<div class="inbox-stream" data-cs-live-stream role="log"></div>' +
    '<form class="chat-compose" data-cs-live-send>' +
    '<div data-cs-goods-row hidden><input name="goodsId" placeholder="拼多多商品 ID（填了则发送商品卡片）" maxlength="64"></div>' +
    '<textarea name="content" rows="2" maxlength="4000" placeholder="输入人工回复（Ctrl+Enter 发送），或点击「拟写草稿」生成建议…"></textarea>' +
    '<footer><div class="cs-actions"><button type="button" class="cs-btn-sm" data-cs-live-draft>拟写草稿</button>' +
    '<button type="button" class="cs-btn-sm" data-cs-toggle-goods hidden>商品卡片</button></div>' +
    '<button type="submit" class="primary">发送回复</button></footer></form>' +
    '<p class="scene-hint" role="status" data-cs-live-status></p></section>' +
    '<aside class="inbox-context"><header class="scene-panel-title">' + studioIcon('tasks') + '<h2>接管、订单与规则</h2></header>' +
    '<div class="cs-kpis" data-cs-live-kpis></div>' + csInspectorMarkup() + '</aside></div></div>';
}

export function bindCsLivePanel(ctx, jumpTab) {
  const root = document.querySelector('[data-cs-live-root]');
  if (!root || !ctx.active()) return null;
  let platformFilter = '';
  let handoffOnly = false;
  let convQuery = '';
  let shops = [];
  let statuses = new Map();
  let models = [];
  let convs = [];
  let selectedId = null;
  let currentConv = null;

  const shopSel = root.querySelector('[name="csLiveShop"]');
  const csInfoEl = root.querySelector('[data-cs-csinfo]');
  const connBadge = root.querySelector('[data-cs-live-conn]');
  const aiSwitch = root.querySelector('[data-cs-live-ai]');
  const runBtn = root.querySelector('[data-cs-toggle-run]');
  const syncBtn = root.querySelector('[data-cs-sync-shop]');
  const listEl = root.querySelector('[data-cs-conv-list]');
  const headEl = root.querySelector('[data-cs-live-head]');
  const handoffBanner = root.querySelector('[data-cs-handoff-banner]');
  const streamEl = root.querySelector('[data-cs-live-stream]');
  const statusEl = root.querySelector('[data-cs-live-status]');
  const kpiEl = root.querySelector('[data-cs-live-kpis]');
  const sendForm = root.querySelector('[data-cs-live-send]');
  const goodsRow = root.querySelector('[data-cs-goods-row]');
  const goodsBtn = root.querySelector('[data-cs-toggle-goods]');
  const setStatus = msg => { if (ctx.active()) statusEl.textContent = msg; };

  const currentShop = () => shops.find(s => s.id === shopSel.value)
    || (currentConv ? shops.find(s => s.id === currentConv.shopId) : null)
    || null;
  const inspector = bindCsInspector(ctx, root, { getState: () => ({ shop: currentShop(), conv: currentConv }) });

  async function refreshTopbarState() {
    const shop = currentShop();
    aiSwitch.disabled = !shop;
    runBtn.disabled = !shop;
    syncBtn.disabled = !shop;
    if (!shop) {
      connBadge.textContent = '未选店铺';
      connBadge.dataset.state = 'stopped';
      runBtn.textContent = '启动客服';
      csInfoEl.hidden = true;
      return;
    }
    const st = statuses.get(shop.id) || { state: 'stopped' };
    connBadge.textContent = RUN_LABELS[st.state] || st.state;
    connBadge.dataset.state = st.state;
    aiSwitch.checked = Boolean(shop.aiEnabled);
    const active = ['running', 'starting', 'reconnecting'].includes(st.state);
    runBtn.textContent = active ? '停止客服' : '启动客服';
    runBtn.classList.toggle('primary', !active);
    if (shop.platform === 'pdd') {
      const info = await ctx.api('/v1/cs/shops/' + shop.id + '/cs-info').catch(() => null);
      if (ctx.active() && info?.currentCs) {
        csInfoEl.hidden = false;
        csInfoEl.textContent = `客服：${info.currentCs.nickname || info.currentCs.username} (接待 ${info.currentCs.recvUser ?? 0})`;
      } else csInfoEl.hidden = true;
    } else csInfoEl.hidden = true;
  }

  async function loadAll() {
    const qs = new URLSearchParams();
    if (platformFilter) qs.set('platform', platformFilter);
    if (shopSel.value) qs.set('shopId', shopSel.value);
    if (handoffOnly) qs.set('handoffOnly', 'true');
    const [shopRes, statusRes, convRes, sumRes, modelRes] = await Promise.all([
      ctx.api('/v1/cs/shops'),
      ctx.api('/v1/cs/runtime/status').catch(() => ({ items: [] })),
      ctx.api('/v1/cs/conversations?' + qs.toString()),
      ctx.api('/v1/cs/summary' + (shopSel.value ? '?shopId=' + encodeURIComponent(shopSel.value) : '')).catch(() => ({})),
      models.length ? Promise.resolve({ items: models }) : ctx.api('/v1/models').catch(() => ({ items: [] })),
    ]);
    if (!ctx.active()) return;
    shops = shopRes.items || [];
    statuses = new Map((statusRes.items || []).map(s => [s.shopId, s]));
    convs = convRes.items || [];
    models = (modelRes.items || []).filter(m => !m.capabilities || m.capabilities.includes('model.chat'));

    const filteredShops = shops.filter(s => !platformFilter || s.platform === platformFilter);
    const remembered = platformFilter ? getActiveShopId(ctx, platformFilter) : '';
    const curShop = shopSel.value || remembered;
    shopSel.innerHTML = '<option value="">全部店铺（按平台筛选）</option>' +
      filteredShops.map(s => '<option value="' + h(s.id) + '">' + h((CS_PLATFORM_LABELS[s.platform] || s.platform) + ' · ' + s.shopName) + '</option>').join('');
    shopSel.value = filteredShops.some(s => s.id === curShop) ? curShop : '';

    kpiEl.innerHTML = [['规则', sumRes.rules], ['工单', sumRes.openTickets], ['记忆', sumRes.memories], ['知识', sumRes.knowledgeCount ?? 0]]
      .map(([k, v]) => '<div class="cs-kpi"><small>' + k + '</small><strong class="tnum">' + h(v ?? 0) + '</strong></div>').join('');

    if (!convs.some(c => c.id === selectedId)) selectedId = convs[0]?.id || null;
    await refreshTopbarState();
    renderList();
    if (selectedId) await loadMessages(selectedId);
    else renderEmptyChat();
    await inspector.reload();
  }

  function renderList() {
    const q = convQuery.trim().toLowerCase();
    const list = convs.filter(c => !q || (c.customerName + c.customerUid + c.lastMessage).toLowerCase().includes(q));
    listEl.innerHTML = list.map(c => {
      const name = c.customerName || c.customerUid;
      const badge = CS_PLATFORM_LABELS[c.platform] || c.platform;
      return '<button type="button" data-cs-conv="' + h(c.id) + '" aria-pressed="' + (c.id === selectedId) + '">' +
        '<span class="thread-avatar">' + h(name.slice(0, 1) || '?') + '</span><span><strong>[' + h(badge) + '] ' + h(name) +
        (c.handoffActive ? ' · 待人工' : '') + '</strong><small>' + h(c.lastMessage || '暂无消息') + '</small></span></button>';
    }).join('') || '<p class="scene-hint">暂无匹配平台会话</p>';
  }

  function renderEmptyChat() {
    currentConv = null;
    handoffBanner.hidden = true;
    headEl.innerHTML = '<div><small>三平台实时接待</small><h2>选择或同步一条买家会话</h2></div>';
    streamEl.innerHTML = '<div class="scene-void">' + studioIcon('service') + '<h3>等待会话消息</h3><p>选择平台与店铺后点击「启动客服」或「同步会话」，买家咨询将汇聚到这里。</p></div>';
    goodsBtn.hidden = true;
    goodsRow.hidden = true;
  }

  async function loadMessages(id) {
    const res = await ctx.api('/v1/cs/conversations/' + encodeURIComponent(id) + '/messages?limit=100');
    if (!ctx.active() || selectedId !== id) return;
    currentConv = res.conversation;
    const shop = shops.find(s => s.id === currentConv.shopId);
    goodsBtn.hidden = currentConv.platform !== 'pdd';
    if (currentConv.platform !== 'pdd') goodsRow.hidden = true;
    headEl.innerHTML = '<div><small>' + h((CS_PLATFORM_LABELS[currentConv.platform] || currentConv.platform) + ' · ' + (shop?.shopName || '')) + '</small>' +
      '<h2>' + h(currentConv.customerName || currentConv.customerUid) + '</h2></div>' +
      '<div class="cs-actions">' +
      '<button type="button" class="cs-btn-sm" data-cs-view-orders>客户订单</button>' +
      '<button type="button" class="cs-btn-sm" data-cs-handoff-toggle="' + h(id) + '">' + (currentConv.handoffActive ? '结束接管' : '我来处理') + '</button></div>';
    handoffBanner.hidden = !currentConv.handoffActive;
    if (currentConv.handoffActive) {
      handoffBanner.innerHTML = '<span><strong>AI 已让位，等待人工回复</strong> · 原因：' + h(currentConv.handoffReason || '人工介入') + '</span>' +
        '<button type="button" class="cs-btn-sm" data-cs-handoff-toggle="' + h(id) + '">恢复 AI</button>';
    }
    streamEl.innerHTML = (res.items || []).map(m => {
      const roleText = m.direction === 'in' ? '买家' : (ROLE_LABELS[m.repliedBy] || '客服');
      const time = m.createdAt ? new Date(m.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
      return '<article class="chat-turn" data-sender="' + (m.direction === 'in' ? 'customer' : 'assistant') + '">' +
        '<small>' + h(roleText) + ' · <span class="tnum">' + h(time) + '</span></small><p>' + h(m.content) + '</p>' +
        (m.mediaUrl ? '<img class="cs-media-thumb" src="' + h(m.mediaUrl) + '" alt="买家图片">' : '') + '</article>';
    }).join('') || '<p class="scene-hint">暂无消息记录</p>';
    streamEl.scrollTop = streamEl.scrollHeight;
  }

  root.querySelector('[data-cs-conv-search]').oninput = e => { convQuery = e.target.value; renderList(); };
  root.querySelector('[name="content"]').addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); sendForm.requestSubmit(); }
  });
  shopSel.onchange = () => {
    const s = currentShop();
    if (s) setActiveShopId(ctx, s.platform, s.id);
    void loadAll();
  };
  aiSwitch.onchange = async () => {
    const s = currentShop();
    if (!s) return;
    try { await ctx.api('/v1/cs/shops/' + s.id, { method: 'PATCH', body: { aiEnabled: aiSwitch.checked } }); ctx.notify(aiSwitch.checked ? 'AI 自动回复已开启' : 'AI 自动回复已关闭'); }
    catch (err) { setStatus(describeError(err)); aiSwitch.checked = !aiSwitch.checked; }
  };

  root.addEventListener('click', async e => {
    const platBtn = e.target.closest('[data-cs-live-plat]');
    if (platBtn) { platformFilter = platBtn.dataset.csLivePlat; root.querySelectorAll('[data-cs-live-plat]').forEach(b => b.setAttribute('aria-pressed', String(b === platBtn))); shopSel.value = ''; await loadAll(); return; }
    const hoBtn = e.target.closest('[data-cs-live-handoff]');
    if (hoBtn) { handoffOnly = hoBtn.dataset.csLiveHandoff === 'only'; root.querySelectorAll('[data-cs-live-handoff]').forEach(b => b.setAttribute('aria-pressed', String(b === hoBtn))); await loadAll(); return; }
    const convBtn = e.target.closest('[data-cs-conv]');
    if (convBtn) { selectedId = convBtn.dataset.csConv; renderList(); await loadMessages(selectedId).catch(err => setStatus(describeError(err))); await inspector.reload(); return; }
    if (e.target.closest('[data-cs-refresh-live]')) { await loadAll(); return; }
    const jump = e.target.closest('[data-cs-jump]');
    if (jump) { jumpTab?.(jump.dataset.csJump); return; }
    if (e.target.closest('[data-cs-view-orders]')) { await inspector.switchTo('orders'); return; }
    if (e.target.closest('[data-cs-toggle-goods]')) { goodsRow.hidden = !goodsRow.hidden; return; }
    if (e.target.closest('[data-cs-live-settings]')) {
      const s = currentShop() || shops.find(x => x.id === currentConv?.shopId);
      if (s) openCsSettingsDialog(ctx, s, models, loadAll); else setStatus('请先选择一家店铺');
      return;
    }
    if (e.target.closest('[data-cs-toggle-run]')) {
      const s = currentShop();
      if (!s) return;
      const active = ['running', 'starting', 'reconnecting'].includes((statuses.get(s.id) || {}).state);
      runBtn.disabled = true;
      try { await ctx.api(`/v1/cs/shops/${s.id}/${active ? 'stop' : 'start'}`, { method: 'POST' }); await loadAll(); }
      catch (err) { setStatus(describeError(err)); } finally { runBtn.disabled = false; }
      return;
    }
    if (e.target.closest('[data-cs-sync-shop]')) {
      const s = currentShop();
      if (!s) return;
      syncBtn.disabled = true;
      try { const r = await ctx.api(`/v1/cs/shops/${s.id}/sync`, { method: 'POST' }); ctx.notify(`同步完成（新增 ${r.synced ?? 0} 条）`); await loadAll(); }
      catch (err) { setStatus(describeError(err)); } finally { syncBtn.disabled = false; }
      return;
    }
    const ht = e.target.closest('[data-cs-handoff-toggle]');
    if (ht && currentConv) {
      ht.disabled = true;
      try { await ctx.api('/v1/cs/conversations/' + ht.dataset.csHandoffToggle + '/handoff', { method: 'POST', body: { active: !currentConv.handoffActive, reason: '工作台人工切换' } }); await loadAll(); }
      catch (err) { setStatus(describeError(err)); } finally { ht.disabled = false; }
      return;
    }
    const draftBtn = e.target.closest('[data-cs-live-draft]');
    if (draftBtn && selectedId) {
      draftBtn.disabled = true;
      setStatus('正在调用对话模型拟写草稿…');
      try { const res = await ctx.api('/v1/cs/conversations/' + selectedId + '/draft', { method: 'POST' }); if (res.text) sendForm.elements.content.value = res.text; setStatus(res.handoff ? '建议由人工处理此会话' : ('已生成草稿' + (res.model ? ' · ' + res.model : ''))); }
      catch (err) { setStatus(describeError(err)); } finally { draftBtn.disabled = false; }
    }
  });

  sendForm.onsubmit = async e => {
    e.preventDefault();
    if (!selectedId) return;
    const goodsId = sendForm.elements.goodsId.value.trim();
    const content = sendForm.elements.content.value.trim();
    if (!content && !goodsId) return;
    const submitBtn = sendForm.querySelector('[type="submit"]');
    submitBtn.disabled = true;
    try {
      const res = await ctx.api('/v1/cs/conversations/' + selectedId + '/send', { method: 'POST', body: { content: content || ('发送商品卡片 ' + goodsId), kind: goodsId ? 'goods' : 'text', ...(goodsId ? { goodsId } : {}) } });
      sendForm.elements.content.value = '';
      sendForm.elements.goodsId.value = '';
      setStatus(res.delivered ? '已发送至平台买家并记入工作台' : '已保存消息记录（当前通道未连接实时推送）');
      await loadMessages(selectedId);
    } catch (err) { setStatus(describeError(err)); } finally { submitBtn.disabled = false; }
  };

  const timer = setInterval(() => { if (ctx.active() && !document.hidden && root.getClientRects().length) void loadAll().catch(() => {}); }, 6000);
  ctx.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  void loadAll().catch(() => {});
  return { reload: loadAll };
}
