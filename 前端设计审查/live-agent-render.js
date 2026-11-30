import { assetPreview } from './live-asset-preview.js';
import { h } from './live-ui.js';
import { renderAgentMarkdown, safeAgentRoute } from './live-agent-markdown.js';
import { createThinking } from './live-agent-thinking.js';

function relatedLink(item) {
  const route=safeAgentRoute(item.route);
  if (!route) return '';
  return '<a href="#'+h(route)+'"><span><b>'+h(item.title)+'</b>'+
    (item.detail?'<small>'+h(item.detail)+'</small>':'')+'</span><i aria-hidden="true">↗</i></a>';
}

export function paintAgentResult(node,content) {
  const body=node.querySelector('.agent-message-body');
  body.classList.remove('agent-streaming');
  body.innerHTML=renderAgentMarkdown(content.text);
  node.querySelector('.agent-message-results').innerHTML='<div class="agent-results">'+
    (content.items ?? []).map(relatedLink).join('')+(content.footer?relatedLink(content.footer):'')+'</div>';
  const cost=node.querySelector('[data-agent-cost]');
  if(cost)cost.textContent=content.credits?(content.creditPending?'本轮提交的积分额度 ':'本轮消耗 ')+content.credits+' 积分':'';
}

export function agentMessage(ctx,message,{live=false,callbacks={}}={}) {
  const {content}=message;
  const user=message.role==='user';
  const entry=document.createElement('article');
  entry.className='agent-message '+(user?'from-user':'from-agent');
  entry.dataset.requestId=message.requestId;
  entry.innerHTML='<strong class="agent-author">'+(user?'你':message.role==='tool'?'操作结果':
    '<svg class="agent-author-orb" aria-hidden="true"></svg>工作台助手')+'</strong>'+
    '<div class="agent-thinking-slot"></div><div class="agent-message-body"></div><div class="agent-message-results"></div>'+
    '<div class="agent-message-cards"></div>';
  const pictures=user?content.pictures ?? []:[];
  if (user && ((content.refs ?? []).length || pictures.length)) {
    const references=document.createElement('div');
    references.className='agent-reference-list';
    references.innerHTML=(content.refs ?? []).filter(ref=>ref.kind!=='image').map(ref=>'<span>@'+h(ref.name)+
      (ref.excerpted?' · 已节选':'')+'</span>').join('');
    for (const picture of pictures) {
      const element=document.createElement('figure');
      element.innerHTML='<div class="agent-reference-thumb"></div><figcaption>'+h(picture.ref+' '+picture.name)+'</figcaption>';
      references.append(element);
      void assetPreview(ctx,element.firstElementChild)(picture.id,picture.name);
    }
    entry.append(references);
  }
  let thinking=null;
  if (!user && (live || content.thinking)) thinking=createThinking(entry.querySelector('.agent-thinking-slot'),
    { ...(live?{}:{saved:content.thinking}),signal:ctx.signal });
  if (message.role==='assistant') {
    const actions=document.createElement('div');
    actions.className='agent-message-actions';
    actions.innerHTML='<button type="button" class="plain" data-agent-copy>复制</button>'+
      '<button type="button" class="plain" data-agent-regenerate hidden>重新生成</button><small data-agent-cost></small>';
    entry.append(actions);
    actions.querySelector('[data-agent-copy]').addEventListener('click',()=>callbacks.copy?.(message));
    actions.querySelector('[data-agent-regenerate]').addEventListener('click',()=>callbacks.regenerate?.(message));
    if(!live && content.status==='running' && content.taskId) {
      const resume=document.createElement('button');
      resume.type='button';resume.className='plain';
      resume.textContent='继续接收';
      resume.addEventListener('click',()=>callbacks.resume?.(message));
      actions.prepend(resume);
    }
  }
  paintAgentResult(entry,content);
  if (!live && content.status==='running' && content.taskId) {
    const route=safeAgentRoute('tasks/'+content.taskId);
    const results=entry.querySelector('.agent-message-results');
    if(route)results.insertAdjacentHTML('beforeend','<div class="agent-results">'+
      relatedLink({title:'打开上次提交的模型任务',detail:'会话页面已断开',route})+'</div>');
  }
  return {element:entry,thinking,body:entry.querySelector('.agent-message-body'),
    cards:entry.querySelector('.agent-message-cards'),orb:entry.querySelector('.agent-author-orb')};
}
