import { CS_PLATFORM_LABELS } from './cs-shops-panel.js';
import { date, h } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { studioIcon } from './studio-icons.js';

const REPORT_TYPES = [['8', '疑似同行恶意竞争'], ['1', '广告评价'], ['2', '无关内容'], ['3', '泄露隐私']];
const PRESET_TEXTS = [
  '该买家未说明具体质量问题，涉嫌恶意差评或同行竞争干扰正常经营，申请平台核实处理。',
  '评价内容包含广告推广或导流信息，违反平台评价规范，请予屏蔽核处。',
  '买家反馈问题与实际订单商品不符，且拒绝客服沟通，申请核实评价真实性。',
  '评价内容与商品本身无任何关联，疑似误评或凑字数刷评，恳请平台审核处理。',
];

export function opsReviewsPane() {
  return '<div data-ops-reviews-root><div class="ops-reviews-2col"><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('service') + '<h2>多平台评价与 AI 回评</h2>' +
    '<div class="ops-subtabs" style="margin:0 0 0 auto">' +
    [['', '全部'], ['good', '4-5星好评'], ['bad', '1-3星中差评']].map(([k, t]) =>
      '<button type="button" class="ops-subtab" data-rev-tier="' + k + '" aria-pressed="' + (k === '') + '">' + t + '</button>').join('') +
    '</div></header>' +
    '<div class="ops-toolbar">' +
    '<label>目标店铺<select name="revShop"></select></label>' +
    '<label>星级上限<select name="revMaxScore"><option value="">全部星级</option><option value="3">3星及以下</option><option value="2">2星及以下</option><option value="1">仅1星差评</option></select></label>' +
    '<label class="cs-check"><input type="checkbox" name="revUnreplied" checked> 仅看未回评</label>' +
    '<button type="button" class="ops-btn-sm primary" data-ops-rev-sync>同步该店评价</button></div>' +
    '<div class="ops-toolbar"><label class="cs-check"><input type="checkbox" data-rev-select-all> 全选当前</label>' +
    '<span class="scene-hint" data-rev-sel-count>已选 0 条</span>' +
    '<button type="button" class="ops-btn-sm" data-rev-batch-draft>批量 AI 拟稿</button>' +
    '<button type="button" class="ops-btn-sm primary" data-rev-batch-reply>批量发布回评</button>' +
    '<button type="button" class="ops-btn-sm" data-ops-rev-reload style="margin-left:auto">刷新</button></div>' +
    '<p class="scene-hint" role="status" data-ops-rev-msg></p>' +
    '<div class="ops-list" data-ops-rev-list></div></section>' +
    '<aside class="scene-sheet"><header class="scene-panel-title">' + studioIcon('tasks') + '<h2>差评维权与巡检</h2></header>' +
    '<div class="ops-subtabs">' +
    [['batch', '批量举报'], ['scheduled', '定时举报'], ['ai', 'AI 巡检']].map(([k, t]) =>
      '<button type="button" class="ops-subtab" data-rev-side-tab="' + k + '" aria-pressed="' + (k === 'batch') + '">' + t + '</button>').join('') +
    '</div>' +
    '<div data-rev-side-pane="batch">' +
    '<label class="field"><span>举报理由类型</span><select name="batchReportType">' +
    REPORT_TYPES.map(([k, t]) => '<option value="' + k + '">' + t + '</option>').join('') + '</select></label>' +
    '<div class="ops-actions" style="margin:6px 0">' +
    PRESET_TEXTS.map((_, i) => '<button type="button" class="ops-btn-sm" data-rev-preset="' + i + '">常用话术 ' + (i + 1) + '</button>').join('') +
    '</div><label class="field"><span>举报说明（勾选左侧评价后提交）</span>' +
    '<textarea name="batchReportDesc" rows="3" maxlength="500">' + h(PRESET_TEXTS[0]) + '</textarea></label>' +
    '<div class="ops-actions" style="margin-top:8px"><button type="button" class="ops-btn-sm primary" data-rev-batch-report>提交拼多多批量举报</button></div></div>' +
    '<div data-rev-side-pane="scheduled" hidden>' +
    '<label class="cs-check"><input type="checkbox" name="schedEnabled"> 开启每日定时举报</label>' +
    '<label class="field" style="margin-top:8px"><span>执行时间（HH:MM）</span><input name="schedTime" value="09:00" maxlength="8"></label>' +
    '<label class="field" style="margin-top:8px"><span>举报类型</span><select name="schedType">' +
    REPORT_TYPES.map(([k, t]) => '<option value="' + k + '">' + t + '</option>').join('') + '</select></label>' +
    '<label class="field" style="margin-top:8px"><span>固定举报理由</span><textarea name="schedTpl" rows="3" maxlength="500">' + h(PRESET_TEXTS[0]) + '</textarea></label>' +
    '<div class="ops-actions" style="margin-top:8px"><button type="button" class="ops-btn-sm primary" data-rev-save-sched="scheduled">保存定时策略</button></div></div>' +
    '<div data-rev-side-pane="ai" hidden>' +
    '<label class="cs-check"><input type="checkbox" name="aiPatrolEnabled"> 开启 AI 恶意差评巡检</label>' +
    '<label class="field" style="margin-top:8px"><span>默认举报类型</span><select name="aiPatrolType">' +
    REPORT_TYPES.map(([k, t]) => '<option value="' + k + '">' + t + '</option>').join('') + '</select></label>' +
    '<label class="field" style="margin-top:8px"><span>申诉补充模板</span><textarea name="aiPatrolTpl" rows="3" maxlength="500">' + h(PRESET_TEXTS[2]) + '</textarea></label>' +
    '<div class="ops-actions" style="margin-top:8px"><button type="button" class="ops-btn-sm primary" data-rev-save-sched="ai">保存 AI 巡检策略</button></div></div>' +
    '<p class="scene-hint" style="margin-top:10px" data-rev-side-msg></p></aside></div></div>';
}

