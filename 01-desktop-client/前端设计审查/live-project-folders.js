import { h } from './live-ui.js';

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
      e.kind==='directory'?'<button type="button" data-folder="'+i+'">'+h(e.name)+' /</button>':'<div>'+h(e.name)+'</div>').join(''):'<p>文件夹为空。</p>');
    out.querySelectorAll('[data-folder]').forEach(btn=>btn.onclick=async()=>{
      const old=path;
      path=[...path,entries[Number(btn.dataset.folder)]];
      try {await list();} catch(error){path=old;ctx.notify(error.message,'error');}
    });
  }
  up.onclick=async()=>{path.pop();try{await list();}catch(error){ctx.notify(error.message,'error');}};
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  const close=()=>dialog.close();
  ctx.signal.addEventListener('abort',close,{once:true});
  dialog.addEventListener('close',()=>{ctx.signal.removeEventListener('abort',close);dialog.remove();},{once:true});
  if (!ctx.active()) return;
  document.body.append(dialog);dialog.showModal();await list();
}
