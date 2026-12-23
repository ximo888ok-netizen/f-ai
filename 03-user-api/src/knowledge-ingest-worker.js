import { randomUUID, createHash } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError } from './http.js';
import { createKnowledgeDocument } from './workspace.js';
import { checkAgentFile, checkAgentText } from './agent-file-policy.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { parseKnowledgeFile } from './knowledge-ingest.js';

function fail(code){
  throw new ApiError(422,code,'文件未入库。');
}

// Keep source boundaries and Unicode pairs intact. Leave room underneath the
// 5000-chunk limit for a handful of unusually long paragraphs in a large sheet.
export function draftGroups(segments){
  const groups=[];
  let items=[],size=0;
  const flush=()=>{
    if(items.length)groups.push({segments:items,content:items.map(x=>x.text).join('\n')});
    items=[];size=0;
  };
  for(const segment of segments){
    let offset=0;
    while(offset<segment.text.length){
      let end=Math.min(offset+199999,segment.text.length);
      if(end<segment.text.length&&/[\ud800-\udbff]/.test(segment.text[end-1]))end--;
      const text=segment.text.slice(offset,end);
      if(text.trim()){
        if(size+text.length+1>200000||items.length>=4000)flush();
        const source=offset?{...segment.source,partStart:offset}:segment.source;
        items.push({text,source});
        size+=text.length+1;
      }
      offset=end;
    }
  }
  flush();
  return groups;
}

