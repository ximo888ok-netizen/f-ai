export const native = () => window.__faiDesktop === true && window.chrome?.webview;

export function deviceCommand(key,value='',file) {
  return new Promise((resolve,reject)=>{
    const bridge=native();
    if(!bridge){reject(Error('此操作需要 Windows 桌面端。'));return;}
    const id=crypto.randomUUID();
    const finish=()=>{clearTimeout(timer);bridge.removeEventListener('message',receive);};
    const receive=({data})=>{
      if(data?.generalRequest!==id)return;
      finish();
      if(data.error)reject(Error(data.error));else resolve(data);
    };
    const timer=setTimeout(()=>{finish();reject(Error('桌面端没有响应，请重新打开工作台。'));},file||key==='pickTaskFolder'?300000:key==='cacheSize'?30000:5000);
    bridge.addEventListener('message',receive);
    const message='general:'+id+'|'+key+'|'+value;
    try{if(file)bridge.postMessageWithAdditionalObjects(message,[file]);else bridge.postMessage(message);}
    catch(error){finish();reject(error);}
  });
}

const prefix='fai.general.device.';
export function deviceValue(name) {
  try{return localStorage.getItem(prefix+name);}catch{return null;}
}
export function storeDeviceValue(name,value) {
  localStorage.setItem(prefix+name,value);
}

if(typeof document!=='undefined')document.addEventListener('click',event=>{
  if(event.defaultPrevented || native() || deviceValue('confirmLinks')!=='1')return;
  const anchor=event.target.closest?.('a[href]');
  if(!anchor || !/^https?:$/.test(anchor.protocol) || anchor.origin===location.origin)return;
  if(!window.confirm('使用浏览器打开以下链接？\n'+anchor.href)){event.preventDefault();event.stopImmediatePropagation();}
},true);

// Ask for the destination before asynchronous fetching so the picker retains the user's activation.
export async function saveTaskOutput(ctx,folder,name,getBlob) {
  let handle;
  try {handle=await window.showSaveFilePicker({startIn:folder,suggestedName:name});}
  catch(error){if(error.name==='AbortError')return;throw error;}
  const blob=await getBlob();
  if(!ctx.active())return;
  const stream=await handle.createWritable();
  try {await stream.write(blob);await stream.close();}
  catch(error){await stream.abort().catch(()=>{});throw error;}
}
