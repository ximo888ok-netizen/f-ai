import { pendingShortcut } from './live-agent-dialogue.js';
import { h } from './live-ui.js';
import { onModelAdded } from './workspace-updates.js';
import { studioIcon } from './studio-icons.js';
import { bindPopover } from './live-popover.js';
import { describeError } from './studio-errors.js';
import { contextPicker, bindContextPicker } from './live-agent-picker.js';

const modelName = model => model?.model || model?.name || '暂无可用模型';

function agentStarters() {
  const starters = [
    ['生成图片', '我想生成图片', 'image', 'image'],
    ['生成视频', '我想生成视频', 'video', 'video'],
    ['查商品', '查看我的商品', 'products', 'product'],
    ['建拼多多草稿', '新建商品草稿', 'copywriting', 'copy'],
    ['做方形主图', '做方形主图', 'image', 'image'],
    ['看最近任务', '查看最近任务', 'tasks', 'task'],
  ];
  return starters.map(([label, prompt, icon, category]) =>
    '<button type="button" class="skill-pill" data-category="' + category + '" data-prompt="' + h(prompt) + '">' +
    studioIcon(icon) + '<span>' + h(label) + '</span></button>').join('');
}

export function agentControls() {
  return '<div class="composer-references" hidden></div><div class="agent-bar">' + contextPicker() +
    '<div class="agent-bar-end"><button class="smallbtn composer-enhance" type="button" aria-label="强化提示词" title="强化提示词" disabled>' +
    studioIcon('capabilities') + '<span>强化提示词</span></button>' +
    '<button type="button" class="smallbtn composer-model" popovertarget="composer-models">选择模型</button>' +
    '<section id="composer-models" class="studio-popover composer-popover composer-models" popover aria-label="选择对话模型">' +
    '<div class="popover-heading" data-model-note role="status">正在读取模型…</div>' +
    '<div data-model-options></div><a href="#settings/models" class="plain">模型设置</a></section>' +
    '<button class="primary agent-send" type="submit" aria-label="发送消息" disabled>' +
    '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 15V5m-5 5 5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
    '</button></div></div>';
}

function prepareAssistantLayout(stage){
  stage.classList.add('agent-assistant');
  const heading=stage.querySelector('.agent-heading'),identity=document.createElement('div'),text=document.createElement('div');
  identity.className='assistant-identity';text.className='assistant-heading-text';
  text.append(heading.querySelector('h1'),heading.querySelector('[data-chat-scope]'));
  identity.append(heading.querySelector('.ai-orb-logo'),text);
  heading.prepend(identity);
  const history=heading.querySelector('.agent-history'),recent=document.createElement('label');
  recent.className='assistant-recent';history.before(recent);
  recent.innerHTML='<span aria-hidden="true">切换对话</span>';recent.append(history);
  text.querySelector('[data-chat-scope]').hidden=true;
  const composer=stage.querySelector('.agent-composer');
  composer.parentElement.classList.add('assistant-compose-dock');
  composer.querySelector('textarea').placeholder='给工作区助理发消息…';
  const sheet=document.createElement('link');sheet.rel='stylesheet';sheet.href='/studio/live-agent-assistant.css';
  stage.append(sheet);
}

export function mountAgentComposer(ctx, remember, assistant=false) {
  const layout=document.querySelector('#chat-template').content.cloneNode(true);
  layout.querySelector('.agent-starters').innerHTML=agentStarters();
  (layout.querySelector('.glow-body') ?? layout.querySelector('form')).insertAdjacentHTML('beforeend',agentControls());
  layout.querySelector('.agent-bar-end').insertAdjacentHTML('beforeend',
    '<button type="button" class="smallbtn agent-stop" title="停止接收，已提交的模型任务仍可能继续并计费" hidden>停止</button>');
  layout.querySelector('.agent-composer').insertAdjacentHTML('beforebegin','<section class="agent-queue" aria-label="待发送消息" hidden></section>');
  if(assistant)prepareAssistantLayout(layout.firstElementChild);
  ctx.html(layout.firstElementChild.outerHTML);
  const view=document.querySelector('.agent-home');
  const log=view.querySelector('.agent-log'), form=view.querySelector('form'), input=form.querySelector('textarea');
  const send=form.querySelector('.agent-send'), stop=form.querySelector('.agent-stop'), status=view.querySelector('.agent-status');
  const reset=view.querySelector('.agent-new'), historyPanel=view.querySelector('.agent-history');
  const defaultPlaceholder=input.placeholder;
  function syncControls(thread, entries, busy, running, controls) {
    const active=thread.messages.length>0 || running!==null;
    view.classList.toggle('in-chat',active);
    view.querySelector('[data-agent-heading-label]').textContent=assistant?'工作区助理':active?(ctx.chatPreferences?.assistantNickname || '工作台助手'):
      ctx.chatPreferences?.chatWelcome===false?'新对话':(ctx.chatPreferences?.assistantNickname || '寰球 AI')+'，我帮你';
    view.querySelector('[data-chat-scope]').textContent=ctx.workspace.name+' · '+(thread.knowledgeBase?.name ?? '电商 AI 助手');
    view.querySelector('.agent-starters').hidden=active || assistant || ctx.chatPreferences?.chatStarters===false;
    view.querySelector('.suggestions-list').hidden=active || assistant || ctx.chatPreferences?.chatStarters===false;
    reset.hidden=!active;
    reset.disabled=busy;
    historyPanel.hidden=!remember || !entries.length;
    historyPanel.disabled=busy;
    historyPanel.value=entries.some(item=>item.id===thread.id)?thread.id:'';
    input.placeholder=active?'继续输入消息…':defaultPlaceholder;
    send.disabled=(busy && !running) || !input.value.trim();
    const sendLabel=running?(ctx.chatPreferences?.chatSendBehavior==='interrupt'?'立即发送':'加入队列'):'发送消息';
    send.setAttribute('aria-label',sendLabel);send.title=sendLabel;
    stop.hidden=!running || running.controller.signal.aborted;
    const quick=pendingShortcut(thread);
    const next=view.querySelector('.agent-next');
    const choices=quick?.choices?.map((picture,i)=>['第'+(i+1)+'张',(i+1)+' · '+picture.name]) ?? [];
    if(quick?.choices && !choices.length)choices.push(['选择主图','重新选择素材']);
    if(quick?.selected)choices.push(['更换主图','更换主图']);
    if(quick)choices.push(['取消','取消']);
    next.hidden=!quick;
    next.innerHTML=(quick?.choices?.length===0?'<button type="button" class="smallbtn" data-upload-main>上传主图</button>':'')+
      choices.map(([value,name])=>'<button type="button" class="smallbtn" data-prompt="'+h(value)+'">'+h(name)+'</button>').join('');
    controls.busy(busy,Boolean(running));
    controls.references(thread.references.map(ref=>({...ref,name:ref.name+(ref.excerpted?' · 已节选':'')})));
  }

  return {view, log, form, input, send, stop, status, reset, historyPanel, syncControls};
}

