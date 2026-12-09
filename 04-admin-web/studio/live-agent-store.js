import { uid } from './studio-crypto.js';
const root='/v1/agent/conversations';
const privateThreads=new Map();
const encoder=new TextEncoder();
const maxSavedBytes=62*1024;

export function boundedAgentContent(value) {
  const content={...value};
  if(typeof content.text==='string' && content.text.length>24000)
    content.text=content.text.slice(0,23999).toWellFormed()+'…';
  if(content.thinking) content.thinking={...content.thinking,
    reasoning:content.thinking.reasoning?.slice(0,6000).toWellFormed(),steps:(content.thinking.steps ?? []).slice(0,32)};
  const bytes=()=>encoder.encode(JSON.stringify(content)).byteLength;
  if(bytes()<=maxSavedBytes)return content;
  const history=content.thinking;
  if(history?.activity?.length){
    delete history.reasoning;
    delete history.steps;
  }
  if(bytes()>maxSavedBytes && content.readResults)delete content.readResults;
  if(bytes()>maxSavedBytes && history?.activity?.length){
    history.activity=history.activity.map(row=>row.type==='tool' && row.detail?.length>80 ?
      {...row,detail:row.detail.slice(0,79).toWellFormed()+'…'} : row);
    history.excerpted=true;
  }
  while(bytes()>maxSavedBytes && content.text?.length>1500) {
    content.text=content.text.slice(0,Math.floor(content.text.length*0.75)).toWellFormed()+'…';
  }
  if(bytes()>maxSavedBytes && content.items?.length)content.items=content.items.slice(0,5);
  if(bytes()>maxSavedBytes)throw new Error('对话记录超出保存上限。请缩短正文或减少每轮操作。');
  return content;
}

export function agentSelectionKey(ctx) {
  return 'fai.agent.conversation:'+ctx.account.id+':'+ctx.workspace.id;
}

