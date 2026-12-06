import { CS_PLATFORM_LABELS } from './cs-shops-panel.js';
import { date, h } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { studioIcon } from './studio-icons.js';

const INV_STATUS = { pending: '待邀评', sent: '已触达', reviewed: '已转评价', skipped: '已跳过', failed: '发送失败' };

export function opsInvitesPane() {
  return '<div data-ops-invites-root><div class="ops-invites-3col">' +
    '<aside class="scene-sheet"><header class="scene-panel-title">' + studioIcon('tasks') + '<h2>邀评队列概览</h2></header>' +
    '<div class="ops-kv" data-inv-kpis></div>' +
    '<label class="field" style="margin-top:10px"><span>单店每日触达上限</span><input name="invDailyLimit" type="number" min="1" max="200" value="30"></label>' +
    '<div class="ops-actions" style="margin-top:10px">' +
    '<button type="button" class="ops-btn-sm primary" data-inv-batch-send>批量合规发送所选</button></div>' +
    '<div class="ops-callout" style="margin-top:10px" data-ops-inv-rules></div></aside>' +
    '<section class="scene-sheet"><header class="scene-panel-title">' + studioIcon('copywriting') + '<h2>合规温和邀评工作台</h2>' +
    '<label class="cs-check" style="margin-left:auto"><input type="checkbox" data-inv-select-all> 全选</label></header>' +
    '<div class="ops-toolbar">' +
    '<label>店铺<select name="invShop"></select></label>' +
    '<label>状态<select name="invStatus"><option value="">全部</option>' +
    Object.entries(INV_STATUS).map(([k, t]) => '<option value="' + k + '">' + t + '</option>').join('') +
    '</select></label>' +
    '<button type="button" class="ops-btn-sm primary" data-ops-inv-collect>采集已收货订单</button>' +
    '<button type="button" class="ops-btn-sm" data-ops-inv-reload>刷新</button></div>' +
    '<p class="scene-hint" role="status" data-ops-inv-msg></p>' +
    '<div class="ops-list" data-ops-inv-list></div></section>' +
    '<aside class="scene-sheet"><header class="scene-panel-title">' + studioIcon('operations') + '<h2>模板库与黑名单</h2></header>' +
    '<div class="ops-subtabs">' +
    '<button type="button" class="ops-subtab" data-inv-side-tab="tpl" aria-pressed="true">话术模板库</button>' +
    '<button type="button" class="ops-subtab" data-inv-side-tab="ban" aria-pressed="false">买家黑名单</button></div>' +
    '<div data-inv-side-pane="tpl">' +
    '<label class="field"><span>模板名称</span><input name="tplName" maxlength="80" placeholder="如：茶具温和售后回访"></label>' +
    '<label class="field" style="margin-top:6px"><span>话术正文（禁返现/好评字眼）</span><textarea name="tplContent" rows="2" maxlength="500" placeholder="您好，请问收到的宝贝还合心意吗？使用中有任何问题随时联系我们…"></textarea></label>' +
    '<div class="ops-actions" style="margin-top:6px"><button type="button" class="ops-btn-sm primary" data-inv-save-tpl>校验并存为模板</button></div>' +
    '<div class="ops-list" style="margin-top:8px" data-inv-tpl-list></div></div>' +
    '<div data-inv-side-pane="ban" hidden>' +
    '<label class="field"><span>买家 UID</span><input name="banUid" maxlength="120" placeholder="输入需拦截的买家 UID"></label>' +
    '<label class="field" style="margin-top:6px"><span>原因（选填）</span><input name="banReason" maxlength="300" placeholder="如：敏感投诉买家"></label>' +
    '<div class="ops-actions" style="margin-top:6px"><button type="button" class="ops-btn-sm" data-inv-add-ban>加入当前店黑名单</button></div>' +
    '<div class="ops-list" style="margin-top:8px" data-inv-ban-list></div></div></aside>' +
    '</div></div>';
}

