import { createHash } from 'node:crypto';
import { row } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, route, text, uuid } from './http.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { lockKnowledgeBase } from './knowledge-categories.js';
import { accessibleBase, createKnowledgeDocument } from './workspace.js';
import { documentVisible, normalizedPrincipals, validateDocumentAccess } from './knowledge-access-policy.js';
export { documentVisible };

const tags = ['Knowledge'];
const policyRoot = '/v1/knowledge/bases/:id/documents/:documentId/access';
const directoryRoot = '/v1/knowledge/identities/:memberId';
const directory = {tags,enterprise:true,manager:true,params:object({memberId:uuid})};
const policy = {tags,manager:true,params:object({id:uuid,documentId:uuid})};
const subjects = array(text(90),128);
const revision = integer(1,2147483647);
const accessFields = `access_revision AS revision,classification,access_principals AS principals,
  source_principals AS "sourceAccess"`;
const stale = () => new ApiError(409,'KNOWLEDGE_ACCESS_STALE','权限已变更，请刷新后重试。');

function requireOwner(request) {
  if (request.context.role!=='owner' || !['personal','enterprise'].includes(request.context.kind))
    throw new ApiError(403,'FORBIDDEN','仅个人空间或企业空间所有者可维护授权及密级。');
}

// Only the verified connector may replace a source ACL. No end-user route
// accepts sourceAccess, even for the owner who manages the local restrictions.
export async function setSourceAccess(tx,request,documentId,principals) {
  const source = normalizedPrincipals(principals);
  const {workspaceId} = request.context;
  const result = await row(tx,`UPDATE documents SET source_principals=$3::text[],
    access_revision=access_revision+1 WHERE workspace_id=$1 AND id=$2
    AND source_principals IS DISTINCT FROM $3::text[] RETURNING access_revision AS revision`,
    [workspaceId,documentId,source]);
  if (result) {
    await auditWorkspaceResource(tx,request,'knowledge-access.source',documentId,{revision:result.revision});
    return result;
  }
  const current = await row(tx,'SELECT access_revision AS revision FROM documents WHERE workspace_id=$1 AND id=$2',
    [workspaceId,documentId]);
  if (!current) throw notFound('Document');
  return current;
}

function registerDirectory(app,db) {
  route(app,'GET',directoryRoot,{...directory,summary:'Read member knowledge groups and clearance'},async request=>{
    requireOwner(request);
    const item = await row(db,`SELECT coalesce(i.principals,'{}'::text[]) AS principals,
      coalesce(i.confidential,false) AS confidential,coalesce(i.revision,0) AS revision
      FROM memberships m LEFT JOIN knowledge_identities i USING(workspace_id,account_id)
      WHERE m.workspace_id=$1 AND m.account_id=$2 AND m.state='active'`,
      [request.context.workspaceId,request.params.memberId]);
    if (!item) throw notFound('Workspace member');
    return item;
  });
  route(app,'PUT',directoryRoot,{...directory,summary:'Replace member department, position and group tags',
    body:object({principals:subjects,confidential:bool,revision:integer(0,2147483647)})},request=>db.transaction(async tx=>{
    requireOwner(request);
    const ids=[request.context.workspaceId,request.params.memberId];
    const principals=normalizedPrincipals(request.body.principals,true);
    if(!await row(tx,`SELECT 1 FROM memberships WHERE workspace_id=$1 AND account_id=$2 AND state='active' FOR UPDATE`,ids))
      throw notFound('Workspace member');
    const current=await row(tx,'SELECT revision FROM knowledge_identities WHERE workspace_id=$1 AND account_id=$2',ids);
    if ((current?.revision??0)!==request.body.revision) throw stale();
    const updated=await row(tx,`INSERT INTO knowledge_identities(workspace_id,account_id,principals,confidential)
      VALUES($1,$2,$3::text[],$4) ON CONFLICT(workspace_id,account_id) DO UPDATE SET
      principals=excluded.principals,confidential=excluded.confidential,revision=knowledge_identities.revision+1
      RETURNING revision,principals,confidential`,[...ids,principals,request.body.confidential]);
    await auditWorkspaceResource(tx,request,'knowledge-identity.updated',request.params.memberId,
      {revision:updated.revision,confidential:updated.confidential,groups:principals.length});
    return updated;
  }));
}

