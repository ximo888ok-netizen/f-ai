import { studioIcon } from './studio-icons.js';
import { bindPopover } from './live-popover.js';

export const modes={act:'默认执行',plan:'先做计划',ask:'仅问答'};
const permLabels={confirm:'操作需确认',auto:'允许完全访问',read:'仅只读模式'};
const permDescriptions={
  confirm:'当前权限为操作需确认，涉及生成、修改或花费积分的操作需确认后执行。',
  auto:'当前权限为允许完全访问，请注意数据安全，建议执行可信任的任务。',
  read:'当前权限为仅只读模式，仅查询工作区资料，不执行写入或创建操作。',
};

export function bindConversationUI(ctx,{view,input,log,status},prefs,assistant){
  view.classList.toggle('agent-assistant',assistant);
  const sizes=[13,14,15,16,18,20];
  view.style.setProperty('--agent-message-size',(sizes[(prefs.chatFontSize ?? 3)-1] ?? 15)+'px');
  const composer=view.querySelector('.agent-composer');
  const bar=view.querySelector('.agent-bar'), end=view.querySelector('.agent-bar-end');
  const tray=view.querySelector('.composer-tray') ?? bar;
  tray.insertAdjacentHTML('beforeend',
    '<label class="composer-tray-item composer-mode-wrap">' + studioIcon('sliders') +
    '<select class="smallbtn agent-mode" aria-label="对话模式">' +
    Object.entries(modes).map(([v,name])=>'<option value="'+v+'">'+name+'</option>').join('') +
    '</select>' + studioIcon('chevronDown') + '</label>' +
    '<button type="button" class="composer-tray-item agent-permission-trigger" popovertarget="composer-permission" aria-label="工具权限" data-level="confirm">' +
    studioIcon('shield') + '<span data-perm-label>操作需确认</span>' + studioIcon('chevronDown') + '</button>' +
    '<section id="composer-permission" class="studio-popover composer-popover composer-perm-popover" popover aria-label="权限设置">' +
    '<p class="composer-perm-desc" data-perm-desc></p><hr class="composer-menu-sep">' +
    '<div class="composer-perm-row"><span>允许完全访问</span><button type="button" role="switch" class="composer-switch" data-perm-full aria-checked="false" aria-label="允许完全访问"></button></div>' +
    '<div class="composer-perm-row composer-perm-row-sub"><span>仅只读模式</span><button type="button" role="switch" class="composer-switch" data-perm-read aria-checked="false" aria-label="仅只读模式"></button></div>' +
    '</section>');
  end.querySelector('.agent-send').insertAdjacentHTML('beforebegin',
    '<button class="smallbtn agent-voice" type="button" aria-pressed="false">' + studioIcon('mic') + '</button>');
  const mode=tray.querySelector('.agent-mode'),voice=end.querySelector('.agent-voice');
  const permTrigger=tray.querySelector('.agent-permission-trigger'),permPanel=tray.querySelector('#composer-permission');
  const permLabel=permTrigger.querySelector('[data-perm-label]'),permDesc=permPanel.querySelector('[data-perm-desc]');
  const permFull=permPanel.querySelector('[data-perm-full]'),permRead=permPanel.querySelector('[data-perm-read]');
  bindPopover(permTrigger,permPanel,{signal:ctx.signal});
  permPanel.addEventListener('toggle',()=>{permTrigger.dataset.open=String(permPanel.matches(':popover-open'));},{signal:ctx.signal});
  let permState='confirm';
  function applyPermission(next){
    permState=Object.hasOwn(permLabels,next)?next:'confirm';
    permTrigger.dataset.level=permState;
    permTrigger.querySelector('.studio-icon').outerHTML=studioIcon(permState==='auto'?'shieldAlert':'shield');
    permLabel.textContent=permLabels[permState];
    permDesc.textContent=permDescriptions[permState];
    permFull.setAttribute('aria-checked',String(permState==='auto'));
    permRead.setAttribute('aria-checked',String(permState==='read'));
  }
  applyPermission('confirm');
  permFull.onclick=()=>applyPermission(permState==='auto'?'confirm':'auto');
  permRead.onclick=()=>applyPermission(permState==='read'?'confirm':'read');
  const permission={
    get value(){return permState;},set value(v){applyPermission(v);},
    get disabled(){return permTrigger.disabled;},
    set disabled(v){permTrigger.disabled=Boolean(v);if(v && permPanel.matches(':popover-open'))permPanel.hidePopover();}
  };
  view.querySelector('.composer-enhance').insertAdjacentHTML('afterend',
    '<button class="smallbtn agent-undo" type="button" aria-label="撤销强化" title="撤销强化" hidden>'+studioIcon('refresh')+'</button>');
  const before=view.querySelector('.agent-undo');
  let original,enhanced,recognition;
  function clearUndo(){original=enhanced=undefined;before.hidden=true;}
  before.onclick=()=>{if(input.value===enhanced){input.value=original;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();}clearUndo();};
  input.addEventListener('input',()=>{if(input.value!==enhanced)clearUndo();});
  const rec=window.SpeechRecognition ?? window.webkitSpeechRecognition;
  voice.setAttribute('aria-label',rec?'语音输入':'语音问答');
  voice.title=rec?'语音输入 (Ctrl+D)':'打开工作区语音问答';
  voice.onclick=()=>{
    if(!rec){ctx.go('create/models/model.voice-turn');return;}
    if(recognition){recognition.stop();return;}
    const next=new rec();recognition=next;next.lang='zh-CN';
    next.onstart=()=>{composer.dataset.recording='true';voice.innerHTML=studioIcon('waveform');voice.setAttribute('aria-pressed','true');voice.setAttribute('aria-label','结束录音');status.textContent='正在听写…';};
    next.onresult=e=>{
      if(!ctx.active())return;
      const text=Array.from(e.results).filter(result=>result.isFinal).map(result=>result[0].transcript).join('');
      input.setRangeText(text,input.selectionStart,input.selectionEnd,'end');
      input.value=input.value.slice(0,input.maxLength).toWellFormed();
      input.dispatchEvent(new Event('input',{bubbles:true}));status.textContent='听写已填入，可编辑后发送。';
    };
    next.onerror=e=>{if(ctx.active())status.textContent=e.error==='not-allowed'?'麦克风权限未获准。':'听写未完成，请重试。';};
    next.onend=()=>{recognition=null;delete composer.dataset.recording;voice.innerHTML=studioIcon('mic');voice.setAttribute('aria-pressed','false');voice.setAttribute('aria-label',rec?'语音输入':'语音问答');};
    try{next.start();}catch{recognition=null;status.textContent='无法开始听写，请检查麦克风权限。';}
  };
  ctx.signal.addEventListener('abort',()=>recognition?.abort(),{once:true});
  view.addEventListener('keydown',e=>{if(rec && e.ctrlKey && e.key.toLowerCase()==='d'){e.preventDefault();voice.click();}});
  const tools=view.querySelector('.agent-thread-tools');
  tools.insertAdjacentHTML('beforeend','<button type="button" class="plain" data-find>查找</button>'+
    (assistant?'<a class="plain" href="#chat">普通对话</a>':''));
  view.querySelector('.agent-heading').insertAdjacentHTML('afterend','<section class="agent-find" aria-label="会话内查找" hidden>'+
    '<input type="search" aria-label="搜索本次会话" placeholder="搜索本次会话"><small role="status"></small>'+
    '<button class="plain" type="button" data-prev>上一条</button><button class="plain" type="button" data-next>下一条</button>'+
    '<button class="plain" type="button" data-end>关闭</button></section>');
  const find=view.querySelector('.agent-find'),query=find.querySelector('input'),button=tools.querySelector('[data-find]');
  let found=[],index=0;
  function locate(){
    log.querySelector('.agent-hit')?.classList.remove('agent-hit');
    const current=found[index];current?.classList.add('agent-hit');current?.scrollIntoView({block:'nearest'});
    find.querySelector('small').textContent=query.value.trim()?(current?(index+1)+' / '+found.length:'没有匹配的消息'):'';
  }
  function search(){const term=query.value.trim().toLocaleLowerCase();index=0;
    found=term?[...log.querySelectorAll('.agent-message-body')].filter(node=>node.textContent.toLocaleLowerCase().includes(term)):[];locate();}
  function close(){find.hidden=true;query.value='';search();}
  button.onclick=()=>{find.hidden=false;query.focus();search();};
  find.querySelector('[data-end]').onclick=()=>{close();button.focus();};
  query.oninput=search;
  find.onclick=e=>{if(found.length && e.target.matches('[data-next],[data-prev]')){
    index=(index+(e.target.hasAttribute('data-next')?1:found.length-1))%found.length;locate();
  }};
  find.onkeydown=e=>{if(e.key==='Escape'){close();button.focus();}};
  return {mode,permission,undo(draft,edited){original=draft;enhanced=edited;before.hidden=false;},
    reset(thread){clearUndo();close();const last=thread.messages.findLast(m=>m.role==='user')?.content;
      mode.value=last?.mode ?? 'act';permission.value=last?.permission ?? 'confirm';},
    sync(active,locked){button.hidden=!active;voice.disabled=locked;mode.disabled=locked;permission.disabled=locked;before.hidden=original===undefined || input.value!==enhanced;},
  };
}

