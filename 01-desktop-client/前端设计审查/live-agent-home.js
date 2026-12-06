import { confirmDialog } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { mountAgentComposer, bindAgentControls } from './live-agent-controls.js';
import { addReference,storedReference } from './live-agent-sources.js';
import { referencedChat } from './live-agent-model.js';
import { uploadMedia } from './live-files.js';
import { taskFolder } from './live-project-folders.js';
import { createAgentStore, newAgentThread } from './live-agent-store.js';
import { pendingShortcut } from './live-agent-dialogue.js';
import { registerAgentImage } from './live-agent-actions.js';
import { agentStepKey } from './live-agent-loop.js';
import { executeAgentTurn, keepNearEnd } from './live-agent-execution.js';
import { createAgentQueue } from './live-agent-queue.js';
import { bindConversationUI } from './live-agent-session-ui.js';
import { mountConversationDock } from './live-agent-conversation-dock.js';
import { bindAgentHistory,prepareAgentThread } from './live-agent-history.js';
import { agentMessage, createAgentCardRenderer,refreshAgentActions } from './live-agent-render.js';
import { standby } from './live-agent-thinking.js';
import { mediaRequestKind } from './live-agent-media.js';
import { readAgentFile } from './live-agent-file.js';
import { refreshAgentPolicy } from './live-agent-policy.js';
import { checkAgentFile, checkAgentText } from './agent-file-policy.js';
import { callAgentMediaSkill } from './live-agent-media-picker.js';

