import { currentDocument, retrieve, meter } from './knowledge-retrieval.js';
import { ApiError, integer, bool } from './http.js';
import { registerKnowledgeTools } from './knowledge-tools.js';
import { documentVisible, validateDocumentAccess } from './knowledge-access-policy.js';
import { indexDocument } from './knowledge-chunks.js';

import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { customerScope } from './contracts.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { ensureKnowledgeCategory, lockKnowledgeBase, registerKnowledgeCategories } from './knowledge-categories.js';
import { array, choice, invalid, notFound, object, page, paginate, requireEnterprise, route, text, uuid } from './http.js';

const idParams = object({ id: uuid });
const knowledgeTags = ['Knowledge'];
const manager = context => context.role !== 'member';
const purpose = choice('customer','creation','general');
const baseFields = 'id, name, purpose, review_required AS "reviewRequired", created_at AS "createdAt"';
const documentFields = 'id, name, category, revision, publication, expires_at AS "expiresAt", updated_at AS "updatedAt", updated_by AS "updatedBy", reviewed_by AS "reviewedBy", customer_scope AS "customerScope", created_at AS "createdAt"';
const documentParams = object({ id: uuid, documentId: uuid });
const lifecycle={publication:choice('draft','pending','published','archived'),expiresAt:{anyOf:[{type:'string',format:'date-time'},{type:'null'}]}};
const revision=integer(1,2147483647);
const documentPatch = object({ name:text(200),category:text(100,0),content:text(200000),customerScope,revision,restoreRevision:revision,...lifecycle },[]);

async function documentScope(db,workspaceId,scope) {
  if (!scope) return null;
  if (scope.general) return {general:true};
  const product=await row(db,'SELECT id FROM studio_products WHERE workspace_id=$1 AND id=$2 FOR KEY SHARE',
    [workspaceId,scope.productId]);
  if (!product) throw notFound('Product');
  return {productId:product.id};
}

function requiredText(value) {
  const trimmed = value.trim();
  if (!trimmed) throw invalid('Text cannot be blank');
  return trimmed;
}

export async function accessibleBase(db, context, baseId) {
  const result = await row(db, [
    'SELECT ' + baseFields + ' FROM knowledge_bases b WHERE workspace_id = $1 AND id = $2',
    'AND ($3::boolean OR EXISTS (SELECT 1 FROM knowledge_grants g WHERE g.base_id = b.id AND g.account_id = $4))',
  ].join(' '), [context.workspaceId, baseId, manager(context), context.accountId]);
  if (!result) throw notFound('Knowledge base');
  return result;
}

// All ingest paths share the publication policy and write their own metadata in
// the same transaction. Only internal callers may provide parsed segments or source ACLs.
export async function createKnowledgeDocument(tx, request, baseId, body) {
  const { workspaceId, accountId } = request.context;
  const content = requiredText(body.content);
  const name = requiredText(body.name);
  const policy = await lockKnowledgeBase(tx, workspaceId, baseId);
  const status = body.publication ?? 'published';
  if (policy.review_required && status === 'published')
    throw new ApiError(409,'KNOWLEDGE_REVIEW','该库要求双人审核，请先提交审核。');
  if (status === 'published' && body.expiresAt && Date.parse(body.expiresAt) <= Date.now())
    throw invalid('到期时间已过，请延长有效期。');
  const category = body.category?.trim() ?? '';
  await ensureKnowledgeCategory(tx, workspaceId, baseId, category);
  const scope = await documentScope(tx,workspaceId,body.customerScope);
  const {classification,local,source} = await validateDocumentAccess(tx,workspaceId,body);
  const document = await row(tx,`INSERT INTO documents (id,workspace_id,base_id,name,category,content,customer_scope,publication,
    expires_at,updated_by,last_author,classification,access_principals,source_principals,personal_submission)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12::text[],$13::text[],$14) RETURNING ${documentFields}`,
    [randomUUID(),workspaceId,baseId,name,category,content,scope,status,body.expiresAt??null,accountId,
      classification,local,source,body.personalSubmission === true]);
  await indexDocument(tx,document.id,content,body.segments);
  await auditWorkspaceResource(tx,request,'knowledge-document.created',document.id,{baseId});
  return document;
}

