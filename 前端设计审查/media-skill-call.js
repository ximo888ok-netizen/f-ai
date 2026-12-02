import { h, notice } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { mediaSkillDesk } from './media-skill-desk.js';
import { mediaSkillTypes } from './studio-sections.js';

export function mediaSkillButton(kind, preferred = '', title = '调用' + mediaSkillTypes[kind] + '技能') {
  return '<button type="button" class="smallbtn media-skill-call" data-' + kind + '-skill-call="' + h(preferred) +
    '" aria-haspopup="dialog">' + h(title) + '</button>';
}

export async function showMediaSkills(ctx, kind, preferred, caller) {
  const [catalog, wallet] = await Promise.all([ctx.api('/v1/plugins'), ctx.api('/v1/credits/wallet')]);
  if (!ctx.active()) return;
  const plugin = catalog.items.find(entry => entry.id === kind);
  if (!plugin?.enabled) {
    ctx.html(notice('当前工作区尚未启用' + mediaSkillTypes[kind] + '功能。'));
    return;
  }
  await mediaSkillDesk(ctx, plugin, wallet, preferred, caller);
}

export async function openMediaSkillCall(ctx, trigger, kind, options) {
  const main = trigger.closest('#main');
  if (!main || main.querySelector('[data-media-skill-dialog]')) return;
  const label = mediaSkillTypes[kind];
  const dialog = document.createElement('dialog');
  dialog.className = 'ui-dialog media-skill-dialog';
  dialog.dataset.mediaSkillDialog = '';
  dialog.setAttribute('aria-labelledby', 'media-skill-call-title');
  dialog.innerHTML = '<div class="ui-dialog-header"><h2 id="media-skill-call-title">调用' + label + '技能</h2>' +
    '<button type="button" class="ui-icon-button" aria-label="关闭" autofocus>×</button></div>' +
    '<div class="ui-dialog-body" data-skill-body><p role="status">正在读取商品' + label + '技能…</p></div>';
  const close = dialog.querySelector('button'), body = dialog.querySelector('[data-skill-body]');
  const lifetime = new AbortController();
  const active = () => ctx.active() && dialog.open && !lifetime.signal.aborted;
  const dispose = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    dialog.remove();
    if (ctx.active() && trigger.isConnected) trigger.focus();
  };
  ctx.signal.addEventListener('abort', dispose, {once:true, signal:lifetime.signal});
  dialog.addEventListener('close', dispose, {once:true});
  function closeDialog() {
    if (close.disabled) return;
    dialog.close();
    dispose();
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
  close.onclick = closeDialog;
  main.append(dialog);
  dialog.showModal();
  const local = {...ctx, active, signal:lifetime.signal, html:html => { if (active()) body.innerHTML = html; }};
  const caller = {...options, root:body, submitting(value) {close.disabled=value; body.inert=value;}};
  if (caller.importCount) {
    let pending;
    caller.importReferences = () => {
      if (!pending) {
        caller.submitting(true);
        pending = options.importReferences().then(assets => {
          caller.initial.assetIds = assets.map(asset => asset.id);
          return assets;
        }).finally(() => { pending = null; caller.submitting(false); });
      }
      return pending;
    };
  }
  try {
    await showMediaSkills(local, kind, options.preferred, caller);
  } catch (error) {
    if (active()) body.innerHTML = '<p role="alert">' + h(describeError(error)) + '</p>';
  }
}

export function bindVideoSkillCalls(ctx, root, wallet, draft, locked, refresh) {
  const desk = root.closest('.live-video-generation');
  const buttons = desk.querySelectorAll('[data-video-skill-call]');
  root.querySelector('form').addEventListener('video-settings-change', () => {
    for (const button of buttons) button.disabled = locked();
  });
  for (const button of buttons) button.onclick = () => {
    if (locked()) return;
    void openMediaSkillCall(ctx, button, 'video', {...draft(), preferred:button.dataset.videoSkillCall,
      async onSubmitted(task) {
        const receipt = desk.querySelector('[data-video-skill-receipt]');
        receipt.href = '#tasks/' + encodeURIComponent(task.id);
        receipt.hidden = false;
        try {
          wallet.available = (await ctx.api('/v1/credits/wallet')).available;
          if (ctx.active()) refresh();
        } catch (error) { if (ctx.active()) ctx.notify(describeError(error),'error'); }
      }});
  };
}
