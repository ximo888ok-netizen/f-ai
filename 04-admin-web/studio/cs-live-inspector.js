import { CS_PLATFORM_LABELS } from './cs-shop-render.js';
import { confirmDialog, date, h } from './live-ui.js';
import { describeError } from './studio-errors.js';

const RULE_NAMES = {
  blacklist: '黑名单', filter: '过滤', keyword: '关键词',
  product: '商品', transfer: '转人工', handoff: '移交', default: '兜底',
};

const ORDER_STATUS_TONES = { unpaid: 'warn', unshipped: 'warn', shipped: 'ok', refunded: 'bad', unknown: '' };

export function csInspectorMarkup() {
  return '<div class="cs-inspector" data-cs-inspector>' +
    '<div class="cs-inspector-tabs">' +
    [['rules', '规则'], ['kb', '知识库'], ['orders', '订单备注'], ['memories', '记忆'], ['risks', '风控日志']]
      .map(([k, t]) => '<button type="button" class="cs-ins-tab" data-cs-ins-tab="' + k + '" aria-pressed="' + (k === 'rules') + '">' + t + '</button>').join('') +
    '</div>' +
    '<div class="cs-inspector-actions" data-cs-ins-tools></div>' +
    '<div class="cs-inspector-body" data-cs-ins-body><p class="scene-hint">正在读取…</p></div>' +
    '<p class="scene-hint" role="status" data-cs-ins-msg></p></div>';
}

