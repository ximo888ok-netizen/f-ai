import { downloadContent } from './live-text-delivery.js';
import { chatIcon } from './live-agent-search.js';

const roles={user:'用户',assistant:'助理',tool:'操作结果'};
const line=value=>String(value??'').replace(/[\r\n\t]+/g,' ').trim();
const markdownLabel=value=>line(value).replace(/[[\]#*_`~<>]/g,'\\$&');

function exportable(message){
  return Object.hasOwn(roles,message.role)&&message.content?.status!=='running'&&
    (message.content?.text?.trim()||message.content?.refs?.some(ref=>ref?.name));
}

export function makeConversationMarkdown(thread,selected){
  const messages=thread.messages.filter(message=>selected.has(message.requestId)&&exportable(message));
  if(!messages.length)return null;
  const title=line(thread.title)||'对话记录';
  const basename=Array.from(title.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-')).slice(0,100).join('').replace(/[ .]+$/g,'');
  const section=messages.map(({role,content})=>{
    const refs=[...new Set([...(content.refs??[]),...(content.pictures??[])].filter(ref=>ref?.name).map(ref=>markdownLabel(ref.name)))];
    return '## '+roles[role]+'\n\n'+(content.text??'')+(refs.length?'\n\n引用：'+refs.join('、'):'');
  });
  return {filename:'对话-'+(basename||'选中内容')+'.md',text:'# '+markdownLabel(title)+'\n\n'+section.join('\n\n---\n\n')+'\n'};
}

export function bindConversationExport(ctx,{view,log,status},trigger,thread){
  view.append(document.createElement('section'));
  const bar=view.lastChild;
  bar.className='agent-export-bar';bar.setAttribute('aria-label','选择导出内容');bar.hidden=true;
  bar.innerHTML='<label><input type="checkbox" data-export-all>全选</label><output aria-live="polite"></output>'+
    '<button type="button" data-export-md>打包成 MD 文件</button>'+chatIcon('退出选择','close','data-export-close');
  const all=bar.querySelector('[data-export-all]'),count=bar.querySelector('output'),download=bar.querySelector('[data-export-md]');
  const selected=new Set();
  const eligible=()=>thread().messages.filter(exportable);
  trigger.setAttribute('aria-pressed','false');
  function update(){
    const entries=new Map(eligible().map(m=>[m.requestId,m]));
    for(const id of selected)if(!entries.has(id))selected.delete(id);
    for(const row of log.querySelectorAll('.agent-message[data-request-id]')){
      const id=row.dataset.requestId;
      let input=row.querySelector('[data-export-check]');
      if(entries.has(id)&&!input){
        input=document.createElement('input');input.type='checkbox';input.dataset.exportCheck='';
        input.setAttribute('aria-label','选择'+roles[entries.get(id).role]+'消息 '+entries.get(id).sequence);
        row.prepend(input);
      }
      if(input){input.hidden=!entries.has(id);input.checked=selected.has(id);}
      row.toggleAttribute('data-export-selected',selected.has(id));
    }
    all.checked=entries.size>0&&selected.size===entries.size;
    all.indeterminate=selected.size>0&&!all.checked;
    all.disabled=!entries.size;download.disabled=!selected.size;
    count.textContent='已选 '+selected.size+' 条';
  }
  function close(restore=false){
    bar.hidden=true;view.removeAttribute('data-export-mode');trigger.setAttribute('aria-pressed','false');selected.clear();
    for(const el of log.querySelectorAll('[data-export-check]'))el.remove();
    for(const el of log.querySelectorAll('[data-export-selected]'))el.removeAttribute('data-export-selected');
    if(restore)trigger.focus();
  }
  function start(){
    if(!eligible().length)return;
    selected.clear();
    bar.hidden=false;view.setAttribute('data-export-mode','');trigger.setAttribute('aria-pressed','true');update();all.focus();
  }
  trigger.onclick=()=>bar.hidden?start():close(true);
  log.addEventListener('change',event=>{
    if(!event.target.matches('[data-export-check]'))return;
    const id=event.target.closest('[data-request-id]').dataset.requestId;
    if(event.target.checked)selected.add(id);else selected.delete(id);update();
  },{signal:ctx.signal});
  all.onchange=()=>{selected.clear();if(all.checked)for(const m of eligible())selected.add(m.requestId);update();};
  bar.querySelector('[data-export-close]').onclick=()=>close(true);
  bar.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();close(true);}},{signal:ctx.signal});
  download.onclick=()=>{
    const md=makeConversationMarkdown(thread(),selected);
    if(!md)return;
    downloadContent(md.filename,md.text,'text/markdown;charset=utf-8');
    status.textContent='已下载选中的 '+selected.size+' 条消息。';close(true);
  };
  return {reset:()=>close(),start,sync(){
    trigger.disabled=!eligible().length;
    if(!bar.hidden)update();
  }};
}
