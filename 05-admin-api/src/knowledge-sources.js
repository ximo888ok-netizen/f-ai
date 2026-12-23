import { randomUUID, createHash } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, route, text, uuid } from './http.js';
import { lockKnowledgeBase } from './knowledge-categories.js';
import { createKnowledgeDocument } from './workspace.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { normalizedPrincipals } from './knowledge-access-policy.js';
import { parseKnowledgeFile } from './knowledge-ingest.js';
import { readKnowledgeCopy } from './cloud-assets.js';
import { requireConnection } from './merchant-connections.js';
import { checkAgentFile, checkAgentText } from './agent-file-policy.js';

const root='/v1/knowledge/sources';
const tags=['Knowledge sources'];
const meta={manager:true,tags};
const mismatch=()=>new ApiError(409,'SOURCE_STALE','同步游标或来源版本已变化，请读取最新状态。');
const fields='id,base_id AS "baseId",name,kind,cursor::text AS cursor,updated_at AS "updatedAt"';
const item=object({key:text(160),version:integer(1,Number.MAX_SAFE_INTEGER),name:text(200),content:text(200000),
  deleted:bool,url:text(1024),connector:text(40),assetId:uuid,
  principals:array(text(100),128)},['key','version']);
const fingerprint=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

function pageUrl(link){
  try{
    const url=new URL(link);
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error();
    return url.href;
  }catch{throw invalid('网页来源需要不带凭据、查询参数和片段的 HTTPS 链接。');}
}

async function prepare(db,request,source,change,bindings,prefs){
  const {workspaceId,accountId}=request.context;
  const {key,version,deleted}=change;
  const reference={key,version};
  if(!key.trim())throw invalid('来源标识不能为空。');
  if(deleted)return {...reference,digest:fingerprint([key,version,'deleted'])};
  let {content,name}=change;
  let segments;
  const locator={kind:source.kind,version};
  let principals=normalizedPrincipals(change.principals??['user:'+accountId]);
  // Reuse the existing verified inbox / per-account backup. Never fetch an
  // arbitrary URL supplied by a user or infer permissions from imported text.
  if(source.kind==='feishu'){
    const binding=bindings.feishu.get(change.connector);
    if(!binding || binding.workspaceId!==workspaceId.toLowerCase())throw notFound('Feishu connector');
    await requireConnection(db,workspaceId,'feishu',binding.id);
    const message=await row(db,`SELECT content FROM feishu_messages WHERE workspace_id=$1 AND connector_id=$2
      AND event_id=$3 AND binding_hash=$4`,[workspaceId,binding.id,key,binding.fingerprint]);
    if(!message)throw notFound('Feishu message');
    name=name??'飞书消息';
    content=message.content;
    principals=['user:'+accountId];
  }else if(source.kind==='webdav'){
    if(!change.assetId||change.assetId.toLowerCase()!==key)throw invalid('请指定本人的网盘备份标识。');
    const copy=await readKnowledgeCopy(db,bindings.cloudAssets,[workspaceId,accountId,key]);
    name=copy.name;
    try{checkAgentFile(prefs,name);}catch{throw invalid('该文件不允许导入。');}
    ({segments,content}=await parseKnowledgeFile(name,copy.bytes));
    principals=['user:'+accountId];
  }else if(source.kind==='web')locator.url=pageUrl(change.url);
  if(!name?.trim()||name.length>200||!content?.trim()||content.length>200000)throw invalid('请提供标题与 20 万字符以内的完整正文。');
  try{checkAgentText({},name+'\n'+content);}catch{throw invalid('同步资料包含敏感信息，请先脱敏。');}
  const data={name,content,segments:(segments??[{text:content}]).map(s=>({text:s.text,source:{...s.source,...locator}})),
    publication:'draft',classification:'internal',sourceAccess:principals};
  return {...reference,data,digest:fingerprint(data)};
}

