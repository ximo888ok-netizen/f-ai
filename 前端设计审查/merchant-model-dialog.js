import { select } from './live-ui.js';

const field = (title, control) => '<label class="adm-field"><span>' + title + '</span>' + control + '</label>';
const input = (name, attrs) => '<input class="adm-input" name="' + name + '" required ' + attrs + '>';
const checkbox = (name, title) => '<label class="merchant-model-check"><input type="checkbox" name="' + name + '">' + title + '</label>';

function modelError(error) {
  if (error.status === 409) return '模型别名已被占用，请更换别名后重试。';
  if (error.status === 403) return '只有当前工作区的所有者可以添加模型。';
  if (error.status === 400) return '请检查模型名称、上游模型 ID、API 密钥和协议。公网 API 基础地址须使用 HTTPS。';
  if (error.status === 401) return '登录会话已过期，请重新登录后再添加。';
  if (error.status === 503) return '服务端暂时无法保存模型凭据，请联系服务管理员。';
  return '未能确认模型是否保存，请关闭窗口并重新读取模型列表。';
}

export function openMerchantModelDialog(ctx, kinds, trigger) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ui-dialog admin-dialog merchant-model-dialog';
  dialog.setAttribute('aria-labelledby', 'merchant-model-title');
  const initialKind = ctx.state.modelKind === 'llm' ? 'text' : ctx.state.modelKind;
  dialog.innerHTML = '<form autocomplete="off"><header class="adm-dlg-head"><h3 id="merchant-model-title">添加模型</h3>' +
    '<button class="adm-btn" type="button" aria-label="关闭" data-dismiss>×</button></header>' +
    '<div class="adm-dlg-body"><div class="adm-field-row">' +
    field('模型类型', select('kind', kinds.map(kind => [kind.id, kind.label]), initialKind, 'class="adm-select" required autofocus')) +
    field('接入协议', '<select class="adm-select" name="protocol" required></select>') +
    '</div><div class="adm-field-row">' +
    field('显示名称', input('name', 'maxlength="120"')) +
    field('模型别名', input('id', 'maxlength="64" pattern="[a-z][a-z0-9_\\-]{0,63}" spellcheck="false" autocapitalize="none" aria-describedby="merchant-alias-help"')) +
    '</div><small id="merchant-alias-help">别名须在工作区内唯一，以小写字母开头，可含数字、下划线和短横线。</small>' +
    field('上游模型 ID', input('model', 'maxlength="256" spellcheck="false" autocapitalize="none"')) +
    field('API 基础地址', input('baseUrl', 'type="url" maxlength="2048" spellcheck="false" autocapitalize="none" aria-describedby="merchant-url-help"')) +
    '<small id="merchant-url-help">填写服务商提供的基础地址，包含接口所需的版本路径。</small>' +
    field('API 密钥', input('apiKey', 'type="password" maxlength="8192" autocomplete="new-password" spellcheck="false" autocapitalize="none"')) +
    '<div data-protocol-options></div><p class="live-error" id="merchant-model-error" role="alert" hidden></p></div>' +
    '<footer class="adm-dlg-foot"><button class="adm-btn primary" type="submit">保存模型</button>' +
    '<button class="adm-btn" type="button" data-dismiss>取消</button></footer></form>';
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const error = form.querySelector('[role=alert]');
  const save = form.querySelector('[type=submit]');
  fields.id.addEventListener('input', () => {
    if (!fields.id.hasAttribute('aria-invalid')) return;
    fields.id.removeAttribute('aria-invalid');
    fields.id.setAttribute('aria-describedby','merchant-alias-help');
    error.hidden = true;
  });
  const protocols = () => kinds.find(kind => kind.id === fields.kind.value).protocols;
  function showOptions() {
    const protocol = protocols().find(item => item.id === fields.protocol.value);
    const container = form.querySelector('[data-protocol-options]');
    container.innerHTML = (protocol?.streamText ? checkbox('streamText', '流式输出对话回复') : '') +
      (protocol?.checkModels ? checkbox('checkModels', '允许通过模型列表测试连通性') : '');
    container.hidden = !container.childElementCount;
  }
  function showProtocols() {
    fields.protocol.replaceChildren(...protocols().map(item => new Option(item.label, item.id)));
    showOptions();
  }
  fields.kind.onchange = showProtocols;
  fields.protocol.onchange = showOptions;
  showProtocols();

  let pending = false;
  const close = () => {
    ctx.signal.removeEventListener('abort', close);
    fields.apiKey.value = '';
    dialog.close();
    dialog.remove();
    if (trigger.isConnected && ctx.active()) trigger.focus();
  };
  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!pending) close(); });
  for (const button of form.querySelectorAll('[data-dismiss]')) button.onclick = () => { if (!pending) close(); };
  ctx.signal.addEventListener('abort', close, { once:true });
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    const body = Object.fromEntries(['id','name','protocol','model','baseUrl','apiKey'].map(key => [key, fields[key].value.trim()]));
    for (const key of ['streamText','checkModels']) if (fields[key]?.checked) body[key] = true;
    const kind = fields.kind.value;
    pending = true;
    error.hidden = true;
    form.setAttribute('aria-busy', 'true');
    for (const control of fields) control.disabled = true;
    save.textContent = '正在保存…';
    try {
      await ctx.api('/v1/merchant/models', { method:'POST', body });
      if (!ctx.active()) return;
      if (ctx.state.modelKind) ctx.state.modelKind = kind === 'text' ? 'llm' : kind;
      close();
      ctx.complete('模型已添加。');
    } catch (cause) {
      if (ctx.active()) {
        error.textContent = modelError(cause);
        error.hidden = false;
        if (cause.status === 409) {
          fields.id.setAttribute('aria-invalid','true');
          fields.id.setAttribute('aria-describedby','merchant-alias-help merchant-model-error');
        } else {
          error.scrollIntoView({ block:'nearest' });
        }
      }
    } finally {
      pending = false;
      form.removeAttribute('aria-busy');
      for (const control of fields) control.disabled = false;
      save.textContent = '保存模型';
      if (ctx.active() && dialog.open && fields.id.hasAttribute('aria-invalid')) fields.id.focus();
    }
  };
  document.body.append(dialog);
  dialog.showModal();
}
