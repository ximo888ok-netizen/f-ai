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
const fields='id,base_id AS "baseId",name,kind,cursor::text AS cursor,updated_at AS "updatedAt",watch,poll_at AS "pollAt",sync_error AS "syncError"';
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
  registerWatch(app,db,bindings);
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
    if(source.watch)throw invalid('订阅来源不可手工改写，请另建来源。');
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

function registerWatch(app,db,bindings){
  route(app,'PUT',root+'/:id/watch',{...meta,params:object({id:uuid}),summary:'Opt in one verified chat or one named cloud backup to draft-only synchronization',
    body:object({enabled:bool,connector:text(40),peer:text(128),fileName:text(160)},['enabled'])},async request=>{
    const {workspaceId,accountId}=request.context;
    const params=[workspaceId,accountId,request.params.id];
    const {enabled,connector,peer,fileName}=request.body;
    return db.transaction(async tx=>{
      const source=await row(tx,'SELECT kind,watch FROM knowledge_sources WHERE workspace_id=$1 AND created_by=$2 AND id=$3 FOR UPDATE',params);
      if(!source)throw notFound('Source');
      let target=source.watch;
      if(enabled){
        if(source.kind==='feishu'){
          const binding=bindings.feishu.get(connector);
          if(!peer?.trim()||binding?.workspaceId!==workspaceId.toLowerCase())throw invalid('请选择已连接的飞书会话。');
          await requireConnection(tx,workspaceId,'feishu',binding.id);
          target={connector,peer};
        }else if(source.kind==='webdav'){
          if(!fileName?.trim()||!bindings.cloudAssets.has(workspaceId.toLowerCase()))throw invalid('请选择已连接的云端文件。');
          await requireConnection(tx,workspaceId,'webdav','workspace');
          target={fileName};
        }else throw invalid('该来源使用增量推送。');
        // A subscription owns its source namespace, never retire manually imported material.
        if(source.watch&&Object.entries(target).some(([k,v])=>source.watch[k]!==v))
          throw invalid('订阅目标不可更换，请另建来源。');
        if(!source.watch && await row(tx,'SELECT 1 FROM knowledge_source_items WHERE workspace_id=$1 AND source_id=$2 LIMIT 1',
          [workspaceId,request.params.id]))throw invalid('自动订阅需要独立的新来源。');
      }
      const saved=await row(tx,`UPDATE knowledge_sources SET watch=$4::jsonb,poll_at=CASE WHEN $5 THEN now() ELSE NULL END,
        sync_error=NULL,cursor=cursor+1,updated_at=now() WHERE workspace_id=$1 AND created_by=$2 AND id=$3 RETURNING ${fields}`,
        [...params,target?JSON.stringify(target):null,enabled]);
      await auditWorkspaceResource(tx,request,'knowledge-source.watch',request.params.id,{enabled});
      return saved;
    });
  });
}

// Watch only first-party, already connected records. A transient connection
// error is never interpreted as deletion. A changed record becomes a new draft.
async function observedChanges(db,source,bindings) {
  const {workspace_id:w,created_by:actor,watch,id}=source;
  if(source.kind==='feishu'){
    const binding=bindings.feishu?.get(watch.connector);
    if(binding?.workspaceId!==w)throw notFound('Feishu connector');
    await requireConnection(db,w,'feishu',binding.id);
    const args=[w,id,binding.id,binding.fingerprint,watch.peer];
    const missing=await rows(db,`SELECT s.external_id AS key FROM knowledge_source_items s
      WHERE s.workspace_id=$1 AND s.source_id=$2 AND s.document_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM feishu_messages f WHERE f.workspace_id=$1 AND f.connector_id=$3 AND f.binding_hash=$4
          AND f.chat_id=$5 AND f.event_id=s.external_id) ORDER BY s.external_id LIMIT 10`,args);
    const newEvents=await rows(db,`SELECT f.event_id AS key FROM feishu_messages f
      WHERE f.workspace_id=$1 AND f.connector_id=$3 AND f.binding_hash=$4 AND f.chat_id=$5
        AND NOT EXISTS(SELECT 1 FROM knowledge_source_items s WHERE s.workspace_id=$1 AND s.source_id=$2 AND s.external_id=f.event_id)
      ORDER BY f.created_at,f.event_id LIMIT 10`,args);
    return [...missing.map(m=>({...m,deleted:true})),...newEvents.map(m=>({...m,connector:binding.id}))];
  }
  const binding=bindings.cloudAssets?.get(w);
  if(!binding)throw notFound('WebDAV');
  await requireConnection(db,w,'webdav','workspace');
  const latest=await row(db,`SELECT asset_id::text AS key FROM asset_cloud_copies
    WHERE workspace_id=$1 AND account_id=$2 AND binding_hash=$3 AND name=$4 AND state='ready'
    ORDER BY created_at DESC,asset_id DESC LIMIT 1`,[w,actor,binding.fingerprint,watch.fileName]);
  const previous=await rows(db,'SELECT external_id AS key FROM knowledge_source_items WHERE workspace_id=$1 AND source_id=$2 AND document_id IS NOT NULL',[w,id]);
  const changes=previous.filter(p=>p.key!==latest?.key).map(p=>({...p,deleted:true}));
  if(latest&&!previous.some(p=>p.key===latest.key))changes.push({key:latest.key,assetId:latest.key});
  return changes;
}

