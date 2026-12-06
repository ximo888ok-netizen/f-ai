import { describeError } from './studio-errors.js';
import { runTurn } from './live-agent-loop.js';
import { createAgentTools } from './live-agent-actions.js';
import { refreshAgentPolicy } from './live-agent-policy.js';
import { paintAgentResult } from './live-agent-render.js';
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
  let text='',credits=0,excerpted=false,failure='',submittedTaskId,paintTimer=0,lastPaint=0;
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
  try {
    await controls.ready;
    if(resume)await refreshAgentPolicy(ctx);
    signal.throwIfAborted();
    const result=await runTurn(ctx,target,{
      turnId:entry.content.turnId ?? entry.requestId,user,model:entry.content.model ?? controls.selection().selectedModel,
      mediaKind:entry.content.mediaKind,mode:user.content.mode,permission:user.content.permission,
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
      ...content,mode:user.content.mode ?? 'act',taskId:submittedTaskId,text:content.text || text,thinking:thinking.snapshot(),status:'complete',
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
    let cancelled=false;
    let reason=describeError(error);
    if(stopped){
      reason='已停止接收。已提交的任务可能继续运行并产生积分费用。';
      if(submittedTaskId)try{
        const task=await ctx.api('/v1/tasks/'+encodeURIComponent(submittedTaskId)+'/cancel',{method:'POST'});
        cancelled=task.state==='cancelled';
        if(cancelled){reason='已取消排队中的模型任务。';credits=entry.content.settledCredits ?? 0;}
      }catch(cancelError){if(cancelError.code!=='TASK_ALREADY_STARTED')reason+=' 取消状态未能核实。';}
    }
    thinking.fail(reason);
    const content={...entry.content,text:text || reason,status:stopped?'stopped':resumable?'running':'failed',credits,
      ...(resumable && submittedTaskId ? {taskId:submittedTaskId} : {}),creditPending:Boolean((stopped && !cancelled) || resumable),thinking:thinking.snapshot()};
    try {await patchEntry(target,entry,()=>content);}
    catch(saveError) {entry.content=content;failure=reason+' 对话同步失败：'+describeError(saveError);}
    paintAgentResult(display.element,entry.content);
    if(resumable)display.element.querySelector('[data-agent-resume]').hidden=false;
    failure||=reason;
  } finally {
    clearTimeout(paintTimer);
    if(ctx.active()){
      if(failure)status.textContent=failure;
      end();
    }
  }
  return entry.content.status!=='running';
}
