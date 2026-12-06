import { qrSvg } from './cs-qr-svg.js';
import { field, form, h, input, select, textarea } from './live-ui.js';
import { describeError } from './studio-errors.js';

function createModal(title, bodyHtml) {
  const dlg = document.createElement('dialog');
  dlg.className = 'ui-dialog cs-modal';
  dlg.innerHTML = '<header class="cs-modal-head"><h3>' + h(title) + '</h3>' +
    '<button type="button" class="cs-btn-sm" data-cs-modal-close>关闭</button></header>' +
    '<div class="cs-modal-body">' + bodyHtml + '</div>';
  document.body.append(dlg);
  dlg.showModal();
  const cleanup = () => { dlg.remove(); };
  dlg.addEventListener('close', cleanup, { once: true });
  dlg.querySelector('[data-cs-modal-close]').onclick = () => dlg.close();
  return dlg;
}

export async function openPddQrDialog(ctx, { accountRole = 'cs', shopId = null, onSuccess } = {}) {
  const roleText = accountRole === 'ops' ? '运营账号' : '客服账号';
  const dlg = createModal(`拼多多扫码登录（${roleText}）`,
    '<div class="cs-qr-box" data-qr-box><p class="scene-hint">正在向拼多多请求登录二维码…</p></div>' +
    '<p class="scene-hint" data-qr-status>请稍候…</p>' +
    '<footer class="cs-actions" style="justify-content:flex-end">' +
    '<button type="button" class="cs-btn-sm" data-qr-refresh>刷新二维码</button>' +
    '<button type="button" class="cs-btn-sm" data-qr-cancel>取消</button></footer>');

  const qrBox = dlg.querySelector('[data-qr-box]');
  const statusEl = dlg.querySelector('[data-qr-status]');
  let timer = null;
  let scanId = '';
  let closed = false;

  const stop = async (cancelServer = false) => {
    clearTimeout(timer);
    if (cancelServer && scanId) {
      await ctx.api('/v1/cs/shops/pdd/qrcode/' + encodeURIComponent(scanId) + '/cancel', { method: 'POST' }).catch(() => {});
    }
  };

  dlg.addEventListener('close', () => { closed = true; void stop(true); });
  dlg.querySelector('[data-qr-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-qr-refresh]').onclick = () => void start();

  async function start() {
    clearTimeout(timer);
    statusEl.textContent = '正在生成二维码…';
    try {
      const res = await ctx.api('/v1/cs/shops/pdd/qrcode', {
        method: 'POST',
        body: { accountRole, ...(shopId ? { shopId } : {}) },
      });
      if (closed) return;
      scanId = res.scanId;
      const svg = qrSvg(res.qrcodeUri, 212);
      qrBox.innerHTML = svg || ('<code class="cs-qr-uri">' + h(res.qrcodeUri) + '</code>');
      statusEl.textContent = res.message || '请使用拼多多商家 App 扫码登录';
      timer = setTimeout(poll, 2000);
    } catch (err) {
      qrBox.innerHTML = '<p class="scene-hint">' + h(describeError(err)) + '</p>';
      statusEl.textContent = '二维码获取失败，可改用账密或 Cookie 导入';
    }
  }

  async function poll() {
    if (closed || !scanId || !ctx.active()) return;
    try {
      const st = await ctx.api('/v1/cs/shops/pdd/qrcode/' + encodeURIComponent(scanId));
      if (closed) return;
      statusEl.textContent = st.message || st.status;
      if (st.status === 'done') {
        scanId = '';
        ctx.notify('拼多多扫码登录成功：' + (st.shop?.shopName || ''));
        dlg.close();
        await onSuccess?.(st.shop);
        return;
      }
      if (['failed', 'expired', 'cancelled'].includes(st.status)) return;
      timer = setTimeout(poll, 2000);
    } catch {
      timer = setTimeout(poll, 2500);
    }
  }

  void start();
}

