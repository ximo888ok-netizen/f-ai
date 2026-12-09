import { pendingShortcut } from './live-agent-dialogue.js';
import { h } from './live-ui.js';
import { onModelAdded } from './workspace-updates.js';
import { studioIcon } from './studio-icons.js';
import { bindPopover } from './live-popover.js';
import { describeError } from './studio-errors.js';
import { contextPicker, bindContextPicker } from './live-agent-picker.js';

const modelName = model => model?.name || model?.model || '云端智能引擎';

function starterCategories(catalog) {
  const available = (plugin, id) => plugin?.enabled && !plugin.platformDisabled &&
    plugin.capabilities.some(capability => capability.id === id && capability.available);
  const supports = (pluginId, id) => available(catalog?.items.find(plugin => plugin.id === pluginId), id);
  const canChat = available(catalog?.models, 'model.chat');
  const recent = ['查看最近任务', '查看最近任务'];
  const products = ['查看我的商品', '查看我的商品'];
  const mainImage = supports('image', 'image.main-image') && ['生成商品主图', '#desk/image'];
  const promptVideo = supports('video', 'video.compose') && ['按提示词生成视频', '#desk/video/prompt'];
  return [
    ['recommended', '推荐', 'sparkles', [recent, products, mainImage]],
    ['copy', 'AI 文案', 'copywriting', [
      canChat && ['起草商品卖点文案', '我想写商品卖点文案。请先确认商品和发布平台。'],
      supports('copywriting', 'copywriting.detect-terms') && ['检查标题和卖点用词', '#copy-review'],
    ]],
    ['products', '商品分析', 'products', [products,
      canChat && ['比较商品卖点', '先查看工作区商品，再比较可核实的卖点和适用场景。']]],
    ['image', '图片', 'image', [mainImage,
      supports('image', 'image.detail-page') && ['制作商品详情图', '#create/image/image.detail-page']]],
    ['video', '视频', 'video', [promptVideo,
      supports('video', 'video.from-image') && ['用商品图制作短视频', '#desk/video/quick']]],
    ['resources', '素材与知识', 'book', [['打开工作区素材', '#assets'], ['浏览知识库', '#resources']]],
    ['tasks', '工作区任务', 'tasks', [recent, ['查看可用积分', '查看我的可用积分']]],
  ].map(([id,label,icon,items]) => [id,label,icon,items.filter(Boolean)]).filter(([, , ,items]) => items.length);
}

