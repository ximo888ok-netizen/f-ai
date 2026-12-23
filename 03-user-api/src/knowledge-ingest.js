import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { row, rows } from './db.js';
import { ApiError, array, invalid, integer, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { customerScope } from './contracts.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { checkAgentFile, checkAgentText } from './agent-file-policy.js';
import { lockKnowledgeBase } from './knowledge-categories.js';

export { imageFingerprint } from './knowledge-ingest-media.js';
export { processKnowledgeIngest } from './knowledge-ingest-worker.js';

const maxBytes=32*1024*1024;
const partSize=512*1024;
const base='/v1/knowledge/bases/:id/imports';
const path='/v1/knowledge/imports/:id';
const params=object({id:uuid});
const common={tags:['Knowledge'],manager:true,params};
const conflict=message=>new ApiError(409,'KNOWLEDGE_IMPORT_CONFLICT',message);
const file=object({
  name:text(160),size:integer(1,maxBytes),sha256:{type:'string',pattern:'^[0-9a-fA-F]{64}$'},category:text(100),customerScope,
},['name','size']);
const fields='id,name,byte_count AS size,state,base_id AS "baseId",created_at AS "createdAt",expires_at AS "expiresAt",'+
  'attempts,error_code AS "errorCode",documents,warnings';
const errorCodes=new Set(['OCR_UNAVAILABLE','OCR_BUSY','TEXT_LIMIT','TABLE_LIMIT','PAGE_LIMIT','INVALID_TABLE','EMPTY',
  'INVALID_TIMELINE','ASR_UNAVAILABLE','ASR_FAILED','UNSUPPORTED','INVALID_CONTENT']);
function checkName(name) {
  if(typeof name!=='string'||name.length>160||/[\\/:<>?"*|\x00-\x1f]/u.test(name) ||
     !/^.+\.(?:txt|md|markdown|csv|tsv|docx|xlsx|pdf|png|jpe?g|srt|vtt|wav)$/iu.test(name)){
    throw invalid('请提供有效的文件名和受支持的扩展名。');
  }
}

let activeReaders=0;
// Parse outside the transaction. The cap is shared by imports and connected sources.
export async function parseKnowledgeFile(name,bytes){
  checkName(name);
  if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>maxBytes)throw invalid('文件大小应在 1 字节至 32 MiB 内。');
  if(activeReaders>=2)throw new ApiError(503,'IMPORT_BUSY','已有文件正在解析，请稍后再试。');
  const data=Uint8Array.from(bytes);
  const worker=new Worker(new URL('./knowledge-ingest-parser.js',import.meta.url),{
    workerData:{knowledgeIngest:true,name,bytes:data},transferList:[data.buffer],
    resourceLimits:{maxOldGenerationSizeMb:192,maxYoungGenerationSizeMb:24},execArgv:[],
    stdout:true,stderr:true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  activeReaders++;
  let timer;
  try{
    return await new Promise((resolve,reject)=>{
      const stop=code=>reject(new ApiError(422,code,'未能完整解析文件，请检查文件内容或服务配置。'));
      timer=setTimeout(()=>stop('IMPORT_TIMEOUT'),120000);
      worker.once('message',message=>{
        if(message.result)return resolve(message.result);
        stop(errorCodes.has(message.error)?message.error:'INVALID_CONTENT');
      });
      worker.once('error',()=>stop('INVALID_CONTENT'));
      worker.once('exit',()=>stop('INVALID_CONTENT'));
    });
  }finally{
    clearTimeout(timer);
    try{await worker.terminate();}finally{activeReaders--;}
  }
}

function status(job,parts=[]){
  return {...job,partSize,partCount:Math.ceil(job.size/partSize),received:parts};
}

async function readJob(tx,request,lock=false){
  const {workspaceId,accountId}=request.context;
  const job=await row(tx,'SELECT '+fields+' FROM knowledge_ingest_jobs WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND expires_at>now()'+(lock?' FOR UPDATE':''),
    [workspaceId,accountId,request.params.id]);
  if(!job)throw notFound('Import');
  return job;
}

async function received(db,workspace,id){
  const parts=await rows(db,'SELECT part FROM knowledge_ingest_parts WHERE workspace_id=$1 AND job_id=$2 ORDER BY part',[workspace,id]);
  return parts.map(x=>x.part);
}

export function registerKnowledgeIngest(app,db){
  route(app,'POST',base,{...common,accountRateLimit:12,body:object({files:array(file,20,1)}),
    summary:'Reserve workspace storage and open resumable draft imports'},async (request,reply)=>{
    const {workspaceId,accountId}=request.context;
    const files=request.body.files;
    const items=await db.transaction(async tx=>{
      await row(tx,'SELECT id FROM workspaces WHERE id=$1 FOR UPDATE',[workspaceId]);
      await lockKnowledgeBase(tx,workspaceId,request.params.id);
      const totals=await row(tx,"SELECT count(*)::int AS files,coalesce(sum(byte_count),0) AS bytes FROM knowledge_ingest_jobs WHERE workspace_id=$1 AND expires_at>now() AND state<>'completed'",[workspaceId]);
      if(totals.files+files.length>128 || Number(totals.bytes)+files.reduce((n,f)=>n+f.size,0)>128*1024*1024){
        throw new ApiError(409,'IMPORT_QUOTA','请完成或删除旧任务。每个空间最多暂存 128 份文件，共 128 MiB。');
      }
      const settings=await row(tx,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2',[workspaceId,accountId]);
      const created=[];
      for(const input of files){
        checkName(input.name);
        try{
          checkAgentFile(settings?.preferences,input.name);
          checkAgentText(settings?.preferences,input.name+'\n'+(input.category??''));
        }catch{throw new ApiError(403,'AGENT_FILE_DENIED','安全策略禁止导入此文件。');}
        const id=randomUUID();
        const job=await row(tx,'INSERT INTO knowledge_ingest_jobs(workspace_id,id,account_id,base_id,name,byte_count,sha256,category,customer_scope) '+
          'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING '+fields,
          [workspaceId,id,accountId,request.params.id,input.name,input.size,input.sha256?.toLowerCase()??null,input.category?.trim()??'',input.customerScope??null]);
        created.push(status(job));
        await auditWorkspaceResource(tx,request,'knowledge-import.created',id,{baseId:request.params.id,bytes:input.size});
      }
      return created;
    });
    reply.code(201);
    return {items};
  });

  route(app,'GET',base,{...common,querystring:page,summary:'List current user imports for this library'},async request=>{
    const {workspaceId,accountId}=request.context;
    const items=await rows(db,'SELECT '+fields+' FROM knowledge_ingest_jobs WHERE workspace_id=$1 AND account_id=$2 AND base_id=$3 AND expires_at>now() ORDER BY created_at DESC,id LIMIT $4 OFFSET $5',
      [workspaceId,accountId,request.params.id,...paginate(request.query)]);
    return {items};
  });

  route(app,'GET',path,{...common,summary:'Check received parts, import outcome and draft identifiers'},async request=>{
    const job=await readJob(db,request);
    return status(job,await received(db,request.context.workspaceId,job.id));
  });

  route(app,'PUT',path+'/parts/:index',{...common,params:object({id:uuid,index:integer(0,63)}),accountRateLimit:160,
    body:object({dataBase64:text(Math.ceil(partSize/3)*4)}),summary:'Upload a fixed-size part by zero-based index'},async request=>db.transaction(async tx=>{
    const job=await readJob(tx,request,true);
    if(job.state!=='uploading')throw conflict('上传已结束。');
    const {index}=request.params;
    const {dataBase64}=request.body;
    const expected=Math.min(partSize,job.size-partSize*index);
    const bytes=Buffer.from(dataBase64,'base64');
    if(expected<=0||bytes.length!==expected||bytes.toString('base64')!==dataBase64)throw invalid('分片编码或长度不符。');
    const keys=[request.context.workspaceId,job.id,index];
    const saved=await row(tx,'SELECT payload FROM knowledge_ingest_parts WHERE workspace_id=$1 AND job_id=$2 AND part=$3',keys);
    if(saved && saved.payload!==dataBase64)throw conflict('分片已存在且内容不同。请重新创建上传任务。');
    if(!saved)await tx.query('INSERT INTO knowledge_ingest_parts(workspace_id,job_id,part,payload) VALUES($1,$2,$3,$4)',[...keys,dataBase64]);
    return {id:job.id,index,received:true};
  }));

  route(app,'POST',path+'/complete',{...common,accountRateLimit:32,summary:'Queue a complete file or retry a failed parser'},async request=>db.transaction(async tx=>{
    const job=await readJob(tx,request,true);
    if(['queued','running','completed'].includes(job.state))return job;
    if(job.attempts>=4)throw conflict('解析重试次数已用完，请删除任务后重新上传。');
    const workspace=request.context.workspaceId;
    const parts=await received(tx,workspace,job.id);
    if(parts.length!==Math.ceil(job.size/partSize))throw conflict('仍有分片未上传。');
    return row(tx,"UPDATE knowledge_ingest_jobs SET state='queued',error_code=null WHERE workspace_id=$1 AND id=$2 RETURNING "+fields,[workspace,job.id]);
  }));

  route(app,'DELETE',path,{...common,summary:'Cancel import or remove its receipt, keeping completed drafts'},async (request,reply)=>{
    await db.transaction(async tx=>{
      const job=await readJob(tx,request,true);
      await tx.query('DELETE FROM knowledge_ingest_jobs WHERE workspace_id=$1 AND id=$2',[request.context.workspaceId,job.id]);
      await auditWorkspaceResource(tx,request,'knowledge-import.deleted',job.id,{priorState:job.state});
    });
    reply.code(204).send();
  });
}
