import { action, panel } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { followTask } from './live-agent-stream.js';

export function replyStreamPanel() {
  return panel('实时回复','<p id="reply-status" class="live-muted" role="status">正在连接…</p>'+
    '<pre id="reply-text" class="live-result" tabindex="0"></pre>'+
    '<div id="reply-resume" hidden>'+action('继续接收回复','resume-reply')+'</div>');
}

export function watchReplyStream(ctx,endpoint,onState) {
  const status=document.querySelector('#reply-status');
  const output=document.querySelector('#reply-text');
  const resume=document.querySelector('#reply-resume');
  const cursor={sequence:0};
  const id=endpoint.split('/').at(-1);
  let listening=false;

  async function listen() {
    if (listening) return;
    listening=true;
    resume.hidden=true;
    try {
      const result=await followTask(ctx,id,{cursor,onEvent:event=>{
        if (event.type==='state') {
          onState({state:event.state,attempts:event.attempts,errorCode:event.errorCode});
          status.textContent=event.state==='queued'?'等待模型开始回复…':'正在接收模型回复…';
        } else if(event.type==='delta' && event.kind==='text') output.append(event.text);
        else if(event.type==='reconnect') status.textContent='连接已断开，正在从上次位置续接…';
      }});
      if (!ctx.active() || !result) return;
      if (result.state!=='succeeded') output.textContent='';
      ctx.reload();
    } catch (error) {
      if (ctx.active()) {
        status.textContent=describeError(error);
        resume.hidden=error.status>=400 && error.status<500 && error.status!==429;
      }
    } finally {listening=false;}
  }
  ctx.click('resume-reply',listen);
  void listen();
}
