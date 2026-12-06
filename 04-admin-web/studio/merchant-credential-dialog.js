import { h, path } from './live-ui.js';

export function openCredentialDialog(ctx, model, trigger) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ui-dialog admin-dialog merchant-model-dialog';
  dialog.setAttribute('aria-labelledby','credential-dialog-title');
  const revision = model.credentialRevision;
  const followUp = model.canCheck ? '请测试连通性，通过后再启用模型。' : '此模型无探测接口，凭据标记为未验证，可按需启用。';
  dialog.innerHTML = '<form autocomplete="off"><header class="adm-dlg-head"><h3 id="credential-dialog-title">轮换模型凭据</h3></header>' +
    '<div class="adm-dlg-body"><p>' + h(model.name) + ' · 当前凭据版本 ' + h(revision) + '</p>' +
    (model.enabled ? '<p>请先停用模型，然后重新打开轮换窗口。</p>' :
      '<p>请等待在途任务完成，或取消排队任务。保存后模型保持停用。' + followUp + '</p>' +
      '<label class="adm-field"><span>新 API 密钥</span><input class="adm-input" type="password" name="apiKey" required ' +
      'maxlength="8192" pattern="[!-~]+" autocomplete="new-password" spellcheck="false" autocapitalize="none" autofocus></label>') +
    '<p class="live-error" role="alert" hidden></p></div><footer class="adm-dlg-foot">' +
    (model.enabled ? '' : '<button class="adm-btn primary" type="submit">保存新凭据</button>') +
    '<button class="adm-btn" type="button" data-verify hidden>核对当前版本</button>' +
    '<button class="adm-btn" type="button" data-dismiss>关闭</button></footer></form>';
  const form = dialog.querySelector('form');
  const secret = form.elements.apiKey;
  const save = form.querySelector('[type=submit]');
  const verify = form.querySelector('[data-verify]');
  const error = form.querySelector('[role=alert]');
  let busy = false, locked = model.enabled, refresh = false;
  function controls() {
    if (save) save.disabled = secret.disabled = busy || locked;
    verify.disabled = busy;
    form.setAttribute('aria-busy',String(busy));
  }
  function explain(message) {
    error.textContent = message;
    error.hidden = false;
  }
  function close() {
    ctx.signal.removeEventListener('abort',close);
    if (secret) secret.value = '';
    dialog.close();
    dialog.remove();
    if (trigger.isConnected && ctx.active()) trigger.focus();
  }
  function dismiss() {
    if (busy) return;
    close();
    if (refresh && ctx.active()) ctx.reload();
  }
  async function reconcile() {
    locked = true;
    refresh = true;
    verify.hidden = true;
    try {
      const {items} = await ctx.api('/v1/merchant/connections');
      if (!ctx.active()) return;
      const latest = items.find(item => item.kind === 'model' && item.id === model.id && item.source === 'merchant');
      if (!latest || !Number.isInteger(latest.credentialRevision)) {
        explain('无法核对此模型的凭据版本，请关闭窗口并重新读取模型列表。');
      } else if (latest.credentialRevision !== revision) {
        explain('凭据版本已变更为 ' + latest.credentialRevision + '，请与管理人员核对本次更新。');
      } else if (latest.enabled || latest.configurationError) {
        explain('模型连接状态已变更，请关闭窗口并核对模型状态。');
      } else {
        locked = false;
        explain('凭据版本未变，可重新输入密钥并手动重试。');
      }
    } catch {
      if (!ctx.active()) return;
      verify.hidden = false;
      explain('无法读取当前凭据版本，请核对版本后再操作。');
    }
  }
  verify.onclick = async () => {
    busy = true;
    controls();
    try { await reconcile(); } finally { busy = false; controls(); }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || locked) return;
    const body = {revision,apiKey:secret.value};
    secret.value = '';
    busy = true;
    controls();
    error.hidden = true;
    try {
      await ctx.api('/v1/merchant/models/'+path(model.id)+'/credentials',{method:'PATCH',body});
      if (!ctx.active()) return;
      close();
      ctx.complete('凭据已更新，模型保持停用。' + followUp);
    } catch (cause) {
      if (!ctx.active()) return;
      if (cause.code === 'MODEL_IN_USE') explain('仍有任务依赖此模型，请等待完成或取消排队任务，再重新输入凭据。');
      else if (cause.code === 'MODEL_DISABLE_REQUIRED') {
        locked = refresh = true;
        explain('请先停用模型，然后重新打开轮换窗口。');
      } else if (cause.code === 'MODEL_CREDENTIAL_CHANGED' || !cause.status || cause.status >= 500) {
        await reconcile();
      } else {
        locked = cause.status !== 400;
        explain(cause.status === 400 ? '请填写有效的新 API 密钥。' : '无法更新此模型凭据，请核对账号权限与模型状态。');
      }
    } finally {
      busy = false;
      controls();
    }
  };
  form.querySelector('[data-dismiss]').onclick = dismiss;
  dialog.addEventListener('cancel',event => { event.preventDefault(); dismiss(); });
  ctx.signal.addEventListener('abort',close,{once:true});
  document.body.append(dialog);
  dialog.showModal();
}