export function syncAssistantWelcome(log,empty) {
  let welcome=log.querySelector('[data-assistant-empty]');
  if(empty && !welcome){
    welcome=document.createElement('div');
    welcome.className='assistant-welcome';
    welcome.dataset.assistantEmpty='true';
    welcome.innerHTML='<div class="ai-orb-logo" aria-hidden="true"><svg class="mobius-svg-root" viewBox="0 0 120 120"><use href="#studio-orb-mark"/></svg></div>'+
      '<strong class="assistant-welcome-title">你好，我是工作区助理</strong><p>可直接查看可用积分、最近任务或工作区商品，也可从右上角随时切回普通对话。</p>'+
      '<div class="assistant-welcome-prompts">'+
      '<button type="button" class="smallbtn" data-prompt="查看我的可用积分">查看可用积分</button>'+
      '<button type="button" class="smallbtn" data-prompt="查看最近任务">查看最近任务</button>'+
      '<button type="button" class="smallbtn" data-prompt="查看我的商品">查看我的商品</button></div>';
    log.append(welcome);
  }else if(!empty && welcome)welcome.remove();
}

export function addReplyTools(ctx,actions,message,callbacks){
  actions.insertAdjacentHTML('beforeend',
    '<button type="button" class="plain agent-icon-btn" data-rate="up" aria-label="有帮助" title="有帮助">'+studioIcon('thumbUp')+'</button>'+
    '<button type="button" class="plain agent-icon-btn" data-rate="down" aria-label="需改进" title="需改进">'+studioIcon('thumbDown')+'</button>'+
    ('speechSynthesis' in window?'<button type="button" class="plain agent-icon-btn" data-speak aria-label="朗读" title="朗读">'+studioIcon('volume')+'</button>':'')+
    '<button type="button" class="smallbtn" data-plan-start hidden>按计划执行</button>'+
    '<button type="button" class="plain" data-plan-edit hidden>调整计划</button>'+
    '<button type="button" class="plain" data-followup hidden>整理为清单</button>'+
    '<details class="agent-reply-more"><summary aria-label="更多" title="更多">'+studioIcon('more')+'</summary>'+
    '<div class="agent-reply-menu"><button type="button" class="plain" data-copy-id>复制请求 ID</button>'+
    '<a class="plain" href="#settings/feedback">反馈</a></div></details>');
  actions.querySelector('[data-copy-id]').onclick=()=>navigator.clipboard.writeText(message.content.taskId || message.requestId)
    .then(()=>{actions.querySelector('.agent-reply-more').open=false;ctx.notify?.('已复制请求 ID');}).catch(()=>ctx.notify?.('无法复制请求 ID','error'));
  actions.querySelector('[data-followup]').onclick=()=>callbacks.followup?.();
  for(const btn of actions.querySelectorAll('[data-rate]'))btn.onclick=()=>callbacks.rate?.(message,btn.dataset.rate);
  actions.querySelector('[data-plan-start]').onclick=()=>callbacks.plan?.(message);
  actions.querySelector('[data-plan-edit]').onclick=()=>callbacks.adjust?.(message);
  const speak=actions.querySelector('[data-speak]');
  if(speak){
    let current;
    speak.onclick=()=>{
      if(current){window.speechSynthesis.cancel();return;}
      window.speechSynthesis.cancel();
      const utterance=new SpeechSynthesisUtterance(message.content.text);current=utterance;utterance.lang='zh-CN';
      speak.setAttribute('aria-label','停止朗读');speak.title='停止朗读';speak.setAttribute('aria-pressed','true');
      const reset=()=>{if(current===utterance){current=null;speak.setAttribute('aria-label','朗读');speak.title='朗读';speak.removeAttribute('aria-pressed');}};
      utterance.onend=utterance.onerror=reset;window.speechSynthesis.speak(utterance);
    };
    ctx.signal.addEventListener('abort',()=>{if(current)window.speechSynthesis.cancel();},{once:true});
  }
}