export async function pollKnowledgeSource(db,bindings){
  const shared=!bindings.resolveDatabase;
  const scope=shared?'NOT EXISTS(SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id=s.workspace_id)':
    'EXISTS(SELECT 1 FROM dedicated_database_identity i WHERE i.singleton AND i.workspace_id=s.workspace_id)';
  const source=await row(db,`UPDATE knowledge_sources q SET poll_at=now()+interval '3 minutes'
    WHERE (q.workspace_id,q.id)=(SELECT s.workspace_id,s.id FROM knowledge_sources s WHERE s.watch IS NOT NULL
      AND s.poll_at<=now() AND ${scope} ORDER BY s.poll_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *,base_id AS "baseId"`);
  if(!source)return false;
  const {workspace_id:w,created_by:actor,id,cursor}=source;
  const keys=[w,id,cursor];
  const member=`SELECT m.role,w.kind FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.account_id=$2 AND m.role IN ('owner','admin') AND m.state='active'`;
  const identity=shared?db:bindings.identityDb;
  try{
    const manager=await row(identity,member,[w,actor]);
    if(!manager)throw notFound('Member');
    const request={id:randomUUID(),context:{workspaceId:w,accountId:actor,...manager}};
    const changes=await observedChanges(db,source,bindings);
    const prepared=[];
    const prefs=await row(db,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2',[w,actor]);
    for(const change of changes){
      prepared.push(await prepare(db,request,source,{...change,version:Number(cursor)+1},bindings,prefs?.preferences));
    }
    async function commit(tx,control){
      if(!await row(control,member+' FOR SHARE',[w,actor]))throw notFound('Member');
      const route=await row(control,'SELECT binding_id,state FROM workspace_database_routes WHERE workspace_id=$1 FOR SHARE',[w]);
      if(shared ? route : route?.state!=='active'||!await row(tx,
        'SELECT 1 FROM dedicated_database_identity WHERE workspace_id=$1 AND binding_id=$2 AND singleton',[w,route.binding_id]))return;
      await lockKnowledgeBase(tx,w,source.baseId);
      if(!await row(tx,'SELECT 1 FROM knowledge_sources WHERE workspace_id=$1 AND id=$2 AND cursor=$3 AND watch IS NOT NULL FOR UPDATE',keys))return;
      for(const change of prepared)await applyChange(tx,request,source,change);
      await tx.query(`UPDATE knowledge_sources SET cursor=cursor+$4,updated_at=now(),sync_error=NULL,
        poll_at=now()+interval '60 seconds' WHERE workspace_id=$1 AND id=$2 AND cursor=$3`,[...keys,Number(prepared.length>0)]);
    }
    if(shared)await db.transaction(tx=>commit(tx,tx));
    else await identity.transaction(control=>db.transaction(tx=>commit(tx,control)));
    return true;
  }catch{
    await db.query(`UPDATE knowledge_sources s SET sync_error='SYNC_UNAVAILABLE' WHERE workspace_id=$1 AND id=$2 AND cursor=$3 AND ${scope}`,keys);
    return false;
  }
}
