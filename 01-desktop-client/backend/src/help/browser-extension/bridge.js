if (!globalThis.faiBrowserBridge) {
  globalThis.faiBrowserBridge=true;
  window.addEventListener('fai-browser-request',async event=>{
    const {id,action,key}=event.detail??{};
    if(typeof id!=='string' || !['status','up','down','selection','disconnect'].includes(action))return;
    let result;
    try{result=await chrome.runtime.sendMessage({action,key});}
    catch{result={ok:false,error:'扩展连接已中断。请重新连接工作台。'};}
    window.dispatchEvent(new CustomEvent('fai-browser-response',{detail:{id,...result}}));
  });
  window.dispatchEvent(new Event('fai-browser-ready'));
}
