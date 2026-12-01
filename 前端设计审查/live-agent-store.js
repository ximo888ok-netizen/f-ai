const root='/v1/agent/conversations';
const privateThreads=new Map();
const encoder=new TextEncoder();
const maxSavedBytes=62*1024;

export function boundedAgentContent(value) {
  const content={...value};
  if(typeof content.text==='string')content.text=content.text.slice(0,24000).toWellFormed();
  if(content.thinking) content.thinking={...content.thinking,reasoning:content.thinking.reasoning?.slice(0,4000).toWellFormed(),
    steps:(content.thinking.steps ?? []).slice(0,16)};
  const bytes=()=>encoder.encode(JSON.stringify(content)).byteLength;
  if(bytes()<=maxSavedBytes)return content;
  if(content.thinking)content.thinking={...content.thinking,reasoning:''};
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

export function newAgentThread(knowledgeBase=null) {
  return {id:crypto.randomUUID(),persisted:false,title:'',revision:0,summary:'',summaryThrough:0,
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

export function createAgentStore(ctx,remember) {
  const key=agentSelectionKey(ctx);
  const endpoint=thread=>root+'/'+encodeURIComponent(thread.id);
  async function postOnceMore(url,body) {
    const options={method:'POST',body};
    try {return await ctx.api(url,options);}
    catch(error) {
      if(error.status || error.name==='AbortError' || !ctx.active())throw error;
      return ctx.api(url,options);
    }
  }
  const browserStorage=()=>{
    try {return globalThis.sessionStorage;} catch {return null;}
  };
  const session=browserStorage();
  let selectedId;
  const recall=()=>{
    try {return session?.getItem(key);} catch {return null;}
  };
  function select(thread) {
    selectedId=thread.id;
    if (remember) {
      try {session?.setItem(key,thread.persisted?thread.id:'new');} catch {}
    } else {
      if (thread.messages.length) privateThreads.set(key,thread);
      else privateThreads.delete(key);
    }
    return thread;
  }
  if (remember) privateThreads.delete(key);
  else {
    try {session?.removeItem(key);} catch {}
  }

  async function list() {
    return remember?(await ctx.api(root+'?limit=30')).items:[];
  }

  async function load(id) {
    const {conversation,items}=await ctx.api(root+'/'+encodeURIComponent(id));
    const thread=rebuildReferences({...newAgentThread(),...conversation,persisted:true,messages:items});
    return select(thread);
  }

  async function initial() {
    if (!remember) return select(privateThreads.get(key) ?? newAgentThread());
    const choice=recall();
    if (choice==='new') return select(newAgentThread());
    const entries=await list();
    const stored=entries.find(entry=>entry.id===choice) ?? entries[0];
    if (!stored) return select(newAgentThread());
    try {return await load(stored.id);} catch (error) {
      if (error.status!==404) throw error;
      return select(newAgentThread());
    }
  }

  async function ensure(thread,title) {
    if (thread.persisted || !remember) return;
    const created=await postOnceMore(root,{
      id:thread.id,title:Array.from(title.trim()).slice(0,60).join('') || '未命名对话',
      ...(thread.knowledgeBaseId?{knowledgeBaseId:thread.knowledgeBaseId}:{}),
    });
    Object.assign(thread,created,{persisted:true});
    if(selectedId===thread.id)select(thread);
  }

  async function append(thread,role,content,requestId=crypto.randomUUID()) {
    let entry;
    if (remember) {
      await ensure(thread,typeof content.text==='string'?content.text:'');
      entry=await postOnceMore(endpoint(thread)+'/messages',{requestId,role,content:boundedAgentContent(content)});
    } else {
      entry={requestId,role,content,sequence:(thread.messages.at(-1)?.sequence ?? 0)+1,revision:0};
    }
    if (!thread.messages.some(message=>message.requestId===entry.requestId)) thread.messages.push(entry);
    if(selectedId===thread.id)select(thread);
    return thread.messages.find(message=>message.requestId===entry.requestId);
  }

  async function patch(thread,entry,content) {
    const options={method:'PATCH',body:{revision:entry.revision,content:boundedAgentContent(content)}};
    const updated=remember?await ctx.api(endpoint(thread)+'/messages/'+encodeURIComponent(entry.requestId),options):
      {...entry,content,revision:entry.revision+1};
    Object.assign(entry,updated);
    if(selectedId===thread.id)select(thread);
    return entry;
  }

  async function summarize(thread) {
    if (!remember || !thread.persisted) return;
    const latest=await ctx.api(endpoint(thread));
    const current=latest.conversation;
    const older=latest.items.slice(0,-20).filter(message=>message.sequence>current.summaryThrough);
    if (older.length<11) return;
    const summary=[
      current.summary || '',
      ...older.flatMap(message=>{
        if (message.content.status==='running') return [];
        const fragment=Array.from(message.content.text ?? '').slice(0,320).join('');
        return fragment?[(message.role==='user'?'用户':message.role==='tool'?'工具结果':'助手')+'：'+fragment]:[];
      }),
    ].join('\n').slice(-3400);
    if (!summary.trim()) return;
    const saved=await ctx.api(endpoint(thread),{method:'PATCH',body:{
      revision:current.revision,summary,summaryThrough:older.at(-1).sequence,
    }});
    Object.assign(thread,saved);
  }

  return {list,load,initial,append,patch,select,summarize,remember};
}