const ownership="workspace_id=$1 AND id=$2 AND lease_id=$3 AND state='running'";
async function saveDocuments(tx,identity,job,groups,shared){
  const keys=[job.workspace_id,job.id,job.lease_id];
  const memberKeys=[job.workspace_id,job.account_id];
  // Re-check current membership and routing after the asynchronous work.
  // The control database is authoritative for a dedicated workspace.
  const manager=await row(identity,
    "SELECT m.role,w.kind FROM memberships m JOIN workspaces w ON m.workspace_id=w.id WHERE m.workspace_id=$1 AND m.account_id=$2 AND m.state='active' AND m.role IN ('admin','owner') FOR SHARE",
    memberKeys);
  if(!manager)fail('ACCESS_REVOKED');
  const binding=await row(identity,'SELECT binding_id,state FROM workspace_database_routes WHERE workspace_id=$1 FOR SHARE',[job.workspace_id]);
  if(shared && binding)fail('ROUTE_CHANGED');
  if(!shared && (binding?.state!=='active' || !await row(tx,
    'SELECT 1 FROM dedicated_database_identity WHERE workspace_id=$1 AND binding_id=$2 AND singleton FOR SHARE',[job.workspace_id,binding.binding_id])))fail('ROUTE_CHANGED');
  if(!await row(tx,'SELECT id FROM knowledge_bases WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[job.workspace_id,job.base_id]))return;
  if(!await row(tx,'SELECT id FROM knowledge_ingest_jobs WHERE '+ownership+' AND expires_at>now() FOR UPDATE',keys))return;
  const prefs=await row(tx,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2 FOR SHARE',memberKeys);
  const request={id:job.id,context:{workspaceId:job.workspace_id,accountId:job.account_id,role:manager.role,kind:manager.kind}};
  const ids=[],warnings=new Set();
  try{
    checkAgentFile(prefs?.preferences,job.name);
    checkAgentText(prefs?.preferences,job.name+'\n'+job.category);
    for(const group of groups){
      checkAgentText(prefs?.preferences,group.content);
      for(const segment of group.segments){
        checkAgentText(prefs?.preferences,JSON.stringify(segment.source));
        if(segment.source.imageHash&&segment.source.ocr!=='recognized')warnings.add('IMAGE_HASH_ONLY');
      }
    }
  }catch{fail('FILE_POLICY');}
  for(const [i,group] of groups.entries()){
    const doc=await createKnowledgeDocument(tx,request,job.base_id,{
      ...group,name:groups.length>1?job.name+' ('+(i+1)+'/'+groups.length+')':job.name,
      category:job.category,customerScope:job.customer_scope,publication:'draft',classification:'internal',
    });
    ids.push(doc.id);
  }
  await tx.query("UPDATE knowledge_ingest_jobs SET state='completed',documents=$4::jsonb,warnings=$5::jsonb,lease_id=null,lease_until=null WHERE "+ownership,
    [...keys,JSON.stringify(ids),JSON.stringify([...warnings])]);
  // The indexed draft and its source coordinates survive. Original bytes do not.
  await tx.query('DELETE FROM knowledge_ingest_parts WHERE workspace_id=$1 AND job_id=$2',keys.slice(0,2));
  await auditWorkspaceResource(tx,request,'knowledge-import.completed',job.id,{baseId:job.base_id,documents:ids.length});
}

export async function processKnowledgeIngest(db,{workspaceId=null,shared=true,identityDb}={}){
  const scope=shared?
    'NOT EXISTS(SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id=j.workspace_id)':
    'EXISTS(SELECT 1 FROM dedicated_database_identity i WHERE i.singleton AND i.workspace_id=j.workspace_id)';
  const where='($1::uuid IS NULL OR j.workspace_id=$1) AND '+scope;
  // Each poll reclaims a small number of expired files, including interrupted uploads.
  await db.query('DELETE FROM knowledge_ingest_jobs WHERE id IN (SELECT j.id FROM knowledge_ingest_jobs j WHERE '+where+
    ' AND j.expires_at<=now() ORDER BY j.expires_at LIMIT 4 FOR UPDATE SKIP LOCKED)',[workspaceId]);
  const job=await row(db,"UPDATE knowledge_ingest_jobs SET state='running',attempts=attempts+1,lease_id=$2,lease_until=now()+interval '4 minutes' "+
    'WHERE id=(SELECT j.id FROM knowledge_ingest_jobs j WHERE '+where+
    " AND j.expires_at>now() AND (j.state='queued' OR (j.state='running' AND j.lease_until<=now())) "+
    'ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *',[workspaceId,randomUUID()]);
  if(!job)return false;
  try{
    if(job.attempts>4)fail('RETRY_LIMIT');
    const parts=await rows(db,'SELECT payload FROM knowledge_ingest_parts WHERE workspace_id=$1 AND job_id=$2 ORDER BY part',[job.workspace_id,job.id]);
    const bytes=Buffer.concat(parts.map(part=>Buffer.from(part.payload,'base64')));
    if(bytes.length!==job.byte_count||job.sha256 && createHash('sha256').update(bytes).digest('hex')!==job.sha256)fail('INTEGRITY_MISMATCH');
    const parsed=await parseKnowledgeFile(job.name,bytes);
    const groups=draftGroups(parsed.segments);
    if(!groups.length)fail('EMPTY');
    if(shared)await db.transaction(tx=>saveDocuments(tx,tx,job,groups,true));
    else {
      if(!identityDb||identityDb===db)fail('ROUTE_CHANGED');
      await identityDb.transaction(identity=>db.transaction(tx=>saveDocuments(tx,identity,job,groups,false)));
    }
  }catch(error){
    const code=error instanceof ApiError?error.code:'IMPORT_FAILED';
    // Do not write a result into an old tenant database after cutover. The
    // current worker can reclaim its lease when the correct route is available.
    if(code==='ROUTE_CHANGED')return false;
    const keys=[job.workspace_id,job.id,job.lease_id];
    const guard=ownership+' AND '+scope;
    if(code==='IMPORT_BUSY'){
      await db.query("UPDATE knowledge_ingest_jobs j SET state='queued',lease_id=null,lease_until=null,attempts=attempts-1 WHERE "+guard,keys);
    }else{
      await db.query("UPDATE knowledge_ingest_jobs j SET state='failed',lease_id=null,lease_until=null,error_code=$4 WHERE "+guard,
        [...keys,code]);
    }
  }
  return true;
}
