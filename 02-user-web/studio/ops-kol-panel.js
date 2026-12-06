import { field, form, h, input } from './live-ui.js';
import { getActiveShopId } from './cs-shops-panel.js';
import { describeError } from './studio-errors.js';
import { studioIcon } from './studio-icons.js';

const KOL_STATES = { none: '待触达', revealed: '已揭开微信/手机', added: '已建联', skipped: '已跳过', failed: '失败' };

export function opsKolPane() {
  return '<div class="shop-layout" data-ops-kol-root><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('connections') + '<h2>抖店达人外联库</h2>' +
    '<a class="smallbtn" href="#commerce/shops">去绑定抖店</a></header>' +
    '<div class="ops-toolbar">' +
    '<label>抖店店铺<select name="kolShop"></select></label>' +
    '<label>筛选状态<select name="kolStatus"><option value="">全部</option>' +
    Object.entries(KOL_STATES).map(([k, t]) => '<option value="' + k + '">' + t + '</option>').join('') +
    '</select></label><button type="button" class="ops-btn-sm" data-kol-reload>刷新</button></div>' +
    '<p class="scene-hint" role="status" data-kol-msg></p>' +
    '<div class="ops-list" data-kol-list></div></section>' +
    '<section class="scene-sheet"><header class="scene-panel-title">' + studioIcon('copywriting') + '<h2>录入达人与 AI 建联话术</h2></header>' +
    form('ops-kol-add',
      '<div class="ops-grid-2">' + field('达人 UID', input('darenUid', 'required maxlength="120"')) +
      field('达人昵称', input('nickname', 'required maxlength="120"')) + '</div>' +
      '<div class="ops-grid-2">' + field('主营类目', input('category', 'maxlength="120"')) +
      field('微信号 / 联系方式', input('wechat', 'maxlength="120"')) + '</div>' +
      field('备注（选填）', input('notes', 'maxlength="500"')), '保存到外联库') +
    '</section></div>';
}

export function bindOpsKolPanel(ctx) {
  const root = document.querySelector('[data-ops-kol-root]');
  if (!root || !ctx.active()) return null;
  const shopSel = root.querySelector('[name="kolShop"]');
  const statusSel = root.querySelector('[name="kolStatus"]');
  const listEl = root.querySelector('[data-kol-list]');
  const msgEl = root.querySelector('[data-kol-msg]');
  let shops = [];
  let darens = [];
  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };

  async function load() {
    const res = await ctx.api('/v1/cs/shops?platform=douyin');
    if (!ctx.active()) return;
    shops = res.items || [];
    const pref = shopSel.value || getActiveShopId(ctx, 'douyin');
    shopSel.innerHTML = shops.map(s => '<option value="' + h(s.id) + '">' + h(s.shopName) + '</option>').join('') ||
      '<option value="">暂无已接入抖店</option>';
    if (shops.some(s => s.id === pref)) shopSel.value = pref;

    const qs = new URLSearchParams();
    if (shopSel.value) qs.set('shopId', shopSel.value);
    if (statusSel.value) qs.set('status', statusSel.value);
    const listRes = await ctx.api('/v1/ops/kol/darens?' + qs.toString()).catch(() => ({ items: [] }));
    if (!ctx.active()) return;
    darens = listRes.items || [];
    render();
  }

  function render() {
    listEl.innerHTML = darens.map(d => '<article class="ops-card"><div class="ops-row-head">' +
      '<div><strong>' + h(d.nickname) + '</strong> <small class="tnum">UID:' + h(d.darenUid) + '</small></div>' +
      '<span class="ops-badge">' + h(KOL_STATES[d.status] || d.status) + '</span></div>' +
      '<small>' + (d.category ? '类目：' + h(d.category) + ' · ' : '') + (d.wechat ? '微信：' + h(d.wechat) : '待补充微信号') + '</small>' +
      (d.pitchDraft ? '<div class="ops-callout"><small>AI 建联话术：</small><p>' + h(d.pitchDraft) + '</p></div>' : '') +
      '<div class="ops-actions">' +
      '<button type="button" class="ops-btn-sm" data-kol-pitch="' + h(d.id) + '">AI 拟建联话术</button>' +
      '<button type="button" class="ops-btn-sm primary" data-kol-state="' + h(d.id) + '" data-next="added">标记已建联</button>' +
      '<button type="button" class="ops-btn-sm" data-kol-state="' + h(d.id) + '" data-next="skipped">跳过</button></div></article>').join('') ||
      '<p class="scene-hint">当前抖店暂无达人记录，请从右侧录入或后续从精选联盟同步。</p>';
  }

  ctx.submit('ops-kol-add', async data => {
    if (!shopSel.value) throw new Error('请先选择抖店店铺');
    const body = Object.fromEntries(data);
    await ctx.api('/v1/ops/kol/darens', { method: 'POST', body: { ...body, shopId: shopSel.value } });
    root.querySelector('[data-form="ops-kol-add"]').reset();
    ctx.notify('达人已加入外联库');
    await load();
  });

  root.addEventListener('click', async e => {
    if (e.target.closest('[data-kol-reload]')) { await load(); return; }
    const pBtn = e.target.closest('[data-kol-pitch]');
    if (pBtn) {
      pBtn.disabled = true;
      try {
        await ctx.api('/v1/ops/kol/draft-pitch', { method: 'POST', body: { darenId: pBtn.dataset.kolPitch, productName: '店铺主推爆品' } });
        ctx.notify('已生成 AI 建联邀请');
        await load();
      } catch (err) { setMsg(describeError(err)); } finally { pBtn.disabled = false; }
      return;
    }
    const sBtn = e.target.closest('[data-kol-state]');
    if (sBtn) {
      await ctx.api('/v1/ops/kol/darens/' + sBtn.dataset.kolState, { method: 'PATCH', body: { status: sBtn.dataset.next } });
      await load();
    }
  });

  shopSel.onchange = statusSel.onchange = () => void load().catch(err => setMsg(describeError(err)));
  void load().catch(() => {});
  return { reload: load };
}
