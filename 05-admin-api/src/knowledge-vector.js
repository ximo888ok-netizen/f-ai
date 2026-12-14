import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { rows } from './db.js';
export const engine='bge-small-zh-v1.5-int8-b9837c19-v1';
let worker=null,ready=false,active=null,blockedUntil=0,available=false;
const queue=[],pending=new Map(),cache=new Map();
export const configured=()=>!!process.env.FAI_KB_ENCODER;
export const vectorLive=()=>ready && available;
export const vectorState=()=>!configured()?'keyword':vectorLive()?'hybrid':'fallback';
function pump(){
  if(!worker||!ready||active||!queue.length)return;
  active=queue.shift();
  active.timeout=setTimeout(()=>fail(worker),active.background?10500:2200);
  worker.stdin.write(JSON.stringify(active.texts)+'\n');
}
function fail(proc){
  if(!proc||proc!==worker)return;
  worker=null; ready=false;blockedUntil=Date.now()+10000;
  clearTimeout(proc.startup);
  if(active){clearTimeout(active.timeout);active.done(null);active=null;}
  for(const job of queue.splice(0))job.done(null);
  proc.kill();
}
function start(){
  if(worker||!configured()||blockedUntil>Date.now())return;
  const proc=spawn('/usr/bin/python3',['-I','-B',fileURLToPath(new URL('./knowledge-encoder.py',import.meta.url)),process.env.FAI_KB_ENCODER],
    {stdio:['pipe','pipe','ignore'],env:{LANG:'C.UTF-8',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1',TOKENIZERS_PARALLELISM:'false'},windowsHide:true});
  worker=proc;
  proc.startup=setTimeout(()=>fail(proc),13000);
  for(const stream of [proc,proc.stdin,proc.stdout])stream.on('error',()=>fail(proc));
  proc.once('exit',()=>fail(proc));
  createInterface({input:proc.stdout}).on('line',line=>{
    if(worker!==proc)return;
    if(!ready && line==='READY'){ready=true;clearTimeout(proc.startup);pump();return;}
    let data;
    try{data=JSON.parse(line);}catch{}
    if(!active||!Array.isArray(data)||data.length!==active.texts.length||!data.every(v=>Array.isArray(v)&&v.length===512&&v.every(Number.isFinite)))return fail(proc);
    clearTimeout(active.timeout);const job=active;active=null;job.done(data);pump();
  });
}
function encode(texts,background=false){
  start();
  if(!worker||queue.length>=28||(!background&&!ready))return Promise.resolve(null);
  return new Promise(resolve=>{
    const job={texts,background,done:result=>{clearTimeout(job.expiry);resolve(result);}};
    job.expiry=setTimeout(()=>{
      const i=queue.indexOf(job);if(i!==-1){queue.splice(i,1);resolve(null);}
    },background?15000:740);
    queue.push(job);pump();
  });
}
export async function queryVector(query,workspaceId){
  if(!vectorLive()||query.length<2)return null;
  const key=createHash('sha256').update(workspaceId+'\n'+query).digest('hex');
  const last=cache.get(key);
  if(last&&last.until>Date.now())return last.value;
  if(pending.has(key))return pending.get(key);
  const task=encode(['为这个句子生成表示以用于检索相关文章：'+query]).then(data=>{
    if(!data)return null;
    if(cache.size>=256)cache.delete(cache.keys().next().value);
    cache.set(key,{value:data[0],until:Date.now()+60000});
    return data[0];
  }).finally(()=>pending.delete(key));
  pending.set(key,task);return task;
}
// The encoder is shared by this process. Vector support is database-specific.
export async function supportsVectors(db){
  if(!configured())return false;
  return (await rows(db,"SELECT 1 FROM pg_extension WHERE extname='vector' AND to_regtype('vector') IS NOT NULL")).length>0;
}
export async function openIndex(db){
  if(!configured())return false;
  try{
    if(!await supportsVectors(db))return false;
    start();
    if(!ready&&!(await encode(['文档检索'],true)))return false;
    available=true;
    return true;
  }catch{return false;}
}
const split=(name,content)=>{
  const pts=Array.from(content),out=[];
  for(let start=0;start<pts.length;start+=320){
    out.push(Array.from(name).slice(0,75).join('')+'\n'+pts.slice(start,start+380).join(''));
    if(start+380>=pts.length)break;
  }
  return out;
};
// The local encoder receives text over stdin only. No model API, persistent queue or text logging.
// Transactional inserts must still refer to the same visible revision after inference.
export async function indexBatch(db,shared=true){
  const usable=vectorLive()?await supportsVectors(db):await openIndex(db);
  if(!usable)return -1;
  const work=await rows(db,`SELECT d.workspace_id,d.id,d.name,d.revision,c.ordinal,c.content
    FROM documents d JOIN document_chunks c ON c.document_id=d.id
    WHERE d.publication='published' AND (d.expires_at IS NULL OR d.expires_at>now())
    ${shared?'AND NOT EXISTS (SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id=d.workspace_id)':''}
    AND NOT EXISTS(SELECT 1 FROM knowledge_passages v WHERE v.document_id=d.id AND v.ordinal=c.ordinal
      AND v.part=0 AND v.revision=d.revision AND v.engine=$1)
    ORDER BY c.ordinal,d.updated_at,d.id LIMIT 6`,[engine]);
  if(!work.length)return 0;
  const segments=work.map(r=>split(r.name,r.content));
  const flat=segments.flat(),vectors=[];
  for(let i=0;i<flat.length;i+=4){
    const batch=await encode(flat.slice(i,i+4),true);
    if(!batch)return -1;
    vectors.push(...batch);
  }
  await db.transaction(async tx=>{
    for(let i=0;i<work.length;i++){
      const r=work[i],values=vectors.splice(0,segments[i].length);
      const keys=[r.workspace_id,r.id,r.revision,r.ordinal];
      const [ok]=await rows(tx,`SELECT d.id FROM documents d JOIN document_chunks c ON c.document_id=d.id
        WHERE d.workspace_id=$1 AND d.id=$2 AND d.revision=$3 AND c.ordinal=$4
        AND d.publication='published' AND (d.expires_at IS NULL OR d.expires_at>now())
        ${shared?'AND NOT EXISTS(SELECT 1 FROM workspace_database_routes WHERE workspace_id=$1)':''}
        FOR SHARE OF d`,keys);
      if(!ok)continue;
      await tx.query(`INSERT INTO knowledge_passages(workspace_id,document_id,revision,ordinal,part,engine,embedding)
        SELECT $1,$2,$3,$4,(n-1)::integer,$5,vec::real[] FROM unnest($6::text[]) WITH ORDINALITY AS t(vec,n)
        ON CONFLICT(document_id,ordinal,part) DO UPDATE SET engine=excluded.engine,embedding=excluded.embedding,revision=excluded.revision`,
        [...keys,engine,values.map(v=>'{'+v.map(n=>n.toFixed(6)).join(',')+'}')]);
    }
  });
  return work.length;
}
export function startIndexing(groups,log){
  if(!configured()||!groups.length)return async()=>{};
  let stopped=false,timer,job,lastError=0;
  const run=async()=>{
    let more=false;
    for(const g of groups){
      if(stopped)break;
      try{
        const db=g.resolveDatabase?await g.resolveDatabase():g.db;
        if(!db)continue;
        const count=await indexBatch(db,!g.resolveDatabase);
        if(count<0)throw Error();
        if(count>0)more=true;
      }catch{
        if(Date.now()-lastError>60000){lastError=Date.now();log.warn('Knowledge indexing delayed. Keyword search remains active.');}
      }
    }
    if(!stopped)timer=setTimeout(()=>{job=run();},more?120:5200);
  };
  job=run();
  return async()=>{stopped=true;clearTimeout(timer);fail(worker);await job;fail(worker);cache.clear();};
}
export function stopIndex(){fail(worker);cache.clear();}
