import { confirmDialog } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { describeError } from './studio-errors.js';
import { CS_PLATFORM_LABELS, csShopsPane, renderIsolatedPlatforms } from './cs-shop-render.js';
import { openCsSettingsDialog, openPddQrDialog, openSmsDialog } from './cs-shop-login-modals.js';

export { CS_PLATFORM_LABELS, csShopsPane };

const activeKey = (ctx, plat) => `cs.activeShop:${ctx.workspace?.id || 'ws'}:${plat}`;
export const getActiveShopId = (ctx, plat) => (plat ? localStorage.getItem(activeKey(ctx, plat)) || '' : '');
export function setActiveShopId(ctx, plat, id) {
  if (!plat) return;
  if (id) localStorage.setItem(activeKey(ctx, plat), id);
  else localStorage.removeItem(activeKey(ctx, plat));
}

export function bindCsShopsPanel(ctx, onChanged) {
  const root = document.querySelector('[data-cs-shops-root]');
  if (!root || !ctx.active()) return null;
  let filter = '';
  let keyword = '';
  let shops = [];
  let statuses = new Map();
  let models = [];
  let pollTimer = null;

  const listEl = root.querySelector('[data-cs-shop-list]');
  const countEl = root.querySelector('[data-cs-shop-count]');
  const msgEl = root.querySelector('[data-cs-shop-msg]');
  const loginBox = root.querySelector('[data-cs-login-status]');
  const searchEl = root.querySelector('[data-cs-shop-search]');
  const loginForm = root.querySelector('[data-form="cs-browser-login"]');
  const importForm = root.querySelector('[data-form="cs-import-cookie"]');
  const setMsg = text => { if (ctx.active()) msgEl.textContent = text; };

  function syncPlatformForms(plat) {
    if (!plat) return;
    loginForm.elements.platform.value = plat;
    importForm.elements.platform.value = plat;
    updateFormVisibility();
  }

  function updateFormVisibility() {
    const lp = loginForm.elements.platform.value;
    const ip = importForm.elements.platform.value;
    root.querySelector('[data-cs-role-wrap]').hidden = lp !== 'pdd';
    root.querySelector('[data-cs-creds-row]').hidden = lp === 'douyin';
    root.querySelector('[data-cs-pdd-qrcode]').hidden = lp !== 'pdd';
    root.querySelector('[data-cs-import-role-wrap]').hidden = ip !== 'pdd';
  }

  async function load() {
    const [shopRes, statusRes, modelRes] = await Promise.all([
      ctx.api('/v1/cs/shops'),
      ctx.api('/v1/cs/runtime/status').catch(() => ({ items: [] })),
      ctx.api('/v1/models').catch(() => ({ items: [] })),
    ]);
    if (!ctx.active()) return;
    shops = shopRes.items || [];
    statuses = new Map((statusRes.items || []).map(s => [s.shopId, s]));
    models = (modelRes.items || []).filter(m => !m.capabilities || m.capabilities.includes('model.chat'));
    for (const p of ['pdd', 'douyin', 'qianniu']) {
      const list = shops.filter(s => s.platform === p);
      if (list.length && !list.some(s => s.id === getActiveShopId(ctx, p))) {
        setActiveShopId(ctx, p, list[0].id);
      }
    }
    render();
  }

  function render() {
    const visible = shops.filter(s => !filter || s.platform === filter);
    countEl.textContent = `${visible.length} 个店铺/账号`;
    root.querySelectorAll('[data-cs-filter]').forEach(btn => {
      const p = btn.dataset.csFilter;
      const n = p ? shops.filter(s => s.platform === p).length : shops.length;
      btn.textContent = `${p ? CS_PLATFORM_LABELS[p] : '全部总览'} (${n})`;
      btn.setAttribute('aria-pressed', String(p === filter));
    });
    const activeByPlat = {
      pdd: getActiveShopId(ctx, 'pdd'),
      douyin: getActiveShopId(ctx, 'douyin'),
      qianniu: getActiveShopId(ctx, 'qianniu'),
    };
    listEl.innerHTML = renderIsolatedPlatforms(shops, { filter, keyword, statuses, activeByPlat });
  }

  async function startLoginFlow(payload) {
    clearTimeout(pollTimer);
    loginBox.hidden = false;
    loginBox.textContent = '正在启动独立浏览器登录窗口…';
    const session = await ctx.api('/v1/cs/shops/login/start', { method: 'POST', body: payload });
    const renderLogin = st => {
      const state = st.status || st.state || '';
      const active = state === 'waiting' || state === 'starting' || state === 'verifying' || state === 'pending';
      loginBox.innerHTML = '<strong>登录状态：</strong>' + (st.message || state) +
        (active && st.platform === 'pdd' ? ' <button type="button" class="cs-btn-sm" data-cs-sms-btn="' + st.sessionId + '">填写短信验证码</button>' : '') +
        (active ? ' <button type="button" class="cs-btn-sm" data-cs-cancel-login="' + st.sessionId + '">取消</button>' : '');
    };
    renderLogin(session);
    const poll = async () => {
      if (!ctx.active()) return;
      const st = await ctx.api('/v1/cs/shops/login/' + encodeURIComponent(session.sessionId)).catch(() => null);
      if (!st || !ctx.active()) return;
      renderLogin(st);
      const state = st.status || st.state || '';
      if (state === 'done' || state === 'completed') {
        if (st.shop?.id) setActiveShopId(ctx, st.shop.platform, st.shop.id);
        ctx.notify('店铺登录完成');
        await load();
        onChanged?.();
        return;
      }
      if (['failed', 'cancelled', 'timeout'].includes(state)) return;
      pollTimer = setTimeout(poll, 1600);
    };
    const initState = session.status || session.state || '';
    if (['waiting', 'starting', 'pending', 'verifying'].includes(initState)) pollTimer = setTimeout(poll, 1600);
    else if (initState === 'done' || initState === 'completed') { await load(); onChanged?.(); }
  }

  loginForm.elements.platform.onchange = updateFormVisibility;
  importForm.elements.platform.onchange = updateFormVisibility;
  updateFormVisibility();
  searchEl.oninput = () => { keyword = searchEl.value; render(); };

  ctx.submit('cs-browser-login', async data => {
    const body = Object.fromEntries(data);
    if (body.platform !== 'pdd') delete body.accountRole;
    await startLoginFlow(body);
  });

  ctx.submit('cs-import-cookie', async data => {
    const body = Object.fromEntries(data);
    if (body.platform !== 'pdd') delete body.accountRole;
    const res = await ctx.api('/v1/cs/shops/import-cookie', { method: 'POST', body });
    importForm.reset();
    if (res.shop?.id) setActiveShopId(ctx, res.shop.platform, res.shop.id);
    ctx.notify('已导入店铺：' + res.shop.shopName);
    await load();
    onChanged?.();
  });

  root.addEventListener('change', async e => {
    const aiInput = e.target.closest('[data-cs-ai]');
    if (!aiInput) return;
    try {
      await ctx.api('/v1/cs/shops/' + aiInput.dataset.csAi, { method: 'PATCH', body: { aiEnabled: aiInput.checked } });
      ctx.notify(aiInput.checked ? '已开启 AI 自动回复' : '已关闭 AI 自动回复');
    } catch (err) { setMsg(describeError(err)); aiInput.checked = !aiInput.checked; }
  });

  root.addEventListener('click', async e => {
    const pill = e.target.closest('[data-cs-filter]');
    if (pill) {
      filter = pill.dataset.csFilter;
      render();
      syncPlatformForms(filter);
      return;
    }
    if (e.target.closest('[data-cs-pdd-qrcode]')) {
      const accountRole = loginForm.elements.accountRole?.value || 'cs';
      await openPddQrDialog(ctx, {
        accountRole,
        onSuccess: async shop => { if (shop?.id) setActiveShopId(ctx, 'pdd', shop.id); await load(); onChanged?.(); },
      });
      return;
    }
    const smsBtn = e.target.closest('[data-cs-sms-btn]');
    if (smsBtn) { openSmsDialog(ctx, smsBtn.dataset.csSmsBtn); return; }
    const cancel = e.target.closest('[data-cs-cancel-login]');
    if (cancel) {
      await ctx.api('/v1/cs/shops/login/' + cancel.dataset.csCancelLogin + '/cancel', { method: 'POST' }).catch(() => {});
      loginBox.textContent = '已取消浏览器登录';
      clearTimeout(pollTimer);
      return;
    }
    const bulkBtn = e.target.closest('[data-cs-bulk]');
    if (bulkBtn) {
      const start = bulkBtn.dataset.csBulk === 'start-pdd';
      const pddCs = shops.filter(s => s.platform === 'pdd' && s.accountRole !== 'ops');
      bulkBtn.disabled = true;
      try {
        for (const s of pddCs) await ctx.api(`/v1/cs/shops/${s.id}/${start ? 'start' : 'stop'}`, { method: 'POST' }).catch(() => {});
        ctx.notify(start ? `已启动 ${pddCs.length} 家拼多多客服通道` : '已下线全部拼多多客服通道');
        await load();
        onChanged?.();
      } finally { bulkBtn.disabled = false; }
      return;
    }
    const btn = e.target.closest('[data-cs-act]');
    if (!btn) return;
    const { csAct: act, id, platform, role } = btn.dataset;
    btn.disabled = true;
    try {
      if (act === 'activate') {
        setActiveShopId(ctx, platform, id);
        ctx.notify('已切换当前店铺');
        render();
        onChanged?.();
        return;
      }
      if (act === 'settings') {
        const shop = shops.find(s => s.id === id);
        if (shop) openCsSettingsDialog(ctx, shop, models, async () => { await load(); onChanged?.(); });
        return;
      }
      if (act === 'start') { await ctx.api('/v1/cs/shops/' + id + '/start', { method: 'POST' }); ctx.notify('通道已启动'); }
      else if (act === 'stop') { await ctx.api('/v1/cs/shops/' + id + '/stop', { method: 'POST' }); ctx.notify('通道已停止'); }
      else if (act === 'plat-online' || act === 'plat-offline') {
        await ctx.api('/v1/cs/shops/' + id + '/platform-online', { method: 'POST', body: { online: act === 'plat-online' } });
        ctx.notify(act === 'plat-online' ? '运营账号已置平台在线' : '运营账号已置平台离线');
      } else if (act === 'sync') { const r = await ctx.api('/v1/cs/shops/' + id + '/sync', { method: 'POST' }); ctx.notify('同步完成（新增 ' + (r.synced ?? 0) + ' 条）'); onChanged?.(); }
      else if (act === 'verify') { const r = await ctx.api('/v1/cs/shops/' + id + '/verify', { method: 'POST' }); setMsg(r.ok ? '登录有效' : r.error); }
      else if (act === 'relogin') { await startLoginFlow({ platform, shopId: id, ...(platform === 'pdd' ? { accountRole: role || 'cs' } : {}) }); return; }
      else if (act === 'logout') {
        if (!await confirmDialog('退出店铺登录', '退出后将清除该店的加密 Cookie，确定继续？')) return;
        await ctx.api('/v1/cs/shops/' + id + '/logout', { method: 'POST' });
        ctx.notify('已退出登录');
        onChanged?.();
      } else if (act === 'remove') {
        if (!await confirmDialog('确认移除店铺', '移除后将删除该店的加密登录态与规则记录，确定继续？')) return;
        await ctx.api('/v1/cs/shops/' + id, { method: 'DELETE' });
        ctx.notify('店铺已移除');
        onChanged?.();
      }
      await load();
    } catch (err) { setMsg(describeError(err)); } finally { btn.disabled = false; }
  });

  ctx.signal.addEventListener('abort', () => clearTimeout(pollTimer), { once: true });
  void load().catch(() => {});
  return { reload: load };
}
