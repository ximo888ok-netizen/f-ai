import { confirmDialog, field, form, h, input } from './live-ui.js';
import { getActiveShopId } from './cs-shops-panel.js';
import { studioIcon } from './studio-icons.js';
import { describeError } from './studio-errors.js';

function isoDay(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10);
}
const fmt = (n, suffix = '') => (n == null ? '—' : String(n) + suffix);

export function opsAdsPane() {
  return '<div data-ops-ads-root><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('operations') + '<h2>拼多多推广投放中心</h2>' +
    '<a class="smallbtn" href="#commerce/shops">去绑定拼多多店</a></header>' +
    '<div class="ops-toolbar">' +
    '<label>拼多多店铺<select name="adShop"></select></label>' +
    '<label>开始<input type="date" name="adBegin" value="' + isoDay(-6) + '"></label>' +
    '<label>结束<input type="date" name="adEnd" value="' + isoDay(0) + '"></label>' +
    '<button type="button" class="ops-btn-sm primary" data-ops-ad-load>拉取推广数据</button>' +
    '<button type="button" class="ops-btn-sm" data-ops-ad-diagnose>投流诊断</button></div>' +
    '<p class="scene-hint" role="status" data-ops-ad-msg></p>' +
    '<div class="ops-account-bar" data-ops-ad-account hidden></div>' +
    '<div class="ops-kpis" data-ops-ad-kpis></div>' +
    '<div class="ops-callout" data-ops-ad-ai hidden></div>' +
    '<div class="ops-list" data-ops-ad-list></div>' +
    '<div class="ops-split-2" data-ops-ad-split hidden></div>' +
    '<details class="scene-fold"><summary>新建商品推广计划</summary>' +
    form('ops-ad-create',
      '<div class="ops-grid-2">' + field('商品 ID', input('goodsId', 'required maxlength="64"')) +
      field('日预算（元）', input('maxCostYuan', 'type="number" min="1" step="0.01" value="100" required')) + '</div>' +
      field('目标投产比 ROI', input('targetRoi', 'type="number" min="0.1" step="0.01" value="3.5" required')),
      '确认创建计划') +
    '</details></section></div>';
}