function bindAgentStarters(view) {
  const categories=view.querySelector('.agent-starters'),list=view.querySelector('.suggestions-list');
  let groups=[],selected='recommended',menu='',recommendationMarkup='';
  function show(id) {
    const group=groups.find(([key])=>key===id);
    if (!group) return;
    selected=id;
    for (const button of categories.querySelectorAll('[data-starter-category]'))
      button.setAttribute('aria-pressed',String(button.dataset.starterCategory===id));
    const markup=group[3].map(([label,target]) => {
      const content='<span>'+h(label)+'</span><span aria-hidden="true">↗</span>';
      return target.startsWith('#') ? '<a class="suggest-card" href="'+h(target)+'">'+content+'</a>'
        : '<button type="button" class="suggest-card" data-prompt="'+h(target)+'">'+content+'</button>';
    }).join('');
    if (markup!==recommendationMarkup) { list.innerHTML=markup;recommendationMarkup=markup; }
    list.setAttribute('aria-label',group[1]+'任务推荐');
  }
  categories.addEventListener('click',event=>{
    const button=event.target.closest('[data-starter-category]');
    if (button) show(button.dataset.starterCategory);
  });
  return catalog=>{
    groups=starterCategories(catalog);
    const markup=groups.map(([id,label,icon])=>'<button type="button" class="agent-starter-category" data-starter-category="'+id+
      '" aria-controls="agent-starter-recommendations" aria-pressed="false">'+studioIcon(icon)+'<span>'+h(label)+'</span></button>').join('');
    if (markup!==menu) { categories.innerHTML=markup;menu=markup; }
    show(groups.some(([id])=>id===selected)?selected:'recommended');
  };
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
    '<button type="button" data-retry-models hidden>重新读取模型</button><hr class="composer-menu-sep" data-model-settings-sep hidden>' +
    '<a href="#settings/models" class="plain composer-model-link" data-model-settings-link hidden>' + studioIcon('settings') + '<span>模型设置</span>' + studioIcon('chevron') + '</a></section>' +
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
  const categories=layout.querySelector('.agent-starters'),list=layout.querySelector('.suggestions-list');
  categories.replaceChildren();
  categories.setAttribute('role','group');
  categories.setAttribute('aria-label','任务分类');
  list.replaceChildren();
  list.id='agent-starter-recommendations';
  list.setAttribute('role','region');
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
  else layout.querySelector('.agent-history')?.remove();
  layout.querySelector('.agent-status').insertAdjacentHTML('beforebegin',
    '<p class="composer-submeta agent-model-availability" data-agent-model-availability role="status" hidden>尚未启用对话模型。你仍可查询商品、任务和积分。</p>');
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
    if(historyPanel){
      historyPanel.hidden=!remember || !entries.length;
      historyPanel.disabled=busy;
      historyPanel.value=entries.some(item=>item.id===thread.id)?thread.id:'';
    }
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
  const recommendations=view.classList.contains('agent-assistant') || ctx.chatPreferences?.chatStarters===false
    ? null : bindAgentStarters(view);
  recommendations?.();
  bindContextPicker(view, ctx, callbacks);
  const panel = view.querySelector('#composer-models'), trigger = view.querySelector('.composer-model');
  const triggerLabel = trigger.querySelector('[data-model-name]');
  const position = bindPopover(trigger, panel, {end:true, signal:ctx.signal});
  const options = panel.querySelector('[data-model-options]'), note = panel.querySelector('[data-model-note]');
  const availability = view.querySelector('[data-agent-model-availability]');
  const enhance = view.querySelector('.composer-enhance'), references = view.querySelector('.composer-references');
  const activeChip = view.querySelector('.composer-active-chip');
  const retry = panel.querySelector('[data-retry-models]');
  const settingsSep = panel.querySelector('[data-model-settings-sep]');
  const settingsLink = panel.querySelector('[data-model-settings-link]');
  const isSuper = Boolean(ctx.isSuperAdmin || window.__FAI_CLOUD_CATALOG__?.isSuperAdmin);
  if (settingsSep) settingsSep.hidden = !isSuper;
  if (settingsLink) settingsLink.hidden = !isSuper;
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
  const modelCost = model => Number.isInteger(model?.creditCost) ? model.creditCost : cost;
  function choose(model) {
    selected = model;
    const c = modelCost(model);
    const label = modelName(model);
    triggerLabel.textContent = label;
    trigger.dataset.available = String(Boolean(model));
    trigger.title = model ? (label + ' · 每次消耗 ' + c + ' 积分') : label;
    for (const item of options.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item.dataset.modelId === (model?.id ?? '')));
    refresh();
  }
  function showModels(items, catalog) {
    if (!ctx.active()) return;
    recommendations?.(catalog);
    const chat=catalog.models.capabilities.find(c=>c.id==='model.chat');
    const available=catalog.models.enabled && chat?.available;
    cost=chat?.cost ?? 0;
    models = available ? items.filter(m => m.kind === 'text' && m.capabilities.includes('model.chat')) : [];
    if (available && !models.length) {
      models = [{id:null, name:'云端智能引擎', model:'云端智能引擎', creditCost:cost}];
    }
    const superAdmin = Boolean(ctx.isSuperAdmin || window.__FAI_CLOUD_CATALOG__?.isSuperAdmin);
    if (settingsSep) settingsSep.hidden = !superAdmin;
    if (settingsLink) settingsLink.hidden = !superAdmin;
    options.innerHTML = models.map(m => {
      const mCost = modelCost(m);
      const mCostText = mCost > 0 ? mCost + ' 积分' : '0 积分';
      const tierTag = m.tier === 'pro' ? '旗舰' : m.tier === 'flash' ? '极速' : (m.preferred ? '默认' : '');
      return '<button type="button" title="' + h(modelName(m)) + '" data-model-id="' + h(m.id ?? '') +
        '" data-cost="' + h(mCostText) + '"' + (tierTag ? ' data-badge="' + h(tierTag) + '"' : '') + '>' +
        studioIcon('cpu') + '<span>' + h(modelName(m)) + '</span>' + studioIcon('check') + '</button>';
    }).join('');
    // Always keep model picker visible so users can freely view & choose from all enabled models
    trigger.hidden = false;
    note.textContent = models.length
      ? '用户可自由切换全部已启用模型 · 按所选模型独立扣分（同模型支持套餐池自动兜底）'
      : '当前工作区尚未启用对话模型。';
    note.hidden = false;
    availability.hidden=Boolean(models.length);
    retry.hidden = true;
    loaded = true;
    choose(models.find(m => m.id === selected?.id) ?? models.find(m => m.preferred) ?? models[0]);
    position();
  }
  const directory = onModelAdded(ctx, showModels, () => busy, { initialize: true });
  function showLoadError(error) {
    if (!ctx.active()) return;
    availability.hidden=true;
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
    enhancing(value){enhance.setAttribute('aria-busy',String(value));},
    chooseModel:id=>choose(models.find(m=>m.id===id) ?? selected), selection: () => ({model: Boolean(selected), modelId:selected?.id,selectedModel:selected?{...selected,cost:modelCost(selected)}:null}),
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