export function bindOpsReviewsPanel(ctx) {
  const root = document.querySelector('[data-ops-reviews-root]');
  if (!root || !ctx.active()) return null;
  const shopSel = root.querySelector('[name="revShop"]');
  const scoreSel = root.querySelector('[name="revMaxScore"]');
  const unrepEl = root.querySelector('[name="revUnreplied"]');
  const listEl = root.querySelector('[data-ops-rev-list]');
  const msgEl = root.querySelector('[data-ops-rev-msg]');
  const sideMsg = root.querySelector('[data-rev-side-msg]');
  const selCountEl = root.querySelector('[data-rev-sel-count]');
  const selectAllEl = root.querySelector('[data-rev-select-all]');
  let shops = [];
  let reviews = [];
  let tier = '';
  const selectedIds = new Set();
  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };
  const updCount = () => { selCountEl.textContent = '已选 ' + selectedIds.size + ' 条'; };

  async function loadSchedules() {
    if (!shopSel.value) return;
    const { items = [] } = await ctx.api('/v1/ops/reviews/schedules?shopId=' + encodeURIComponent(shopSel.value)).catch(() => ({ items: [] }));
    if (!ctx.active()) return;
    const sch = items.find(x => x.mode === 'scheduled');
    const ai = items.find(x => x.mode === 'ai');
    if (sch) {
      root.querySelector('[name="schedEnabled"]').checked = Boolean(sch.enabled);
      root.querySelector('[name="schedTime"]').value = sch.dailyTime || '09:00';
      root.querySelector('[name="schedType"]').value = sch.reportType || '8';
      root.querySelector('[name="schedTpl"]').value = sch.template || PRESET_TEXTS[0];
    }
    if (ai) {
      root.querySelector('[name="aiPatrolEnabled"]').checked = Boolean(ai.enabled);
      root.querySelector('[name="aiPatrolType"]').value = ai.reportType || '8';
      root.querySelector('[name="aiPatrolTpl"]').value = ai.template || PRESET_TEXTS[2];
    }
  }

  async function load() {
    const sRes = await ctx.api('/v1/cs/shops');
    if (!ctx.active()) return;
    shops = sRes.items || [];
    const prev = shopSel.value;
    shopSel.innerHTML = '<option value="">全部已授权店铺</option>' +
      shops.map(s => '<option value="' + h(s.id) + '">' + h((CS_PLATFORM_LABELS[s.platform] || s.platform) + ' · ' + s.shopName) + '</option>').join('');
    if (prev && shops.some(s => s.id === prev)) shopSel.value = prev;
    else if (!prev && shops.length === 1) shopSel.value = shops[0].id;
    const qs = new URLSearchParams();
    if (shopSel.value) qs.set('shopId', shopSel.value);
    if (tier === 'good') qs.set('minScore', '4');
    else if (tier === 'bad') qs.set('maxScore', '3');
    else if (scoreSel.value) qs.set('maxScore', scoreSel.value);
    if (unrepEl.checked) qs.set('unrepliedOnly', 'true');
    const rRes = await ctx.api('/v1/ops/reviews?' + qs.toString());
    if (!ctx.active()) return;
    reviews = rRes.items || [];
    selectedIds.clear();
    selectAllEl.checked = false;
    updCount();
    render();
    void loadSchedules();
  }

  function render() {
    const shopName = id => shops.find(s => s.id === id)?.shopName || '未知店铺';
    listEl.innerHTML = reviews.map(r => {
      const rawA = r.aiReportAnalysis;
      const a = rawA && (rawA.reasoning || rawA.describes || typeof rawA.shouldReport === 'boolean') ? rawA : null;
      const replied = Number(r.replyStatus) > 0;
      const badge = replied ? '<span class="ops-badge" data-tone="ok">已回评</span>'
        : r.isReported ? '<span class="ops-badge" data-tone="warn">已举报</span>' : '';
      return '<article class="ops-card" data-ops-review-id="' + h(r.id) + '">' +
        '<div class="ops-row-head"><div style="display:flex;align-items:center;gap:8px">' +
        '<input type="checkbox" data-rev-check="' + h(r.id) + '"' + (selectedIds.has(r.id) ? ' checked' : '') + '>' +
        '<strong>' + h(r.score) + '★ · ' + h(r.goodsName || r.goodsId || '商品评价') + '</strong> ' + badge + '</div>' +
        '<small>' + h((CS_PLATFORM_LABELS[r.platform] || r.platform) + ' · ' + shopName(r.shopId) + ' · ' + (r.reviewTime || date(r.createdAt))) + '</small></div>' +
        '<p class="ops-quote">' + h(r.content || '（买家未填写文字）') + '</p>' +
        (r.aiDraft || r.replyText ? '' : '<p class="scene-hint">可点击「AI 生成回复」或勾选多条批量拟稿。</p>') +
        (a ? '<div class="ops-callout"><strong>AI 判定：' + (a.shouldReport ? '建议发起平台维权举报' : '常规评价，建议温和沟通') + '（' + h(a.confidence || 'normal') + '）</strong>' +
          '<small>' + h(a.reasoning || a.describes || '') + '</small></div>' : '') +
        '<div class="ops-actions"><textarea data-rev-input="' + h(r.id) + '" rows="2" maxlength="500" placeholder="输入或编辑回评内容…">' + h(r.replyText || r.aiDraft || '') + '</textarea></div>' +
        '<div class="ops-actions" style="margin-top:6px">' +
        '<button type="button" class="ops-btn-sm" data-rev-draft="' + h(r.id) + '">AI 生成回复</button>' +
        '<button type="button" class="ops-btn-sm primary" data-rev-send="' + h(r.id) + '">提交回评</button>' +
        (r.score <= 3 ? '<button type="button" class="ops-btn-sm" data-rev-analyze="' + h(r.id) + '">AI 恶意研判</button>' : '') +
        (r.platform === 'pdd' && r.score <= 3 ? '<button type="button" class="ops-btn-sm" data-rev-report="' + h(r.id) + '">举报恶意差评</button>' : '') +
        '</div></article>';
    }).join('') || '<p class="scene-hint">当前筛选条件下暂无评价记录。可选择拼多多或抖店后点击「同步该店评价」。</p>';
  }

  root.addEventListener('change', e => {
    const ck = e.target.closest('[data-rev-check]');
    if (ck) {
      if (ck.checked) selectedIds.add(ck.dataset.revCheck); else selectedIds.delete(ck.dataset.revCheck);
      updCount();
      return;
    }
    if (e.target === selectAllEl) {
      reviews.forEach(r => { if (selectAllEl.checked) selectedIds.add(r.id); else selectedIds.delete(r.id); });
      listEl.querySelectorAll('[data-rev-check]').forEach(c => { c.checked = selectAllEl.checked; });
      updCount();
      return;
    }
    if (e.target.matches('[name="revShop"],[name="revMaxScore"],[name="revUnreplied"]')) void load().catch(err => setMsg(describeError(err)));
  });

  root.addEventListener('click', async e => {
    const tierBtn = e.target.closest('[data-rev-tier]');
    if (tierBtn) {
      tier = tierBtn.dataset.revTier;
      root.querySelectorAll('[data-rev-tier]').forEach(b => b.setAttribute('aria-pressed', String(b === tierBtn)));
      return void load().catch(err => setMsg(describeError(err)));
    }
    const sideTab = e.target.closest('[data-rev-side-tab]');
    if (sideTab) {
      const k = sideTab.dataset.revSideTab;
      root.querySelectorAll('[data-rev-side-tab]').forEach(b => b.setAttribute('aria-pressed', String(b === sideTab)));
      root.querySelectorAll('[data-rev-side-pane]').forEach(p => { p.hidden = p.dataset.revSidePane !== k; });
      return;
    }
    const presetBtn = e.target.closest('[data-rev-preset]');
    if (presetBtn) { root.querySelector('[name="batchReportDesc"]').value = PRESET_TEXTS[Number(presetBtn.dataset.revPreset)] || ''; return; }
    const btn = e.target.closest('button');
    if (!btn) return;
    try {
      if (btn.hasAttribute('data-ops-rev-sync')) {
        const targetShopId = shopSel.value || shops.find(s => s.platform !== 'qianniu')?.id || '';
        if (!targetShopId) return setMsg('请先绑定一个拼多多或抖店店铺再同步评价');
        shopSel.value = targetShopId;
        btn.disabled = true;
        const r = await ctx.api('/v1/ops/reviews/sync', { method: 'POST', body: { shopId: targetShopId } });
        setMsg(`已同步 ${r.total ?? 0} 条评价（新增 ${r.inserted ?? 0}，更新 ${r.updated ?? 0}）`);
        return await load();
      }
      if (btn.hasAttribute('data-ops-rev-reload')) return await load();
      if (btn.hasAttribute('data-rev-batch-draft')) {
        const ids = [...selectedIds].slice(0, 30);
        if (!ids.length) return setMsg('请先勾选需要 AI 拟稿的评价');
        btn.disabled = true; setMsg(`正在为 ${ids.length} 条评价生成回复…`);
        const r = await ctx.api('/v1/ops/reviews/batch-draft', { method: 'POST', body: { ids } });
        setMsg(`批量拟稿完成：成功 ${r.results.filter(x => x.ok).length} 条`);
        return await load();
      }
      if (btn.hasAttribute('data-rev-batch-reply')) {
        const items = [...selectedIds].slice(0, 30).map(id => ({ id, content: (listEl.querySelector('[data-rev-input="' + id + '"]')?.value || '').trim() })).filter(x => x.content);
        if (!items.length) return setMsg('勾选评价的回复文本框均为空，请先填写或批量拟稿');
        btn.disabled = true;
        const r = await ctx.api('/v1/ops/reviews/batch-reply', { method: 'POST', body: { items } });
        setMsg(`批量发布回评完成：成功 ${r.succeeded ?? 0} 条`);
        return await load();
      }
      if (btn.hasAttribute('data-rev-batch-report')) {
        const ids = [...selectedIds].slice(0, 50);
        const describes = root.querySelector('[name="batchReportDesc"]').value.trim();
        if (!ids.length || !describes) return setMsg('请先勾选需要举报的拼多多差评并填写说明');
        btn.disabled = true;
        const r = await ctx.api('/v1/ops/reviews/batch-report', { method: 'POST', body: { ids, reportType: root.querySelector('[name="batchReportType"]').value, describes } });
        sideMsg.textContent = `批量举报结束：成功 ${r.succeeded}，失败 ${r.failed}`;
        return await load();
      }
      if (btn.dataset.revSaveSched) {
        const targetShopId = shopSel.value || shops[0]?.id || '';
        if (!targetShopId) { sideMsg.textContent = '请先在左侧选择目标店铺'; return; }
        shopSel.value = targetShopId;
        const mode = btn.dataset.revSaveSched;
        const body = mode === 'scheduled'
          ? { shopId: targetShopId, mode, dailyTime: root.querySelector('[name="schedTime"]').value || '09:00', reportType: root.querySelector('[name="schedType"]').value, template: root.querySelector('[name="schedTpl"]').value, enabled: root.querySelector('[name="schedEnabled"]').checked }
          : { shopId: targetShopId, mode, dailyTime: '09:00', reportType: root.querySelector('[name="aiPatrolType"]').value, template: root.querySelector('[name="aiPatrolTpl"]').value, enabled: root.querySelector('[name="aiPatrolEnabled"]').checked };
        await ctx.api('/v1/ops/reviews/schedules', { method: 'POST', body });
        sideMsg.textContent = (mode === 'scheduled' ? '定时举报' : 'AI 巡检') + '策略已保存';
        return;
      }
      if (btn.dataset.revDraft) {
        btn.disabled = true;
        const r = await ctx.api('/v1/ops/reviews/' + encodeURIComponent(btn.dataset.revDraft) + '/draft-reply', { method: 'POST', body: {} });
        const ta = listEl.querySelector('[data-rev-input="' + btn.dataset.revDraft + '"]');
        if (ta) ta.value = r.text || '';
        return setMsg('已生成回评草稿，可修改后提交');
      }
      if (btn.dataset.revSend) {
        const id = btn.dataset.revSend;
        const content = listEl.querySelector('[data-rev-input="' + id + '"]')?.value?.trim() || '';
        if (!content) return setMsg('请先填写回评内容');
        btn.disabled = true;
        await ctx.api('/v1/ops/reviews/' + encodeURIComponent(id) + '/reply', { method: 'POST', body: { content } });
        ctx.notify('回评已提交'); return await load();
      }
      if (btn.dataset.revAnalyze) {
        btn.disabled = true;
        await ctx.api('/v1/ops/reviews/' + encodeURIComponent(btn.dataset.revAnalyze) + '/analyze-report', { method: 'POST', body: {} });
        return await load();
      }
      if (btn.dataset.revReport) {
        const id = btn.dataset.revReport;
        const rev = reviews.find(x => x.id === id);
        const describes = rev?.aiReportAnalysis?.describes || PRESET_TEXTS[0];
        btn.disabled = true;
        await ctx.api('/v1/ops/reviews/' + encodeURIComponent(id) + '/report', { method: 'POST', body: { reportType: rev?.aiReportAnalysis?.reportType || '8', describes } });
        ctx.notify('举报请求已提交拼多多'); return await load();
      }
    } catch (err) { setMsg(describeError(err)); } finally { btn.disabled = false; }
  });

  void load().catch(err => setMsg(describeError(err)));
  return { reload: () => load().catch(() => {}) };
}
