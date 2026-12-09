import { describeError } from './studio-errors.js?v=agent-flow-20261209';
import { runTurn } from './live-agent-loop.js?v=agent-flow-20261209';
import { createAgentTools } from './live-agent-actions.js?v=agent-flow-20261209';
import { paintAgentResult } from './live-agent-render.js?v=agent-flow-20261209';
import { renderAgentMarkdown, safeAgentRoute } from './live-agent-markdown.js';

export function keepNearEnd(log,operation) {
  const near=log.scrollHeight-log.scrollTop-log.clientHeight<72;
  operation();
  if(near)log.scrollTop=log.scrollHeight;
}

export async function executeAgentTurn(ctx,{shown,renderMessage,sync,refreshActions,patchEntry,mountCards,store,log,controls,status,start,end},target,user,entry,resume=false) {
  const controller=new AbortController();
  const signal=AbortSignal.any([ctx.signal,controller.signal]);
  start({controller});
  const old=shown.get(entry.requestId);
  old?.thinking?.destroy();old?.element.remove();shown.delete(entry.requestId);
  const display=renderMessage(target,entry,true);
  const thinking=display.thinking;
  let text='',credits=0,settledCredits=0,excerpted=false,failure='',submittedTaskId,paintTimer=0,lastPaint=0;
  let checkpointTimer=0,progressAt=entry.content.progressAt ?? 0;
  const retrieving=resume && entry.content.status==='stopped';
  const recoveringTaskId=resume ? entry.content.taskId : null;
  let checkpointReady=!recoveringTaskId;
  sync();refreshActions();
  const flushText=value=>{
    clearTimeout(paintTimer);paintTimer=0;lastPaint=Date.now();
    keepNearEnd(log,()=>{
      display.body.classList.add('agent-streaming');
      if(value)display.body.innerHTML=renderAgentMarkdown(value);
      else display.body.replaceChildren();
    });
  };
  const paintText=value=>{
    if(!value || Date.now()-lastPaint>=50){flushText(value);return;}
    clearTimeout(paintTimer);
    paintTimer=setTimeout(()=>{if(ctx.active())flushText(text);},50);
  };
  async function checkpoint() {
    clearTimeout(checkpointTimer);checkpointTimer=0;
    if(!checkpointReady || !ctx.active() || signal.aborted)return;
    const progress=recordProgress();
    try {await patchEntry(target,entry,content=>({...content,...progress}));}
    catch(error){if(ctx.active())status.textContent='对话进度暂未同步。'+describeError(error);}
  }
  function recordProgress() {
    progressAt=Math.max(Date.now(),progressAt+1);
    const progress={text,thinking:thinking.snapshot(),taskId:submittedTaskId,status:retrieving?'stopped':'running',
      credits,settledCredits,creditPending:retrieving || credits>settledCredits,progressAt};
    store.bufferProgress?.(target,entry,progress);
    return progress;
  }
  function queueCheckpoint() {
    if(!checkpointReady || !submittedTaskId)return;
    recordProgress();
    if(!checkpointTimer)checkpointTimer=setTimeout(()=>{void checkpoint();},400);
  }
  try {
    await controls.ready;
    signal.throwIfAborted();
    const result=await runTurn(ctx,target,{
      turnId:entry.content.turnId ?? entry.requestId,user,model:entry.content.model ?? controls.selection().selectedModel,
      mediaKind:entry.content.mediaKind,mode:user.content.mode,permission:user.content.permission,
      resume,retrieveOnly:retrieving,legacyTaskId:entry.content.turnId?undefined:entry.content.taskId,tools:createAgentTools(ctx,target),signal,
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
        settledCredits=task.state==='succeeded'?spent:
          Math.max(0,spent-(task.cost ?? controls.selection().selectedModel?.cost ?? 0));
        credits=['failed','cancelled'].includes(task.state)?settledCredits:spent;
        submittedTaskId=task.id;
        checkpointReady ||= submittedTaskId===recoveringTaskId;
        await checkpoint();
      },
      onEvent(event){
        if(!ctx.active())return;
        keepNearEnd(log,()=>{
          if(event.type==='state' && event.state==='queued')thinking.phase('queued');
          else if(event.type==='state' && event.state==='running')thinking.phase(text?'answering':'reasoning');
          else if(event.type==='reconnect')thinking.phase('retrying');
          else if(event.type==='delta' && event.kind==='reasoning')thinking.appendReasoning(event.text);
          else if(event.type==='reasoning-final')thinking.reconcileReasoning?.(event.text);
          else if(event.type==='delta'){thinking.phase('answering');text+=event.text;paintText(text);}
          else if(event.type==='narration'){thinking.note?.(event.text);text='';paintText('');}
          else if(event.type==='next-step'){thinking.nextRound?.();text='';paintText('');}
          else if(event.type==='tool' && event.phase==='start')thinking.addStep(event);
          else if(event.type==='tool')thinking.completeStep(event.id,{state:event.phase,detail:event.detail});
          else if(event.type==='notice')status.textContent=event.text;
          else if(event.type==='cost')credits=settledCredits=event.credits;
          else if(event.type==='excerpted'){excerpted=true;status.textContent='本轮引用资料已节选。';}
        });
        queueCheckpoint();
      },
    });
    if(!ctx.active())return;
    clearTimeout(checkpointTimer);checkpointTimer=0;
    const {navigateTo,stopped:retrievedPartial,...content}=result;
    if(retrievedPartial)thinking.pause?.('后续操作尚未执行。');
    else thinking.finish();
    const cards=content.cards ?? [];
    const finalized={
      ...content,mode:user.content.mode ?? 'act',taskId:submittedTaskId,text:content.text || text,thinking:thinking.snapshot(),status:retrievedPartial?'stopped':'complete',
      replyTo:user.requestId,cards,pictures:(content.pictures ?? []).slice(0,32),products:(content.products ?? []).slice(0,32),
    };
    await patchEntry(target,entry,()=>finalized);
    if(display.element.dataset)delete display.element.dataset.turnActive;
    keepNearEnd(log,()=>paintAgentResult(display.element,entry.content));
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
    clearTimeout(checkpointTimer);checkpointTimer=0;
    const stopped=controller.signal.aborted;
    const canReconnect=['AGENT_STREAM_INTERRUPTED','AGENT_RECEIPT_PENDING','STUDIO_OFFLINE'].includes(error.code) ||
      error.name==='TimeoutError' || (!error.status && error.name==='TypeError') ||
      error.status===408 || error.status===429 || error.status>=500;
    const resumable=Boolean(!stopped && (entry.content.turnId || submittedTaskId || recoveringTaskId) && canReconnect);
    const taskId=checkpointReady ? submittedTaskId : recoveringTaskId;
    if(!checkpointReady){
      credits=entry.content.credits ?? 0;
      settledCredits=entry.content.settledCredits ?? 0;
      text=entry.content.text ?? '';
    }
    let cancelled=false;
    let reason=describeError(error);
    if(stopped){
      reason='已停止接收。已提交的任务可能继续运行并产生积分费用。';
      if(taskId)try{
        const task=await ctx.api('/v1/tasks/'+encodeURIComponent(taskId)+'/cancel',{method:'POST'});
        cancelled=task.state==='cancelled';
        if(cancelled){reason='已取消排队中的模型任务。';credits=settledCredits;}
      }catch(cancelError){if(cancelError.code!=='TASK_ALREADY_STARTED')reason+=' 取消状态未能核实。';}
    }
    if((stopped || resumable) && thinking.pause)thinking.pause(reason,resumable && !retrieving?'paused':'stopped');
    else thinking.fail(reason);
    const content={...entry.content,text:text || reason,status:stopped || (retrieving && resumable)?'stopped':resumable?'running':'failed',credits,settledCredits,
      ...(taskId ? {taskId} : {}),creditPending:Boolean((stopped && !cancelled && (taskId || entry.content.turnId)) || resumable),
      thinking:checkpointReady ? thinking.snapshot() : entry.content.thinking ?? thinking.snapshot()};
    try {await patchEntry(target,entry,current=>({...current,...content}));}
    catch(saveError) {entry.content=content;failure=reason+' 对话同步失败：'+describeError(saveError);}
    if(display.element.dataset)delete display.element.dataset.turnActive;
    paintAgentResult(display.element,entry.content);
    failure||=reason;
  } finally {
    clearTimeout(paintTimer);
    clearTimeout(checkpointTimer);
    if(ctx.active()){
      if(failure)status.textContent=failure;
      end();
    }
  }
  return entry.content.status!=='running';
}
