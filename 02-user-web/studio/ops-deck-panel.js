import { CS_PLATFORM_LABELS, getActiveShopId, setActiveShopId } from './cs-shops-panel.js';
import { h } from './live-ui.js';
import { studioIcon } from './studio-icons.js';

const SIGNAL_FILTERS = [['all', '全部'], ['critical', '危急'], ['attention', '待办'], ['info', '提示']];

function sparklineSvg(metrics) {
  const vals = [
    Math.max(1, metrics.sessions || 0),
    Math.max(0, metrics.unread || 0),
    Math.max(0, metrics.unrepliedReviews || 0),
    Math.max(0, metrics.invPending || 0),
    Math.max(0, metrics.invSent || 0),
    Math.max(0, metrics.invReviewed || 0),
  ];
  const max = Math.max(1, ...vals);
  const pts = vals.map((v, i) => `${10 + i * 44},${42 - Math.round((v / max) * 32)}`).join(' ');
  return `<svg class="ops-spark" viewBox="0 0 240 48" aria-label="指标趋势"><polyline fill="none" stroke="var(--brand)" stroke-width="2" points="${pts}"/></svg>`;
}

export function opsDeckPane() {
  return '<div data-ops-deck-root>' +
    '<div class="ops-toolbar" style="margin-bottom:10px">' +
    '<div class="ops-subtabs" style="margin:0" data-deck-plats>' +
    [['pdd', '拼多多指挥台'], ['douyin', '抖店指挥台'], ['qianniu', '千牛指挥台']].map(([k, t]) =>
      '<button type="button" class="ops-subtab" data-deck-plat="' + k + '" aria-pressed="' + (k === 'pdd') + '">' + t + '</button>').join('') +
    '</div><span class="scene-hint" data-deck-hint>各平台舰队与信号严格隔离展示</span>' +
    '<button type="button" class="ops-btn-sm" data-deck-refresh style="margin-left:auto">刷新指挥台</button></div>' +
    '<div class="ops-deck-3col">' +
    '<aside class="ops-deck-rail"><header class="scene-panel-title">' + studioIcon('desk') + '<h2 data-deck-plat-title>拼多多店铺</h2></header>' +
    '<div class="ops-list" data-deck-fleet></div>' +
    '<button type="button" class="ops-btn-sm" data-deck-go-tab="shops" style="margin-top:8px">+ 店铺管理与登录</button></aside>' +
    '<section class="ops-deck-feed"><div class="ops-row-head" style="margin-bottom:10px"><div><h2>需要你处理</h2></div>' +
    '<div class="ops-subtabs" style="margin:0">' +
    SIGNAL_FILTERS.map(([k, t]) => '<button type="button" class="ops-subtab" data-deck-sig-filter="' + k + '" aria-pressed="' + (k === 'all') + '">' + t + '</button>').join('') +
    '</div></div><div class="ops-list" data-deck-signals></div></section>' +
    '<aside class="ops-deck-inspector" data-deck-inspector><p class="scene-hint">正在读取平台快照…</p></aside>' +
    '</div></div>';
}

