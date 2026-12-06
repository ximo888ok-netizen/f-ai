import { studioIcon } from './studio-icons.js';

export function chatIcon(label,icon,attributes=''){
  return '<button type="button" class="agent-dock-icon" aria-label="'+label+'" title="'+label+'" '+attributes+'>'+studioIcon(icon)+'</button>';
}

export function bindConversationSearch(ctx,container,log,trigger){
  container.insertAdjacentHTML('afterbegin','<section class="agent-find" aria-label="会话内查找" hidden>'+
    studioIcon('search')+'<input type="search" aria-label="搜索本次会话" placeholder="搜索对话内容" maxlength="200">'+
    '<small role="status"></small>'+chatIcon('上一条匹配','chevronDown','data-find-prev disabled')+
    chatIcon('下一条匹配','chevronDown','data-find-next disabled')+chatIcon('关闭搜索','close','data-find-close')+'</section>');
  const bar=container.querySelector('.agent-find'),field=bar.querySelector('input'),status=bar.querySelector('small');
  const prev=bar.querySelector('[data-find-prev]'),next=bar.querySelector('[data-find-next]');
  trigger.setAttribute('aria-expanded','false');
  trigger.setAttribute('aria-keyshortcuts','Control+F Meta+F');
  let matches=[],index=0,highlight;
  function select(scroll){
    highlight?.classList.remove('agent-hit');
    highlight=matches[index];
    highlight?.classList.add('agent-hit');
    if(scroll)highlight?.scrollIntoView({block:'nearest'});
    prev.disabled=next.disabled=matches.length<2;
    status.textContent=!field.value.trim()?'':highlight?(index+1)+' / '+matches.length:'无匹配';
  }
  function collect(reset,scroll){
    const term=field.value.trim().toLocaleLowerCase();
    matches=term?[...log.querySelectorAll('.agent-message-body')].filter(el=>el.textContent.toLocaleLowerCase().includes(term)):[];
    index=reset?0:Math.max(0,matches.indexOf(highlight));
    select(scroll);
  }
  function move(step){
    collect(false,false);
    if(!matches.length)return;
    index=(index+step+matches.length)%matches.length;select(true);
  }
  function close(restore=false){
    bar.hidden=true;trigger.setAttribute('aria-expanded','false');field.value='';collect(true,false);
    if(restore)trigger.focus();
  }
  function open(){
    bar.hidden=false;trigger.setAttribute('aria-expanded','true');field.focus();field.select();collect(true,true);
  }
  trigger.onclick=open;
  prev.onclick=()=>move(-1);next.onclick=()=>move(1);
  bar.querySelector('[data-find-close]').onclick=()=>close(true);
  field.oninput=()=>collect(true,true);
  bar.addEventListener('keydown',event=>{
    if(event.isComposing)return;
    if(event.key==='Escape'){event.preventDefault();close(true);}
    if(event.key==='Enter'){event.preventDefault();move(event.shiftKey?-1:1);}
  },{signal:ctx.signal});
  document.addEventListener('keydown',event=>{
    if(event.isComposing||trigger.hidden||trigger.disabled||document.querySelector('dialog[open]')||
      !(event.ctrlKey||event.metaKey)||event.shiftKey||event.altKey||event.key.toLowerCase()!=='f')return;
    event.preventDefault();open();
  },{signal:ctx.signal});
  const observer=new MutationObserver(()=>{if(!bar.hidden)collect(false,false);});
  observer.observe(log,{childList:true,subtree:true,characterData:true});
  ctx.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  return close;
}
