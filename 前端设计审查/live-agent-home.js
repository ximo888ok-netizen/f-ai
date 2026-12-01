import { studioIcon } from './studio-icons.js';
import { confirmDialog, h } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { agentControls, bindAgentControls } from './live-agent-controls.js';
import { addReference } from './live-agent-sources.js';
import { referencedChat } from './live-agent-model.js';
import { uploadMedia } from './live-files.js';
import { createAgentStore, newAgentThread } from './live-agent-store.js';
import { createAgentTools, registerAgentImage } from './live-agent-actions.js';
import { mountAgentToolCard } from './live-agent-tool-ui.js';
import { agentStepKey, runTurn } from './live-agent-loop.js';
import { agentMessage, paintAgentResult } from './live-agent-render.js';
import { readAgentFile } from './live-agent-file.js';
import { safeAgentRoute } from './live-agent-markdown.js';
import { followTask, waitForAgent } from './live-agent-stream.js';

const starters=[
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
  const store=createAgentStore(ctx,remember);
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
  const controls=bindAgentControls(view,ctx,{
    onUpload:upload,onText:attachFile,onImage:image=>addImage(image,'素材库'),onAdd:addReferenceEntry,onEnhance:enhance,
    onRemove(index){thread.references.splice(index,1);sync();input.focus();},
  });

  function sync() {
    const active=thread.messages.length>0 || running!==null;
    view.classList.toggle('in-chat',active);
    view.querySelector('h1').textContent=active?'工作台助手':'寰球 AI，我帮你';
    view.querySelector('[data-chat-scope]').textContent=ctx.workspace.name+' · '+(thread.knowledgeBase?.name ?? '电商 AI 助手');
    view.querySelector('.agent-starters').hidden=active;
    reset.hidden=!active;
    reset.disabled=busy;
    historyPanel.hidden=!remember || !entries.length;
    historyPanel.disabled=busy;
    historyPanel.value=thread.persisted && entries.some(item=>item.id===thread.id)?thread.id:'';
    input.placeholder=active?'继续输入消息…':defaultPlaceholder;
    send.disabled=busy || !input.value.trim();
    stop.hidden=!running || running.controller.signal.aborted;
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

  function mountCards(target,message,display) {
    const tools=createAgentTools(ctx,target);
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
    for(const [id,display] of shown) {
      const button=display.element.querySelector('[data-agent-regenerate]');
      if(button)button.hidden=busy || id!==assistant?.requestId ||
        (assistant.content.status==='running' && !!assistant.content.taskId && !display.element.dataset.agentInterrupted) ||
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
      if(ctx.active()){addImage(image,'用户上传');status.textContent='参考图已加入对话。';}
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
        thread.input=input.value=edited;
        status.textContent='提示词已强化，可以继续编辑。';
      }
    } catch(error){if(ctx.active())status.textContent='强化未完成。'+describeError(error);}
    finally {if(ctx.active()){busy=false;sync();input.focus();}}
  }

  async function execute(target,user,entry) {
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
        turnId:crypto.randomUUID(),user,model:controls.selection().selectedModel,tools:createAgentTools(ctx,target),signal,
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
      mountCards(target,entry,display);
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
      const resumable=!stopped && submittedTaskId && error.code==='AGENT_STREAM_INTERRUPTED';
      const reason=stopped?'已停止接收。已提交的任务可能继续运行并产生积分费用。':describeError(error);
      thinking.fail(reason);
      const content={...entry.content,text:text || reason,status:stopped?'stopped':resumable?'running':'failed',credits,
        ...(resumable ? {taskId:submittedTaskId} : {}),creditPending:Boolean(stopped || resumable),thinking:thinking.snapshot()};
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
    if(busy || !entry.content.taskId)return;
    const target=thread,id=entry.content.taskId;
    const current=shown.get(entry.requestId);
    const controller=new AbortController();
    const signal=AbortSignal.any([ctx.signal,controller.signal,AbortSignal.timeout(6*60*1000)]);
    let text='',errorMessage='',final;
    running={controller};busy=true;sync();refreshActions();
    current?.thinking?.destroy();
    current?.element.remove();shown.delete(entry.requestId);
    const display=renderMessage(target,entry,true);
    const thinking=display.thinking;
    try {
      const endpoint='/v1/tasks/'+encodeURIComponent(id);
      const active=task=>['queued','running'].includes(task?.state);
      let outcome=await ctx.api(endpoint,{signal});
      if(active(outcome) && outcome.streamed) {
        outcome=await followTask(ctx,id,{signal,onEvent:event=>{
          if(event.type==='delta' && event.kind==='reasoning')thinking.appendReasoning(event.text);
          else if(event.type==='delta'){text+=event.text;display.body.textContent=text;}
          else if(event.type==='reconnect')thinking.phase('retrying');
          else if(event.type==='state')thinking.phase(event.state==='queued'?'queued':'reasoning');
        }});
      } else while(active(outcome)) {
        thinking.phase(outcome.state==='queued'?'queued':'reasoning');
        await waitForAgent(900,signal);outcome=await ctx.api(endpoint,{signal});
      }
      if(!ctx.active() || !outcome)return;
      if(outcome.state!=='succeeded')throw new Error(describeError({code:outcome.errorCode}));
      const remain=outcome.result?.toolCalls?.length;
      text=outcome.result?.text || text;
      if(remain)text+=(text?'\n\n':'')+'本步仍有工具待处理。可回到原窗口，或重新生成这一轮。';
      if(!thinking.snapshot().reasoning && outcome.result?.reasoning)thinking.appendReasoning(outcome.result.reasoning);
      thinking.finish();
      if(remain) {
        display.element.dataset.agentInterrupted='true';
        paintAgentResult(display.element,{...entry.content,text,creditPending:true});
      }
      else final={...entry.content,text,status:'complete',thinking:thinking.snapshot()};
    } catch(error) {
      if(!ctx.active())return;
      const stopped=controller.signal.aborted;
      const resumable=!stopped && (error.code==='AGENT_STREAM_INTERRUPTED' || !error.status && error.name==='TypeError');
      errorMessage=stopped?'已停止接收。已提交的任务可能继续运行并产生积分费用。':describeError(error);
      thinking.fail(errorMessage);
      final={...entry.content,text:text || entry.content.text || errorMessage,status:stopped?'stopped':resumable?'running':'failed',
        creditPending:stopped || resumable,credits:stopped || resumable?entry.content.credits:entry.content.settledCredits ?? 0,
        thinking:thinking.snapshot()};
    } finally {
      if(ctx.active()){
        if(final) {
          try {await patchEntry(target,entry,()=>final);}
          catch(error){entry.content=final;errorMessage=describeError(error);}
          paintAgentResult(display.element,entry.content);
          if(entry.content.status==='running')display.element.querySelector('[data-agent-resume]').hidden=false;
        }
        status.textContent=errorMessage;running=null;busy=false;sync();refreshActions();
      }
    }
  }

  async function submit(raw) {
    const value=raw.trim();
    if(busy || !value)return;
    const target=thread;
    ctx.preserveInput?.(input,input.value || value);
    busy=true;status.textContent='';sync();
    try {
      const refs=target.references;
      const pictures=refs.filter(ref=>ref.kind==='image').map(ref=>ref.picture);
      const user=await store.append(target,'user',{text:value,refs:refs.map(storedReference),pictures});
      if(!ctx.active())return;
      sources.set(user.requestId,refs);
      input.value=target.input='';
      renderMessage(target,user);
      const entry=await store.append(target,'assistant',{text:'',status:'running',replyTo:user.requestId});
      if(ctx.active())await execute(target,{...user,content:{...user.content,refs}},entry);
    } catch(error) {
      if(ctx.active()){status.textContent=describeError(error);busy=false;sync();}
    } finally {ctx.preserveInput?.(input);}
  }

  async function regenerate(entry) {
    if(busy)return;
    if(shown.get(entry.requestId)?.element.dataset.agentInterrupted &&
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
        return {text:'',status:'running',replyTo:user.requestId};
      });
      const refs=sources.get(user.requestId) ?? user.content.refs;
      if(ctx.active())await execute(target,{...user,content:{...user.content,refs}},entry);
    } catch(error){if(ctx.active()){status.textContent=describeError(error);busy=false;sync();}}
  }

  form.addEventListener('submit',event=>{event.preventDefault();void submit(input.value);});
  input.addEventListener('input',()=>{thread.input=input.value;sync();});
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229){
      event.preventDefault();if(!send.disabled)form.requestSubmit();
    }
  });
  stop.addEventListener('click',()=>{running?.controller.abort(new DOMException('Stopped','AbortError'));sync();});
  view.addEventListener('click',event=>{
    const button=event.target.closest('[data-prompt]');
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
  void refreshHistory().catch(error=>{if(ctx.active())status.textContent=describeError(error);});
}
