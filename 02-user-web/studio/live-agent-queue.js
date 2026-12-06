import { h } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { agentSelectionKey } from './live-agent-store.js';

export function createAgentQueue(ctx, host, {remember, thread, busy, deliver, edit, stop, report}) {
  const temporary=new Map();
  let items=[], key, pending=null, draining=false,dragged;
  function save(){
    temporary.set(key,items);
    if(!remember)return;
    try {
      if(items.length)sessionStorage.setItem(key,JSON.stringify(items));
      else sessionStorage.removeItem(key);
    } catch {report('队列已保留在当前页面，设备存储空间不足。');}
  }
  function paint(){
    host.hidden=!items.length;
    host.innerHTML=items.length?'<div class="agent-queue-head"><span>待发送队列 · '+items.length+'</span></div>'+
      items.map((item,index)=>'<div class="agent-queue-row" data-index="'+index+'" draggable="'+(item.id!==pending)+'">'+
      '<i class="agent-queue-grip" aria-hidden="true">'+studioIcon('grip')+'</i>'+
      '<span class="agent-queue-text">'+h(index+1)+' · '+h(item.text)+'</span>'+
      '<div class="agent-queue-actions">'+(index?'<button type="button" class="plain" data-queue-up="'+index+'">上移</button>':'')+
      '<button type="button" class="plain" data-queue-now="'+index+'">立即发送</button>'+
      '<button type="button" class="plain" data-queue-edit="'+index+'">编辑</button>'+
      '<button type="button" class="plain" data-queue-remove="'+index+'">移除</button></div></div>').join(''):'';
    for(const button of host.querySelectorAll('button'))button.disabled=items[Number(Object.values(button.dataset)[0])]?.id===pending;
  }
  function changed(){save();paint();}
  function open(){
    key=agentSelectionKey(ctx)+':queue:'+thread().id;
    try {items=temporary.get(key) ?? (remember?JSON.parse(sessionStorage.getItem(key) ?? '[]'):[]);}
    catch {items=[];}
    pending=null;paint();
  }
  async function drain(){
    if(draining || busy() || !ctx.active())return;
    draining=true;
    try {
      while(items.length && !busy() && ctx.active()){
        const item=items[0];pending=item.id;paint();
        const ok=await deliver(item,()=>{
          items=items.filter(entry=>entry.id!==item.id);changed();
        });
        if(!ok)break;
      }
    } finally {pending=null;draining=false;if(ctx.active())paint();}
  }
  function add(item,immediate){
    if(immediate)items.unshift(item);else items.push(item);
    changed();
    if(immediate)stop();
  }
  host.addEventListener('click',event=>{
    const btn=event.target.closest('button');
    if(!btn || btn.disabled)return;
    const index=Number(Object.values(btn.dataset)[0]),item=items[index];
    if(!item)return;
    if(btn.hasAttribute('data-queue-edit')){
      if(!edit(item))return;
      items.splice(index,1);
    }else if(btn.hasAttribute('data-queue-up')){
      if(index<1 || items[index-1].id===pending)return;
      items.splice(index-1,0,items.splice(index,1)[0]);
    }else if(btn.hasAttribute('data-queue-remove'))items.splice(index,1);
    else {
      items.splice(index,1);items.unshift(item);
      if(busy())stop();else void drain();
    }
    changed();
  });
  host.addEventListener('dragstart',e=>{dragged=items[Number(e.target.closest('[data-index]')?.dataset.index)]?.id;});
  host.addEventListener('dragover',e=>{if(dragged)e.preventDefault();});
  host.addEventListener('drop',e=>{
    if(!dragged)return;
    e.preventDefault();
    const to=Number(e.target.closest('[data-index]')?.dataset.index),from=items.findIndex(item=>item.id===dragged);
    if(from>=0 && items[to] && items[to].id!==pending && dragged!==pending){
      items.splice(to,0,items.splice(from,1)[0]);changed();
    }
    dragged=null;
  });
  host.addEventListener('dragend',()=>{dragged=null;});
  return {open,add,drain};
}
