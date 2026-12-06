import { bindConversationSearch,chatIcon } from './live-agent-search.js';
import { bindConversationExport } from './live-agent-export.js';
import { bindAgentPanel } from './live-agent-panel.js';

export function mountConversationDock(ctx,composer,thread){
  const {view,log}=composer,layout=view.parentElement;
  layout.classList.add('agent-dock-layout');
  const chat=document.createElement('div');
  chat.className='agent-dock-chat';
  view.before(chat);chat.append(view);
  chat.insertAdjacentHTML('afterbegin','<div class="agent-conversation-bar"><span data-dock-conversation-title></span>'+
    '<div class="agent-conversation-actions">'+chatIcon('对话内搜索','search','data-find')+
    chatIcon('选择消息导出为 Markdown','share','data-conversation-export disabled')+
    chatIcon('打开右侧面板','desk','data-show-agent-panel')+'</div></div>');
  const bar=chat.querySelector('.agent-conversation-bar');
  const actions=bar.querySelector('.agent-conversation-actions');
  const find=actions.querySelector('[data-find]');
  const resetSearch=bindConversationSearch(ctx,actions,log,find);
  const exports=bindConversationExport(ctx,composer,actions.querySelector('[data-conversation-export]'),thread);
  const panel=bindAgentPanel(ctx,layout,actions.querySelector('[data-show-agent-panel]'),thread);
  let pendingExport=ctx.args[0]==='thread'&&ctx.args[2]==='export';
  return {
    reset(){resetSearch();exports.reset();},
    sync(active){
      find.disabled=!active;
      const name=thread().title||(active?thread().messages.find(m=>m.role==='user')?.content.text?.trim():'');
      bar.querySelector('[data-dock-conversation-title]').textContent=Array.from(name??'').slice(0,80).join('');
      bar.toggleAttribute('data-has-title',active);
      exports.sync();panel.sync();
      if(pendingExport&&active){pendingExport=false;exports.start();}
    },
  };
}
