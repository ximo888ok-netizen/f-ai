export const modes={act:'默认执行',plan:'先做计划',ask:'仅问答'};

export function bindConversationUI(ctx,{view,input,log,status},prefs,assistant){
  view.classList.toggle('agent-assistant',assistant);
  const sizes=[13,14,15,16,18,20];
  view.style.setProperty('--agent-message-size',(sizes[(prefs.chatFontSize ?? 3)-1] ?? 15)+'px');
  const bar=view.querySelector('.agent-bar'),add=view.querySelector('.composer-add');
  add.insertAdjacentHTML('afterend','<select class="smallbtn agent-mode" aria-label="对话模式">'+
    Object.entries(modes).map(([v,name])=>'<option value="'+v+'">'+name+'</option>').join('')+'</select>'+
    '<select class="smallbtn agent-permission" aria-label="工具权限"><option value="confirm">操作需确认</option><option value="read">只读权限</option></select>'+
    '<button class="smallbtn agent-voice" type="button">语音</button>');
  const mode=bar.querySelector('.agent-mode'),permission=bar.querySelector('.agent-permission');
  const voice=bar.querySelector('.agent-voice');
  view.querySelector('.composer-enhance').insertAdjacentHTML('afterend','<button class="smallbtn agent-undo" type="button" hidden>撤销强化</button>');
  const before=view.querySelector('.agent-undo');
  let original,enhanced,recognition;
  function clearUndo(){original=enhanced=undefined;before.hidden=true;}
  before.onclick=()=>{if(input.value===enhanced){input.value=original;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();}clearUndo();};
  input.addEventListener('input',()=>{if(input.value!==enhanced)clearUndo();});
  const rec=window.SpeechRecognition ?? window.webkitSpeechRecognition;
  voice.textContent=rec?'语音':'语音问答';
  voice.title=rec?'语音输入 (Ctrl+D)':'打开工作区语音问答';
  voice.onclick=()=>{
    if(!rec){ctx.go('create/models/model.voice-turn');return;}
    if(recognition){recognition.stop();return;}
    const next=new rec();recognition=next;next.lang='zh-CN';
    next.onstart=()=>{voice.textContent='结束录音';voice.setAttribute('aria-pressed','true');status.textContent='正在听写…';};
    next.onresult=e=>{
      if(!ctx.active())return;
      const text=Array.from(e.results).filter(result=>result.isFinal).map(result=>result[0].transcript).join('');
      input.setRangeText(text,input.selectionStart,input.selectionEnd,'end');
      input.value=input.value.slice(0,input.maxLength).toWellFormed();
      input.dispatchEvent(new Event('input',{bubbles:true}));status.textContent='听写已填入，可编辑后发送。';
    };
    next.onerror=e=>{if(ctx.active())status.textContent=e.error==='not-allowed'?'麦克风权限未获准。':'听写未完成，请重试。';};
    next.onend=()=>{recognition=null;voice.textContent='语音';voice.setAttribute('aria-pressed','false');};
    try{next.start();}catch{recognition=null;status.textContent='无法开始听写，请检查麦克风权限。';}
  };
  ctx.signal.addEventListener('abort',()=>recognition?.abort(),{once:true});
  view.addEventListener('keydown',e=>{if(rec && e.ctrlKey && e.key.toLowerCase()==='d'){e.preventDefault();voice.click();}});
  const tools=view.querySelector('.agent-thread-tools');
  tools.insertAdjacentHTML('beforeend','<button type="button" class="plain" data-find>查找</button>'+
    (assistant?'<a class="plain" href="#chat">普通对话</a>':'<a class="plain" href="#chat/assistant">工作区助理</a>'));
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

export function addReplyTools(ctx,actions,message,callbacks){
  actions.insertAdjacentHTML('beforeend','<button type="button" class="smallbtn" data-plan-start hidden>按计划执行</button>'+
    '<button type="button" class="plain" data-plan-edit hidden>调整计划</button>'+
    ('speechSynthesis' in window?'<button type="button" class="plain" data-speak>朗读</button>':'')+
    '<button type="button" class="plain" data-followup hidden>整理为清单</button>'+
    '<details class="agent-reply-more"><summary>更多</summary><button type="button" class="plain" data-rate="up">有帮助</button><button type="button" class="plain" data-rate="down">需改进</button><button type="button" class="plain" data-copy-id>复制请求 ID</button>'+
    '<a class="plain" href="#settings/feedback">反馈</a></details>');
  actions.querySelector('[data-copy-id]').onclick=()=>navigator.clipboard.writeText(message.content.taskId || message.requestId)
    .then(()=>ctx.notify?.('已复制请求 ID')).catch(()=>ctx.notify?.('无法复制请求 ID','error'));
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
      const utterance=new SpeechSynthesisUtterance(message.content.text);current=utterance;utterance.lang='zh-CN';speak.textContent='停止朗读';
      const reset=()=>{if(current===utterance){current=null;speak.textContent='朗读';}};
      utterance.onend=utterance.onerror=reset;window.speechSynthesis.speak(utterance);
    };
    ctx.signal.addEventListener('abort',()=>{if(current)window.speechSynthesis.cancel();},{once:true});
  }
}
