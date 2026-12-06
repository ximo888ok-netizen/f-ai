import { confirmDialog, date, h } from './live-ui.js';
import { getActiveShopId } from './cs-shops-panel.js';
import { describeError } from './studio-errors.js';
import { studioIcon } from './studio-icons.js';

const yuan = fen => (Number(fen ?? 0) / 100).toFixed(2);

export function opsEnrollPane() {
  return '<div data-ops-enroll-root><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('operations') + '<h2>拼多多活动报名</h2>' +
    '<a class="smallbtn" href="#commerce/shops">去绑定运营账号</a></header>' +
    '<div class="ops-toolbar">' +
    '<label>目标拼多多店<select name="enShop"></select></label>' +
    '<label>活动 ID<input name="enActId" maxlength="32" placeholder="输入纯数字活动 ID"></label>' +
    '<button type="button" class="ops-btn-sm primary" data-en-step="load-products">1. 加载店铺商品</button></div>' +
    '<div class="ops-steps" data-en-steps>' +
    ['1. 活动 ID', '2. 选择商品', '3. 设置控价', '4. 校验执行'].map((t, i) => '<span class="ops-step" data-idx="' + i + '" aria-current="' + (i === 0 ? 'step' : 'false') + '">' + t + '</span>').join('') +
    '</div><p class="scene-hint" role="status" data-en-msg></p>' +
    '<div data-en-stage></div></section>' +
    '<section class="scene-sheet" style="margin-top:12px">' +
    '<header class="scene-panel-title">' + studioIcon('tasks') + '<h2>近期报名记录</h2>' +
    '<button type="button" class="ops-btn-sm" data-en-refresh-rec>刷新</button></header>' +
    '<div class="scene-table-scroll" data-en-records></div></section></div>';
}

