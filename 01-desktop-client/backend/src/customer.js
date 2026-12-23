
import { createHash, randomUUID } from 'node:crypto';
import { retrieve, meter, currentDocument, rankedSentences, termsFor } from './knowledge-retrieval.js';
import { requireServiceShop } from './desk-shops.js';
import { unsafeAnswer } from './cs/cs-answer-policy.js';
import { documentVisible } from './knowledge-access-policy.js';
import { row, rows } from './db.js';
import { ApiError, array, choice, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';

const tags = ['Customer service'];
const idParams = object({ id: uuid });
const conversationFields = [
  'id', 'account_id AS "accountId"', 'operator_id AS "operatorId"', 'subject', 'state', 'shop_alias AS "shopId"',
  'knowledge_base_ids AS "knowledgeBaseIds"', 'last_search AS "lastSearch"',
  'product_id AS "productId"', 'product_reference AS "productReference"', 'order_reference AS "orderReference"',
  'created_at AS "createdAt"', 'updated_at AS "updatedAt"',
].join(', ');
const messageFields = 'id::text, sender, content, sources, reply_to::text AS "replyTo", created_at AS "createdAt"';
const replyFields = 'id, title, scenario, content, revision, updated_at AS "updatedAt"';
const operator = context => context.kind === 'enterprise' && context.role !== 'member';

function nonblank(value) {
  const normalized = value.trim();
  if (!normalized) throw invalid('Text cannot be blank');
  return normalized;
}

async function enabled(db, workspaceId) {
  const settings = await row(db, "SELECT enabled AND NOT platform_disabled AS enabled FROM plugin_settings WHERE workspace_id = $1 AND plugin_id = 'customer-service'", [workspaceId]);
  if (settings?.enabled === false) throw new ApiError(409, 'PLUGIN_DISABLED', 'Customer service plugin is disabled for this workspace');
}

async function conversation(db, context, id, lock = false) {
  const result = await row(db, [
    'SELECT ' + conversationFields + ' FROM service_conversations',
    'WHERE workspace_id = $1 AND id = $2 AND ($4::boolean OR account_id = $3)',
    lock ? 'FOR UPDATE' : '',
  ].join(' '), [context.workspaceId, id, context.accountId, operator(context)]);
  if (!result) throw notFound('Conversation');
  return result;
}

async function message(db,workspaceId,conversationId,sender,content,{sources=[],clientId=null,hash=null,replyTo=null}={}) {
  return row(db,`INSERT INTO service_messages (workspace_id,conversation_id,sender,content,sources,client_id,request_hash,reply_to)
    VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING ${messageFields}`,
    [workspaceId,conversationId,sender,content,JSON.stringify(sources),clientId,hash,replyTo]);
}

const sourceScope=`${currentDocument} AND d.workspace_id=$1 AND d.base_id=ANY($3::uuid[]) AND b.purpose IN ('customer','general')
  AND ${documentVisible('d','$2',true)}
  AND (d.customer_scope='{"general":true}'::jsonb OR d.customer_scope->>'productId'=$4::text)
  AND EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id=d.workspace_id AND m.account_id=$2 AND m.state='active'
    AND (m.role<>'member' OR EXISTS (SELECT 1 FROM knowledge_grants g WHERE g.workspace_id=d.workspace_id AND g.base_id=d.base_id AND g.account_id=m.account_id)))`;

async function snippets(db,context,current,query) {
  if(!current.knowledgeBaseIds.length||!query)return {sources:[],conflict:false};
  const {items,conflict}=await retrieve(db,context,{query,mode:'customer',baseIds:current.knowledgeBaseIds,subjectId:current.productId});
  return {sources:items.map(({baseId,baseName,documentId,name:documentName,customerScope,ordinal,snippet,revision})=>
    ({baseId,baseName,documentId,documentName,customerScope,ordinal,snippet,revision})),conflict};
}
const warning='已查到互相矛盾的规则，暂时不能确认，请转人工核实。';
function supported(sources,query) {
  const text=sources[0].snippet;
  const response=text.length<=160?text:rankedSentences(text,query,termsFor(query,true))[0].slice(0,500);
  return unsafeAnswer(response,true)?'这条资料涉及敏感信息或承诺，需要人工核实。':response;
}

async function replayAnswer(db,context,current,assistant) {
  if (!assistant?.sources.length || assistant.sources.some(source=>!source.customerScope)) return null;
  const {count}=await row(db,`SELECT count(*)::int AS count FROM jsonb_to_recordset($5::jsonb)
    AS saved("documentId" uuid,ordinal integer,snippet text,"customerScope" jsonb,revision integer)
    JOIN documents d ON d.id=saved."documentId" AND d.customer_scope=saved."customerScope" AND d.revision=coalesce(saved.revision,1)
    JOIN knowledge_bases b ON b.workspace_id=d.workspace_id AND b.id=d.base_id
    JOIN document_chunks c ON c.document_id=d.id AND c.ordinal=saved.ordinal AND c.content=saved.snippet
    WHERE ${sourceScope}`,[context.workspaceId,context.accountId,current.knowledgeBaseIds,current.productId,JSON.stringify(assistant.sources)]);
  return count===assistant.sources.length?assistant:null;
}

// Only a short, topic-free clarification may continue the last successful query.
// A new subject, product code or quantity must run its own search.
const followUpForms = [
  /^(?:呢|还有呢|继续|(?:再)?(?:详细|具体)(?:一点|点)|展开说说|(?:能|请)?详细(?:说说|说明)吗?)$/u,
  /^(?:再)?(?:说一[次遍]|确认一下)$/u,
  /^(?:应该)?(?:如何|怎么)(?:处理|操作)$/u,
  /^(?:这|那|这些|那些)(?:也|都)?(?:适用|需要)吗$/u,
  /^(?:还)?需要(?:留|注意|准备|提供)?什么$/u,
];

async function evidence(db,context,current,requestedSearch,content) {
  const short=content.replace(/^(?:我明白了[，,]|请问|请)/u,'').replace(/[?？。！!]+$/u,'').trim();
  const follow=followUpForms.some(pattern=>pattern.test(short)||pattern.test(short.replace(/^(?:那|这个|然后)/u,'')));
  const search=requestedSearch??((follow && current.lastSearch)||content.slice(0,160));
  const result=await snippets(db,context,current,search);
  if(current.knowledgeBaseIds.length)await meter(db,context.workspaceId,!result.sources.length,result.conflict);
  return {...result,search};
}

async function sendMessage(db,context,id,body,answer) {
  const {workspaceId,accountId}=context;
  const content=nonblank(body.content);
  const sender=body.sender ?? 'customer';
  const requestedSearch=body.search && nonblank(body.search);
  const hash=body.clientId && createHash('sha256').update(JSON.stringify([sender,content,requestedSearch])).digest('hex');
  const turn=await db.transaction(async tx=>{
    await enabled(tx,workspaceId);
    const current=await conversation(tx,context,id,true);
    if ((sender==='customer' && current.accountId!==accountId)
      || (sender==='operator' && (current.state!=='human' || current.operatorId!==accountId || !operator(context)))) {
      throw new ApiError(403,'FORBIDDEN','The current member cannot post as this sender');
    }
    const previous=body.clientId && await row(tx,`SELECT ${messageFields},request_hash FROM service_messages
      WHERE workspace_id=$1 AND conversation_id=$2 AND client_id=$3`,[workspaceId,id,body.clientId]);
    if (previous) {
      const {request_hash,...created}=previous;
      if (request_hash!==hash) throw new ApiError(409,'IDEMPOTENCY_CONFLICT','The client ID belongs to another message');
      const assistant=await row(tx,`SELECT ${messageFields} FROM service_messages WHERE workspace_id=$1 AND conversation_id=$2 AND reply_to=$3`,
        [workspaceId,id,created.id]);
      return {created,state:current.state,assistant:await replayAnswer(tx,context,current,assistant),replay:true};
    }
    const created=await message(tx,workspaceId,id,sender,content,{clientId:body.clientId,hash});
    const {sources,search,conflict}=sender==='customer' && current.state==='assistant'
      ? await evidence(tx,context,current,requestedSearch,content) : {sources:[],search:null};
    const lastSearch=sources.length&&!conflict?search:null;
    await tx.query('UPDATE service_conversations SET updated_at=now(),last_search=$2 WHERE id=$1',[id,lastSearch]);
    if (!sources.length) return {created,state:current.state,assistant:null};
    if (!answer || conflict) {
      const assistant=await message(tx,workspaceId,id,'assistant',conflict?warning:supported(sources,search),{sources,replyTo:created.id});
      return {created,state:current.state,assistant};
    }
    const history=await rows(tx,`SELECT id::text AS "messageId",reply_to::text AS "replyTo",sender,content,sources FROM service_messages WHERE workspace_id=$1 AND conversation_id=$2
      AND sender IN ('customer','assistant') ORDER BY id DESC LIMIT 9`,[workspaceId,id]);
    // Reconstruct prior turns only when their citations are still among this answer's permitted evidence.
    const earlierQuestions=new Map(history.filter(turn=>turn.sender==='customer').map(turn=>[turn.messageId,turn.content]));
    const scopedHistory=[];
    for (const turn of history.reverse()) {
      if (turn.content===warning || turn.sender!=='assistant' || !earlierQuestions.has(turn.replyTo) || !turn.sources.length) continue;
      const stillScoped=turn.sources.every(citation=>citation.customerScope && sources.some(source=>
        citation.documentId===source.documentId && citation.ordinal===source.ordinal && citation.snippet===source.snippet &&
        citation.customerScope.productId===source.customerScope.productId));
      if (stillScoped) scopedHistory.push({sender:'customer',content:earlierQuestions.get(turn.replyTo)},
        {sender:'assistant',content:turn.sources[0].snippet});
    }
    scopedHistory.push({sender:'customer',content});
    return {created,state:current.state,sources,search,history:scopedHistory,
      productReference:current.productReference,orderReference:current.orderReference};
  });
  if (!turn.history) return turn;
  let response;
  try { response=await answer(turn); } catch { response=''; }
  return db.transaction(async tx=>{
    const current=await conversation(tx,context,id,true);
    const outcome={created:turn.created,state:current.state,assistant:null};
    if (current.state!=='assistant') return outcome;
    const setting=await row(tx,"SELECT enabled AND NOT platform_disabled AS enabled FROM plugin_settings WHERE workspace_id=$1 AND plugin_id='customer-service'",[workspaceId]);
    if (setting?.enabled===false) return outcome;
    const latest=await row(tx,`SELECT id::text FROM service_messages WHERE workspace_id=$1 AND conversation_id=$2
      AND sender='customer' ORDER BY service_messages.id DESC LIMIT 1`,[workspaceId,id]);
    if (latest?.id!==turn.created.id) return outcome;
    const {sources,conflict}=await snippets(tx,context,current,turn.search);
    if (!sources.length) return outcome;
    const unchanged=JSON.stringify(sources)===JSON.stringify(turn.sources);
    const answerText=unchanged && response && !unsafeAnswer(response) ? response : supported(sources,turn.search);
    const assistant=await message(tx,workspaceId,id,'assistant',conflict?warning:answerText,
      {sources,replyTo:turn.created.id});
    return {...outcome,assistant};
  });
}

export function registerCustomerService(app, db, answer=null, integrations={}) {
  route(app, 'GET', '/v1/customer-service/conversations', {
    tags, summary: 'List conversations visible to the current member or enterprise operator', querystring: page,
  }, async request => {
    const { workspaceId, accountId } = request.context;
    await enabled(db, workspaceId);
    return { items: await rows(db, 'SELECT ' + conversationFields + ' FROM service_conversations WHERE workspace_id = $1 AND ($3::boolean OR account_id = $2) ORDER BY updated_at DESC, id LIMIT $4 OFFSET $5', [workspaceId, accountId, operator(request.context), ...paginate(request.query)]) };
  });

  route(app, 'POST', '/v1/customer-service/conversations', { feature: 'customer-service.conversation',
    tags, summary: 'Create a support conversation with an optional knowledge scope',
    body: object({ subject: text(160), knowledgeBaseIds: array(uuid, 20),
      productId: uuid, productReference: text(100), orderReference: text(100), shopId: text(64) }, ['subject']),
  }, async (request, reply) => {
    const { workspaceId, accountId } = request.context;
    await enabled(db, workspaceId);
    const baseIds = [...new Set((request.body.knowledgeBaseIds ?? []).map(id=>id.toLowerCase()))];
    if (request.body.shopId) {
      if(request.context.role==='member') throw new ApiError(403,'FORBIDDEN','店铺会话由工作区管理员创建。');
      await requireServiceShop(db,workspaceId,request.body.shopId,integrations);
    }
    if (baseIds.length) {
      const allowed = await rows(db, [
        "SELECT b.id FROM knowledge_bases b WHERE b.workspace_id = $1 AND b.id = ANY($3::uuid[]) AND b.purpose IN ('customer','general')",
        'AND ($4::boolean OR EXISTS (SELECT 1 FROM knowledge_grants g WHERE g.base_id = b.id AND g.account_id = $2))',
      ].join(' '), [workspaceId, accountId, baseIds, request.context.role !== 'member']);
      if (allowed.length !== baseIds.length) throw notFound('Knowledge base');
    }
    const {productId}=request.body;
    const reference=request.body.productReference?.trim() || null;
    const product=productId
      ? await row(db,'SELECT id,sku FROM studio_products WHERE workspace_id=$1 AND id=$2',[workspaceId,productId])
      : reference && await row(db,'SELECT id,sku FROM studio_products WHERE workspace_id=$1 AND sku=$2',[workspaceId,reference]);
    if (productId && !product) throw notFound('Product');
    if (productId && reference && reference!==product.sku) throw invalid('The supplied SKU does not match the product');
    const created = await row(db, [
      'INSERT INTO service_conversations (id, workspace_id, account_id, subject, knowledge_base_ids, state, product_reference, order_reference, product_id, shop_alias)',
      "VALUES ($1, $2, $3, $4, $5, 'assistant', $6, $7, $8, $9) RETURNING " + conversationFields,
    ].join(' '), [randomUUID(), workspaceId, accountId, nonblank(request.body.subject), baseIds,
      product?.sku ?? reference,request.body.orderReference?.trim() || null,product?.id ?? null, request.body.shopId ?? null]);
    reply.code(201);
    return created;
  });

  route(app, 'GET', '/v1/customer-service/conversations/:id/messages', {
    tags, summary: 'Read the conversation history', params: idParams, querystring: page,
  }, async request => {
    const { workspaceId } = request.context;
    await enabled(db, workspaceId);
    const current = await conversation(db, request.context, request.params.id);
    const items=await rows(db, 'SELECT ' + messageFields + ' FROM service_messages WHERE workspace_id = $1 AND conversation_id = $2 ORDER BY service_messages.id LIMIT $3 OFFSET $4', [workspaceId, current.id, ...paginate(request.query)]);
    const refs=items.flatMap(item=>item.sender==='assistant'?item.sources:[]);
    if(refs.length){
      const allowed=await rows(db,`SELECT d.id,d.revision,d.customer_scope AS scope,c.ordinal,c.content FROM documents d
        JOIN knowledge_bases b ON b.id=d.base_id AND b.workspace_id=d.workspace_id
        JOIN document_chunks c ON c.document_id=d.id JOIN jsonb_to_recordset($5::jsonb) AS r("documentId" uuid,ordinal integer)
        ON d.id=r."documentId" AND c.ordinal=r.ordinal WHERE ${sourceScope}`,
        [workspaceId,request.context.accountId,current.knowledgeBaseIds,current.productId,JSON.stringify(refs.map(({documentId,ordinal})=>({documentId,ordinal})))]);
      for(const item of items)if(item.sender==='assistant' && item.sources.some(ref=>!ref.customerScope||!allowed.some(v=>v.id===ref.documentId && v.ordinal===ref.ordinal &&
        v.content===ref.snippet && v.revision===(ref.revision??1) && v.scope?.productId===ref.customerScope.productId))){
        item.content='引用已更新或当前无权查看，请重新提问。';item.sources=[];
      }
    }
    return {conversation:current,items};
  });

  route(app, 'POST', '/v1/customer-service/conversations/:id/messages', { feature: 'customer-service.answer',
    tags, summary: 'Post or safely replay a customer or operator message', params: idParams,
    body: object({ content: text(4000), search: text(160), sender: choice('customer', 'operator'), clientId: uuid }, ['content']),
  }, async (request, reply) => {
    const {created,assistant,state,replay}=await sendMessage(db,request.context,request.params.id,request.body,answer);
    reply.code(replay?200:201);
    return {message:created,assistant,state};
  });

  route(app, 'POST', '/v1/customer-service/conversations/:id/handoff', { feature: 'customer-service.handoff',
    manager: true, tags, summary: 'Atomically take over a conversation and stop assistant replies', params: idParams,
  }, async request => db.transaction(async connection => {
    const { workspaceId, accountId } = request.context;
    if (!operator(request.context)) throw new ApiError(403, 'FORBIDDEN', 'Enterprise operator required');
    await enabled(connection, workspaceId);
    const current = await conversation(connection, request.context, request.params.id, true);
    if (current.state === 'human' && current.operatorId !== accountId) {
      throw new ApiError(409, 'ALREADY_ASSIGNED', 'Another operator owns this conversation');
    }
    if (current.state === 'human') return current;
    return row(connection, "UPDATE service_conversations SET state = 'human', operator_id = $2, updated_at = now() WHERE id = $1 RETURNING " + conversationFields, [current.id, accountId]);
  }));

  const replyInput = object({ title: text(160), scenario: text(100), content: text(4000) });
  route(app, 'GET', '/v1/customer-service/quick-replies', {
    tags, summary: 'Find quick replies for a scenario', querystring: object({ ...page.properties, scenario: text(100) }, []),
  }, async request => {
    const { workspaceId } = request.context;
    await enabled(db, workspaceId);
    return { items: await rows(db, 'SELECT ' + replyFields + ' FROM service_replies WHERE workspace_id = $1 AND ($2::text IS NULL OR scenario = $2) ORDER BY updated_at DESC, id LIMIT $3 OFFSET $4', [workspaceId, request.query.scenario ?? null, ...paginate(request.query)]) };
  });

  route(app, 'POST', '/v1/customer-service/quick-replies', { feature: 'customer-service.quick-replies',
    manager: true, tags, summary: 'Create a scoped quick reply', body: replyInput,
  }, async (request, reply) => {
    const { workspaceId } = request.context;
    await enabled(db, workspaceId);
    const { title, scenario, content } = request.body;
    const created = await row(db, 'INSERT INTO service_replies (id, workspace_id, title, scenario, content) VALUES ($1, $2, $3, $4, $5) RETURNING ' + replyFields, [randomUUID(), workspaceId, nonblank(title), nonblank(scenario), nonblank(content)]);
    reply.code(201);
    return created;
  });

  route(app, 'PUT', '/v1/customer-service/quick-replies/:id', { feature: 'customer-service.quick-replies',
    manager: true, tags, summary: 'Update quick reply text and revision', params: idParams, body: replyInput,
  }, async request => {
    const { workspaceId } = request.context;
    await enabled(db, workspaceId);
    const { title, scenario, content } = request.body;
    const updated = await row(db, 'UPDATE service_replies SET title = $3, scenario = $4, content = $5, revision = revision + 1, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING ' + replyFields, [workspaceId, request.params.id, nonblank(title), nonblank(scenario), nonblank(content)]);
    if (!updated) throw notFound('Quick reply');
    return updated;
  });

  route(app, 'DELETE', '/v1/customer-service/quick-replies/:id', {
    manager: true, tags, summary: 'Delete a scoped quick reply', params: idParams,
  }, async (request, reply) => {
    const { workspaceId } = request.context;
    await enabled(db, workspaceId);
    const deleted = await row(db, 'DELETE FROM service_replies WHERE workspace_id = $1 AND id = $2 RETURNING id', [workspaceId, request.params.id]);
    if (!deleted) throw notFound('Quick reply');
    reply.code(204).send();
  });
}