export async function agentHome(ctx) {
  const {preferences}=await ctx.api('/v1/settings');
  if(!ctx.active())return;
  const remember=preferences.rememberConversations!==false;
  const assistant=ctx.args[0]==='assistant';
  ctx.chatPreferences=preferences;
  const store=createAgentStore(ctx,remember,preferences.syncAgentConversations===true,assistant?'assistant':'chat');
  let thread=await prepareAgentThread(ctx,store,newAgentThread),entries=[],busy=false,running=null,historyEpoch=0;
  if(!ctx.active())return;
  const composer=mountAgentComposer(ctx,remember,assistant);
  const {view, log, form, input, send, stop, status, reset, historyPanel, syncControls}=composer;
  const ui=bindConversationUI(ctx,composer,preferences,assistant);
  const dock=assistant?null:mountConversationDock(ctx,composer,()=>thread);
  const report=error=>{if(ctx.active())status.textContent=describeError(error);};
  const syncHistory=bindAgentHistory(ctx,view,{store,thread:()=>thread,entries:()=>entries,
    select:selectThread,refresh:refreshHistory,busy:()=>busy,remember,assistant,
    reset(){thread=store.select(newAgentThread());loadThread();}});
  const queue=createAgentQueue(ctx,view.querySelector('.agent-queue'),{remember,thread:()=>thread,busy:()=>busy,
    deliver,edit:editQueued,stop:stopTurn,report:message=>{status.textContent=message;}});
  const shown=new Map(), sources=new Map(), pendingPatches=new Map();
  standby(ctx.signal).moveTo(view.querySelector('.agent-title-orb'),24);
  const idleOrb=standby(ctx.signal);
  const controls=bindAgentControls(view,ctx,{
    onUpload:upload,onText:attachFile,onImage:image=>addImage(image,'素材库'),onAdd:addReferenceEntry,onEnhance:enhance,onMediaSkill:callSkill,
    onRemove(index){thread.references.splice(index,1);sync();input.focus();},
  });
  document.addEventListener('studio-preferences-saved',({detail})=>{
    if(detail.accountId!==ctx.account.id || detail.workspaceId!==ctx.workspace.id)return;
    Object.assign(preferences,detail.patch);
    sync();refreshActions();
  },{signal:ctx.signal});

  const mountCards = createAgentCardRenderer(ctx, {
    currentThread: () => thread, store, patchEntry, shown, renderMessage, refreshActions,
    usePicture(picture) { addImage(picture, picture.source); input.focus(); },
    reportError(error) { status.textContent = describeError(error); },
  });

  function syncAssistantWelcome() {
    if(!assistant)return;
    const empty=thread.messages.length===0 && !running;
    let welcome=log.querySelector('[data-assistant-empty]');
    if(empty && !welcome){
      welcome=document.createElement('div');
      welcome.className='assistant-welcome';
      welcome.dataset.assistantEmpty='true';
      welcome.innerHTML='<div class="ai-orb-logo" aria-hidden="true"><svg class="mobius-svg-root" viewBox="0 0 120 120"><use href="#studio-orb-mark"/></svg></div>'+
        '<strong class="assistant-welcome-title">你好，我是工作区助理</strong><p>可直接查看可用积分、最近任务或工作区商品，也可从右上角随时切回普通对话。</p>'+
        '<div class="assistant-welcome-prompts">'+
        '<button type="button" class="smallbtn" data-prompt="查看我的可用积分">查看可用积分</button>'+
        '<button type="button" class="smallbtn" data-prompt="查看最近任务">查看最近任务</button>'+
        '<button type="button" class="smallbtn" data-prompt="查看我的商品">查看我的商品</button></div>';
      log.append(welcome);
    }else if(!empty && welcome)welcome.remove();
  }

  function sync() {
    syncControls(thread,entries,busy,running,controls);
    syncAssistantWelcome();
    ui.sync(Boolean(thread.messages.length),busy && !running);dock?.sync(Boolean(thread.messages.length));syncHistory();
  }
  function stopTurn(){running?.controller.abort(new DOMException('Stopped','AbortError'));sync();}
  function editQueued(item){
    if(input.value.trim()){status.textContent='请先发送或清空当前草稿，再编辑队列消息。';return false;}
    input.value=item.text;ui.mode.value=item.mode;ui.permission.value=item.permission;
    thread.references=item.refs;controls.chooseModel(item.model?.id);
    store.saveInput(thread,input.value);sync();input.focus();return true;
  }

  async function refreshHistory() {
    const token=++historyEpoch;
    const next=await store.list();
    if(!ctx.active() || historyEpoch!==token)return;
    entries=next;
    historyPanel.replaceChildren(new Option('最近对话',''),
      ...entries.filter(item=>!item.archived).map(item=>new Option(item.title || '未命名对话',item.id)));
    sync();
    document.dispatchEvent(new CustomEvent('studio-conversations-changed',{detail:{entries,activeId:thread.id,assistant}}));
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
      plan(entry){if(busy || entry!==thread.messages.at(-1))return;ui.mode.value='act';void submit('按刚才确认的计划开始执行。',true);},
      followup(){if(busy || input.value.trim())return;input.value='把上面的回复整理成可执行的清单。';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();},
      async rate(message,rating){
        try{await patchEntry(target,message,c=>({...c,rating:c.rating===rating?null:rating}));refreshActions();}catch(error){report(error);}
      },
      adjust(){ui.mode.value='plan';input.focus();status.textContent='请输入希望调整的步骤。';},
    }});
    shown.set(message.requestId,display);
    keepNearEnd(log,()=>log.append(display.element));
    if(!live)mountCards(target,message,display);
    return display;
  }

  function refreshActions(){refreshAgentActions(thread,shown,{idleOrb,running,busy,preferences});}
  function loadThread() {
    const selected=thread;
    ctx.taskInputFolder=null;
    taskFolder(ctx,Date.parse(selected.createdAt)).then(folder=>{
      if(ctx.active() && thread===selected)ctx.taskInputFolder=folder;
    }).catch(report);
    for(const entry of shown.values())entry.thinking?.destroy();
    shown.clear();log.replaceChildren();
    input.value=thread.input ?? '';
    controls.reset();ui.reset(thread);dock?.reset();queue.open();
    for(const message of thread.messages)renderMessage(thread,message);
    refreshActions();sync();log.scrollTop=log.scrollHeight;
    document.dispatchEvent(new CustomEvent('studio-active-conversation',{detail:{activeId:thread.id,assistant}}));
    if(thread.messages.findLast(m=>m.role==='assistant')?.content.status==='complete')queueMicrotask(()=>void queue.drain());
  }

  function addReferenceEntry(ref) {
    try {
      thread.references=(Array.isArray(ref)?ref:[ref]).reduce(addReference,thread.references);
      status.textContent='';
      sync();return true;
    } catch(error){status.textContent=describeError(error);return false;}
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
      await refreshAgentPolicy(ctx);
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
      await refreshAgentPolicy(ctx);
      checkAgentFile(ctx.chatPreferences,file.name);
      const data=new FormData();
      data.set('file',file);data.set('source','本地上传');data.set('purpose','对话参考图');
      const image=await uploadMedia(ctx,data);
      let backup='';
      if(ctx.chatPreferences.agentAutoBackup && ctx.chatPreferences.agentDecision!=='read'){
        try{
          await ctx.api('/v1/cloud-assets/'+encodeURIComponent(image.id),{method:'PUT',body:{confirmed:true,agentBackup:true}});
          backup='已备份到工作区网盘。';
        }catch(error){backup='网盘备份未完成：'+describeError(error);}
      }
      if(ctx.active()){addImage(image,'用户上传');status.textContent='参考图已加入对话。'+backup;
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
      await refreshAgentPolicy(ctx);
      const temporary={references:thread.references.filter(ref=>ref.kind!=='image')};
      const edited=await referencedChat(ctx,temporary,modelId,{draft});
      if(ctx.active() && draft===input.value) {
        input.value=edited;ui.undo(draft,edited);store.saveInput(thread,edited);
        status.textContent='提示词已强化，可以继续编辑。';
      }
    } catch(error){if(ctx.active())status.textContent='强化未完成。'+describeError(error);}
    finally {if(ctx.active()){busy=false;sync();input.focus();}}
  }

  const execute=(target,user,entry,resume)=>executeAgentTurn(ctx,{
    shown,renderMessage,sync,refreshActions,patchEntry,mountCards,store,log,controls,status,
    start(value){running=value;},
    end(){running=null;busy=false;sync();refreshActions();void refreshHistory().catch(report);},
  },target,user,entry,resume);

  async function recover(entry) {
    if(busy || !(entry.content.turnId || entry.content.taskId))return;
    const target=thread;
    const user=target.messages.find(message=>message.requestId===entry.content.replyTo) ??
      target.messages.findLast(message=>message.role==='user' && message.sequence<entry.sequence);
    if(!user){status.textContent='请先加载更早的消息，再继续接收。';return;}
    busy=true;status.textContent='';sync();
    const refs=sources.get(user.requestId) ?? user.content.refs;
    if(await execute(target,{...user,content:{...user.content,refs}},entry,true))void queue.drain();
  }

  async function submit(raw,plan=false) {
    const text=raw.trim();if(!text || (busy && !running))return;
    const item={id:crypto.randomUUID(),text,mode:ui.mode.value,permission:ui.permission.value,
      refs:[...thread.references],model:controls.selection().selectedModel};
    if(running){
      queue.add(item,preferences.chatSendBehavior==='interrupt');input.value='';store.saveInput(thread,'');sync();return;
    }
    const ok=await deliver(item,()=>{if(!plan && input.value.trim()===text){input.value='';store.saveInput(thread,'');}});
    if(ok)void queue.drain();
  }
  async function deliver(item,accepted) {
    if(busy)return false;
    const value=item.text,target=thread;
    ctx.preserveInput?.(input,input.value || value);
    busy=true;status.textContent='';sync();
    try {
      await refreshAgentPolicy(ctx);
      if(preferences.agentDecision==='read')item.permission='read';
      for(const ref of item.refs){
        if(['text','image','document','resource'].includes(ref.kind))checkAgentFile(preferences,ref.picture?.name ?? ref.name);
        if(ref.kind==='text')checkAgentText(preferences,ref.content);
      }
      const prior=target.messages.findLast(m=>m.role==='assistant' && m.content.shortcut?.selected);
      if(item.mode==='act' && item.permission!=='read' && prior && ['更换主图','选择主图','取消','使用已上传的主图','新建商品草稿','做方形主图'].includes(value) && prior.content.cards?.some(c=>c.status==='pending')){
        await patchEntry(target,prior,content=>({...content,cards:content.cards.map(c=>c.status==='pending'?{...c,status:'cancelled'}:c)}));
        const displayed=shown.get(prior.requestId);
        if(displayed){displayed.cards.replaceChildren();mountCards(target,prior,displayed);}
      }
      const refs=item.refs;
      const pictures=refs.filter(ref=>ref.kind==='image').map(ref=>ref.picture);
      const user=await store.append(target,'user',{text:value,mode:item.mode,permission:item.permission,refs:refs.map(storedReference),pictures},item.id);
      if(!ctx.active())return;
      sources.set(user.requestId,refs);
      if(!shown.has(user.requestId))renderMessage(target,user);
      await controls.ready;
      const previous=target.messages.find(m=>m.role==='assistant' && m.content.replyTo===user.requestId);
      const turnId=await agentStepKey(user.requestId,'assistant');
      const entry=previous ?? await store.append(target,'assistant',{text:'',status:'running',replyTo:user.requestId,turnId,
        mediaKind:item.mode==='act'?mediaRequestKind(value):null,model:item.model ?? controls.selection().selectedModel},turnId);
      if(!ctx.active())return false;
      accepted();
      if(entry.content.status!=='running'){busy=false;sync();return true;}
      return await execute(target,{...user,content:{...user.content,refs}},entry,Boolean(previous));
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
      if(ctx.active() && await execute(target,{...user,content:{...user.content,refs}},entry))void queue.drain();
    } catch(error){if(ctx.active()){status.textContent=describeError(error);busy=false;sync();}}
  }

  form.addEventListener('submit',event=>{event.preventDefault();void submit(input.value);});
  input.addEventListener('input',()=>{store.saveInput(thread,input.value);sync();});
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter' && !event.shiftKey && !event.isComposing && event.keyCode!==229){
      event.preventDefault();if(!send.disabled)form.requestSubmit();
    }
  });
  stop.addEventListener('click',stopTurn);
  view.addEventListener('click',event=>{
    const button=event.target.closest('[data-prompt]');
    if(event.target.closest('[data-tool-action]'))return;
    if(event.target.closest('[data-upload-main]')){if(!busy)view.querySelector('.composer-file').click();return;}
    if(button)void submit(button.dataset.prompt);
  });
  reset.addEventListener('click',()=>{
    if(busy)return;
    thread=store.select(newAgentThread());status.textContent='';loadThread();input.focus();
  });
  historyPanel.addEventListener('change',()=>void selectThread(historyPanel.value));
  document.addEventListener('studio-select-conversation',event=>{
    if(!assistant && event.detail?.id && ctx.active())void selectThread(event.detail.id);
  },{signal:ctx.signal});
  async function selectThread(choice){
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
  }
  loadThread();
  const pendingPrompt = (() => { try { const v = sessionStorage.getItem('fai:pending-prompt'); sessionStorage.removeItem('fai:pending-prompt'); return v || ''; } catch { return ''; } })();
  if (pendingPrompt) {
    input.value = pendingPrompt;
    store.saveInput(thread, input.value);
    sync();
    input.focus();
  }
  async function callSkill(kind,preferred){
    if(busy || !ctx.active())return;
    try{
      await refreshAgentPolicy(ctx);
      if(ctx.chatPreferences.agentDecision==='read' || ui.permission.value==='read')throw new Error('只读模式下无法调用制作技能。');
    }catch(error){report(error);return;}
    const target=thread;
    return callAgentMediaSkill(ctx,view,target,kind,preferred,{store,shown,renderMessage,sync,refreshHistory,status,
      active:()=>ctx.active() && target===thread});
  }
  for(const kind of ['image','video']){
    if(ctx.args[0]===kind+'-skill' && ctx.args[1]) {
      history.replaceState(history.state,'','#chat');
      void callSkill(kind,ctx.args[1]);
    }
  }
  void refreshHistory().catch(error=>{if(ctx.active())status.textContent=describeError(error);});
}
