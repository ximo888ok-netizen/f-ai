export async function* readEvents(response) {
  if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body) {
    throw new Error('后端尚未返回实时回复。');
  }
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let buffer='', name='', id='', data=[];
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) return;
      buffer+=decoder.decode(value,{stream:true});
      if (buffer.length>1024*1024) throw new Error('流式回复超出大小限制。');
      let newline;
      while ((newline=buffer.indexOf('\n'))!==-1) {
        const line=buffer.slice(0,newline).replace(/\r$/,'');
        buffer=buffer.slice(newline+1);
        if (line.startsWith('event:')) name=line.slice(6).trim();
        else if (line.startsWith('id:')) id=line.slice(3).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /,''));
        else if (!line) {
          if (name && data.length) yield {name,id,data:JSON.parse(data.join('\n'))};
          name=id='';
          data=[];
        }
      }
    }
  } finally {
    await reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export function waitForAgent(ms,signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{
      signal.removeEventListener('abort',aborted);
      resolve();
    },ms);
    function aborted() {clearTimeout(timer);reject(signal.reason);}
    signal.addEventListener('abort',aborted,{once:true});
  });
}

export async function followTask(ctx,taskId,{signal=ctx.signal,cursor={sequence:0},onEvent=()=>{}}={}) {
  const endpoint='/v1/tasks/'+encodeURIComponent(taskId);
  let failures=0;
  while (ctx.active()) {
    signal.throwIfAborted();
    let truncated=false;
    try {
      const response=await ctx.api(endpoint+'/stream?after='+cursor.sequence,{
        raw:true,signal:AbortSignal.any([signal,AbortSignal.timeout(35000)]),
      });
      for await (const {name,id,data} of readEvents(response)) {
        signal.throwIfAborted();
        if (!ctx.active()) return;
        if (name==='state') onEvent({type:'state',...data});
        else if (name==='done') return {...data,id:taskId};
        else if (name==='reconnect') {truncated=true;break;}
        else if (name==='delta') {
          const next=Number(id);
          if (next<=cursor.sequence) continue;
          if (next!==cursor.sequence+1 || typeof data.text!=='string') throw new Error('回复序号中断。');
          onEvent({type:'delta',kind:data.kind ?? 'text',text:data.text,sequence:next});
          cursor.sequence=next;
          failures=0;
        }
      }
      if (!truncated) throw new Error('实时回复连接已断开。');
    } catch (error) {
      signal.throwIfAborted();
      if (error.status>=400 && error.status<500 && error.status!==429) throw error;
      if (++failures>5) {
        throw Object.assign(new Error('实时回复连接暂时不可用。连接恢复后可继续接收。',{cause:error}),
          {code:'AGENT_STREAM_INTERRUPTED'});
      }
    }
    onEvent({type:'reconnect'});
    await waitForAgent(truncated ? 350 : 500*2**(failures-1),signal);
  }
}