export function bindOpsInvitesPanel(ctx) {
  const root = document.querySelector('[data-ops-invites-root]');
  if (!root || !ctx.active()) return null;
  const shopSel = root.querySelector('[name="invShop"]');
  const statusSel = root.querySelector('[name="invStatus"]');
  const listEl = root.querySelector('[data-ops-inv-list]');
  const msgEl = root.querySelector('[data-ops-inv-msg]');
  const rulesEl = root.querySelector('[data-ops-inv-rules]');
  const kpiEl = root.querySelector('[data-inv-kpis]');
  const tplListEl = root.querySelector('[data-inv-tpl-list]');
  const banListEl = root.querySelector('[data-inv-ban-list]');
  const selectAllEl = root.querySelector('[data-inv-select-all]');
  let shops = [];
  let invites = [];
  let templates = [];
  const selectedIds = new Set();
  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };

  async function loadSide() {
    const [tplRes, banRes] = await Promise.all([
      ctx.api('/v1/ops/invite-templates').catch(() => ({ items: [] })),
      ctx.api('/v1/ops/invite-blacklist' + (shopSel.value ? '?shopId=' + encodeURIComponent(shopSel.value) : '')).catch(() => ({ items: [] })),
    ]);
    if (!ctx.active()) return;
    templates = tplRes.items || [];
    tplListEl.innerHTML = templates.map(t => '<article class="ops-card" style="padding:8px">' +
      '<div class="ops-row-head"><strong>' + h(t.name) + '</strong><small>' + h(t.platform) + '</small></div>' +
      '<p class="scene-hint" style="margin:4px 0">' + h(t.content) + '</p>' +
      '<div class="ops-actions"><button type="button" class="ops-btn-sm" data-inv-use-tpl="' + h(t.id) + '">填入选中/首个草稿</button>' +
      '<button type="button" class="ops-btn-sm" data-inv-del-tpl="' + h(t.id) + '">删除</button></div></article>').join('') ||
      '<p class="scene-hint">暂无话术模板，可在上方保存。</p>';
    const bans = banRes.items || [];
    banListEl.innerHTML = bans.map(b => '<article class="ops-card" style="padding:8px"><div class="ops-row-head">' +
      '<span><strong>' + h(b.buyerNick || b.buyerUid) + '</strong> <small>' + h(b.reason || '') + '</small></span>' +
      '<button type="button" class="ops-btn-sm" data-inv-del-ban="' + h(b.id) + '">移除</button></div></article>').join('') ||
      '<p class="scene-hint">黑名单为空。</p>';
  }

  async function load() {
    const sRes = await ctx.api('/v1/cs/shops');
    if (!ctx.active()) return;
    shops = sRes.items || [];
    const prev = shopSel.value;
    shopSel.innerHTML = '<option value="">全部店铺</option>' +
      shops.map(s => '<option value="' + h(s.id) + '">' + h((CS_PLATFORM_LABELS[s.platform] || s.platform) + ' · ' + s.shopName) + '</option>').join('');
    if (prev && shops.some(s => s.id === prev)) shopSel.value = prev;
    else if (!prev && shops.length === 1) shopSel.value = shops[0].id;
    const qs = new URLSearchParams();
    if (shopSel.value) qs.set('shopId', shopSel.value);
    if (statusSel.value) qs.set('status', statusSel.value);
    const invRes = await ctx.api('/v1/ops/invites?' + qs.toString());
    if (!ctx.active()) return;
    invites = invRes.items || [];
    selectedIds.clear();
    selectAllEl.checked = false;
    const rules = invRes.rules || {};
    rulesEl.innerHTML = '<strong>平台合规红线与频控（' + h(rules.coolingDays ?? 7) + '天冷却 / 单店日限' + h(rules.defaultDailyLimit ?? 30) + '条）</strong>' +
      '<small>严禁包含：' + h((rules.forbiddenKeywords || []).slice(0, 8).join('、')) + '</small>';
    const cnt = s => invites.filter(i => i.status === s).length;
    kpiEl.innerHTML = [['待邀评', cnt('pending')], ['已触达', cnt('sent')], ['已转评价', cnt('reviewed')], ['已跳过', cnt('skipped')]]
      .map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>').join('');
    render();
    void loadSide();
  }

  function render() {
    const shopName = id => shops.find(s => s.id === id)?.shopName || '未知店铺';
    listEl.innerHTML = invites.map(inv => {
      const tone = inv.status === 'reviewed' || inv.status === 'sent' ? 'ok' : inv.status === 'failed' ? 'bad' : 'warn';
      return '<article class="ops-card" data-inv-id="' + h(inv.id) + '">' +
        '<div class="ops-row-head"><div style="display:flex;align-items:center;gap:8px">' +
        '<input type="checkbox" data-inv-sel="' + h(inv.id) + '">' +
        '<strong>' + h(inv.buyerNick || inv.buyerUid) + ' · ' + h(inv.productName || inv.orderId) + '</strong></div>' +
        '<span class="ops-badge" data-tone="' + tone + '">' + h(INV_STATUS[inv.status] || inv.status) + '</span></div>' +
        '<small>订单 ' + h(inv.orderId) + ' · ' + h(shopName(inv.shopId)) + ' · ' + date(inv.updatedAt) + (inv.error ? ' · ' + h(inv.error) : '') + '</small>' +
        '<div class="ops-actions" style="margin-top:8px">' +
        '<textarea data-inv-input="' + h(inv.id) + '" rows="2" maxlength="500" placeholder="输入或点击「AI 拟写文案」，发送前将强制合规校验…">' + h(inv.content || '') + '</textarea></div>' +
        '<div class="ops-actions" style="margin-top:6px">' +
        '<button type="button" class="ops-btn-sm" data-inv-draft="' + h(inv.id) + '">AI 拟写文案</button>' +
        '<button type="button" class="ops-btn-sm" data-inv-check="' + h(inv.id) + '">合规预检</button>' +
        '<button type="button" class="ops-btn-sm" data-inv-skip="' + h(inv.id) + '">跳过</button>' +
        '<button type="button" class="ops-btn-sm" data-inv-ban="' + h(inv.id) + '">拉黑买家</button>' +
        '<button type="button" class="ops-btn-sm primary" data-inv-send="' + h(inv.id) + '">发送合规邀评</button>' +
        '</div></article>';
    }).join('') || '<p class="scene-hint">当前队列暂无符合条件的买家，可选择店铺后点击「采集已收货订单」。</p>';
  }

  root.addEventListener('change', e => {
    const ck = e.target.closest('[data-inv-sel]');
    if (ck) { if (ck.checked) selectedIds.add(ck.dataset.invSel); else selectedIds.delete(ck.dataset.invSel); return; }
    if (e.target === selectAllEl) {
      invites.forEach(i => { if (selectAllEl.checked) selectedIds.add(i.id); else selectedIds.delete(i.id); });
      listEl.querySelectorAll('[data-inv-sel]').forEach(c => { c.checked = selectAllEl.checked; });
      return;
    }
    if (e.target.matches('[name="invShop"],[name="invStatus"]')) void load().catch(err => setMsg(describeError(err)));
  });

  root.addEventListener('click', async e => {
    const sideTab = e.target.closest('[data-inv-side-tab]');
    if (sideTab) {
      const k = sideTab.dataset.invSideTab;
      root.querySelectorAll('[data-inv-side-tab]').forEach(b => b.setAttribute('aria-pressed', String(b === sideTab)));
      root.querySelectorAll('[data-inv-side-pane]').forEach(p => { p.hidden = p.dataset.invSidePane !== k; });
      return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    try {
      if (btn.hasAttribute('data-ops-inv-collect')) {
        const targetShopId = shopSel.value || shops[0]?.id || '';
        if (!targetShopId) return setMsg('请先绑定店铺后再采集已收货订单');
        shopSel.value = targetShopId;
        btn.disabled = true;
        const r = await ctx.api('/v1/ops/invites/collect', { method: 'POST', body: { shopId: targetShopId } });
        setMsg(`已采集 ${r.collected ?? 0} 笔近期已签收订单，入队 ${r.queued ?? 0} 条`);
        return await load();
      }
      if (btn.hasAttribute('data-ops-inv-reload')) return await load();
      if (btn.hasAttribute('data-inv-batch-send')) {
        const ids = [...selectedIds].slice(0, 30);
        if (!ids.length) return setMsg('请先勾选至少一条待邀评订单');
        btn.disabled = true;
        const dailyLimit = Number(root.querySelector('[name="invDailyLimit"]').value) || 30;
        const r = await ctx.api('/v1/ops/invites/batch-send', { method: 'POST', body: { ids, dailyLimit } });
        setMsg(`批量合规邀评：成功 ${r.succeeded ?? 0}，失败/拦截 ${r.failed ?? 0}`);
        return await load();
      }
      if (btn.hasAttribute('data-inv-save-tpl')) {
        const name = root.querySelector('[name="tplName"]').value.trim();
        const content = root.querySelector('[name="tplContent"]').value.trim();
        if (!name || !content) return setMsg('请填写模板名称和合规正文');
        btn.disabled = true;
        await ctx.api('/v1/ops/invite-templates', { method: 'POST', body: { platform: 'all', name, content } });
        root.querySelector('[name="tplName"]').value = '';
        root.querySelector('[name="tplContent"]').value = '';
        ctx.notify('模板已校验保存'); return await loadSide();
      }
      if (btn.dataset.invUseTpl) {
        const tpl = templates.find(x => x.id === btn.dataset.invUseTpl);
        const targets = selectedIds.size ? [...selectedIds] : (invites[0] ? [invites[0].id] : []);
        targets.forEach(id => { const ta = listEl.querySelector('[data-inv-input="' + id + '"]'); if (ta && tpl) ta.value = tpl.content; });
        return setMsg(targets.length ? `已将模板「${tpl?.name}」填入 ${targets.length} 条草稿` : '暂无可填入的订单');
      }
      if (btn.dataset.invDelTpl) { await ctx.api('/v1/ops/invite-templates/' + encodeURIComponent(btn.dataset.invDelTpl), { method: 'DELETE' }); return await loadSide(); }
      if (btn.hasAttribute('data-inv-add-ban')) {
        const buyerUid = root.querySelector('[name="banUid"]').value.trim();
        if (!shopSel.value || !buyerUid) return setMsg('请先在中间选择店铺并填写买家 UID');
        await ctx.api('/v1/ops/invite-blacklist', { method: 'POST', body: { shopId: shopSel.value, buyerUid, reason: root.querySelector('[name="banReason"]').value.trim() } });
        root.querySelector('[name="banUid"]').value = '';
        return await loadSide();
      }
      if (btn.dataset.invDelBan) { await ctx.api('/v1/ops/invite-blacklist/' + encodeURIComponent(btn.dataset.invDelBan), { method: 'DELETE' }); return await loadSide(); }
      if (btn.dataset.invDraft) {
        btn.disabled = true;
        const r = await ctx.api('/v1/ops/invites/' + encodeURIComponent(btn.dataset.invDraft) + '/draft', { method: 'POST', body: {} });
        const ta = listEl.querySelector('[data-inv-input="' + btn.dataset.invDraft + '"]');
        if (ta) ta.value = r.text || '';
        return setMsg(r.violations?.length ? '草稿需调整：' + r.violations.join('；') : 'AI 已拟定温和售后话术');
      }
      if (btn.dataset.invCheck) {
        const content = listEl.querySelector('[data-inv-input="' + btn.dataset.invCheck + '"]')?.value || '';
        const v = await ctx.api('/v1/ops/invites/check-copy', { method: 'POST', body: { content, strict: true } });
        return setMsg(v.ok ? '合规预检通过，可安全发送' : '违反平台红线：' + (v.violations || []).join('；'));
      }
      if (btn.dataset.invSkip) { await ctx.api('/v1/ops/invites/' + encodeURIComponent(btn.dataset.invSkip) + '/skip', { method: 'POST' }); return await load(); }
      if (btn.dataset.invBan) {
        const inv = invites.find(x => x.id === btn.dataset.invBan);
        if (!inv) return;
        await ctx.api('/v1/ops/invite-blacklist', { method: 'POST', body: { shopId: inv.shopId, buyerUid: inv.buyerUid, buyerNick: inv.buyerNick || '', reason: '工作台一键拉黑' } });
        await ctx.api('/v1/ops/invites/' + encodeURIComponent(inv.id) + '/skip', { method: 'POST' });
        ctx.notify('已拉黑并跳过该买家'); return await load();
      }
      if (btn.dataset.invSend) {
        const id = btn.dataset.invSend;
        const content = listEl.querySelector('[data-inv-input="' + id + '"]')?.value?.trim() || '';
        if (!content) return setMsg('请先填写或 AI 拟写邀评话术');
        btn.disabled = true;
        const dailyLimit = Number(root.querySelector('[name="invDailyLimit"]').value) || 30;
        await ctx.api('/v1/ops/invites/' + encodeURIComponent(id) + '/send', { method: 'POST', body: { content, dailyLimit } });
        ctx.notify('合规邀评消息已发送'); return await load();
      }
    } catch (err) { setMsg(describeError(err)); } finally { btn.disabled = false; }
  });

  void load().catch(err => setMsg(describeError(err)));
  return { reload: () => load().catch(() => {}) };
}
