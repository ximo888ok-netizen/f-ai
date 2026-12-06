import { date, field, form, h, input, textarea } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { describeError } from './studio-errors.js';

export function opsListingPane() {
  return '<div class="shop-layout" data-ops-listing-root><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('copywriting') + '<h2>商品标题与卖点优化</h2></header>' +
    '<div class="ops-subtabs">' +
    [['title', '标题诊断与优化'], ['sku', 'SKU 价格带矩阵'], ['points', 'L1–L4 核心卖点'], ['history', '优化历史']].map(([k, t]) =>
      '<button type="button" class="ops-subtab" data-ops-lst-tab="' + k + '" aria-pressed="' + (k === 'title') + '">' + t + '</button>').join('') +
    '</div>' +
    '<div data-ops-lst-pane="title">' + form('ops-opt-title',
      '<div class="ops-grid-2">' + field('核心商品主体词', input('productName', 'required maxlength="120" placeholder="如：建盏茶杯"')) +
      field('所属类目（选填）', input('category', 'maxlength="120"')) + '</div>' +
      field('原标题（选填）', input('currentTitle', 'maxlength="200" placeholder="留空按 60 字符上限生成标题"')) +
      field('商品卖点与核心属性', textarea('sellingPoints', 'rows="3" maxlength="2000" placeholder="材质、容量、适用场景、工艺特点…"')), '生成并合规校验标题') +
    '</div>' +
    '<div data-ops-lst-pane="sku" hidden>' + form('ops-opt-sku',
      '<div class="ops-grid-2">' + field('商品名称', input('productName', 'required maxlength="120"')) +
      field('基准拼单价（元）', input('basePrice', 'type="number" min="1.5" step="0.01" value="29.9" required')) + '</div>' +
      '<div class="ops-grid-2">' + field('拆分档位数', input('splitCount', 'type="number" min="2" max="12" value="4" required')) +
      field('核心卖点（选填）', input('sellingPoints', 'maxlength="1000"')) + '</div>', '生成合规 SKU 价格带') +
    '</div>' +
    '<div data-ops-lst-pane="points" hidden>' + form('ops-opt-points',
      field('商品名称', input('productName', 'required maxlength="120"')) +
      field('原料 / 材质 / 工艺规格原文', textarea('materialSpecs', 'rows="3" required maxlength="3000"')) +
      field('使用做法与场景人群（选填）', textarea('scenarios', 'rows="2" maxlength="2000"')), '提炼 L1–L4 卖点') +
    '</div>' +
    '<div data-ops-lst-pane="history" hidden><div class="ops-list" data-ops-lst-history><p class="scene-hint">正在读取优化历史…</p></div></div>' +
    '</section><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('tasks') + '<h2>生成结果</h2></header>' +
    '<p class="scene-hint" role="status" data-ops-lst-msg></p>' +
    '<div data-ops-lst-output><p class="scene-hint">提交商品信息后，在这里查看合规校验结果并同步到客服知识库。</p></div>' +
    '</section></div>';
}

