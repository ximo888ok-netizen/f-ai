import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import { ApiError, bool, object, route, text } from './http.js';
import metadata from '../package.json' with {type:'json'};

const version='v1';
const url='/v1/help/'+version+'/workbench.md';
function publicUrl(value){
  const target=new URL(value);
  if(target.protocol!=='https:'||target.username||target.password)throw new Error('Expected a public HTTPS address');
  return target.href;
}

function productContacts(){
  const items=JSON.parse(process.env.FAI_CONTACT_CHANNELS_JSON||'[]');
  if(!Array.isArray(items)||items.length>6)throw new Error('Expected up to six contact channels');
  return items.map(item=>{
    if(typeof item?.name!=='string'||!item.name.trim()||item.name.length>60)throw new Error('Missing contact name');
    return {name:item.name.trim(),qrImage:publicUrl(item.qrImage),...(item.url?{url:publicUrl(item.url)}:{})};
  });
}

async function guide() {
  let content;
  try { content=await readFile(new URL('./help/workbench-v1.md',import.meta.url)); }
  catch { throw new ApiError(503,'HELP_UNAVAILABLE','The bundled guide is unavailable'); }
  return {content,sha256:createHash('sha256').update(content).digest('hex')};
}

export function registerReleaseCheck(app) {
  route(app,'GET','/v1/help/releases',{tags:['Help'],summary:'Check published desktop versions',accountRateLimit:6,
    response:{200:object({latest:{anyOf:[text(40),{type:'null'}]},updateAvailable:bool})}},async ()=>{
    const response=await fetch('https://api.github.com/repos/ximo888ok-netizen/f-ai/releases?per_page=25',{
      headers:{accept:'application/vnd.github+json','user-agent':'f-ai-desktop-update-check'},signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new ApiError(503,'RELEASES_UNAVAILABLE','Public release directory is unavailable');
    const records=await response.json();
    const versions=records.filter(r=>!r.draft && /^v?\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(r.tag_name) &&
      r.assets?.some(a=>/\.exe$/i.test(a.name))).map(r=>r.tag_name.replace(/^v/,''));
    const compare=(a,b)=>{const right=b.split('.').map(Number);return a.split('.').map((n,i)=>Number(n)-right[i]).find(Boolean)??0;};
    versions.sort((a,b)=>compare(b,a));
    return {latest:versions[0]??null,updateAvailable:!!versions[0] && compare(versions[0],metadata.version)>0};
  });
}
export function registerVersionHelp(app) {
  app.get('/v1/help/browser-extension.zip',{schema:{tags:['Help'],summary:'Download the bundled active-tab browser extension'}},async (_request,reply)=>{
    const names=['manifest.json','popup.html','popup.js','worker.js','bridge.js','relay.js','target.js'];
    const files=await Promise.all(names.map(async name=>[name,await readFile(new URL('./help/browser-extension/'+name,import.meta.url))]));
    return reply.header('content-disposition','attachment; filename="fai-browser-extension.zip"')
      .type('application/zip').send(Buffer.from(zipSync(Object.fromEntries(files))));
  });
  app.get('/v1/help',{schema:{tags:['Help'],summary:'Find the workbench guide shipped with this running release'}},async ()=>{
    const revision=process.env.FAI_RELEASE_REVISION;
    const {sha256}=await guide();
    const links={website:'https://github.com/ximo888ok-netizen/f-ai'};
    for(const [key,variable] of Object.entries({website:'FAI_PRODUCT_WEBSITE',privacy:'FAI_PRIVACY_URL',terms:'FAI_TERMS_URL'})){
      if(!process.env[variable])continue;
      try{links[key]=publicUrl(process.env[variable]);}
      catch{throw new ApiError(503,'HELP_LINK_INVALID','Invalid public product link: '+variable);}
    }
    let contacts;
    try{contacts=productContacts();}catch{throw new ApiError(503,'HELP_LINK_INVALID','Invalid public contact channel configuration');}
    return {version,appVersion:metadata.version,revision:/^[a-f0-9]{40}$/.test(revision ?? '')?revision:null,
      locale:'zh-CN',title:'F-AI 工作台操作指南',url,sha256,links,contacts};
  });
  app.get(url,{schema:{tags:['Help'],summary:'Read the bundled workbench guide',produces:['text/markdown']}},async (_request,reply)=>{
    const {content,sha256}=await guide();
    return reply.header('etag','"'+sha256+'"').header('cache-control','no-cache').type('text/markdown; charset=utf-8').send(content);
  });
}
