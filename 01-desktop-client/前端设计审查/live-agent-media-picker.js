import { openMediaSkillCall } from './media-skill-call.js';
import { h } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { mediaCapabilityStatus, selectedMediaPrompt } from './live-agent-media.js';

export function mountMediaPicker(slot, {ctx, guide, brief, onSelect, onVideo, autoOpen}) {
  const name = guide.kind === 'image' ? '图片' : '视频';
  const title = '选择' + name + '创作方向';
  if (guide.selected) {
    const summary = document.createElement('p');
    summary.className = 'agent-media-selected';
    summary.textContent = '已选' + name + '方向 · ' + guide.selected.label;
    slot.append(summary);
    if (guide.kind === 'video') {
      const video = document.createElement('button');
      video.type = 'button';
      video.className = 'smallbtn';
      video.textContent = '打开视频生成';
      video.addEventListener('click', onVideo);
      slot.append(video);
    }
    return;
  }
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'smallbtn agent-media-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.textContent = title;
  slot.append(trigger);
  trigger.addEventListener('click', open);
  if (autoOpen) open();

  function open() {
    if (!ctx.active() || !slot.isConnected || document.querySelector('dialog.agent-media-picker[open]')) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'ui-dialog agent-media-picker';
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = '<header class="ui-dialog-header"><h2>' + title + '</h2>' +
      '<button type="button" class="ui-icon-button" aria-label="关闭">×</button></header>' +
      '<div class="ui-dialog-body"><p class="media-availability" role="status">正在读取工作区能力…</p>' +
      (guide.source === 'preset' ? '<p class="media-guide-note">' + h(guide.note || '可以从下面三个常用方向开始。') + '</p>' : '') +
      '<div class="media-directions">' + guide.options.map(({label,direction}, i) =>
        '<button type="button" data-direction="' + i + '"><b aria-hidden="true">' + 'ABC'[i] + '</b><span><strong>' +
        h(label) + '</strong><small>' + h(direction) + '</small></span></button>').join('') +
      '<button type="button" data-direction="3" aria-expanded="false"><b aria-hidden="true">D</b><span><strong>自己填写</strong></span></button></div>' +
      '<form hidden class="media-custom"><label>你的创作方向<textarea required rows="3"></textarea></label>' +
      '<button class="primary" type="submit">使用这个方向</button></form><p data-media-error role="alert"></p></div>';
    const custom = dialog.querySelector('form');
    const input = custom.querySelector('textarea');
    const error = dialog.querySelector('[data-media-error]');
    const customButton = dialog.querySelector('[data-direction="3"]');
    const limit = guide.kind === 'image' ? 1200 : 4000;
    input.maxLength = limit;
    let saving = false, replacePrompt = false;
    function close() { if (dialog.open) dialog.close(); }
    function showCustom() {
      custom.hidden = false;
      customButton.setAttribute('aria-expanded', 'true');
      input.focus();
    }
    async function select(index, direction) {
      if (saving || !direction.trim()) return;
      const prompt = replacePrompt && index === 3 ? direction.trim() : selectedMediaPrompt(brief, direction);
      if (prompt.length > limit) {
        replacePrompt = true;
        showCustom();
        input.value = prompt;
        error.textContent = '请把完整提示词缩短到 ' + limit + ' 字以内。';
        return;
      }
      saving = true;
      error.textContent = '';
      dialog.setAttribute('aria-busy','true');
      try {
        await onSelect({ index, label: index === 3 ? '自己填写' : guide.options[index].label, prompt });
        close();
      } catch (e) {
        if (ctx.active()) error.textContent = describeError(e);
      } finally {
        saving = false;
        dialog.removeAttribute('aria-busy');
      }
    }
    dialog.querySelector('header button').addEventListener('click', () => { if (!saving) close(); });
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    dialog.querySelector('.media-directions').addEventListener('click', event => {
      const button = event.target.closest('[data-direction]');
      if (!button || saving) return;
      const i = Number(button.dataset.direction);
      if (i === 3) { showCustom(); return; }
      void select(i, guide.options[i].direction);
    });
    custom.addEventListener('submit', event => { event.preventDefault(); void select(3, input.value); });
    dialog.addEventListener('close', () => {
      ctx.signal.removeEventListener('abort', close);
      dialog.remove();
      if (trigger.isConnected) trigger.focus();
    }, {once:true});
    ctx.signal.addEventListener('abort', close, {once:true});
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector('[data-direction]').focus();
    void ctx.api('/v1/plugins').then(catalog => {
      if (dialog.open) dialog.querySelector('.media-availability').textContent = mediaCapabilityStatus(catalog, guide.kind);
    }).catch(() => {
      if (dialog.open) dialog.querySelector('.media-availability').textContent = '暂时无法读取生成服务状态。';
    });
  }
}

export function callAgentMediaSkill(ctx,view,target,kind,preferred,{store,shown,renderMessage,sync,refreshHistory,status,active}) {
    const input=view.querySelector('textarea');
    const trigger=view.querySelector('.composer-add');
    return openMediaSkillCall(ctx,trigger,kind,{preferred,
      initial:{prompt:input.value,assetIds:target.references.filter(ref=>ref.kind==='image').map(ref=>ref.id)},
      async onSubmitted(task,skill) {
        try {
          const receipt=await store.append(target,'tool',{text:'已提交「'+skill.title+'」。',
            items:[{title:'查看技能任务',route:'tasks/'+task.id}]},task.id);
          if(active()){
            if(!shown.has(receipt.requestId))renderMessage(target,receipt);
            sync();
            await refreshHistory();
          }
        } catch(error){if(ctx.active())status.textContent='技能任务已提交，对话记录保存失败。'+describeError(error);}
      }});
  }