export const agentConversationsChanged='fai:agent-conversations-changed';
const channelKey=(ctx,channel)=>agentSelectionKey(ctx)+(channel==='chat'?'':':assistant');
export async function listAgentConversationIndex(ctx,sync,channel='chat') {
  let local=[];
  try{local=JSON.parse(sessionStorage.getItem(channelKey(ctx,channel)+':list')) ?? [];}catch{}
  if(!sync)return local;
  const entries=[];
  for(let offset=0;;offset+=100){
    const page=await ctx.api(root+'?limit=100&offset='+offset+'&channel='+channel);
    entries.push(...page.items);
    if(page.items.length<100)break;
  }
  const ids=new Set(entries.map(item=>item.id));
  return [...entries,...local.filter(item=>!ids.has(item.id))]
    .sort((a,b)=>(b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

export function newAgentThread(knowledgeBase=null) {
  return {id:uid(),persisted:false,title:'',revision:0,summary:'',summaryThrough:0,
    knowledgeBaseId:knowledgeBase?.id ?? null,knowledgeBase,messages:[],pictures:[],products:[],references:[],
    input:knowledgeBase?'查知识库 ':''};
}

function rebuildReferences(thread) {
  const pictures=new Map(), products=new Map();
  for (const message of thread.messages) {
    const data=message.content ?? {};
    const generated=(data.cards ?? []).flatMap(card=>card.jobs ?? []).map(job=>job.picture).filter(Boolean);
    for (const picture of [...(data.pictures ?? []),...generated]) {
      if (!pictures.has(picture.id)) pictures.set(picture.id,picture);
    }
    for (const product of data.products ?? []) products.set(product.id,product);
  }
  const suffix=value=>Number(value.ref?.match(/\d+$/)?.[0]) || 0;
  function ordered(values,prefix) {
    const list=[...values].sort((a,b)=>suffix(a)-suffix(b));
    let highest=Math.max(0,...list.map(suffix));
    const seen=new Set();
    return list.map(value=>{
      const ref=value.ref && !seen.has(value.ref)?value.ref:prefix+(++highest);
      seen.add(ref);
      return {...value,ref};
    });
  }
  thread.pictures=ordered(pictures.values(),'图');
  thread.products=ordered(products.values(),'商品');
  return thread;
}

export function createAgentStore(ctx,remember,sync=true,channel='chat') {
  const key=channelKey(ctx,channel);
  const notify=()=>globalThis.window?.dispatchEvent(new CustomEvent(agentConversationsChanged,{detail:key}));
  const endpoint=thread=>root+'/'+encodeURIComponent(thread.id);
  let session;
  try {session=globalThis.sessionStorage;} catch {}
  const read=(name,fallback)=>{try{return JSON.parse(session?.getItem(name)) ?? fallback;}catch{return fallback;}};
  const tabKey=id=>key+':tab:'+id;
  const draftKey=id=>key+':input:'+id;
  const progressKey=id=>key+':progress:'+id;
  function bufferProgress(thread,message,progress) {
    if(!remember || !session)return;
    try {session.setItem(progressKey(thread.id),JSON.stringify({
      requestId:message.requestId,turnId:message.content.turnId,progress:boundedAgentContent(progress),
    }));} catch {}
  }
  function mergeProgress(thread) {
    const saved=read(progressKey(thread.id),null);
    if(!saved)return;
    const message=thread.messages.find(item=>item.requestId===saved.requestId);
    const pending=message?.content.status==='running' ||
      (message?.content.status==='stopped' && message.content.creditPending && saved.progress?.status==='stopped');
    if(pending && saved.turnId===message.content.turnId &&
        saved.progress?.progressAt>(message.content.progressAt ?? 0)) {
      message.content={...message.content,...saved.progress};
    }
  }
  const indexKey=key+':list';
  let selectedId;
  const remote=thread=>remember && sync && !thread.local;
  async function sendWithRetry(url,method,body) {
    try {return await ctx.api(url,{method,body});}
    catch(error) {
      if(error.status || error.name==='AbortError' || !ctx.active())throw error;
      return ctx.api(url,{method,body:method==='PATCH'?{...body,allowReplay:true}:body});
    }
  }
  function saveTab(thread){
    if(!remember || !session)return;
    const entry={id:thread.id,projectId:thread.projectId ?? null,archived:Boolean(thread.archived),pinned:Boolean(thread.pinned),
      updatedAt:new Date().toISOString(),draftOnly:!thread.messages.length,title:thread.title || thread.messages.find(m=>m.role==='user')?.content.text?.slice(0,60) || '未命名对话'};
    session.setItem(tabKey(thread.id),JSON.stringify(thread));
    const list=read(indexKey,[]).filter(item=>item.id!==thread.id);
    if(thread.messages.length || thread.input)list.unshift(entry);
    session.setItem(indexKey,JSON.stringify(list));
  }
  function saveInput(thread,value){
    thread.input=value;
    if(!remember || !session)return;
    if(value)session.setItem(draftKey(thread.id),value);
    else session.removeItem(draftKey(thread.id));
    if(!thread.persisted && !thread.messages.length)saveTab(thread);
  }
  function select(thread){
    thread.channel=channel;
    selectedId=thread.id;
    if(remember){
      if(!sync)thread.local=true;
      session?.setItem(key,thread.id);
    }else if(thread.messages.length)privateThreads.set(key,thread);
    else privateThreads.delete(key);
    return thread;
  }
  function changed(thread){
    if(remember && !remote(thread))saveTab(thread);
    else if(!remember && thread.id===selectedId)privateThreads.set(key,thread);
  }
  function migrateTab(){
    const legacy='fai.agent.home.v1:'+ctx.account.id+':'+ctx.workspace.id;
    if(!remember){
      const scope=agentSelectionKey(ctx);
      if(session)for(const item of Object.keys(session))if(item===scope || item.startsWith(scope+':') || item===legacy || item===legacy+':history')session.removeItem(item);
      return;
    }
    if(!session?.getItem(legacy) && !session?.getItem(legacy+':history'))return;
    const archive=read(legacy+':history',[]);
    const current=read(legacy,null);
    const records=[...(Array.isArray(archive)?archive:[])].reverse().concat([current]);
    for(const [i,old] of records.entries()){
      if(!Array.isArray(old?.messages) || (!old.messages.length && !old.input))continue;
      const thread=newAgentThread(old.knowledgeBase);
      // A stable local identifier also makes a partially completed import safe to repeat.
      thread.id='legacy-'+i;thread.local=true;thread.input=old.input ?? '';
      thread.messages=old.messages.map(({role,...content},j)=>({role,content,requestId:uid(),sequence:j+1,revision:0}));
      thread.references=Array.isArray(old.references)?old.references.filter(r=>r?.kind && r.id):[];
      const pictureFor=image=>{
        if(!image?.id)return null;
        let picture=thread.pictures.find(p=>p.id===image.id);
        if(!picture){picture={id:image.id,name:image.name,ref:'图'+(thread.pictures.length+1),source:'素材库'};thread.pictures.push(picture);}
        return picture;
      };
      const attached=pictureFor(old.attachment);
      if(attached && !thread.references.some(r=>r.kind==='image' && r.id===attached.id))thread.references.push({kind:'image',...attached,picture:attached});
      for(const product of old.products ?? [])if(product?.id)thread.products.push({...product,ref:'商品'+(thread.products.length+1)});
      const operation=old.cover ?? old.draft;
      if(operation){
        const picture=pictureFor(operation.image);
        const shortcut=old.cover?{name:'resize_image',width:operation.width,height:operation.height}:{name:'create_listing_draft',title:operation.title ?? ''};
        const ready=picture && (old.cover || shortcut.title);
        const id=operation.id ?? uid();
        const args=old.cover?{image:picture?.ref,width:shortcut.width,height:shortcut.height}:{image:picture?.ref,title:shortcut.title};
        const cards=ready?[{id,callId:id,name:shortcut.name,args,image:picture,product:operation.product,status:'pending'}]:[];
        const text=ready?'请在下方卡片确认。':shortcut.name==='create_listing_draft' && !shortcut.title?'这份商品草稿叫什么名字？':'请选择一张商品主图。';
        thread.messages.push({role:'assistant',requestId:uid(),sequence:thread.messages.length+1,revision:0,
          content:{text,cards,status:'complete',shortcut:{...shortcut,selected:Boolean(ready),choices:old.images ?? null}}});
      }
      saveTab(thread);
      if(old===current && (!session.getItem(key) || (!sync && !read(tabKey(session.getItem(key)),null))))session.setItem(key,thread.id);
    }
    session.removeItem(legacy);session.removeItem(legacy+':history');notify();
  }
  if(channel==='chat' || !remember)migrateTab();
  if(remember)privateThreads.delete(key);
  const list=async()=>remember ? listAgentConversationIndex(ctx,sync,channel) : [];
  async function load(id){
    const local=read(tabKey(id),null);
    if(!remember || (!sync && !local))throw Object.assign(new Error('当前历史记录设置下无法加载这个对话。'),{status:404});
    let thread;
    if(local && (!sync || local.local || !local.persisted)){
      thread={...newAgentThread(),...local};
    }else{
      const {conversation,items}=await ctx.api(root+'/'+encodeURIComponent(id));
      // The service bounds a conversation at 1000 messages and each page at 200.
      let before=items[0]?.sequence;
      while(before>1){
        const page=await ctx.api(root+'/'+encodeURIComponent(id)+'?before='+before);
        if(!page.items.length || page.items[0].sequence>=before)break;
        items.unshift(...page.items);before=items[0].sequence;
      }
      thread=rebuildReferences({...newAgentThread(),...conversation,persisted:true,messages:items});
    }
    if(thread.channel && thread.channel!==channel)throw Object.assign(new Error('此对话属于其他入口。'),{status:404});
    thread.input=session?.getItem(draftKey(id)) ?? thread.input;
    mergeProgress(thread);
    return select(thread);
  }
  async function initial(){
    if(!remember)return select(privateThreads.get(key) ?? newAgentThread());
    const id=session?.getItem(key);
    if(id && id!=='new' && (sync || read(tabKey(id),null))){
      try{return await load(id);}catch(error){if(error.status!==404)throw error;}
    }
    return select(newAgentThread());
  }
  async function append(thread,role,content,requestId=uid()){
    let entry;
    if(remote(thread)){
      if(!thread.persisted){
        const created=await sendWithRetry(root,'POST',{id:thread.id,channel,...(thread.projectId?{projectId:thread.projectId}:{}),title:Array.from(content.text?.trim() || '未命名对话').slice(0,60).join(''),
          ...(thread.knowledgeBaseId?{knowledgeBaseId:thread.knowledgeBaseId}:{})});
        Object.assign(thread,created,{persisted:true});
        session?.removeItem(tabKey(thread.id));
        if(session)session.setItem(indexKey,JSON.stringify(read(indexKey,[]).filter(item=>item.id!==thread.id)));
      }
      entry=await sendWithRetry(endpoint(thread)+'/messages','POST',{requestId,role,content:boundedAgentContent(content)});
    }else{
      entry={requestId,role,content:boundedAgentContent(content),sequence:(thread.messages.at(-1)?.sequence ?? 0)+1,revision:0};
    }
    const exists=thread.messages.find(m=>m.requestId===requestId);
    if(exists)return exists;
    thread.messages.push(entry);changed(thread);
    if(remember && role==='user')notify();
    return entry;
  }
  async function patch(thread,entry,content){
    const body={revision:entry.revision,content:boundedAgentContent(content)};
    const updated=remote(thread)?await sendWithRetry(endpoint(thread)+'/messages/'+encodeURIComponent(entry.requestId),'PATCH',body):
      {...entry,content:body.content,revision:entry.revision+1};
    Object.assign(entry,updated);
    const pending=entry.content.status==='running' || (entry.content.status==='stopped' && entry.content.creditPending);
    if(!pending && read(progressKey(thread.id),null)?.requestId===entry.requestId)
      session?.removeItem(progressKey(thread.id));
    changed(thread);return entry;
  }
  async function summarize(thread){
    const current=remote(thread)?(await ctx.api(endpoint(thread))).conversation:thread;
    const older=thread.messages.slice(0,-20).filter(m=>m.sequence>current.summaryThrough);
    const pending=older.findIndex(m=>m.content.status==='running');
    if(pending>=0)older.splice(pending);
    if(!older.length)return;
    const summary=summarizeMessages(current.summary,older);
    if(!summary)return;
    const data={summary,summaryThrough:older.at(-1).sequence};
    if(remote(thread)){
      Object.assign(thread,await ctx.api(endpoint(thread),{method:'PATCH',body:{revision:current.revision,...data}}));
    }else {Object.assign(thread,data);changed(thread);}
  }
  async function updateThread(thread,patch,references=thread.references){
    if(remote(thread) && thread.persisted){
      const {conversation}=await ctx.api(endpoint(thread));
      Object.assign(thread,await ctx.api(endpoint(thread),{method:'PATCH',body:{revision:conversation.revision,...patch}}));
    }else Object.assign(thread,patch);
    thread.references=references;changed(thread);
    if(remember)notify();
  }
  async function remove(thread){
    if(remote(thread) && thread.persisted)await ctx.api(endpoint(thread),{method:'DELETE'});
    if(session){
      session.removeItem(tabKey(thread.id));session.removeItem(draftKey(thread.id));session.removeItem(progressKey(thread.id));session.removeItem(agentSelectionKey(ctx)+':queue:'+thread.id);
      session.setItem(indexKey,JSON.stringify(read(indexKey,[]).filter(item=>item.id!==thread.id)));
    }
    if(thread.id===selectedId)privateThreads.delete(key);
    if(remember)notify();
  }
  return {remove,updateThread,list,load,initial,append,patch,select,summarize,saveInput,bufferProgress,remember};
}

export function summarizeMessages(previous,messages) {
  return [previous,...messages.filter(m=>m.content.text?.trim()).map(m=>
    (m.role==='user'?'用户':m.role==='tool'?'工具结果':'助手')+'：'+Array.from(m.content.text).slice(0,320).join(''))]
    .filter(Boolean).join('\n').slice(-3400).toWellFormed();
}