function registerDocumentAccess(app,db) {
  route(app,'GET',policyRoot,{...policy,summary:'Read document classification and source permissions'},async request=>{
    requireOwner(request);
    const item = await row(db,`SELECT ${accessFields} FROM documents d
      WHERE d.workspace_id=$1 AND d.base_id=$2 AND d.id=$3 AND ${documentVisible('d','$4')}`,
      [request.context.workspaceId,request.params.id,request.params.documentId,request.context.accountId]);
    if (!item) throw notFound('Document');
    return item;
  });
  route(app,'PUT',policyRoot,{...policy,summary:'Set independent document visibility and external use permission',
    body:object({classification:choice('public','internal','confidential'),principals:{anyOf:[subjects,{type:'null'}]},revision})},
  request=>db.transaction(async tx=>{
    requireOwner(request);
    const {workspaceId,accountId}=request.context;
    const {id,documentId}=request.params;
    if(request.context.kind==='personal' && request.body.principals!==null)
      throw invalid('个人空间文档不支持指定组织成员。');
    await lockKnowledgeBase(tx,workspaceId,id);
    const ids=[workspaceId,id,documentId,accountId];
    const before=await row(tx,`SELECT access_revision FROM documents d WHERE d.workspace_id=$1 AND d.base_id=$2 AND d.id=$3
      AND ${documentVisible('d','$4')} FOR UPDATE`,ids);
    if (!before) throw notFound('Document');
    if (before.access_revision!==request.body.revision) throw stale();
    const {classification,local}=await validateDocumentAccess(tx,workspaceId,request.body);
    const result=await row(tx,`UPDATE documents SET classification=$4,access_principals=$5::text[],access_revision=access_revision+1
      WHERE workspace_id=$1 AND base_id=$2 AND id=$3 RETURNING ${accessFields}`,
      [workspaceId,id,documentId,classification,local]);
    await auditWorkspaceResource(tx,request,'knowledge-access.updated',documentId,
      {baseId:id,classification,revision:result.revision,restricted:local!==null});
    return result;
  }));
}

function registerSubmissions(app,db,control) {
  const path='/v1/knowledge/bases/:id/submissions';
  route(app,'POST',path,{tags,enterprise:true,accountRateLimit:12,params:object({id:uuid}),
    summary:'Submit one personally owned document as an independent enterprise review copy',
    body:object({requestId:uuid,sourceWorkspaceId:uuid,sourceDocumentId:uuid,sourceRevision:revision,confirm:{type:'boolean',const:true}})},
  async (request,reply)=>{
    const {workspaceId,accountId}=request.context;
    const baseId=request.params.id;
    const {requestId,sourceWorkspaceId,sourceDocumentId,sourceRevision}=request.body;
    await accessibleBase(db,request.context,baseId);
    // Personal workspaces live on the control database. Do not route by an
    // unverified workspace ID or query any other tenant's dedicated database.
    const source=await row(control,`SELECT d.name,d.content,d.revision,d.expires_at
      FROM documents d JOIN workspaces w ON w.id=d.workspace_id AND w.kind='personal'
      JOIN memberships m ON m.workspace_id=w.id AND m.account_id=$3 AND m.role='owner' AND m.state='active'
      WHERE d.workspace_id=$1 AND d.id=$2 AND d.publication IN ('draft','published')
      AND (d.expires_at IS NULL OR d.expires_at>now()) AND d.source_principals IS NULL
      AND NOT EXISTS(SELECT 1 FROM knowledge_source_items s WHERE s.workspace_id=d.workspace_id AND s.document_id=d.id)
      AND ${documentVisible('d','$3')}`,[sourceWorkspaceId,sourceDocumentId,accountId]);
    if (!source) throw notFound('Personal document');
    if (source.revision!==sourceRevision) throw new ApiError(409,'KNOWLEDGE_STALE','个人文档已变更，请重新确认提交内容。');
    const fingerprint=createHash('sha256').update([baseId,sourceWorkspaceId,sourceDocumentId,sourceRevision].join(':').toLowerCase()).digest('hex');
    const result=await app.workspaceDatabaseRouter.withMemberEligibility(async (tx,eligible)=>{
      if (!await eligible(workspaceId,[accountId])) throw notFound('Workspace member');
      await lockKnowledgeBase(tx,workspaceId,baseId);
      await accessibleBase(tx,request.context,baseId);
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1),712352)',[workspaceId+':'+accountId]);
      const keys=[workspaceId,accountId,requestId,fingerprint];
      const previous=await row(tx,`SELECT fingerprint,document_id AS "documentId",d.publication FROM knowledge_submissions s
        JOIN documents d ON d.workspace_id=s.workspace_id AND d.id=s.document_id
        WHERE s.workspace_id=$1 AND s.account_id=$2 AND (request_id=$3 OR fingerprint=$4)
        ORDER BY (request_id=$3) DESC LIMIT 1`,keys);
      if (previous) {
        if(previous.fingerprint!==fingerprint)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','此请求编号已经用于另一份文档。');
        return {documentId:previous.documentId,publication:previous.publication,replayed:true};
      }
      // Never copy personal tags, products, grants, history, file handles or source identifiers.
      const document=await createKnowledgeDocument(tx,request,baseId,{name:source.name,content:source.content,
        publication:'pending',personalSubmission:true,classification:'internal',expiresAt:source.expires_at});
      await tx.query(`INSERT INTO knowledge_submissions(workspace_id,account_id,request_id,fingerprint,base_id,document_id)
        VALUES($1,$2,$3,$4,$5,$6)`,[...keys,baseId,document.id]);
      await auditWorkspaceResource(tx,request,'knowledge-submission.created',document.id,{baseId});
      return {documentId:document.id,publication:document.publication,replayed:false};
    });
    reply.code(result.replayed?200:201);
    return result;
  });
}

export function registerKnowledgeAccess(app,db,control) {
  registerDirectory(app,db);
  registerDocumentAccess(app,db);
  registerSubmissions(app,db,control);
}