export function bindCsInspector(ctx, root, { getState }) {
  const wrap = root.querySelector('[data-cs-inspector]');
  if (!wrap) return { reload: async () => {}, switchTo: async () => {} };
  let tab = 'rules';
  let remarkTags = [];
  let ordersCache = [];
  let editingSn = null;

  const toolsEl = wrap.querySelector('[data-cs-ins-tools]');
  const bodyEl = wrap.querySelector('[data-cs-ins-body]');
  const msgEl = wrap.querySelector('[data-cs-ins-msg]');
  const setMsg = t => { if (ctx.active()) msgEl.textContent = t; };

  async function refresh() {
    if (!ctx.active()) return;
    const { shop, conv } = getState();
    wrap.querySelectorAll('[data-cs-ins-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.csInsTab === tab)));
    toolsEl.innerHTML = '';
    setMsg('');

    if (!shop) {
      bodyEl.innerHTML = '<p class="scene-hint">选择或切换一家店铺后查看对应规则、订单与知识。</p>';
      return;
    }

    if (tab === 'rules') {
      const { items = [] } = await ctx.api('/v1/cs/rules?shopId=' + encodeURIComponent(shop.id)).catch(() => ({ items: [] }));
      if (!ctx.active() || tab !== 'rules') return;
      toolsEl.innerHTML = '<button type="button" class="cs-btn-sm" data-cs-jump="engine">完整规则配置</button>';
      bodyEl.innerHTML = items.slice(0, 12).map(r => '<article class="cs-ins-item"><div class="cs-row-head">' +
        '<span><span class="cs-badge">' + h(RULE_NAMES[r.ruleType] || r.ruleType) + '</span> <strong>' + h(r.pattern || '(通用)') + '</strong></span>' +
        '<button type="button" class="cs-btn-sm" data-ins-rule-tog="' + h(r.id) + '" data-enabled="' + r.enabled + '">' + (r.enabled ? '启用' : '停用') + '</button></div>' +
        (r.reply ? '<small>' + h(r.reply.slice(0, 120)) + '</small>' : '') + '</article>').join('') ||
        '<p class="scene-hint">当前店铺暂无规则。</p>';
      return;
    }

    if (tab === 'kb') {
      const qs = 'platform=' + encodeURIComponent(shop.platform) + '&shopId=' + encodeURIComponent(shop.id);
      const { items = [] } = await ctx.api('/v1/cs/knowledge?' + qs).catch(() => ({ items: [] }));
      if (!ctx.active() || tab !== 'kb') return;
      toolsEl.innerHTML = '<button type="button" class="cs-btn-sm" data-ins-sync-goods>同步店铺商品</button>' +
        '<button type="button" class="cs-btn-sm" data-cs-jump="engine">管理知识库</button>';
      bodyEl.innerHTML = items.slice(0, 12).map(k => '<article class="cs-ins-item"><div class="cs-row-head">' +
        '<strong>' + h(k.title) + '</strong><span class="cs-badge">' + (k.kind === 'product' ? '商品' : 'FAQ') + '</span></div>' +
        '<small>' + h(k.content.slice(0, 140)) + '</small></article>').join('') ||
        '<p class="scene-hint">暂无知识条目，点击「同步店铺商品」或前往知识库录入。</p>';
      return;
    }

    if (tab === 'orders') {
      if (!conv) {
        bodyEl.innerHTML = '<p class="scene-hint">先在左侧选择一位买家会话，再查看名下订单与写备注。</p>';
        return;
      }
      toolsEl.innerHTML = '<button type="button" class="cs-btn-sm" data-ins-refresh-orders>刷新客户订单</button>';
      const [ordRes, tagRes] = await Promise.all([
        ctx.api('/v1/cs/shops/' + shop.id + '/orders?customerUid=' + encodeURIComponent(conv.customerUid) + '&conversationId=' + encodeURIComponent(conv.id))
          .catch(err => ({ items: [], error: describeError(err) })),
        shop.platform === 'pdd' && !remarkTags.length
          ? ctx.api('/v1/cs/shops/' + shop.id + '/remark-tags').catch(() => ({ tags: [] }))
          : Promise.resolve({ tags: remarkTags }),
      ]);
      if (!ctx.active() || tab !== 'orders') return;
      if (tagRes.tags?.length) remarkTags = tagRes.tags;
      ordersCache = ordRes.items || [];
      if (ordRes.error) setMsg(ordRes.error);
      renderOrders(shop);
      return;
    }

    if (tab === 'memories') {
      const { items = [] } = await ctx.api('/v1/cs/memories?shopId=' + encodeURIComponent(shop.id) + '&limit=20').catch(() => ({ items: [] }));
      if (!ctx.active() || tab !== 'memories') return;
      toolsEl.innerHTML = '<form class="cs-ins-quickform" data-ins-add-mem>' +
        '<input name="q" required maxlength="300" placeholder="买家问（如：破损包赔吗）">' +
        '<input name="a" required maxlength="600" placeholder="人工示范回复…">' +
        '<button type="submit" class="cs-btn-sm primary">添加记忆</button></form>';
      bodyEl.innerHTML = items.map(m => '<article class="cs-ins-item">' +
        '<strong>问：' + h(m.customerQuestion) + '</strong>' +
        '<small>答：' + h(m.humanReply) + '（命中 ' + h(m.hitCount) + '）</small></article>').join('') ||
        '<p class="scene-hint">暂无记忆，可直接上方添加或人工回复后自动蒸馏。</p>';
      return;
    }

    const { items = [] } = await ctx.api('/v1/cs/risk-logs?shopId=' + encodeURIComponent(shop.id) + '&limit=30').catch(() => ({ items: [] }));
    if (!ctx.active() || tab !== 'risks') return;
    bodyEl.innerHTML = items.map(r => '<article class="cs-ins-item"><div class="cs-row-head">' +
      '<span class="cs-badge">' + h(r.category) + '</span><small class="tnum">' + h(date(r.createdAt)) + '</small></div>' +
      '<strong>' + h(r.reason) + '</strong>' + (r.detail ? '<small>' + h(r.detail.slice(0, 140)) + '</small>' : '') +
      '</article>').join('') || '<p class="scene-hint">暂无风控或备注留痕记录。</p>';
  }

  function renderOrders(shop) {
    if (!ordersCache.length) {
      bodyEl.innerHTML = '<p class="scene-hint">未查到该客户关联的' + h(CS_PLATFORM_LABELS[shop.platform] || '') + '订单（或登录态失效）。</p>';
      return;
    }
    bodyEl.innerHTML = ordersCache.map(o => {
      const open = editingSn === o.orderSn;
      const tone = ORDER_STATUS_TONES[o.statusKind] || '';
      const tagOpts = '<option value="">无旗帜</option>' +
        remarkTags.map(t => '<option value="' + h(t.code) + '"' + (o.remarkTag === t.code ? ' selected' : '') + '>' + h(t.label) + '</option>').join('');
      return '<article class="cs-ins-item cs-order-card"><div class="cs-row-head">' +
        '<strong class="tnum">' + h(o.orderSn) + '</strong>' +
        '<span class="cs-badge" data-tone="' + tone + '">' + h(o.statusText || '未知') + '</span></div>' +
        '<small>' + h(o.goodsName || '商品') + (o.spec ? ' · ' + h(o.spec) : '') + (o.orderAmountYuan ? ' · ¥' + h(o.orderAmountYuan) : '') + '</small>' +
        (o.trackingNumber ? '<small class="tnum">快递：' + h(o.trackingNumber) + '</small>' : '') +
        (o.note ? '<small class="cs-order-note">备注：' + h(o.note) + '</small>' : '') +
        (shop.platform === 'pdd' && !open ? '<button type="button" class="cs-btn-sm" data-ins-edit-note="' + h(o.orderSn) + '">写订单备注</button>' : '') +
        (open ? '<form class="cs-ins-note-form" data-ins-save-note="' + h(o.orderSn) + '">' +
          '<select name="remarkTag">' + tagOpts + '</select>' +
          '<textarea name="remark" rows="2" maxlength="200" placeholder="输入订单备注…">' + h(o.note || '') + '</textarea>' +
          '<div class="cs-actions"><button type="button" class="cs-btn-sm" data-ins-cancel-note>取消</button>' +
          '<button type="submit" class="cs-btn-sm primary">确认写入</button></div></form>' : '') +
        '</article>';
    }).join('');
  }

  wrap.addEventListener('click', async e => {
    const t = e.target.closest('[data-cs-ins-tab]');
    if (t) { tab = t.dataset.csInsTab; editingSn = null; await refresh(); return; }
    if (e.target.closest('[data-ins-refresh-orders]')) { await refresh(); return; }
    const editBtn = e.target.closest('[data-ins-edit-note]');
    if (editBtn) { editingSn = editBtn.dataset.insEditNote; renderOrders(getState().shop); return; }
    if (e.target.closest('[data-ins-cancel-note]')) { editingSn = null; renderOrders(getState().shop); return; }

    const rTog = e.target.closest('[data-ins-rule-tog]');
    if (rTog) {
      await ctx.api('/v1/cs/rules/' + rTog.dataset.insRuleTog, { method: 'PATCH', body: { enabled: rTog.dataset.enabled !== 'true' } });
      await refresh();
      return;
    }
    const syncBtn = e.target.closest('[data-ins-sync-goods]');
    if (syncBtn && getState().shop) {
      syncBtn.disabled = true;
      setMsg('正在同步店铺在售商品到知识库…');
      try {
        const res = await ctx.api('/v1/cs/knowledge/sync-products', { method: 'POST', body: { shopId: getState().shop.id } });
        ctx.notify(`已新增 ${res.synced} 个商品知识`);
        await refresh();
      } catch (err) { setMsg(describeError(err)); } finally { syncBtn.disabled = false; }
    }
  });

  wrap.addEventListener('submit', async e => {
    const memForm = e.target.closest('[data-ins-add-mem]');
    if (memForm && getState().shop) {
      e.preventDefault();
      await ctx.api('/v1/cs/memories', {
        method: 'POST',
        body: { shopId: getState().shop.id, customerQuestion: memForm.elements.q.value, humanReply: memForm.elements.a.value },
      });
      memForm.reset();
      ctx.notify('已添加人工示范记忆');
      await refresh();
      return;
    }
    const noteForm = e.target.closest('[data-ins-save-note]');
    if (noteForm && getState().shop) {
      e.preventDefault();
      const orderSn = noteForm.dataset.insSaveNote;
      const remark = noteForm.elements.remark.value.trim() || null;
      const remarkTag = noteForm.elements.remarkTag.value || null;
      const remarkTagName = remarkTag ? noteForm.elements.remarkTag.selectedOptions[0]?.textContent : null;
      if (!await confirmDialog('确认修改订单备注', `将为订单 ${orderSn} 写入备注「${remark || '清空'}」，并写入风控留痕。继续？`)) return;
      const res = await ctx.api('/v1/cs/shops/' + getState().shop.id + '/order-note', {
        method: 'POST', body: { orderSn, remark, remarkTag, remarkTagName },
      });
      const hit = ordersCache.find(o => o.orderSn === orderSn);
      if (hit && res.note) hit.note = res.note.note;
      editingSn = null;
      ctx.notify('订单备注已写入并留痕');
      renderOrders(getState().shop);
    }
  });

  return {
    reload: refresh,
    switchTo: next => { tab = next; return refresh(); },
  };
}