export function bindOpsEnrollPanel(ctx) {
  const root = document.querySelector('[data-ops-enroll-root]');
  if (!root || !ctx.active()) return null;
  const shopSel = root.querySelector('[name="enShop"]');
  const actInput = root.querySelector('[name="enActId"]');
  const msgEl = root.querySelector('[data-en-msg]');
  const stageEl = root.querySelector('[data-en-stage]');
  const recEl = root.querySelector('[data-en-records]');
  let shops = [];
  let step = 0;
  let products = [];
  let selected = new Set();
  let priceMap = {};
  let suggestMap = {};
  let checkRes = null;
  let activityName = '';
  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };

  async function initShops() {
    const res = await ctx.api('/v1/cs/shops?platform=pdd');
    if (!ctx.active()) return;
    shops = res.items || [];
    const pref = getActiveShopId(ctx, 'pdd');
    shopSel.innerHTML = shops.map(s => '<option value="' + h(s.id) + '">' + h(s.shopName + (s.accountRole === 'ops' ? ' (运营)' : '')) + '</option>').join('') ||
      '<option value="">暂无拼多多店铺</option>';
    if (shops.some(s => s.id === pref)) shopSel.value = pref;
    await loadRecords();
    renderStage();
  }

  async function loadRecords() {
    const qs = shopSel.value ? '?shopId=' + encodeURIComponent(shopSel.value) : '';
    const { items = [] } = await ctx.api('/v1/ops/enroll/records' + qs).catch(() => ({ items: [] }));
    if (!ctx.active()) return;
    recEl.innerHTML = items.length
      ? '<table><thead><tr><th>活动ID</th><th>商品ID</th><th>控价(元)</th><th>结果</th><th>说明</th><th>时间</th></tr></thead><tbody>' +
        items.slice(0, 30).map(r => '<tr><td class="tnum">' + h(r.activityId) + '</td><td class="tnum">' + h(r.goodsId) +
          '</td><td class="tnum">¥' + yuan(r.enrollPrice) + '</td><td><span class="ops-badge" data-tone="' + (r.status === 'succeeded' ? 'ok' : 'bad') + '">' + h(r.status) + '</span></td>' +
          '<td>' + h(r.message) + '</td><td class="tnum">' + h(date(r.createdAt)) + '</td></tr>').join('') + '</tbody></table>'
      : '<p class="scene-hint">暂无活动报名执行记录。</p>';
  }

  function renderStage() {
    root.querySelectorAll('[data-en-steps] .ops-step').forEach(el => el.setAttribute('aria-current', String(Number(el.dataset.idx) === step ? 'step' : 'false')));
    if (step === 0) { stageEl.innerHTML = '<p class="scene-hint">填写拼多多官方活动 ID 后点击「加载店铺商品」，切换店铺会自动重置向导。</p>'; return; }
    if (step === 1) {
      stageEl.innerHTML = '<div class="ops-actions"><button type="button" class="ops-btn-sm primary" data-en-step="load-prices">2. 获取建议价并控价 (' + selected.size + ')</button></div>' +
        '<div class="scene-table-scroll"><table><thead><tr><th>选</th><th>商品 ID</th><th>商品名称</th><th>最低拼单价</th></tr></thead><tbody>' +
        products.map(p => '<tr><td><input type="checkbox" data-en-pick="' + h(p.goodsId) + '"' + (selected.has(p.goodsId) ? ' checked' : '') + '></td>' +
          '<td class="tnum">' + h(p.goodsId) + '</td><td>' + h(p.goodsName) + '</td><td class="tnum">¥' + yuan(p.priceMin) + '</td></tr>').join('') + '</tbody></table></div>';
      return;
    }
    if (step === 2) {
      stageEl.innerHTML = '<div class="ops-actions"><button type="button" class="ops-btn-sm" data-en-back="1">上一步</button>' +
        '<button type="button" class="ops-btn-sm primary" data-en-step="pre-check">3. 前置校验</button></div>' +
        '<div class="scene-table-scroll"><table><thead><tr><th>商品 ID</th><th>系统建议价(分)</th><th>报入控价(分)</th><th>折算(元)</th></tr></thead><tbody>' +
        [...selected].map(gid => '<tr><td class="tnum">' + h(gid) + '</td><td class="tnum">' + h(suggestMap[gid] ?? '—') + '</td>' +
          '<td><input type="number" min="0" data-en-price="' + h(gid) + '" value="' + h(priceMap[gid] ?? 0) + '" style="width:120px"></td>' +
          '<td class="tnum">¥' + yuan(priceMap[gid]) + '</td></tr>').join('') + '</tbody></table></div>';
      return;
    }
    const w = checkRes?.warnings || [];
    stageEl.innerHTML = '<div class="ops-callout"><strong>前置校验结果：' + (checkRes?.passed ? '通过' : '存在预警') + '</strong>' +
      '<small>拟报名商品：' + [...selected].length + ' 个</small>' +
      w.map(x => '<small>• ' + h(x) + '</small>').join('') + '</div>' +
      '<div class="ops-actions" style="margin-top:8px"><button type="button" class="ops-btn-sm" data-en-back="2">返回改价</button>' +
      '<button type="button" class="ops-btn-sm primary" data-en-step="execute">确认执行报名</button></div>';
  }

  root.addEventListener('change', e => {
    const pick = e.target.closest('[data-en-pick]');
    if (pick) { if (pick.checked) selected.add(pick.dataset.enPick); else selected.delete(pick.dataset.enPick); renderStage(); return; }
    const price = e.target.closest('[data-en-price]');
    if (price) { priceMap[price.dataset.enPrice] = Number(price.value || 0); }
  });

  root.addEventListener('click', async e => {
    const back = e.target.closest('[data-en-back]');
    if (back) { step = Number(back.dataset.enBack); renderStage(); return; }
    if (e.target.closest('[data-en-refresh-rec]')) { await loadRecords(); return; }
    const actBtn = e.target.closest('[data-en-step]');
    if (!actBtn) return;
    const act = actBtn.dataset.enStep;
    const shopId = shopSel.value;
    const activityId = actInput.value.trim();
    if (!shopId) { setMsg('请先选择拼多多店铺'); return; }
    if (!/^\d+$/.test(activityId)) { setMsg('请输入纯数字活动 ID'); return; }
    actBtn.disabled = true;
    try {
      if (act === 'load-products') {
        const res = await ctx.api('/v1/ops/enroll/products?shopId=' + encodeURIComponent(shopId));
        products = res.items || []; selected = new Set(); step = 1;
        setMsg(`已加载 ${products.length} 个在售商品`); renderStage();
      } else if (act === 'load-prices') {
        if (!selected.size) throw new Error('请至少勾选一个商品');
        const res = await ctx.api('/v1/ops/enroll/prices', { method: 'POST', body: { shopId, activityId, goodsIds: [...selected] } });
        activityName = res.detail?.activity_name || '';
        priceMap = {}; suggestMap = {};
        for (const r of (res.goodsRules || [])) {
          const ps = (r.skus || []).map(s => Number(s.requirePrice || s.fillingSkuPrice || 0)).filter(n => n > 0);
          if (ps.length) { const min = Math.min(...ps); suggestMap[String(r.goodsId)] = min; priceMap[String(r.goodsId)] = min; }
        }
        step = 2; renderStage();
      } else if (act === 'pre-check') {
        checkRes = await ctx.api('/v1/ops/enroll/pre-check', { method: 'POST', body: { shopId, activityId, goodsIds: [...selected] } });
        step = 3; renderStage();
      } else if (act === 'execute') {
        if (!await confirmDialog('确认执行活动报名', `将向拼多多提交 ${selected.size} 个商品的活动报名，提交后不可撤销。继续？`)) return;
        const res = await ctx.api('/v1/ops/enroll/execute', { method: 'POST', body: { shopId, activityId, activityName, goodsIds: [...selected], priceMap } });
        ctx.notify(`报名完成：成功 ${res.successList?.length || 0} 个，失败 ${res.failList?.length || 0} 个`);
        await loadRecords();
      }
    } catch (err) { setMsg(describeError(err)); } finally { actBtn.disabled = false; }
  });

  shopSel.onchange = () => { step = 0; products = []; selected = new Set(); renderStage(); void loadRecords(); };
  void initShops().catch(() => {});
  return { reload: initShops };
}