export function registerWorkspace(app, db) {
  // Legacy forms do not echo a revision. A short-lived one-use receipt only
  // covers a version this authenticated session read in full or just created.
  const reads = new Map();
  const receiptKey = (request,id) =>
    [request.context.workspaceId,request.context.accountId,request.sessionHash,id.toLowerCase()].join(':');
  function remember(request,doc) {
    if (!request.sessionHash || !manager(request.context)) return;
    const key=receiptKey(request,doc.id);
    reads.delete(key);
    if (reads.size>=4096) reads.delete(reads.keys().next().value);
    reads.set(key,{revision:doc.revision,until:Date.now()+15*60*1000});
  }
  registerKnowledgeCategories(app, db, accessibleBase);
  registerKnowledgeTools(app,db);
  route(app, 'GET', '/v1/knowledge/bases', {
    tags: knowledgeTags, summary: 'List authorized knowledge bases',
    querystring: object({...page.properties,purpose,usage:choice('customer','creation')},[]),
  }, async request => {
    const context = request.context;
    return { items: await rows(db, [
      'SELECT ' + baseFields + ' FROM knowledge_bases b WHERE workspace_id = $1',
      'AND ($3::boolean OR EXISTS (SELECT 1 FROM knowledge_grants g WHERE g.base_id = b.id AND g.account_id = $2))',
      "AND ($6::text IS NULL OR b.purpose=$6) AND ($7::text IS NULL OR b.purpose IN ($7,'general'))",
      'ORDER BY created_at DESC, id LIMIT $4 OFFSET $5',
    ].join(' '), [context.workspaceId, context.accountId, manager(context), ...paginate(request.query),request.query.purpose ?? null,request.query.usage ?? null]) };
  });

  route(app, 'POST', '/v1/knowledge/bases', {
    manager: true, tags: knowledgeTags, summary: 'Create a knowledge base', body: object({ name: text(120),purpose },['name']),
  }, async (request, reply) => {
    const base = await db.transaction(async tx => {
      const created = await row(tx, 'INSERT INTO knowledge_bases (id, workspace_id, name,purpose) VALUES ($1, $2, $3,$4) RETURNING ' + baseFields,
        [randomUUID(), request.context.workspaceId, requiredText(request.body.name),request.body.purpose ?? 'customer']);
      await auditWorkspaceResource(tx, request, 'knowledge-base.created', created.id);
      return created;
    });
    reply.code(201);
    return base;
  });

  route(app, 'PATCH', '/v1/knowledge/bases/:id', {
    manager: true, tags: knowledgeTags, summary: 'Change the name or purpose of a knowledge base',
    params: idParams, body: object({ name: text(120),purpose,reviewRequired:bool },[]),
  }, request => db.transaction(async tx => {
    const {name,purpose:next,reviewRequired} = request.body;
    if(reviewRequired!==undefined && (request.context.kind!=='enterprise'||request.context.role!=='owner'))
      throw new ApiError(403,'FORBIDDEN','只有企业所有者可以修改双人审核要求。');
    if (!name && !next && reviewRequired===undefined) throw invalid('Provide a name or purpose');
    const ids = [request.context.workspaceId,request.params.id];
    const old = await row(tx,'SELECT purpose FROM knowledge_bases WHERE workspace_id=$1 AND id=$2 FOR UPDATE',ids);
    if (!old) throw notFound('Knowledge base');
    const base = await row(tx,'UPDATE knowledge_bases SET name=COALESCE($3,name),purpose=COALESCE($4,purpose),review_required=COALESCE($5,review_required) WHERE workspace_id=$1 AND id=$2 RETURNING '+baseFields,
      [...ids,name===undefined ? null : requiredText(name),next ?? null,reviewRequired??null]);
    if (next && old.purpose!==next) base.warnings=['现有会话与生成任务的知识检索将按新用途检查；已保存的生成记录保留原引用。'];
    await auditWorkspaceResource(tx, request, 'knowledge-base.updated', base.id,reviewRequired===undefined?{}:{reviewRequired});
    return base;
  }));

  route(app, 'DELETE', '/v1/knowledge/bases/:id', {
    manager: true, tags: knowledgeTags, summary: 'Delete a knowledge base and its index', params: idParams,
  }, async (request, reply) => {
    await db.transaction(async tx => {
      await lockKnowledgeBase(tx,request.context.workspaceId,request.params.id);
      if(await row(tx,`SELECT 1 FROM documents d WHERE d.workspace_id=$1 AND d.base_id=$2
        AND NOT ${documentVisible('d','$3')} LIMIT 1`,
        [request.context.workspaceId,request.params.id,request.context.accountId]))
        throw new ApiError(403,'FORBIDDEN','本库包含当前账户无权管理的文档。');
      const deleted = await row(tx, 'DELETE FROM knowledge_bases WHERE workspace_id = $1 AND id = $2 RETURNING id', [request.context.workspaceId, request.params.id]);
      if (!deleted) throw notFound('Knowledge base');
      await auditWorkspaceResource(tx, request, 'knowledge-base.deleted', deleted.id);
    });
    reply.code(204).send();
  });

  route(app, 'GET', '/v1/knowledge/bases/:id/grants', {
    manager:true, enterprise:true, tags:knowledgeTags, summary:'List explicit member grants for this knowledge base',
    params:idParams, querystring:page, response:{200:object({items:array(object({accountId:uuid}),100)})},
  }, async request => {
    await accessibleBase(db,request.context,request.params.id);
    return {items:await rows(db,'SELECT account_id AS "accountId" FROM knowledge_grants WHERE workspace_id=$1 AND base_id=$2 ORDER BY account_id LIMIT $3 OFFSET $4',
      [request.context.workspaceId,request.params.id,...paginate(request.query)])};
  });
  route(app, ['PUT', 'DELETE'], '/v1/knowledge/bases/:id/grants/:memberId', {
    manager: true, tags: knowledgeTags, summary: 'Grant or remove a knowledge-base permission', params: object({ id: uuid, memberId: uuid }),
  }, async (request, reply) => {
    requireEnterprise(request);
    const { workspaceId } = request.context;
    const { id, memberId } = request.params;
    await db.transaction(async tx => {
      await lockKnowledgeBase(tx, workspaceId, id);
      const member = await row(tx, 'SELECT state FROM memberships WHERE workspace_id=$1 AND account_id=$2 FOR SHARE', [workspaceId, memberId]);
      if (!member || (request.method === 'PUT' && member.state !== 'active')) throw notFound('Workspace member');
      const granting = request.method === 'PUT';
      const changed = await row(tx, (granting
        ? 'INSERT INTO knowledge_grants (workspace_id, base_id, account_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING'
        : 'DELETE FROM knowledge_grants WHERE workspace_id = $1 AND base_id = $2 AND account_id = $3') + ' RETURNING base_id, account_id',
      [workspaceId, id, memberId]);
      if (changed) await auditWorkspaceResource(tx, request, granting ? 'knowledge-grant.created' : 'knowledge-grant.revoked',
        changed.base_id, {accountId:changed.account_id});
    });
    reply.code(204).send();
  });

  route(app, 'GET', '/v1/knowledge/bases/:id/documents', {
    tags: knowledgeTags, summary: 'List document metadata', params: idParams,
    querystring:object({ ...page.properties, category:text(100,0) },[]),
  }, async request => {
    const { id } = request.params;
    await accessibleBase(db, request.context, id);
    return { items: await rows(db,`SELECT ${documentFields} FROM documents d WHERE workspace_id=$1 AND base_id=$2 AND ($6 OR (${currentDocument}))
      AND ${documentVisible('d','$7')} AND ($3::text IS NULL OR category=$3) ORDER BY created_at DESC,id LIMIT $4 OFFSET $5`,
      [request.context.workspaceId,id,request.query.category?.trim() ?? null,...paginate(request.query),manager(request.context),request.context.accountId]) };
  });

  route(app, 'POST', '/v1/knowledge/bases/:id/documents', {
    manager: true, tags: knowledgeTags, summary: 'Ingest and index a UTF-8 text document', params: idParams,
    body: object({ name: text(200), category: text(100), content: text(200000), customerScope,...lifecycle,
      classification:choice('public','internal','confidential'),principals:array(text(90),128) }, ['name', 'content']),
  }, async (request, reply) => {
    const { id } = request.params;
    if (request.body.principals && (request.context.role!=='owner'||request.context.kind!=='enterprise'))
      throw new ApiError(403,'FORBIDDEN','仅企业所有者可以指定文档授权对象。');
    const inserted = await db.transaction(tx=>createKnowledgeDocument(tx,request,id,request.body));
    remember(request,inserted);
    reply.code(201);
    return inserted;
  });

  route(app, 'GET', '/v1/knowledge/bases/:id/documents/:documentId', {
    tags: knowledgeTags, summary: 'Read a document in an authorized base', params: object({ id: uuid, documentId: uuid }),
  }, async request => {
    const { id, documentId } = request.params;
    await accessibleBase(db, request.context, id);
    const document = await row(db, `SELECT ${documentFields},content FROM documents d WHERE workspace_id=$1 AND base_id=$2 AND id=$3
      AND ($4 OR (${currentDocument})) AND ${documentVisible('d','$5')}`,
      [request.context.workspaceId, id, documentId, manager(request.context),request.context.accountId]);
    if (!document) throw notFound('Document');
    remember(request,document);
    return document;
  });

  route(app, 'PATCH', '/v1/knowledge/bases/:id/documents/:documentId', {
    manager:true, tags:knowledgeTags, summary:'Edit document metadata or replace and rebuild its text index',
    params:documentParams, body:documentPatch,
  }, request => db.transaction(async tx => {
    const {workspaceId} = request.context;
    const {id,documentId} = request.params;
    const {accountId,kind}=request.context;
    const policy=await lockKnowledgeBase(tx,workspaceId,id);
    const ids=[workspaceId,id,documentId];
    const before=await row(tx,`SELECT * FROM documents d WHERE workspace_id=$1 AND base_id=$2 AND id=$3
      AND ${documentVisible('d','$4')} FOR UPDATE`,[...ids,accountId]);
    if (!before) throw notFound('Document');
    const {revision,restoreRevision,...patch}=request.body;
    const key=receiptKey(request,documentId);
    const seen=reads.get(key);
    const legacy=seen?.until>Date.now() && !restoreRevision && !patch.publication && patch.expiresAt===undefined;
    if ((revision??(legacy?seen.revision:null))!==before.revision)
      throw new ApiError(409,'KNOWLEDGE_STALE','文档已更新，请先保留本次内容并刷新后再编辑。');
    if (restoreRevision) {
      if(Object.keys(patch).length)throw invalid('恢复版本时请勿同时修改内容。');
      const prior=await row(tx,'SELECT snapshot FROM knowledge_versions WHERE workspace_id=$1 AND document_id=$2 AND revision=$3',[workspaceId,documentId,restoreRevision]);
      if(!prior)throw notFound('Version');
      const p=prior.snapshot;
      Object.assign(patch,{name:p.name,category:p.category,customerScope:p.customer_scope,content:p.content,expiresAt:p.expires_at,publication:'draft'});
    }
    if(!Object.keys(patch).length)throw invalid('请填写需要更新的字段。');
    const changed=Object.keys(patch).some(k=>k!=='publication');
    const publication=patch.publication ?? (before.reviewed_by || before.publication==='pending'?'draft':before.publication);
    const review=before.publication==='pending' && publication==='published';
    if((policy.review_required || before.bridge_shop_id || before.personal_submission) && publication==='published' && !review)
      throw new ApiError(409,'KNOWLEDGE_REVIEW','该库开启双人审核，直接发布已停用。');
    if(review && (changed || (kind==='enterprise' && before.last_author===accountId)))throw new ApiError(409,'KNOWLEDGE_REVIEW','请另一位管理员审核原稿，修改内容需重新送审。');
    if(publication==='published' && (patch.expiresAt===undefined?before.expires_at:patch.expiresAt) && Date.parse(patch.expiresAt===undefined?before.expires_at:patch.expiresAt)<=Date.now())throw invalid('有效期已过，请延期后再发布。');
    const name=patch.name===undefined?null:requiredText(patch.name);
    const category=patch.category?.trim()??null;
    const content=patch.content===undefined?null:requiredText(patch.content);
    const scope=await documentScope(tx,workspaceId,patch.customerScope);
    if(before.bridge_shop_id && patch.customerScope!==undefined &&
      (scope?.productId!==before.customer_scope?.productId || scope?.general!==before.customer_scope?.general))
      throw new ApiError(409,'KNOWLEDGE_SCOPE','店铺关联文档不可更改适用商品，请从店铺重新提交。');
    const replaceText=content!==null && content!==before.content;
    // Save structured source coordinates once, when a text replacement would
    // discard them. Metadata-only revisions keep using the existing chunks.
    await tx.query(`INSERT INTO knowledge_versions(workspace_id,document_id,revision,snapshot)
      SELECT workspace_id,id,revision,to_jsonb(d) ||
        CASE WHEN $4 AND EXISTS(SELECT 1 FROM document_chunks c WHERE c.document_id=d.id
          AND c.source - 'segment' - 'start' - 'end' <> '{}'::jsonb)
        THEN jsonb_build_object('archivedChunks',(SELECT jsonb_agg(jsonb_build_object('ordinal',c.ordinal,
          'content',c.content,'source',c.source) ORDER BY c.ordinal) FROM document_chunks c WHERE c.document_id=d.id))
        ELSE '{}'::jsonb END FROM documents d WHERE workspace_id=$1 AND base_id=$2 AND id=$3`,[...ids,replaceText]);
    const updated=await row(tx,`UPDATE documents SET name=COALESCE($4,name),category=COALESCE($5,category),content=COALESCE($6,content),
      customer_scope=CASE WHEN $7 THEN $8::jsonb ELSE customer_scope END,revision=revision+1,publication=$9,
      expires_at=CASE WHEN $10 THEN $11::timestamptz ELSE expires_at END,updated_by=$12,updated_at=now(),
      last_author=CASE WHEN $13 THEN $12 ELSE last_author END,reviewed_by=CASE WHEN $14 THEN $12::uuid ELSE NULL END
      WHERE workspace_id=$1 AND base_id=$2 AND id=$3 RETURNING ${documentFields}`,
      [...ids,name,category,content,patch.customerScope!==undefined,scope,publication,patch.expiresAt!==undefined,patch.expiresAt??null,accountId,changed,review]);
    if (!updated) throw notFound('Document');
    await tx.query('DELETE FROM knowledge_passages WHERE workspace_id=$1 AND document_id=$2',[workspaceId,documentId]);
    await ensureKnowledgeCategory(tx,workspaceId,id,updated.category);
    // The original form also echoes the full content on a metadata-only edit.
    // Retain the parser's cell, page, time or image coordinates in this case.
    if (replaceText) {
      await tx.query('DELETE FROM document_chunks WHERE document_id=$1',[documentId]);
      const restored=restoreRevision && await tx.query(`INSERT INTO document_chunks(document_id,ordinal,content,source)
        SELECT $2,c.ordinal,c.content,c.source FROM jsonb_to_recordset((
          SELECT snapshot->'archivedChunks' FROM knowledge_versions WHERE workspace_id=$1 AND document_id=$2
          AND revision>=$3 AND snapshot->>'content'=$4 AND snapshot ? 'archivedChunks' ORDER BY revision LIMIT 1
        )) AS c(ordinal integer,content text,source jsonb) RETURNING ordinal`,[workspaceId,documentId,restoreRevision,content]);
      if (!restored?.rows.length) await indexDocument(tx,documentId,content);
    }
    await auditWorkspaceResource(tx, request, 'knowledge-document.updated', updated.id, {baseId:id,revision:updated.revision,publication:updated.publication,review,restoredFrom:restoreRevision??null});
    reads.delete(key);
    return updated;
  }));

  route(app, 'DELETE', '/v1/knowledge/bases/:id/documents/:documentId', {
    manager: true, tags: knowledgeTags, summary: 'Delete a document and its search entries', params: object({ id: uuid, documentId: uuid }),
  }, async (request, reply) => {
    const { id, documentId } = request.params;
    await db.transaction(async tx => {
      await lockKnowledgeBase(tx, request.context.workspaceId, id);
      const deleted = await row(tx, `DELETE FROM documents d WHERE workspace_id = $1 AND base_id = $2 AND id = $3
        AND ${documentVisible('d','$4')} RETURNING id`, [request.context.workspaceId, id, documentId, request.context.accountId]);
      if (!deleted) throw notFound('Document');
      await auditWorkspaceResource(tx, request, 'knowledge-document.deleted', deleted.id, {baseId:id});
    });
    reply.code(204).send();
  });

  route(app, 'POST', '/v1/knowledge/search', {
    tags: knowledgeTags, accountRateLimit: 60,
    summary:'Search current, authorized knowledge by title, words and topic',
    body:object({query:text(160),baseIds:array(uuid,40,1),category:text(100,0),productId:uuid,...page.properties},['query']),
  }, async request=>{
    const {context,body}=request;
    if(body.baseIds) for(const id of new Set(body.baseIds))await accessibleBase(db,context,id);
    const [limit,offset]=paginate(body);
    const {items,conflict,method}=await retrieve(db,context,{query:requiredText(body.query),baseIds:body.baseIds,subjectId:body.productId,category:body.category?.trim(),limit,offset});
    if(!offset)await meter(db,context.workspaceId,!items.length,conflict);
    return {items,conflict,method};
  });
}