export function openSmsDialog(ctx, sessionId, onSubmitted) {
  const dlg = createModal('输入拼多多短信验证码',
    form('cs-sms-submit',
      field('短信验证码', input('smsCode', 'required maxlength="12" placeholder="输入手机收到的验证码"')) +
      '<p class="scene-hint">验证码将自动填入当前打开的登录浏览器并提交。</p>',
      '提交验证码'));
  dlg.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    const code = e.target.elements.smsCode.value.trim();
    if (!code) return;
    const btn = e.target.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      await ctx.api('/v1/cs/shops/login/' + encodeURIComponent(sessionId) + '/sms', {
        method: 'POST',
        body: { smsCode: code },
      });
      ctx.notify('验证码已提交');
      dlg.close();
      onSubmitted?.();
    } catch (err) {
      btn.disabled = false;
      ctx.notify(describeError(err), 'error');
    }
  };
}

export function openCsSettingsDialog(ctx, shop, models = [], onSaved) {
  const cfg = shop.settings || {};
  const bh = cfg.businessHours || {};
  const modelOpts = [['', '工作区默认对话模型'], ...models.map(m => [m.id, m.name || m.model || m.id])];
  const isQn = shop.platform === 'qianniu';
  const dlg = createModal(`客服接待与 AI 提示词设置 · ${shop.shopName}`,
    '<form class="live-form" data-cs-settings-form>' +
    field('绑定对话模型', select('modelId', modelOpts, cfg.modelId || '')) +
    '<div class="cs-grid-2">' +
    field('营业开始 (HH:MM)', input('bhStart', 'value="' + h(bh.start || '09:00') + '"')) +
    field('营业结束 (HH:MM)', input('bhEnd', 'value="' + h(bh.end || '22:00') + '"')) + '</div>' +
    '<label class="cs-inline-switch"><input type="checkbox" name="bhEnabled"' + (bh.enabled ? ' checked' : '') + '> 仅在营业时间自动回复</label>' +
    (isQn ? '<div class="cs-grid-2">' +
      field('千牛接待模式', select('serviceMode', [['auto', '自动回复（高置信度直发）'], ['assist', '辅助拟回复（仅生成草稿）']], cfg.serviceMode || 'auto')) +
      field('单会话自动回复上限', input('maxAutoReplies', 'type="number" min="1" max="20" value="' + h(cfg.maxAutoReplies ?? 8) + '"')) + '</div>' : '') +
    field('AI 客服主提示词 / 接待规范（选填）', textarea('systemPrompt', 'rows="4" maxlength="4000" placeholder="例如：本店支持7天无理由，语气亲切简短，不承诺返现。"', cfg.systemPrompt || '')) +
    '<footer class="cs-actions" style="justify-content:flex-end;margin-top:8px">' +
    '<button type="button" class="cs-btn-sm" data-cs-set-cancel>取消</button>' +
    '<button type="submit" class="cs-btn-sm primary">保存配置</button></footer></form>');

  dlg.querySelector('[data-cs-set-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-cs-settings-form]').onsubmit = async e => {
    e.preventDefault();
    const f = e.target;
    const settings = {
      ...cfg,
      modelId: f.elements.modelId.value || '',
      systemPrompt: f.elements.systemPrompt.value.trim(),
      businessHours: {
        enabled: f.elements.bhEnabled.checked,
        start: f.elements.bhStart.value || '09:00',
        end: f.elements.bhEnd.value || '22:00',
      },
      ...(isQn ? {
        serviceMode: f.elements.serviceMode.value || 'auto',
        maxAutoReplies: Number(f.elements.maxAutoReplies.value || 8),
      } : {}),
    };
    const btn = f.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      await ctx.api('/v1/cs/shops/' + shop.id, { method: 'PATCH', body: { settings } });
      ctx.notify('店铺客服配置已保存');
      dlg.close();
      await onSaved?.();
    } catch (err) {
      btn.disabled = false;
      ctx.notify(describeError(err), 'error');
    }
  };
}
