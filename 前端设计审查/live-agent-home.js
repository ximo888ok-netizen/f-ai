import { studioIcon } from './studio-icons.js';
import { confirmDialog, h } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { agentControls, bindAgentControls } from './live-agent-controls.js';
import { addReference } from './live-agent-sources.js';
import { referencedChat } from './live-agent-model.js';
import { uploadMedia } from './live-files.js';
import { createAgentStore, newAgentThread } from './live-agent-store.js';
import { pendingShortcut } from './live-agent-dialogue.js';
import { createAgentTools, registerAgentImage } from './live-agent-actions.js';
import { mountAgentToolCard } from './live-agent-tool-ui.js';
import { agentStepKey, runTurn } from './live-agent-loop.js';
import { agentMessage, paintAgentResult } from './live-agent-render.js';
import { standby } from './live-agent-thinking.js';
import { mediaImageArgs, mediaRequestKind, openMediaVideo } from './live-agent-media.js';
import { mountMediaPicker } from './live-agent-media-picker.js';
import { readAgentFile } from './live-agent-file.js';
import { safeAgentRoute } from './live-agent-markdown.js';
import { openMediaSkillCall } from './media-skill-call.js';

const starters=[
  ['生成图片', '我想生成图片', 'image'], ['生成视频', '我想生成视频', 'video'],
  ['查商品', '查看我的商品', 'products'], ['建拼多多草稿', '新建商品草稿', 'copywriting'],
  ['做方形主图', '做方形主图', 'image'], ['看最近任务', '查看最近任务', 'tasks'],
];

function storedReference(ref) {
  const {kind,id,name,baseId,content,excerpted}=ref;
  if(kind!=='text')return {kind,id,name,...(baseId?{baseId}:{})};
  return {kind,id,name,content:content.slice(0,1400).toWellFormed(),excerpted:excerpted || content.length>1400};
}

function keepNearEnd(log,operation) {
  const near=log.scrollHeight-log.scrollTop-log.clientHeight<72;
  operation();
  if(near)log.scrollTop=log.scrollHeight;
}

