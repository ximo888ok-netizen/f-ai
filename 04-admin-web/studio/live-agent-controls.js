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
    '<div class="composer-active-chip" hidden></div>' +
    '<div class="agent-bar-end"><button class="smallbtn composer-enhance" type="button" aria-label="强化提示词" title="强化提示词" disabled>' +
    studioIcon('sparkles') + '</button>' +
    '<button type="button" class="smallbtn composer-model" popovertarget="composer-models">' +
    studioIcon('cpu') + '<span data-model-name>正在读取模型…</span>' + studioIcon('chevronDown') + '</button>' +
    '<section id="composer-models" class="studio-popover composer-popover composer-models" popover aria-label="选择对话模型">' +
    '<div data-model-options></div>' +
    '<div class="popover-heading composer-model-foot" data-model-note role="status">正在读取模型…</div>' +
    '<button type="button" data-retry-models hidden>重新读取模型</button><hr class="composer-menu-sep">' +
    '<a href="#settings/models" class="plain composer-model-link">' + studioIcon('settings') + '<span>模型设置</span>' + studioIcon('chevron') + '</a></section>' +
    '<button class="primary agent-send" type="submit" aria-label="发送消息" disabled>' +
    '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.2 16.2 16l-6.2-2.6L3.8 16z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/></svg>' +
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
  const glowBody = layout.querySelector('.glow-body') ?? layout.querySelector('form');
  glowBody.insertAdjacentHTML('beforeend', agentControls());
  if (layout.querySelector('.glow-body')) {
    layout.querySelector('.glow-body').insertAdjacentHTML('afterend', '<div class="composer-tray" role="group" aria-label="任务环境与权限"></div>');
  }
  layout.querySelector('.agent-bar-end').insertAdjacentHTML('beforeend',
    '<button type="button" class="smallbtn agent-stop" aria-label="停止" title="停止接收，已提交的模型任务仍可能继续并计费" hidden>'+
    studioIcon('stop')+'</button>');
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
    view.querySelector('[data-chat-scope]').textContent=ctx.workspace.name+' · '+(thread.knowledgeBase?.name ?? '工作区对话');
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
    const showStop=Boolean(running && !running.controller.signal.aborted);
    stop.hidden=!showStop;
    send.hidden=showStop && !input.value.trim();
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
  const triggerLabel = trigger.querySelector('[data-model-name]');
  const position = bindPopover(trigger, panel, {end:true, signal:ctx.signal});
  const options = panel.querySelector('[data-model-options]'), note = panel.querySelector('[data-model-note]');
  const enhance = view.querySelector('.composer-enhance'), references = view.querySelector('.composer-references');
  const activeChip = view.querySelector('.composer-active-chip');
  const retry = panel.querySelector('[data-retry-models]');
  let loaded = false;
  let models = [], selected, busy = false, cost = 0, currentRefs = [];

  panel.addEventListener('toggle', () => {
    trigger.dataset.open = String(panel.matches(':popover-open'));
  }, {signal: ctx.signal});

  const enhancementModel=()=>ctx.chatPreferences?.auxiliaryModelId?models.find(m=>m.id===ctx.chatPreferences.auxiliaryModelId):selected;
  function refresh() {
    const helper=enhancementModel();
    enhance.disabled = busy || !helper || !view.querySelector('textarea').value.trim();
    enhance.title = helper ? '强化提示词（' + modelName(helper) + '）' : '请在模型设置中选择可用的提示词增强模型';
  }
  function choose(model) {
    selected = model;
    triggerLabel.textContent = modelName(model);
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
    const costText = cost > 0 ? cost + ' 积分' : '0 积分';
    options.innerHTML = models.map(m =>
      '<button type="button" title="' + h(modelName(m)) + '" data-model-id="' + h(m.id ?? '') +
      '" data-cost="' + h(costText) + '"' + (m.preferred ? ' data-badge="默认"' : '') + '>' +
      studioIcon('cpu') + '<span>' + h(modelName(m)) + '</span>' + studioIcon('check') + '</button>'
    ).join('');
    note.textContent = models.length ? '每次模型任务消耗 ' + cost + ' 积分' : '当前工作区尚未启用对话模型。';
    note.hidden = false;
    retry.hidden = true;
    loaded = true;
    choose(models.find(m => m.id === selected?.id) ?? models.find(m => m.preferred) ?? models[0]);
    position();
  }
  const directory = onModelAdded(ctx, showModels, () => busy, { initialize: true });
  function showLoadError(error) {
    if (!ctx.active()) return;
    triggerLabel.textContent = '模型加载失败';
    note.textContent = describeError(error);
    retry.hidden = false;
    position();
  }
  let ready = directory.ready.catch(showLoadError);
  retry.onclick = async () => {
    retry.disabled = true;
    note.textContent = '正在读取模型…';
    ready = directory.refresh(true).catch(showLoadError);
    await ready;
    retry.disabled = false;
  };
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
  activeChip.addEventListener('click', event => {
    const btn = event.target.closest('[data-remove-persona]');
    if (!btn || busy) return;
    const index = currentRefs.findIndex(r => r.kind === 'expert' || r.kind === 'team');
    if (index >= 0) callbacks.onRemove(index);
  });
  return {
    get ready() { return ready; },
    chooseModel:id=>choose(models.find(m=>m.id===id) ?? selected), selection: () => ({model: Boolean(selected), modelId:selected?.id,selectedModel:selected?{...selected,cost}:null}),
    reset() { if (loaded) choose(models.find(m => m.preferred) ?? models[0]); },
    references(entries) {
      currentRefs = entries;
      const persona = entries.find(r => r.kind === 'expert' || r.kind === 'team');
      activeChip.hidden = !persona;
      activeChip.innerHTML = persona
        ? '<span class="composer-active-avatar">' + studioIcon('members') + '</span>' +
          '<span class="composer-active-name">' + h(persona.name) + '</span>' +
          '<button type="button" class="composer-active-clear" data-remove-persona aria-label="取消使用 ' + h(persona.name) + '"' + (busy ? ' disabled' : '') + '>' + studioIcon('close') + '</button>'
        : '';
      references.hidden = !entries.length;
      references.innerHTML = entries.map((r,i) => '<button class="smallbtn" type="button" data-ref-kind="' + h(r.kind) + '" aria-label="移除引用 ' + h(r.name) +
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