export function bindAgentControls(view, ctx, callbacks) {
  bindContextPicker(view, ctx, callbacks);
  const panel = view.querySelector('#composer-models'), trigger = view.querySelector('.composer-model');
  const position = bindPopover(trigger, panel, {end:true, signal:ctx.signal});
  const options = panel.querySelector('[data-model-options]'), note = panel.querySelector('[data-model-note]');
  const enhance = view.querySelector('.composer-enhance'), references = view.querySelector('.composer-references');
  let models = [], selected, busy = false, cost=0;

  const enhancementModel=()=>ctx.chatPreferences?.auxiliaryModelId?models.find(m=>m.id===ctx.chatPreferences.auxiliaryModelId):selected;
  function refresh() {
    const helper=enhancementModel();
    enhance.disabled = busy || !helper || !view.querySelector('textarea').value.trim();
    enhance.title = helper ? '使用 ' + modelName(helper) + ' 强化提示词' : '请在模型设置中选择可用的提示词增强模型';
  }
  function choose(model) {
    selected = model;
    trigger.textContent = modelName(model);
    trigger.dataset.available = String(Boolean(model));
    trigger.title = modelName(model);
    for (const item of options.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item.dataset.modelId === (model?.id ?? '')));
    refresh();
  }
  function showModels(items, catalog) {
    if (!ctx.active()) return;
    const chat=catalog.models.capabilities.find(c=>c.id==='model.chat');
    const available=catalog.models.enabled && chat?.available;
    cost=chat?.cost ?? 0;
    models = available ? items.filter(m => m.kind === 'text' && m.capabilities.includes('model.chat')) : [];
    if (available && !models.length) {
      models = [{id:null, model:'工作区网关'}];
    }
    options.innerHTML = models.map(m => '<button type="button" title="' + h(modelName(m)) + '" data-model-id="' + h(m.id ?? '') +
      '"><span>' + h(modelName(m)) + '</span></button>').join('');
    note.textContent = models.length ? '每次模型任务 '+cost+' 积分' : '当前工作区尚未启用对话模型。';
    note.hidden = false;
    choose(models.find(m => m.id === selected?.id) ?? models.find(m => m.preferred) ?? models[0]);
    position();
  }
  onModelAdded(ctx, showModels, () => busy);
  const ready = Promise.all([ctx.api('/v1/models?capabilityId=model.chat'), ctx.api('/v1/plugins')])
    .then(([{items}, catalog]) => showModels(items,catalog)).catch(error => {
    if (!ctx.active()) return;
    choose(undefined);
    trigger.textContent = '模型加载失败';
    note.textContent = describeError(error);
    note.hidden = false;
    position();
  });
  options.addEventListener('click', event => {
    const choice = event.target.closest('[data-model-id]');
    if (!choice) return;
    choose(models.find(m => (m.id ?? '') === choice.dataset.modelId));
    panel.hidePopover();
    trigger.focus();
  });
  enhance.addEventListener('click', () => callbacks.onEnhance(enhancementModel()?.id));
  references.addEventListener('click', event => {
    const button = event.target.closest('[data-remove-ref]');
    if (button && !busy) callbacks.onRemove(Number(button.dataset.removeRef));
  });
  return {
    ready,chooseModel:id=>choose(models.find(m=>m.id===id) ?? selected), selection: () => ({model: Boolean(selected), modelId:selected?.id,selectedModel:selected?{...selected,cost}:null}),
    reset: () => choose(models.find(m => m.preferred) ?? models[0]),
    references(entries) {
      references.hidden = !entries.length;
      references.innerHTML = entries.map((r,i) => '<button class="smallbtn" type="button" aria-label="移除引用 ' + h(r.name) +
        '" data-remove-ref="' + i + '"' + (busy ? ' disabled' : '') + '><span>@' + h(r.name) + '</span><i aria-hidden="true">×</i></button>').join('');
    },
    busy(value,canChooseModel=false) {
      busy = value;
      trigger.disabled = value && !canChooseModel;
      view.querySelector('.composer-add').disabled = value;
      if(value && view.querySelector('#composer-context').matches(':popover-open')) view.querySelector('#composer-context').hidePopover();
      refresh();
    },
  };
}