export async function agentHome(ctx) {
  const {preferences}=await ctx.api('/v1/settings');
  if(!ctx.active())return;
  const remember=preferences.rememberConversations!==false;
  const store=createAgentStore(ctx,remember,preferences.syncAgentConversations===true);
  let thread, entries=[], busy=false, running=null, historyEpoch=0;
  if(ctx.args?.[0]==='new') {
    let base=null;
    if(ctx.args[1]==='knowledge') {
      base=(await ctx.all('/v1/knowledge/bases')).find(row=>row.id===ctx.args[2]);
      if(!base)throw new Error('当前工作区无法访问这个知识库。');
    }
    thread=store.select(newAgentThread(base));
    window.history.replaceState(window.history.state,'','#chat');
  } else thread=await store.initial();
  if(!ctx.active())return;

  const layout=document.querySelector('#chat-template').content.cloneNode(true);
  layout.querySelector('.agent-starters').innerHTML=starters.map(([label,prompt,icon])=>
    '<button class="skill-pill" type="button" data-prompt="'+h(prompt)+'">'+studioIcon(icon)+h(label)+'</button>').join('');
  (layout.querySelector('.glow-body') ?? layout.querySelector('form')).insertAdjacentHTML('beforeend',agentControls());
  layout.querySelector('.agent-bar-end').insertAdjacentHTML('beforeend',
    '<button type="button" class="smallbtn agent-stop" title="停止接收，已提交的模型任务仍可能继续并计费" hidden>停止</button>');
  ctx.html(layout.firstElementChild.outerHTML);
  const view=document.querySelector('.agent-home');
  const log=view.querySelector('.agent-log'), form=view.querySelector('form'), input=form.querySelector('textarea');
  const send=form.querySelector('.agent-send'), stop=form.querySelector('.agent-stop'), status=view.querySelector('.agent-status');
  const reset=view.querySelector('.agent-new'), historyPanel=view.querySelector('.agent-history');
  const defaultPlaceholder=input.placeholder;
  const shown=new Map(), sources=new Map(), pendingPatches=new Map();
  standby(ctx.signal).moveTo(view.querySelector('.agent-title-orb'),24);
  const idleOrb=standby(ctx.signal);
  const controls=bindAgentControls(view,ctx,{
    onUpload:upload,onText:attachFile,onImage:image=>addImage(image,'素材库'),onAdd:addReferenceEntry,onEnhance:enhance,
    onRemove(index){thread.references.splice(index,1);sync();input.focus();},
  });

  function sync() {
    const active=thread.messages.length>0 || running!==null;
    view.classList.toggle('in-chat',active);
    view.querySelector('[data-agent-heading-label]').textContent=active?'工作台助手':'寰球 AI，我帮你';
    view.querySelector('[data-chat-scope]').textContent=ctx.workspace.name+' · '+(thread.knowledgeBase?.name ?? '电商 AI 助手');
    view.querySelector('.agent-starters').hidden=active;
    reset.hidden=!active;
    reset.disabled=busy;
    historyPanel.hidden=!remember || !entries.length;
    historyPanel.disabled=busy;
    historyPanel.value=entries.some(item=>item.id===thread.id)?thread.id:'';
    input.placeholder=active?'继续输入消息…':defaultPlaceholder;
    send.disabled=busy || !input.value.trim();
    stop.hidden=!running || running.controller.signal.aborted;
    const quick=pendingShortcut(thread);
    const next=view.querySelector('.agent-next');
    const choices=quick?.choices?.map((picture,i)=>['第'+(i+1)+'张',(i+1)+' · '+picture.name]) ?? [];
    if(quick?.choices && !choices.length)choices.push(['选择主图','重新选择素材']);
    if(quick?.selected)choices.push(['更换主图','更换主图']);
    if(quick)choices.push(['取消','取消']);
    next.hidden=!quick;
    next.innerHTML=(quick?.choices?.length===0?'<button type="button" class="smallbtn" data-upload-main>上传主图</button>':'')+
      choices.map(([value,name])=>'<button type="button" class="smallbtn" data-prompt="'+h(value)+'">'+h(name)+'</button>').join('');
    const attached=thread.references.findLast(r=>r.kind==='image');
    const attachment=view.querySelector('.agent-attach');
    attachment.hidden=!attached;attachment.querySelector('.agent-attachment-name').textContent=attached?.name ?? '';
    controls.busy(busy);
    controls.references(thread.references.map(ref=>({...ref,name:ref.name+(ref.excerpted?' · 已节选':'')})));
  }

  async function refreshHistory() {
    const token=++historyEpoch;
    const next=await store.list();
    if(!ctx.active() || historyEpoch!==token)return;
    entries=next;
    historyPanel.replaceChildren(new Option('最近对话',''),
      ...entries.map(item=>new Option(item.title || '未命名对话',item.id)));
    sync();
  }

  function patchEntry(target,message,update) {
    const key=message.requestId;
    const next=(pendingPatches.get(key) ?? Promise.resolve()).catch(()=>{}).then(()=>store.patch(target,message,update(message.content)));
    pendingPatches.set(key,next);
    return next.finally(()=>{if(pendingPatches.get(key)===next)pendingPatches.delete(key);});
  }

  function renderMessage(target,message,live=false) {
    const display=agentMessage(ctx,message,{live,callbacks:{
      async copy(entry){
        try {await navigator.clipboard.writeText(entry.content.text);status.textContent='已复制回复。';}
        catch(error){status.textContent=describeError(error);}
      },
      regenerate(entry){void regenerate(entry);},
      resume(entry){void recover(entry);},
    }});
    shown.set(message.requestId,display);
    keepNearEnd(log,()=>log.append(display.element));
    if(!live)mountCards(target,message,display);
    return display;
  }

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
        if(!ctx.active() || target!==thread)throw new Error('请回到原来的对话选择。');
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
        if(!ctx.active() || thread!==target)return;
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
          if(ctx.active() && thread===target && !shown.has(entry.requestId))renderMessage(target,entry);
        },
        onUse(picture){if(thread===target){addImage(picture,picture.source);input.focus();}},
        onDraft(picture){if(thread===target)void createDraftCard(target,picture);},
      });
    }
  }

  async function createDraftCard(target,picture) {
    try {
      const tools=createAgentTools(ctx,target);
      const outcome=await tools.perform({id:crypto.randomUUID(),name:'create_listing_draft',
        arguments:JSON.stringify({title:picture.name.replace(/\.[^.]+$/,'').slice(0,200),image:picture.ref})});
      const message=await store.append(target,'assistant',{text:'可编辑标题并确认保存为商品草稿。',cards:[outcome.card]});
      if(ctx.active() && thread===target){renderMessage(target,message);refreshActions();}
    } catch(error){if(ctx.active())status.textContent=describeError(error);}
  }

  function refreshActions() {
    const assistant=thread.messages.findLast(message=>message.role==='assistant');
    idleOrb.moveTo(running?null:shown.get(assistant?.requestId)?.orb);
    for(const [id,display] of shown) {
      const button=display.element.querySelector('[data-agent-regenerate]');
      if(button)button.hidden=busy || id!==assistant?.requestId ||
        (assistant.content.status==='running' && (assistant.content.turnId || assistant.content.taskId)) ||
        (assistant.content.cards ?? []).some(card=>card.status!=='pending') ||
        !assistant.content.replyTo;
    }
  }

  function loadThread() {
    for(const entry of shown.values())entry.thinking?.destroy();
    shown.clear();log.replaceChildren();
    input.value=thread.input ?? '';
    controls.reset();
    for(const message of thread.messages)renderMessage(thread,message);
    refreshActions();sync();log.scrollTop=log.scrollHeight;
  }

  function addReferenceEntry(ref) {
    try {
      thread.references=addReference(thread.references,ref);
      status.textContent='';
      sync();
    } catch(error){status.textContent=describeError(error);}
  }

  function addImage(image,source) {
    if(!image?.id)return;
    const picture=registerAgentImage(thread,image,source);
    addReferenceEntry({kind:'image',id:picture.id,name:picture.ref+' '+picture.name,picture});
  }

  async function attachFile(file) {
    if(busy)return;
    busy=true;status.textContent='正在读取引用文件…';sync();
    try {
      const ref=await readAgentFile(ctx,file);
      if(ctx.active())addReferenceEntry(ref);
    } catch(error){if(ctx.active())status.textContent=describeError(error);}
    finally {if(ctx.active()){busy=false;sync();}}
  }

  async function upload(file) {
    if(busy)return;
    if(!/\.(png|jpe?g)$/i.test(file.name)){status.textContent='请选择 PNG 或 JPEG 图片。';return;}
    busy=true;status.textContent='正在上传参考图片…';sync();
    try {
      const data=new FormData();
      data.set('file',file);data.set('source','本地上传');data.set('purpose','对话参考图');
      const image=await uploadMedia(ctx,data);
      if(ctx.active()){addImage(image,'用户上传');status.textContent='参考图已加入对话。';
        if(pendingShortcut(thread)){busy=false;await submit('使用已上传的主图');}
      }
    } catch(error){if(ctx.active())status.textContent=describeError(error);}
    finally {if(ctx.active()){busy=false;sync();}}
  }

  async function enhance(modelId) {
    const draft=input.value;
    if(busy || !draft.trim() || modelId===undefined)return;
    busy=true;sync();status.textContent='正在强化提示词…';
    try {
      const temporary={references:thread.references.filter(ref=>ref.kind!=='image')};
      const edited=await referencedChat(ctx,temporary,modelId,{draft});
      if(ctx.active() && draft===input.value) {
        input.value=edited;store.saveInput(thread,edited);
        status.textContent='提示词已强化，可以继续编辑。';
      }
    } catch(error){if(ctx.active())status.textContent='强化未完成。'+describeError(error);}
    finally {if(ctx.active()){busy=false;sync();input.focus();}}
  }

  async function execute(target,user,entry,resume=false) {
    const controller=new AbortController();
    const signal=AbortSignal.any([ctx.signal,controller.signal]);
    running={controller};
    const old=shown.get(entry.requestId);
    old?.thinking?.destroy();old?.element.remove();shown.delete(entry.requestId);
    const display=renderMessage(target,entry,true);
    const thinking=display.thinking;
    let text='',credits=0,excerpted=false,failure='',submittedTaskId;
    sync();refreshActions();
    const paintText=value=>keepNearEnd(log,()=>{
      display.body.classList.add('agent-streaming');
      display.body.textContent=value;
    });
    try {
      await controls.ready;
      signal.throwIfAborted();
      const result=await runTurn(ctx,target,{
        turnId:entry.content.turnId ?? entry.requestId,user,model:entry.content.model ?? controls.selection().selectedModel,
        mediaKind:entry.content.mediaKind,
        resume,legacyTaskId:entry.content.turnId?undefined:entry.content.taskId,tools:createAgentTools(ctx,target),signal,
        readResults:entry.content.readResults,
        async onRead(id,outcome){
          if(!ctx.active())return;
          const reads={...entry.content.readResults,[id]:outcome};
          // Leave space in the message for the final reply and other progress.
          if(new TextEncoder().encode(JSON.stringify(reads)).length>32000)return;
          try{await patchEntry(target,entry,current=>({...current,readResults:reads}));}
          catch(error){if(ctx.active())status.textContent='工具结果暂未同步。'+describeError(error);}
        },
        async onTask(task,spent){
          credits=spent;
          submittedTaskId=task.id;
          if(ctx.active()) {
            try {await patchEntry(target,entry,content=>({...content,taskId:task.id,credits,
              settledCredits:Math.max(0,credits-(task.cost ?? controls.selection().selectedModel?.cost ?? 0))}));}
            catch(error) {if(ctx.active())status.textContent='任务已提交。对话进度暂未同步。'+describeError(error);}
          }
        },
        onEvent(event){
          if(!ctx.active())return;
          if(event.type==='state')thinking.phase(event.state==='queued'?'queued':'reasoning');
          else if(event.type==='reconnect')thinking.phase('retrying');
          else if(event.type==='delta' && event.kind==='reasoning')thinking.appendReasoning(event.text);
          else if(event.type==='delta'){if(!text)thinking.finish();text+=event.text;paintText(text);}
          else if(event.type==='next-step'){text='';paintText('');}
          else if(event.type==='tool' && event.phase==='start')thinking.addStep(event);
          else if(event.type==='tool')thinking.completeStep(event.id,{state:event.phase,detail:event.detail});
          else if(event.type==='notice')status.textContent=event.text;
          else if(event.type==='cost')credits=event.credits;
          else if(event.type==='excerpted'){excerpted=true;status.textContent='本轮引用资料已节选。';}
        },
      });
      if(!ctx.active())return;
      thinking.finish();
      const {navigateTo,...content}=result;
      const cards=content.cards ?? [];
      const finalized={
        ...content,text:content.text || text,thinking:thinking.snapshot(),status:'complete',
        replyTo:user.requestId,cards,pictures:(content.pictures ?? []).slice(0,32),products:(content.products ?? []).slice(0,32),
      };
      await patchEntry(target,entry,()=>finalized);
      paintAgentResult(display.element,entry.content);
      mountCards(target,entry,display,true);
      if(excerpted && user.content.refs?.length) {
        const rendered=shown.get(user.requestId)?.element.querySelector('.agent-reference-list');
        if(rendered && !rendered.querySelector('[data-agent-excerpted]')) {
          rendered.insertAdjacentHTML('beforeend','<span data-agent-excerpted>已节选</span>');
        }
      }
      void store.summarize(target).catch(()=>{});
      if(navigateTo && !cards.length && safeAgentRoute(navigateTo))ctx.go(navigateTo);
    } catch(error) {
      if(!ctx.active())return;
      const stopped=controller.signal.aborted;
      const resumable=!stopped && (entry.content.turnId || submittedTaskId) && (error.code==='AGENT_STREAM_INTERRUPTED' ||
        error.name==='TimeoutError' || (!error.status && error.name==='TypeError'));
      const reason=stopped?'已停止接收。已提交的任务可能继续运行并产生积分费用。':describeError(error);
      thinking.fail(reason);
      const content={...entry.content,text:text || reason,status:stopped?'stopped':resumable?'running':'failed',credits,
        ...(resumable && submittedTaskId ? {taskId:submittedTaskId} : {}),creditPending:Boolean(stopped || resumable),thinking:thinking.snapshot()};
      try {await patchEntry(target,entry,()=>content);}
      catch(saveError) {entry.content=content;failure=reason+' 对话同步失败：'+describeError(saveError);}
      paintAgentResult(display.element,entry.content);
      if(resumable)display.element.querySelector('[data-agent-resume]').hidden=false;
      failure||=reason;
    } finally {
      if(ctx.active()){
        if(failure)status.textContent=failure;
        running=null;busy=false;sync();refreshActions();
        void refreshHistory().catch(error=>{if(ctx.active())status.textContent=describeError(error);});
      }
    }
  }

  async function recover(entry) {
    if(busy || !(entry.content.turnId || entry.content.taskId))return;
    const target=thread;
    const user=target.messages.find(message=>message.requestId===entry.content.replyTo) ??
      target.messages.findLast(message=>message.role==='user' && message.sequence<entry.sequence);
    if(!user){status.textContent='请先加载更早的消息，再继续接收。';return;}
    busy=true;status.textContent='';sync();
    const refs=sources.get(user.requestId) ?? user.content.refs;
    await execute(target,{...user,content:{...user.content,refs}},entry,true);
  }

  async function submit(raw) {
    const value=raw.trim();
    if(busy || !value)return;
    const target=thread;
    ctx.preserveInput?.(input,input.value || value);
    busy=true;status.textContent='';sync();
    try {
      const prior=target.messages.findLast(m=>m.role==='assistant' && m.content.shortcut?.selected);
      if(prior && ['更换主图','选择主图','取消','使用已上传的主图','新建商品草稿','做方形主图'].includes(value) && prior.content.cards?.some(c=>c.status==='pending')){
        await patchEntry(target,prior,content=>({...content,cards:content.cards.map(c=>c.status==='pending'?{...c,status:'cancelled'}:c)}));
        const displayed=shown.get(prior.requestId);
        if(displayed){displayed.cards.replaceChildren();mountCards(target,prior,displayed);}
      }
      const refs=target.references;
      const pictures=refs.filter(ref=>ref.kind==='image').map(ref=>ref.picture);
      const user=await store.append(target,'user',{text:value,refs:refs.map(storedReference),pictures});
      if(!ctx.active())return;
      sources.set(user.requestId,refs);
      input.value='';store.saveInput(target,'');
      renderMessage(target,user);
      await controls.ready;
      const entry=await store.append(target,'assistant',{text:'',status:'running',replyTo:user.requestId,turnId:crypto.randomUUID(),
        mediaKind:mediaRequestKind(value),model:controls.selection().selectedModel});
      if(ctx.active())await execute(target,{...user,content:{...user.content,refs}},entry);
    } catch(error) {
      if(ctx.active()){status.textContent=describeError(error);busy=false;sync();}
    } finally {ctx.preserveInput?.(input);}
  }

  async function regenerate(entry) {
    if(busy)return;
    if(entry.content.status==='running' &&
      !await confirmDialog('重新生成这轮对话','这会提交新的模型任务并计费。原窗口仍可能在处理此对话。','重新生成'))return;
    if(busy || !ctx.active())return;
    const target=thread;
    const user=target.messages.find(message=>message.role==='user' && message.requestId===entry.content.replyTo) ??
      target.messages.findLast(message=>message.role==='user' && message.sequence<entry.sequence);
    if(!user)return;
    busy=true;status.textContent='';sync();
    try {
      await patchEntry(target,entry,content=>{
        if((content.cards ?? []).some(card=>card.status!=='pending')) {
          throw new Error('这条回复有已处理的确认操作，请另发一条消息。');
        }
        return {text:'',status:'running',replyTo:user.requestId,turnId:crypto.randomUUID(),
          mediaKind:mediaRequestKind(user.content.text),model:controls.selection().selectedModel};
      });
      const refs=sources.get(user.requestId) ?? user.content.refs;
      if(ctx.active())await execute(target,{...user,content:{...user.content,refs}},entry);
    } catch(error){if(ctx.active()){status.textContent=describeError(error);busy=false;sync();}}
  }

  form.addEventListener('submit',event=>{event.preventDefault();void submit(input.value);});
  input.addEventListener('input',()=>{store.saveInput(thread,input.value);sync();});
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229){
      event.preventDefault();if(!send.disabled)form.requestSubmit();
    }
  });
  stop.addEventListener('click',()=>{running?.controller.abort(new DOMException('Stopped','AbortError'));sync();});
  view.addEventListener('click',event=>{
    const button=event.target.closest('[data-prompt]');
    if(event.target.closest('[data-tool-action]'))return;
    if(event.target.closest('[data-upload-main]')){if(!busy)view.querySelector('.composer-file').click();return;}
    if(event.target.closest('.agent-attach')){if(!busy){const index=thread.references.findLastIndex(r=>r.kind==='image');if(index>=0)thread.references.splice(index,1);sync();}return;}
    if(button)void submit(button.dataset.prompt);
  });
  reset.addEventListener('click',()=>{
    if(busy)return;
    thread=store.select(newAgentThread());status.textContent='';loadThread();input.focus();
  });
  historyPanel.addEventListener('change',async ()=>{
    const choice=historyPanel.value;
    if(!choice || busy)return;
    busy=true;sync();
    try {
      const selected=await store.load(choice);
      if(ctx.active()) {
        thread=selected;status.textContent='';loadThread();
        void refreshHistory().catch(()=>{});
        input.focus();
      }
    } catch(error){if(ctx.active())status.textContent=describeError(error);}
    finally{if(ctx.active()){busy=false;sync();refreshActions();}}
  });
  loadThread();
  function callSkill(kind,preferred) {
    const target=thread;
    const trigger=view.querySelector('[data-'+kind+'-skill-call]');
    return openMediaSkillCall(ctx,trigger,kind,{preferred,
      initial:{prompt:input.value,assetIds:target.references.filter(ref=>ref.kind==='image').map(ref=>ref.id)},
      async onSubmitted(task,skill) {
        try {
          const receipt=await store.append(target,'tool',{text:'已提交「'+skill.title+'」。',
            items:[{title:'查看技能任务',route:'tasks/'+task.id}]},task.id);
          if(ctx.active()&&thread===target){
            if(!shown.has(receipt.requestId))renderMessage(target,receipt);
            sync();
            await refreshHistory();
          }
        } catch(error){if(ctx.active())status.textContent='技能任务已提交，对话记录保存失败。'+describeError(error);}
      }});
  }
  for(const kind of ['image','video']){
    view.querySelector('[data-'+kind+'-skill-call]').onclick=()=>void callSkill(kind);
    if(ctx.args[0]===kind+'-skill' && ctx.args[1]) {
      history.replaceState(history.state,'','#chat');
      void callSkill(kind,ctx.args[1]);
    }
  }
  void refreshHistory().catch(error=>{if(ctx.active())status.textContent=describeError(error);});
}
