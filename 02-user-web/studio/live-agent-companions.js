import { checkAgentText } from './agent-file-policy.js';

export const browserKey=ctx=>ctx.account.id+'/'+ctx.workspace.id;
export const nativeAppsAvailable=()=>Boolean(globalThis.__faiAgentApps && globalThis.chrome?.webview);

function requestReply(target,event,signal,timeout,send,parse){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const end=(callback,value)=>{clearTimeout(timer);target.removeEventListener(event,listen);signal.removeEventListener('abort',abort);callback(value);};
    const abort=()=>end(reject,signal.reason);
    const listen=e=>{try{const result=parse(e);if(result!==undefined)end(resolve,result);}catch(error){end(reject,error);}};
    const timer=setTimeout(()=>end(reject,Error('未收到控制端回复。请检查连接后重试。')),timeout);
    target.addEventListener(event,listen);
    signal.addEventListener('abort',abort,{once:true});
    try{send();}catch(error){end(reject,error);}
  });
}

export function browserCommand(ctx,action){
  const id=crypto.randomUUID();
  if(nativeAppsAvailable()){
    const bridge=globalThis.chrome.webview;
    return requestReply(bridge,'message',ctx.signal,action==='status'?3000:22000,
      ()=>bridge.postMessage(['agent-relay',id,ctx.account.id,ctx.workspace.id,action].join(':')),e=>{
        if(e.data?.type!=='agent-relay'||e.data.id!==id)return;
        if(!e.data.ok)throw Error(e.data.error || '本机浏览器操作未完成。');
        return e.data;
      });
  }
  return requestReply(window,'fai-browser-response',ctx.signal,action==='status'?700:5000,
    ()=>window.dispatchEvent(new CustomEvent('fai-browser-request',{detail:{id,action,key:browserKey(ctx)}})),
    e=>{if(e.detail?.id!==id)return;
      if(!e.detail.ok)throw Error(e.detail.error || '浏览器操作未完成。');
      return e.detail;
    });
}

function openNative(ctx,app){
  const id=crypto.randomUUID(),bridge=globalThis.chrome.webview;
  return requestReply(bridge,'message',ctx.signal,120000,()=>bridge.postMessage('agent-app:'+id+':'+app),e=>{
    if(typeof e.data!=='string' || !e.data.startsWith('agent-app:'+id+':'))return;
    const state=e.data.split(':')[2];
    if(state==='failed')throw Error('Windows 未能打开这个应用。');
    return state==='opened';
  });
}

// Only explicit user commands reach the two bridges. Model tool arguments never reach them.
export async function companionReply(ctx,text,permission,resume){
  const command=text.trim().replace(/[。！!]+$/u,'');
  const native=/^(?:请)?打开(?:系统|Windows\s*)?(计算器|记事本)$/iu.exec(command);
  if(native){
    if(resume)throw Error('无法核对上一次应用启动结果，请核对后重新提出请求。');
    if(permission==='read' || ctx.chatPreferences?.agentDecision==='read')throw Error('只读模式禁止启动电脑应用。');
    if(!ctx.chatPreferences?.agentDesktopControl || !nativeAppsAvailable())throw Error('请在桌面端的智能体设置中开启电脑应用操控。');
    const opened=await openNative(ctx,native[1]==='计算器'?'calculator':'notepad');
    return {text:opened?'已启动 Windows '+native[1]+'。':'已取消启动。',credits:0};
  }
  const actions=new Map([['浏览器向上翻页','up'],['浏览器向下翻页','down'],['引用浏览器选区','selection']]);
  const action=actions.get(command);
  if(!action)return null;
  if(resume)throw Error('浏览器操作结果未保存，请核对目标网页后重新提出请求。');
  if(!ctx.chatPreferences?.agentBrowserControl)throw Error('请先在智能体设置中开启并连接浏览器操控。');
  if(action!=='selection' && (permission==='read' || ctx.chatPreferences.agentDecision==='read'))throw Error('只读模式禁止操控网页。');
  const result=await browserCommand(ctx,action);
  if(action==='selection'){
    if(!result.text)throw Error('请先在已授权网页中选中正文。输入框中的内容不能引用。');
    const text=String(result.text).slice(0,6000);
    checkAgentText(ctx.chatPreferences,text);
    return {text:'网页选区（'+String(result.origin).slice(0,200)+'）\n\n'+text,quotedWebSelection:true,credits:0};
  }
  return {text:result.moved?'已在授权网页向'+(action==='up'?'上':'下')+'翻页。':'网页已到边界，或当前页面无法滚动。',credits:0};
}
