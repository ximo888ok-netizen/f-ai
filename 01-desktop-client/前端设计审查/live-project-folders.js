import { h } from './live-ui.js';
import { deviceCommand,deviceValue,native } from './studio-general-device.js';

const supported = () => typeof window.showDirectoryPicker === 'function' && Boolean(window.indexedDB);
const key = (ctx,id) => [ctx.workspace.id,ctx.account.id,id];
async function access(ctx,id,write) {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('f-ai-project-folders',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('folders');
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      const tx=db.transaction('folders',write===undefined?'readonly':'readwrite');
      const store=tx.objectStore('folders');
      const req=write===undefined?store.get(key(ctx,id)):store.put(write,key(ctx,id));
      tx.oncomplete=()=>{db.close();resolve(req.result);};
      tx.onerror=()=>{db.close();reject(tx.error);};
      tx.onabort=()=>{db.close();reject(tx.error??new Error('文件夹操作已取消。'));};
    };
  });
}

export async function projectFolders(ctx,id) {
  return supported() ? await access(ctx,id) ?? [] : [];
}

export async function chooseProjectFolders(handles) {
  if (!supported()) throw new Error('当前浏览器没有开放本地文件夹选择。');
  const selected=await window.showDirectoryPicker({mode:'read'});
  for (const h of handles) if (await h.isSameEntry(selected)) return handles;
  return [...handles,selected];
}
export const saveProjectFolders=(ctx,id,handles)=>access(ctx,id,handles);
export const supportsProjectFolders=supported;

export async function openProjectFolder(ctx,id) {
  if(!supported()) throw new Error('此浏览器没有开放本地文件夹读取。');
  const handles=await projectFolders(ctx,id);
  if (!handles.length) {ctx.go('projects/'+encodeURIComponent(id)+'/folders');return;}
  const dialog=document.createElement('dialog');
  dialog.className='ui-dialog record-folder';
  dialog.setAttribute('aria-label','项目文件夹');
  dialog.innerHTML='<header class="ui-dialog-header"><h2>项目文件夹</h2></header>'+
    '<div class="ui-dialog-body"><div data-folder-items></div></div>'+
    '<footer class="ui-dialog-footer"><button type="button" data-up hidden>上一级</button><button type="button" data-close>关闭</button></footer>';
  const out=dialog.querySelector('[data-folder-items]'), up=dialog.querySelector('[data-up]');
  let path=[];
  async function list() {
    const parent=path.at(-1);
    const entries=[];
    if (parent) {
      if (await parent.requestPermission({mode:'read'})!=='granted') throw new Error('读取文件夹需要本机授权。');
      for await (const entry of parent.values()) entries.push(entry);
      entries.sort((a,b)=>Number(b.kind==='directory')-Number(a.kind==='directory')||a.name.localeCompare(b.name));
    } else entries.push(...handles);
    up.hidden=!parent;
    out.innerHTML=(parent?'<p>'+h(path.map(p=>p.name).join(' / '))+'</p>':'')+(entries.length?entries.map((e,i)=>
      e.kind==='directory'?'<button type="button" data-folder="'+i+'">'+h(e.name)+' /</button>':'<button type="button" data-local-file="'+i+'">'+h(e.name)+'</button>').join(''):'<p>文件夹为空。</p>');
    for(const button of out.querySelectorAll('[data-local-file]'))button.onclick=async()=>{
      try {
        const file=await entries[Number(button.dataset.localFile)].getFile();
        if(!dialog.open)return;
        if(deviceValue('localOpen')==='system' && native()?.postMessageWithAdditionalObjects){
          await deviceCommand('openDocument','',file);return;
        }
        const textFile=/\.(txt|md|csv|log)$/i.test(file.name);
        const picture=({'image/png':'png','image/jpeg':'jpeg','image/webp':'webp'})[file.type];
        if(deviceValue('localOpen')!=='download' && textFile && file.size<=1024*1024) {
          const pre=document.createElement('pre');pre.textContent=await file.text();
          if(dialog.open){out.replaceChildren(pre);up.hidden=false;preview=true;}return;
        }
        const url=URL.createObjectURL(file);
        if(deviceValue('localOpen')!=='download' && picture && file.size<=25*1024*1024) {
          const image=document.createElement('img');image.alt=file.name;image.style.maxWidth='100%';
          image.onload=image.onerror=()=>URL.revokeObjectURL(url);image.src=url;
          out.replaceChildren(image);up.hidden=false;preview=true;
        }else{
          const a=document.createElement('a');a.href=url;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
        }
      }catch(error){ctx.notify(error.message,'error');}
    };
    out.querySelectorAll('[data-folder]').forEach(btn=>btn.onclick=async()=>{
      const old=path;
      path=[...path,entries[Number(btn.dataset.folder)]];
      try {await list();} catch(error){path=old;ctx.notify(error.message,'error');}
    });
  }
  let preview=false;
  up.onclick=async()=>{if(preview)preview=false;else path.pop();try{await list();}catch(error){ctx.notify(error.message,'error');}};
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  const close=()=>dialog.close();
  ctx.signal.addEventListener('abort',close,{once:true});
  dialog.addEventListener('close',()=>{ctx.signal.removeEventListener('abort',close);dialog.remove();},{once:true});
  if (!ctx.active()) return;
  document.body.append(dialog);dialog.showModal();await list();
}

const foldersKey='default-task-folders';
export function canPickTaskFolder() {
  return supportsProjectFolders() && typeof window.showSaveFilePicker==='function';
}
export async function taskFolder(ctx,created=Infinity) {
  if(!canPickTaskFolder())return null;
  const list=await projectFolders(ctx,foldersKey);
  return list.findLast(entry=>entry.since<=created)?.directory??null;
}
export async function changeTaskFolder(ctx) {
  const directory=await window.showDirectoryPicker({id:'fai-task-output',mode:'readwrite'});
  if(!ctx.active())return null;
  const history=await projectFolders(ctx,foldersKey);
  if(!ctx.active())return null;
  await saveProjectFolders(ctx,foldersKey,[...history,{since:Date.now(),directory}]);
  return directory;
}
