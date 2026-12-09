import { uid } from './studio-crypto.js';
import { addReplyTools,modes } from './live-agent-session-ui.js';
import { agentStepKey } from './live-agent-loop.js?v=agent-flow-20261209';
import { createAgentTools } from './live-agent-actions.js?v=agent-flow-20261209';
import { mediaImageArgs, openMediaVideo } from './live-agent-media.js';
import { mountMediaPicker } from './live-agent-media-picker.js';
import { mountAgentToolCard } from './live-agent-tool-ui.js?v=agent-flow-20261209';
import { assetPreview } from './live-asset-preview.js';
import { h } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { renderAgentMarkdown, safeAgentRoute } from './live-agent-markdown.js';
import { createThinking } from './live-agent-thinking.js?v=agent-flow-20261209';

function relatedLink(item) {
  const route=safeAgentRoute(item.route);
  if (!route) return '';
  return '<a href="#'+h(route)+'"><span><b>'+h(item.title)+'</b>'+
    (item.detail?'<small>'+h(item.detail)+'</small>':'')+'</span><i aria-hidden="true">↗</i></a>';
}

export function agentCanResume(content) {
  return (content.status==='running' && Boolean(content.turnId || content.taskId)) ||
    (content.status==='stopped' && Boolean(content.creditPending && (content.taskId || content.turnId)));
}

export function paintAgentResult(node,content) {
  const body=node.querySelector('.agent-message-body');
  body.classList.remove('agent-streaming');
  body.innerHTML=renderAgentMarkdown(content.text);
  node.querySelector('.agent-message-results').innerHTML='<div class="agent-results">'+
    (content.items ?? []).map(relatedLink).join('')+(content.footer?relatedLink(content.footer):'')+'</div>';
  if(content.mode==='plan' && content.status==='complete'){
    const plan=node.querySelector('.agent-message-results');
    plan.insertAdjacentHTML('beforeend','<div class="agent-plan-card"><div class="agent-plan-copy">'+
      studioIcon('document')+'<div><strong>执行计划已就绪</strong><small>可打开右侧计划视图审阅或按计划执行</small></div></div>'+
      '<button type="button" class="smallbtn" data-plan-preview>查看计划</button></div>');
    plan.querySelector('[data-plan-preview]').onclick=()=>{
      const dialog=document.createElement('dialog');dialog.className='ui-dialog agent-plan-drawer';
      dialog.setAttribute('aria-label','执行计划');
      dialog.innerHTML='<header class="ui-dialog-header"><h2>执行计划</h2><button class="plain" type="button">关闭</button></header>'+
        '<div class="ui-dialog-body agent-message-body">'+renderAgentMarkdown(content.text)+'</div>';
      node.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.querySelector('button').onclick=()=>dialog.close();dialog.showModal();
    };
  }
  const modelTag=node.querySelector('[data-agent-model]');
  const modelName=content.model?.model || content.model?.name;
  if(modelTag){modelTag.textContent=modelName || '';modelTag.hidden=!modelName;}
  const cost=node.querySelector('[data-agent-cost]');
  if(cost) {
    const pending=content.creditPending ?? content.status==='running';
    const settled=pending ? content.settledCredits ?? 0 : content.credits ?? 0;
    const reserved=pending ? Math.max(0,(content.credits ?? 0)-settled) : 0;
    cost.textContent=[settled?'已扣 '+settled+' 积分':'',reserved?'预留 '+reserved+' 积分':''].filter(Boolean).join(' · ');
  }
  const resumable=node.dataset?.turnActive!=='true' && agentCanResume(content);
  const resume=node.querySelector('[data-agent-resume]');
  if(resume){resume.hidden=!resumable;resume.textContent=content.status==='stopped'?'取回任务结果':'继续接收';}
  if(resumable && content.taskId) {
    const route=safeAgentRoute('tasks/'+content.taskId);
    const results=node.querySelector('.agent-message-results');
    if(route)results.insertAdjacentHTML('beforeend','<div class="agent-results">'+
      relatedLink({title:'查看模型任务',route})+'</div>');
  }
}