export function bindOpsDeckPanel(ctx, jumpTab) {
  const root = document.querySelector('[data-ops-deck-root]');
  if (!root || !ctx.active()) return null;
  let platform = 'pdd';
  let sigFilter = 'all';
  let deck = { fleet: [], signals: [] };
  let activeShopId = '';

  const platTitle = root.querySelector('[data-deck-plat-title]');
  const fleetEl = root.querySelector('[data-deck-fleet]');
  const sigEl = root.querySelector('[data-deck-signals]');
  const insEl = root.querySelector('[data-deck-inspector]');

  async function load() {
    const data = await ctx.api('/v1/ops/deck?platform=' + encodeURIComponent(platform));
    if (!ctx.active()) return;
    deck = data;
    const saved = getActiveShopId(ctx, platform);
    activeShopId = deck.fleet.some(s => s.id === saved) ? saved : (deck.fleet[0]?.id || '');
    if (activeShopId) setActiveShopId(ctx, platform, activeShopId);
    render();
  }

  function render() {
    platTitle.textContent = (CS_PLATFORM_LABELS[platform] || platform) + '店铺 (' + deck.fleet.length + ')';
    root.querySelectorAll('[data-deck-plat]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.deckPlat === platform)));
    root.querySelectorAll('[data-deck-sig-filter]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.deckSigFilter === sigFilter)));

    fleetEl.innerHTML = deck.fleet.map(s => '<button type="button" class="ops-fleet-item" data-deck-shop="' + h(s.id) + '" aria-pressed="' + (s.id === activeShopId) + '">' +
      '<div class="ops-row-head"><strong>' + h(s.shopName) + '</strong>' +
      (s.pending > 0 ? '<span class="ops-badge" data-tone="warn">' + h(s.pending) + '</span>' : '<span class="ops-badge" data-tone="ok">正常</span>') +
      '</div><small>' + (s.status === 'logged_in' ? '已登录' : '待重登') + ' · 会话 ' + h(s.metrics.sessions) + '</small></button>').join('') ||
      '<p class="scene-hint">该平台暂无店铺，点击下方前往绑定。</p>';

    const visibleSigs = deck.signals.filter(s => (sigFilter === 'all' || s.level === sigFilter) && (!activeShopId || s.shopId === activeShopId));
    sigEl.innerHTML = visibleSigs.map(s => '<article class="ops-card"><div class="ops-row-head"><div>' +
      '<span class="ops-badge" data-tone="' + (s.level === 'critical' ? 'bad' : s.level === 'attention' ? 'warn' : 'ok') + '">' + h(s.kind) + '</span> ' +
      '<strong>' + h(s.title) + '</strong></div>' +
      '<small>' + h(s.shopName) + '</small></div>' +
      '<p class="scene-hint">' + h(s.desc) + '</p>' +
      '<div class="ops-actions">' +
      (s.targetRoute ? '<a class="ops-btn-sm primary" href="#' + h(s.targetRoute) + '">立即处理</a>'
        : '<button type="button" class="ops-btn-sm primary" data-deck-go-tab="' + h(s.targetTab || 'reviews') + '">去处理</button>') +
      '</div></article>').join('') || '<p class="scene-hint">当前条件下暂无待处理异常信号。</p>';

    const cur = deck.fleet.find(s => s.id === activeShopId);
    if (!cur) {
      insEl.innerHTML = '<header class="scene-panel-title">' + studioIcon('operations') + '<h2>店铺检查器</h2></header><p class="scene-hint">当前平台尚未接入店铺。</p>';
      return;
    }
    const m = cur.metrics;
    insEl.innerHTML = '<header class="scene-panel-title">' + studioIcon('operations') + '<h2>' + h(cur.shopName) + '</h2></header>' +
      '<div class="cs-grid-2">' +
      [['会话总数', m.sessions], ['未读消息', m.unread], ['待回评价', m.unrepliedReviews], ['待发邀评', m.invPending]]
        .map(([k, v]) => '<div class="ops-kpi"><small>' + k + '</small><strong class="tnum">' + h(v) + '</strong></div>').join('') +
      '</div>' +
      sparklineSvg(m) +
      '<dl class="ops-kv">' +
      '<div><dt>平台区</dt><dd>' + h(CS_PLATFORM_LABELS[platform]) + '</dd></div>' +
      '<div><dt>待人工接管</dt><dd class="tnum">' + h(m.handoffs) + '</dd></div>' +
      '<div><dt>风控记录</dt><dd class="tnum">' + h(m.risks) + '</dd></div>' +
      '<div><dt>报名失败</dt><dd class="tnum">' + h(m.enrollFailed) + '</dd></div></dl>' +
      '<div class="ops-actions"><a class="ops-btn-sm primary" href="#customer/live">打开客服台</a>' +
      (platform === 'pdd' ? '<button type="button" class="ops-btn-sm" data-deck-go-tab="ads">推广投放</button>' : '') +
      (platform === 'douyin' ? '<button type="button" class="ops-btn-sm" data-deck-go-tab="kol">达人外联</button>' : '') +
      '</div>';
  }

  root.addEventListener('click', e => {
    const plat = e.target.closest('[data-deck-plat]');
    if (plat) { platform = plat.dataset.deckPlat; void load(); return; }
    const sigF = e.target.closest('[data-deck-sig-filter]');
    if (sigF) { sigFilter = sigF.dataset.deckSigFilter; render(); return; }
    const shopBtn = e.target.closest('[data-deck-shop]');
    if (shopBtn) { activeShopId = shopBtn.dataset.deckShop; setActiveShopId(ctx, platform, activeShopId); render(); return; }
    const jump = e.target.closest('[data-deck-go-tab]');
    if (jump) { jumpTab?.(jump.dataset.deckGoTab); return; }
    if (e.target.closest('[data-deck-refresh]')) void load();
  });

  void load().catch(() => {});
  return { reload: load };
}
