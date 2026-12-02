import { agentStepKey } from './live-agent-loop.js';
import { createAgentTools } from './live-agent-actions.js';
import { mediaImageArgs, openMediaVideo } from './live-agent-media.js';
import { mountMediaPicker } from './live-agent-media-picker.js';
import { mountAgentToolCard } from './live-agent-tool-ui.js';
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
  entry.innerHTML='<strong class="agent-author">'+(user?'你':message.role==='tool'?'操作结果':'<svg class="agent-author-orb" aria-hidden="true"></svg>工作台助手')+'</strong>'+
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
      '<button type="button" class="plain" data-agent-regenerate hidden>重新生成</button>'+
      '<button type="button" class="plain" data-agent-resume hidden>继续接收</button><small data-agent-cost></small>';
    entry.append(actions);
    actions.querySelector('[data-agent-copy]').addEventListener('click',()=>callbacks.copy?.(message));
    actions.querySelector('[data-agent-regenerate]').addEventListener('click',()=>callbacks.regenerate?.(message));
    const resume=actions.querySelector('[data-agent-resume]');
    resume.hidden=live || content.status!=='running' || !(content.taskId || content.turnId);
    resume.addEventListener('click',()=>callbacks.resume?.(message));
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

export function createAgentCardRenderer(ctx, {currentThread, store, patchEntry, shown, renderMessage, refreshActions, usePicture, reportError}) {
  function mountCards(target,message,display,autoOpen=false) {
    const tools=createAgentTools(ctx,target);
    const guide=message.content.mediaGuide;
    if(guide) {
      const user=target.messages.find(entry=>entry.requestId===message.content.replyTo);
      const brief=user?.content.text ?? '';
      const pictures=new Map((user?.content.pictures ?? []).map(pic=>[pic.id,pic]));
      for(const match of brief.matchAll(/图[1-9]\d*/gu)) {
        const pic=target.pictures.find(item=>item.ref===match[0]);
        if(pic)pictures.set(pic.id,pic);
      }
      if(!pictures.size && /这张|上张|上一张|刚才的图/u.test(brief) && target.pictures.length) {
        const pic=target.pictures.at(-1);pictures.set(pic.id,pic);
      }
      const refs=[...pictures.values()];
      const video=()=>openMediaVideo(ctx,message.requestId,message.content.mediaGuide.selected.prompt,refs.at(-1));
      mountMediaPicker(display.cards,{ctx,guide,brief,autoOpen,onVideo:video,async onSelect(selected){
        if(!ctx.active() || target!==currentThread())throw new Error('请回到原来的对话选择。');
        let card;
        if(guide.kind==='image'){
          const key=await agentStepKey(message.requestId,'chosen-image');
          const args={...mediaImageArgs(brief,selected.prompt,refs),...guide.imageSettings,prompt:selected.prompt};
          card=(await tools.perform({id:key,name:'generate_image',arguments:JSON.stringify(args)},key)).card;
        }
        await patchEntry(target,message,current=>{
          if(current.mediaGuide?.selected || current.mediaGuide?.kind!==guide.kind)throw new Error('这组创作方向已变更，请重新打开对话。');
          return {...current,mediaGuide:{...current.mediaGuide,selected},text:'已选择'+selected.label+'。'+
            (guide.kind==='image'?'确认下方方案后生成图片。':'可在视频生成页调整参数并确认生成。'),
            cards:card?[...(current.cards ?? []),card]:current.cards};
        });
        if(!ctx.active() || currentThread()!==target)return;
        paintAgentResult(display.element,message.content);
        display.cards.replaceChildren();
        mountCards(target,message,display);
        if(guide.kind==='video')video();
      }});
    }
    for(const card of message.content.cards ?? []) {
      const slot=display.cards.appendChild(document.createElement('div'));
      mountAgentToolCard(slot,{
        ctx,tools,card,
        change:next=>patchEntry(target,message,content=>{
          if(!content.cards?.some(value=>value.id===next.id))throw new Error('这张确认卡片已失效，请重新提出操作。');
          return {...content,cards:content.cards.map(value=>value.id===next.id?next:value)};
        }),
        async onResult(outcome,operation) {
          const key=await agentStepKey('tool-result/'+operation.id,operation.outcome?.undo ? 'saved' : operation.status);
          if(target.messages.some(entry=>entry.requestId===key))return;
          const entry=await store.append(target,'tool',{
            text:outcome.text || '操作已完成。',items:outcome.items ?? [],pictures:outcome.pictures ?? [],
          },key);
          if(ctx.active() && currentThread()===target && !shown.has(entry.requestId))renderMessage(target,entry);
        },
        onUse(picture){if(currentThread()===target)usePicture(picture);},
        onDraft(picture){if(currentThread()===target)void createDraftCard(target,picture);},
      });
    }
  }

  async function createDraftCard(target,picture) {
    try {
      const tools=createAgentTools(ctx,target);
      const outcome=await tools.perform({id:crypto.randomUUID(),name:'create_listing_draft',
        arguments:JSON.stringify({title:picture.name.replace(/\.[^.]+$/,'').slice(0,200),image:picture.ref})});
      const message=await store.append(target,'assistant',{text:'可编辑标题并确认保存为商品草稿。',cards:[outcome.card]});
      if(ctx.active() && currentThread()===target){renderMessage(target,message);refreshActions();}
    } catch(error){if(ctx.active())reportError(error);}
  }

  return mountCards;
}