export function agentMessage(ctx,message,{live=false,callbacks={}}={}) {
  const {content}=message;
  const user=message.role==='user';
  const entry=document.createElement('article');
  entry.className='agent-message '+(user?'from-user':'from-agent');
  entry.dataset.requestId=message.requestId;
  if(live)entry.dataset.turnActive='true';
  entry.innerHTML='<strong class="agent-author">'+(user?h(ctx.chatPreferences?.userNickname || '你'):message.role==='tool'?'操作结果':'<svg class="agent-author-orb" aria-hidden="true"></svg>'+h(ctx.chatPreferences?.assistantNickname || '工作台助手'))+(user && content.mode && content.mode!=='act'?' · '+h(modes[content.mode]):'')+'</strong>'+
    '<div class="agent-thinking-slot"></div><div class="agent-message-body"></div><div class="agent-message-results"></div>'+
    '<div class="agent-message-cards"></div>';
  entry.querySelector('.agent-message-body').addEventListener('click',event=>{
    const copy=event.target.closest('[data-copy-code]');
    if(!copy)return;
    const code=copy.closest('.agent-code-block')?.querySelector('pre code')?.textContent ?? '';
    navigator.clipboard.writeText(code).then(()=>{
      copy.textContent='已复制';
      setTimeout(()=>{if(copy.isConnected)copy.textContent='复制代码';},1600);
    }).catch(()=>ctx.notify?.('无法复制代码','error'));
  });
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
  const saved=content.status==='running'?{...content.thinking,phase:'paused',message:''}:content.thinking;
  if (!user && (live || saved)) thinking=createThinking(entry.querySelector('.agent-thinking-slot'),
    { ...(live?{}:{saved}),signal:ctx.signal,detail:ctx.chatPreferences?.chatDetail });
  if (message.role==='assistant') {
    const actions=document.createElement('div');
    actions.className='agent-message-actions';
    actions.innerHTML='<button type="button" class="plain agent-icon-btn" data-agent-copy aria-label="复制" title="复制">'+studioIcon('copy')+'</button>'+
      '<button type="button" class="plain agent-icon-btn" data-agent-regenerate aria-label="重新生成" title="重新生成" hidden>'+studioIcon('refresh')+'</button>'+
      '<button type="button" class="smallbtn" data-agent-resume hidden>继续接收</button>';
    entry.append(actions);addReplyTools(ctx,actions,message,callbacks);
    actions.insertAdjacentHTML('beforeend','<span class="agent-model-tag" data-agent-model hidden></span><small data-agent-cost></small>');
    actions.querySelector('[data-agent-copy]').addEventListener('click',()=>callbacks.copy?.(message));
    actions.querySelector('[data-agent-regenerate]').addEventListener('click',()=>callbacks.regenerate?.(message));
    const resume=actions.querySelector('[data-agent-resume]');
    resume.addEventListener('click',()=>callbacks.resume?.(message));
  }
  if(message.role==='tool' && ctx.chatPreferences?.chatShowChanges && content.pictures?.length){
    const files=document.createElement('details');
    files.className='agent-file-changes';
    files.innerHTML='<summary>文件修改记录 <span class="agent-change-count">'+content.pictures.length+'</span></summary>'+
      content.pictures.map(pic=>relatedLink({title:pic.name,route:'assets/'+encodeURIComponent(pic.id)})).join('');
    entry.append(files);
  }
  paintAgentResult(entry,content);
  return {message,element:entry,thinking,body:entry.querySelector('.agent-message-body'),
    cards:entry.querySelector('.agent-message-cards'),orb:entry.querySelector('.agent-author-orb')};
}

export function createAgentCardRenderer(ctx, {currentThread, store, patchEntry, shown, renderMessage, refreshActions, usePicture, reportError}) {
  function mountCards(target,message,display,autoOpen=false) {
    const pending=()=>Boolean((message.content.mediaGuide && !message.content.mediaGuide.selected) ||
      message.content.cards?.some(card=>card.status==='pending'));
    display.thinking?.setConfirmationPending?.(pending());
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
        change:async next=>{
          await patchEntry(target,message,content=>{
          if(!content.cards?.some(value=>value.id===next.id))throw new Error('这张确认卡片已失效，请重新提出操作。');
            return {...content,cards:content.cards.map(value=>value.id===next.id?next:value)};
          });
          display.thinking?.setConfirmationPending?.(pending());
        },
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
      const outcome=await tools.perform({id:uid(),name:'create_listing_draft',
        arguments:JSON.stringify({title:picture.name.replace(/\.[^.]+$/,'').slice(0,200),image:picture.ref})});
      const message=await store.append(target,'assistant',{text:'可编辑标题并确认保存为商品草稿。',cards:[outcome.card]});
      if(ctx.active() && currentThread()===target){renderMessage(target,message);refreshActions();}
    } catch(error){if(ctx.active())reportError(error);}
  }

  return mountCards;
}

export function refreshAgentActions(thread,shown,{idleOrb,running,busy,preferences}) {
  const assistant=thread.messages.findLast(message=>message.role==='assistant');
  idleOrb.moveTo(running?null:shown.get(assistant?.requestId)?.orb);
  for(const [id,display] of shown) {
    const ready=!busy && assistant?.requestId===id && assistant.content.mode==='plan' && assistant.content.status==='complete' &&
      thread.messages.at(-1)===assistant;
    for(const action of display.element.querySelectorAll('[data-plan-start],[data-plan-edit]'))action.hidden=!ready;
    const feedback=display.message.content;
    for(const btn of display.element.querySelectorAll('[data-rate]'))btn.setAttribute('aria-pressed',String(feedback?.rating===btn.dataset.rate));
    const next=display.element.querySelector('[data-followup]');
    if(next)next.hidden=busy || id!==assistant?.requestId || assistant.content.status!=='complete' || assistant.content.mode==='plan' || preferences.chatFollowups===false;
    const button=display.element.querySelector('[data-agent-regenerate]');
    if(button)button.hidden=busy || id!==assistant?.requestId ||
      agentCanResume(assistant.content) ||
      (assistant.content.cards ?? []).some(card=>card.status!=='pending') ||
      !assistant.content.replyTo;
  }
}