export function bindOpsListingPanel(ctx) {
  const root = document.querySelector('[data-ops-listing-root]');
  if (!root || !ctx.active()) return null;
  const outEl = root.querySelector('[data-ops-lst-output]');
  const msgEl = root.querySelector('[data-ops-lst-msg]');
  let lastKbPayload = null;
  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };

  function renderBadges(issues = [], warnings = []) {
    return issues.map(x => '<p><span class="ops-badge" data-tone="bad">阻断违规</span> ' + h(x) + '</p>').join('') +
      warnings.map(x => '<p><span class="ops-badge" data-tone="warn">复核提醒</span> ' + h(x) + '</p>').join('') +
      (!issues.length && !warnings.length ? '<p><span class="ops-badge" data-tone="ok">规则校验全数通过</span></p>' : '');
  }

  function renderSyncAction(payload) {
    lastKbPayload = payload;
    return '<div class="ops-actions" style="margin-top:10px">' +
      '<button type="button" class="ops-btn-sm primary" data-ops-sync-kb>写入客服知识库</button></div>';
  }

  async function loadHistory() {
    const box = root.querySelector('[data-ops-lst-history]');
    if (!box) return;
    const { items = [] } = await ctx.api('/v1/ops/history?limit=30').catch(() => ({ items: [] }));
    if (!ctx.active()) return;
    box.innerHTML = items.map(x => '<article class="ops-card"><div class="ops-row-head">' +
      '<strong>' + h(x.kind === 'title' ? '标题优化' : x.kind === 'sku' ? 'SKU 矩阵' : x.kind === 'sync-kb' ? '同步知识库' : 'L1–L4 卖点') + '</strong>' +
      '<small>' + h(date(x.createdAt)) + '</small></div>' +
      '<p class="scene-hint">' + h(x.inputData?.productName || x.outputData?.title || x.platform || '记录') +
      (x.syncedToKb ? ' · 已同步客服知识库' : '') + '</p></article>').join('') ||
      '<p class="scene-hint">暂无优化历史记录。</p>';
  }

  root.addEventListener('click', async e => {
    const tab = e.target.closest('[data-ops-lst-tab]');
    if (tab) {
      const k = tab.dataset.opsLstTab;
      root.querySelectorAll('[data-ops-lst-tab]').forEach(b => b.setAttribute('aria-pressed', String(b === tab)));
      root.querySelectorAll('[data-ops-lst-pane]').forEach(p => { p.hidden = p.dataset.opsLstPane !== k; });
      if (k === 'history') void loadHistory();
      return;
    }
    const syncBtn = e.target.closest('[data-ops-sync-kb]');
    if (syncBtn && lastKbPayload) {
      syncBtn.disabled = true;
      try {
        await ctx.api('/v1/ops/listing/sync-kb', { method: 'POST', body: lastKbPayload });
        ctx.notify('已写入 AI 客服商品知识库');
        setMsg('已成功同步至「AI 客服 → 策略与工单 → 平台知识库」');
      } catch (err) { setMsg(describeError(err)); } finally { syncBtn.disabled = false; }
    }
  });

  ctx.submit('ops-opt-title', async data => {
    setMsg('正在生成并校验标题…');
    const body = Object.fromEntries([...data.entries()].filter(([, v]) => String(v).trim()));
    const r = await ctx.api('/v1/ops/listing/optimize-title', { method: 'POST', body });
    outEl.innerHTML = '<div class="ops-callout"><strong>' + h(r.title) + '</strong>' +
      '<small>拼多多字符 ' + h(r.charCount) + '/60（汉字视角 ' + h(r.hanziCount) + ' 字）' + (r.truncated ? ' · 已自动截断超长部分' : '') + '</small>' +
      (r.reasons || []).map(x => '<small>• ' + h(x) + '</small>').join('') +
      renderBadges(r.issues, r.warnings) + '</div>' +
      renderSyncAction({ platform: 'pdd', title: body.productName, content: '推荐标题：' + r.title + '\n卖点：' + (body.sellingPoints || '') });
    setMsg('标题优化完成');
  });

  ctx.submit('ops-opt-sku', async data => {
    setMsg('正在规划 SKU 价格矩阵…');
    const body = {
      productName: data.get('productName'),
      basePrice: Number(data.get('basePrice')),
      splitCount: Number(data.get('splitCount')),
      ...(data.get('sellingPoints') ? { sellingPoints: data.get('sellingPoints') } : {}),
    };
    const r = await ctx.api('/v1/ops/listing/optimize-skus', { method: 'POST', body });
    const rowsHtml = (r.skus || []).map(s => '<tr><td>' + h(s.specValue) + '</td><td>¥' + h(s.price) + '</td><td>¥' + h(s.singlePrice) + '</td><td>' + h(s.quantity) + '</td></tr>').join('');
    outEl.innerHTML = '<div class="ops-callout"><p>' + h(r.strategy) + '</p>' + renderBadges(r.issues, r.warnings) + '</div>' +
      '<div class="scene-table-scroll"><table><thead><tr><th>规格名</th><th>拼单价</th><th>单买价</th><th>库存</th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
      renderSyncAction({ platform: 'pdd', title: body.productName, content: '规格与定价：\n' + (r.skus || []).map(s => `${s.specValue} 拼单¥${s.price}/单买¥${s.singlePrice}`).join('\n') });
    setMsg('SKU 矩阵生成与校验完成');
  });

  ctx.submit('ops-opt-points', async data => {
    setMsg('正在提炼 L1–L4 四维卖点…');
    const body = Object.fromEntries([...data.entries()].filter(([, v]) => String(v).trim()));
    const r = await ctx.api('/v1/ops/listing/selling-points', { method: 'POST', body });
    outEl.innerHTML = '<div class="ops-list">' +
      '<div class="ops-callout"><strong>首图主推建议：' + h(r.heroRecommendation) + '</strong>' + renderBadges([], r.warnings) + '</div>' +
      (r.points || []).map(p => '<article class="ops-card"><div class="ops-row-head"><span class="ops-badge">' + h(p.angle) + '</span><strong>' + h(p.text) + '</strong></div><small>依据：' + h(p.basis || '—') + '</small></article>').join('') +
      '</div>' + renderSyncAction({ platform: 'pdd', title: body.productName, content: '核心卖点：\n' + (r.points || []).map(p => `[${p.angle}] ${p.text}`).join('\n') });
    setMsg('L1–L4 核心卖点提炼完成');
  });

  return { reload() {} };
}