async function applyChange(tx,request,source,change) {
  const {workspaceId}=request.context;
  const {key,version,digest,data}=change;
  const ids=[workspaceId,source.id,key];
  const current=await row(tx,`SELECT document_id,version,digest FROM knowledge_source_items
    WHERE workspace_id=$1 AND source_id=$2 AND external_id=$3 FOR UPDATE`,ids);
  if(current && Number(current.version)>=version){
    if(Number(current.version)===version&&current.digest===digest)return {key,state:'unchanged',documentId:current.document_id};
    throw mismatch();
  }
  // Each source revision creates a new review draft. Remove the previous
  // version and its dependent passages atomically, including on deletion.
  if(current?.document_id){
    await tx.query('DELETE FROM documents WHERE workspace_id=$1 AND base_id=$2 AND id=$3',
      [workspaceId,source.baseId,current.document_id]);
    await auditWorkspaceResource(tx,request,'knowledge-source.retired',current.document_id,{sourceId:source.id});
  }
  const doc=data?await createKnowledgeDocument(tx,request,source.baseId,data):null;
  await tx.query(`INSERT INTO knowledge_source_items(workspace_id,source_id,external_id,document_id,version,digest)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,source_id,external_id) DO UPDATE
    SET document_id=excluded.document_id,version=excluded.version,digest=excluded.digest`,[...ids,doc?.id??null,version,digest]);
  return {key,state:doc?'draft':'deleted',documentId:doc?.id??null};
}

export function registerKnowledgeSources(app,db,bindings) {
  route(app,'GET',root,{...meta,summary:'List the current manager’s source cursors'},async request=>({items:await rows(db,
    `SELECT ${fields} FROM knowledge_sources WHERE workspace_id=$1 AND created_by=$2 ORDER BY updated_at DESC LIMIT 100`,
    [request.context.workspaceId,request.context.accountId])}));
  route(app,'POST',root,{...meta,summary:'Configure a source in an existing knowledge base',
    body:object({baseId:uuid,name:text(120),kind:choice('web','drive','feed','webdav','feishu')})},async(request,reply)=>{
    const {workspaceId,accountId}=request.context;
    const {baseId,name,kind}=request.body;
    if(!name.trim())throw invalid('请输入来源名称。');
    const result=await db.transaction(async tx=>{
      await lockKnowledgeBase(tx,workspaceId,baseId);
      const source=await row(tx,`INSERT INTO knowledge_sources(workspace_id,base_id,id,name,kind,created_by)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING ${fields}`,[workspaceId,baseId,randomUUID(),name.trim(),kind,accountId]);
      await auditWorkspaceResource(tx,request,'knowledge-source.created',source.id,{baseId,kind});
      return source;
    });
    reply.code(201);
    return result;
  });
  route(app,'POST',root+'/:id/sync',{...meta,params:object({id:uuid}),accountRateLimit:10,
    summary:'Apply ordered source updates, permission changes or deletion tombstones as a single batch',
    body:object({cursor:{type:'string',pattern:'^(0|[1-9][0-9]{0,15})$'},changes:array(item,20,1)})},async request=>{
    const {workspaceId,accountId}=request.context;
    const ids=[workspaceId,accountId,request.params.id];
    const {changes,cursor}=request.body;
    const find=`SELECT ${fields} FROM knowledge_sources WHERE workspace_id=$1 AND created_by=$2 AND id=$3`;
    const source=await row(db,find,ids);
    if(!source)throw notFound('Source');
    if(source.cursor!==cursor)throw mismatch();
    if(new Set(changes.map(change=>change.key)).size!==changes.length)throw invalid('同一批次包含重复来源。');
    const prefs=await row(db,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2',ids.slice(0,2));
    const prepared=[];
    for(const change of changes)prepared.push(await prepare(db,request,source,change,bindings,prefs?.preferences));
    return db.transaction(async tx=>{
      await lockKnowledgeBase(tx,workspaceId,source.baseId);
      const locked=await row(tx,find+' FOR UPDATE',ids);
      if(!locked||locked.cursor!==cursor)throw mismatch();
      const items=[];
      for(const change of prepared)items.push(await applyChange(tx,request,source,change));
      const updated=await row(tx,`UPDATE knowledge_sources SET cursor=cursor+1,updated_at=now()
        WHERE workspace_id=$1 AND created_by=$2 AND id=$3 RETURNING cursor::text AS cursor`,ids);
      await auditWorkspaceResource(tx,request,'knowledge-source.synced',source.id,{count:items.length,cursor:updated.cursor});
      return {...updated,items};
    });
  });
}