export function bindOpsAdsPanel(ctx) {
  const root = document.querySelector('[data-ops-ads-root]');
  if (!root || !ctx.active()) return null;
  const shopSel = root.querySelector('[name="adShop"]');
  const beginEl = root.querySelector('[name="adBegin"]');
  const endEl = root.querySelector('[name="adEnd"]');
  const msgEl = root.querySelector('[data-ops-ad-msg]');
  const acctEl = root.querySelector('[data-ops-ad-account]');
  const kpiEl = root.querySelector('[data-ops-ad-kpis]');
  const aiBox = root.querySelector('[data-ops-ad-ai]');
  const listEl = root.querySelector('[data-ops-ad-list]');
  const splitEl = root.querySelector('[data-ops-ad-split]');
  let shops = [];
  let promotions = [];
  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };

  async function initShops() {
    const res = await ctx.api('/v1/cs/shops?platform=pdd');
    if (!ctx.active()) return;
    shops = res.items || [];
    const pref = getActiveShopId(ctx, 'pdd');
    shopSel.innerHTML = shops.length
      ? shops.map(s => '<option value="' + h(s.id) + '">' + h(s.shopName + (s.accountRole === 'ops' ? ' (运营)' : '')) + '</option>').join('')
      : '<option value="">暂无已接入拼多多店铺</option>';
    if (shops.some(s => s.id === pref)) shopSel.value = pref;
  }

  async function loadOverview() {
    const shopId = shopSel.value;
    if (!shopId) { setMsg('请先在「店铺管理」接入拼多多运营店铺'); return; }
    const data = await ctx.api('/v1/ops/ads/overview', {
      method: 'POST', body: { shopId, beginDate: beginEl.value, endDate: endEl.value },
    });
    if (!ctx.active()) return;
    promotions = data.promotions || [];
    const ov = data.overview || {};
    const sum = data.summary || {};
    if (data.advertiser?.advertiserName) {
      acctEl.hidden = false;
      acctEl.innerHTML = '<span>推广账户：<strong>' + h(data.advertiser.advertiserName) + '</strong></span>' +
        '<small class="tnum">mallId ' + h(data.advertiser.mallId) + ' · 更新于 ' + h(new Date().toLocaleTimeString('zh-CN')) + '</small>';
    } else acctEl.hidden = true;

    kpiEl.innerHTML = [
      ['账户可用余额', fmt(ov.spendableYuan, ' 元')],
      ['周期总花费', fmt(sum.spendYuan, ' 元')],
      ['净成交 GMV', fmt(sum.gmvYuan, ' 元')],
      ['净投产 ROI', fmt(sum.roi)],
      ['成交单数', fmt(sum.orderNum, ' 单')],
      ['每单成本', fmt(sum.costPerOrderYuan, ' 元')],
    ].map(([k, v]) => '<div class="ops-kpi"><small>' + k + '</small><strong class="tnum">' + h(v) + '</strong></div>').join('');
    renderPromotions();
    renderSplit(data.hourly || [], data.limits || []);
    setMsg('已拉取 ' + promotions.length + ' 条推广计划');
  }

  function renderSplit(hourly, limits) {
    if (!hourly.length && !limits.length) { splitEl.hidden = true; return; }
    splitEl.hidden = false;
    const hRows = hourly.slice(0, 24).map(r => '<tr><td class="tnum">' + h(r.date) + '</td><td class="tnum">' + h(fmt(r.metrics?.impression)) +
      '</td><td class="tnum">' + h(fmt(r.metrics?.spendYuan)) + '</td><td class="tnum">' + h(fmt(r.metrics?.gmvYuan)) +
      '</td><td class="tnum">' + h(fmt(r.metrics?.roi)) + '</td></tr>').join('');
    const lRows = limits.map(l => '<tr><td>' + h(l.item) + '</td><td class="tnum">' + h(l.rule) + '</td><td><small>' + h(l.field) + '</small></td></tr>').join('');
    splitEl.innerHTML = '<div class="ops-card"><strong>分时报表（最近 24 小时）</strong>' +
      (hRows ? '<div class="scene-table-scroll"><table><thead><tr><th>时段</th><th>曝光</th><th>花费</th><th>成交</th><th>ROI</th></tr></thead><tbody>' + hRows + '</tbody></table></div>'
        : '<p class="scene-hint">暂无分时明细数据</p>') + '</div>' +
      '<div class="ops-card"><strong>平台变更额度约束（实测值）</strong>' +
      '<div class="scene-table-scroll"><table><thead><tr><th>动作</th><th>额度</th><th>依据字段</th></tr></thead><tbody>' + lRows + '</tbody></table></div></div>';
  }

  function renderPromotions() {
    listEl.innerHTML = promotions.map(p => {
      const m = p.report || {};
      return '<article class="ops-card" data-ad-id="' + h(p.adId) + '">' +
        '<div class="ops-row-head"><div><strong>' + h(p.adName || p.goodsName || p.adId) + '</strong> <small class="tnum">ID:' + h(p.adId) + ' · 商品:' + h(p.goodsId || '—') + '</small></div>' +
        '<span class="ops-badge" data-tone="' + (p.running ? 'ok' : 'warn') + '">' + h(p.operateStatusText) + '</span></div>' +
        '<small class="tnum">日预算 ¥' + h(fmt(p.maxCostYuan)) + ' · 目标ROI ' + h(fmt(p.targetRoi)) + ' · 花费 ¥' + h(fmt(m.spendYuan)) + ' · GMV ¥' + h(fmt(m.gmvYuan)) + ' · 实际ROI ' + h(fmt(m.roi)) +
        (p.budgetChangeLeftToday != null ? ' · 今日可改预算 ' + h(p.budgetChangeLeftToday) + ' 次' : '') + '</small>' +
        '<div class="ops-actions">' +
        '<input type="number" step="0.01" min="1" value="' + h(p.maxCostYuan ?? 100) + '" data-ad-budget-val="' + h(p.adId) + '" style="width:92px">' +
        '<button type="button" class="ops-btn-sm" data-ad-budget-btn="' + h(p.adId) + '">改预算</button>' +
        '<input type="number" step="0.1" min="0.1" value="' + h(p.targetRoi ?? 3.0) + '" data-ad-roi-val="' + h(p.adId) + '" style="width:82px">' +
        '<button type="button" class="ops-btn-sm" data-ad-roi-btn="' + h(p.adId) + '">改 ROI</button>' +
        '<button type="button" class="ops-btn-sm" data-ad-toggle="' + h(p.adId) + '" data-running="' + p.running + '">' + (p.running ? '暂停计划' : '开启推广') + '</button>' +
        '</div></article>';
    }).join('') || '<p class="scene-hint">该日期区间暂无推广计划。</p>';
  }

  root.addEventListener('click', async e => {
    if (e.target.closest('[data-ops-ad-load]')) {
      const btn = e.target.closest('[data-ops-ad-load]');
      btn.disabled = true;
      try { await loadOverview(); } catch (err) { setMsg(describeError(err)); } finally { btn.disabled = false; }
      return;
    }
    if (e.target.closest('[data-ops-ad-diagnose]')) {
      const shopId = shopSel.value;
      if (!shopId) { setMsg('请先选择拼多多店铺'); return; }
      const btn = e.target.closest('[data-ops-ad-diagnose]');
      btn.disabled = true;
      try {
        const res = await ctx.api('/v1/ops/ads/diagnose', { method: 'POST', body: { shopId, beginDate: beginEl.value, endDate: endEl.value } });
        const d = res.diagnosis;
        aiBox.hidden = false;
        aiBox.innerHTML = '<strong>健康度：' + h(d.healthScore) + ' 分 · ' + h(d.headline) + '</strong>' +
          (d.actions || []).map(a => '<p>[' + h(a.priority) + '] ' + h(a.goodsName || a.adId) + ' → <b>' + h(a.action) + '</b>：' + h(a.reason) + '</p>').join('') +
          (d.riskWarnings || []).map(w => '<small>风险：' + h(w) + '</small>').join('');
      } catch (err) { setMsg(describeError(err)); } finally { btn.disabled = false; }
      return;
    }
    const bBtn = e.target.closest('[data-ad-budget-btn]');
    if (bBtn) {
      const adId = bBtn.dataset.adBudgetBtn;
      const val = Number(root.querySelector('[data-ad-budget-val="' + adId + '"]')?.value);
      const old = promotions.find(x => x.adId === adId)?.maxCostYuan ?? '—';
      if (!await confirmDialog('确认修改推广预算', `计划 ${adId} 日预算将由 ¥${old} 修改为 ¥${val}，即时生效且消耗余额。继续？`)) return;
      bBtn.disabled = true;
      try {
        const r = await ctx.api('/v1/ops/ads/update-budget', { method: 'POST', body: { shopId: shopSel.value, adId, maxCostYuan: val } });
        if (!r.success) throw new Error(r.error || '预算修改失败');
        ctx.notify('日预算已修改为 ¥' + val);
        await loadOverview();
      } catch (err) { setMsg(describeError(err)); } finally { bBtn.disabled = false; }
      return;
    }
    const rBtn = e.target.closest('[data-ad-roi-btn]');
    if (rBtn) {
      const adId = rBtn.dataset.adRoiBtn;
      const val = Number(root.querySelector('[data-ad-roi-val="' + adId + '"]')?.value);
      const old = promotions.find(x => x.adId === adId)?.targetRoi ?? '—';
      if (!await confirmDialog('确认修改目标 ROI', `计划 ${adId} 目标 ROI 将由 ${old} 调整为 ${val}（平台限制 7 天 1 次）。继续？`)) return;
      rBtn.disabled = true;
      try {
        const r = await ctx.api('/v1/ops/ads/update-bid', { method: 'POST', body: { shopId: shopSel.value, adId, targetRoi: val } });
        if (!r.success) throw new Error(r.error || 'ROI 修改失败');
        ctx.notify('目标 ROI 已更新');
        await loadOverview();
      } catch (err) { setMsg(describeError(err)); } finally { rBtn.disabled = false; }
      return;
    }
    const tBtn = e.target.closest('[data-ad-toggle]');
    if (tBtn) {
      const adId = tBtn.dataset.adToggle;
      const nextRunning = tBtn.dataset.running !== 'true';
      if (!await confirmDialog('确认启停计划', (nextRunning ? '开启' : '暂停') + '推广计划 ' + adId + '？')) return;
      tBtn.disabled = true;
      try {
        const r = await ctx.api('/v1/ops/ads/update-status', { method: 'POST', body: { shopId: shopSel.value, adIds: [adId], running: nextRunning } });
        if (!r.success) throw new Error(r.error || '启停操作失败');
        ctx.notify('推广状态已更新');
        await loadOverview();
      } catch (err) { setMsg(describeError(err)); } finally { tBtn.disabled = false; }
    }
  });

  ctx.submit('ops-ad-create', async data => {
    const shopId = shopSel.value;
    if (!shopId) throw new Error('请先选择拼多多店铺');
    const body = { shopId, goodsId: data.get('goodsId'), maxCostYuan: Number(data.get('maxCostYuan')), targetRoi: Number(data.get('targetRoi')) };
    if (!await confirmDialog('确认新建推广计划', `将为商品 ${body.goodsId} 创建日预算 ¥${body.maxCostYuan} 的推广计划，确定继续？`)) return;
    const r = await ctx.api('/v1/ops/ads/create', { method: 'POST', body });
    if (!r.success) throw new Error(r.error || '创建计划失败');
    ctx.notify('已创建推广计划');
    await loadOverview();
  });

  void initShops().catch(() => {});
  return { reload: initShops };
}
