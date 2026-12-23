import { randomUUID } from 'node:crypto';
import { searchTerms } from '../customer-answer.js';
import { row, rows } from '../db.js';
import { notFound } from '../http.js';
import { documentVisible } from '../knowledge-access-policy.js';

const RULE_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'rule_type AS "ruleType"',
  'match_mode AS "matchMode"', 'pattern', 'product_id AS "productId"', 'reply',
  'reply_once AS "replyOnce"', 'priority', 'enabled', 'created_at AS "createdAt"', 'updated_at AS "updatedAt"',
].join(', ');

const KB_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'platform', 'kind',
  'goods_id AS "goodsId"', 'title', 'content', 'metadata', 'enabled',
  'bridge_source AS "bridgeSource"', 'bridge_document_id AS "documentId"',
  'created_at AS "createdAt"', 'updated_at AS "updatedAt"',
].join(', ');

export async function listCsRules(db, workspaceId, { shopId = null, ruleType = null, includeGlobal = true } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) {
    params.push(shopId);
    cond.push(includeGlobal ? `(shop_id = $${params.length} OR shop_id IS NULL)` : `shop_id = $${params.length}`);
  }
  if (ruleType) { params.push(ruleType); cond.push(`rule_type = $${params.length}`); }
  return rows(db, `SELECT ${RULE_COLS} FROM cs_rules WHERE ${cond.join(' AND ')} ORDER BY priority ASC, created_at ASC`, params);
}

export async function createCsRule(db, workspaceId, data) {
  if (data.shopId && !await row(db,'SELECT id FROM cs_shops WHERE workspace_id=$1 AND id=$2',[workspaceId,data.shopId])) {
    throw notFound('CS shop');
  }
  return row(
    db,
    `INSERT INTO cs_rules (id, workspace_id, shop_id, rule_type, match_mode, pattern, product_id, reply, reply_once, priority, enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${RULE_COLS}`,
    [
      randomUUID(), workspaceId, data.shopId ?? null, data.ruleType, data.matchMode ?? 'contains',
      data.pattern ?? '', data.productId ?? '', data.reply ?? '',
      data.replyOnce === true, data.priority ?? 100, data.enabled !== false,
    ],
  );
}

export async function updateCsRule(db, workspaceId, id, patch) {
  const updated = await row(
    db,
    `UPDATE cs_rules SET
       match_mode = COALESCE($3, match_mode),
       pattern = COALESCE($4, pattern),
       product_id = COALESCE($5, product_id),
       reply = COALESCE($6, reply),
       reply_once = COALESCE($7, reply_once),
       priority = COALESCE($8, priority),
       enabled = COALESCE($9, enabled),
       updated_at = now()
     WHERE workspace_id = $1 AND id = $2 RETURNING ${RULE_COLS}`,
    [workspaceId, id, patch.matchMode ?? null, patch.pattern ?? null, patch.productId ?? null, patch.reply ?? null, patch.replyOnce ?? null, patch.priority ?? null, patch.enabled ?? null],
  );
  if (!updated) throw notFound('CS rule');
  return updated;
}

export async function deleteCsRule(db, workspaceId, id) {
  const deleted = await row(db, 'DELETE FROM cs_rules WHERE workspace_id = $1 AND id = $2 RETURNING id', [workspaceId, id]);
  if (!deleted) throw notFound('CS rule');
  return deleted;
}

export async function createCsTicket(db, workspaceId, shopId, { customerUid, issue, orderSn = '', aiAttempt = '' }) {
  return row(
    db,
    `INSERT INTO cs_tickets (workspace_id, shop_id, customer_uid, issue, order_sn, ai_attempt)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id::text AS id, shop_id AS "shopId", customer_uid AS "customerUid", issue, order_sn AS "orderSn", ai_attempt AS "aiAttempt", status, created_at AS "createdAt"`,
    [workspaceId, shopId, customerUid, String(issue).slice(0, 1000), String(orderSn ?? ''), String(aiAttempt ?? '')],
  );
}

export async function listCsTickets(db, workspaceId, { shopId = null, status = null, limit = 100 } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  if (status) { params.push(status); cond.push(`status = $${params.length}`); }
  params.push(Math.min(Math.max(1, Number(limit) || 100), 300));
  return rows(
    db,
    `SELECT id::text AS id, shop_id AS "shopId", customer_uid AS "customerUid", issue, order_sn AS "orderSn", ai_attempt AS "aiAttempt", status, created_at AS "createdAt", updated_at AS "updatedAt"
     FROM cs_tickets WHERE ${cond.join(' AND ')} ORDER BY cs_tickets.id DESC LIMIT $${params.length}`,
    params,
  );
}

export async function updateCsTicket(db, workspaceId, id, { status }) {
  const updated = await row(
    db,
    `UPDATE cs_tickets SET status = $3, updated_at = now() WHERE workspace_id = $1 AND id = $2
     RETURNING id::text AS id, shop_id AS "shopId", customer_uid AS "customerUid", issue, order_sn AS "orderSn", status, updated_at AS "updatedAt"`,
    [workspaceId, id, status],
  );
  if (!updated) throw notFound('CS ticket');
  return updated;
}

export async function distillHumanMemory(db, workspaceId, shopId, customerUid, triggerReason, transferAt) {
  const manual = await row(
    db,
    `SELECT content FROM cs_messages
     WHERE workspace_id = $1 AND shop_id = $2 AND customer_uid = $3 AND direction = 'out' AND replied_by = 'manual' AND created_at >= $4
     ORDER BY id ASC LIMIT 1`,
    [workspaceId, shopId, customerUid, transferAt],
  );
  if (!manual?.content?.trim()) return null;
  const inbound = await rows(
    db,
    `SELECT content FROM cs_messages
     WHERE workspace_id = $1 AND shop_id = $2 AND customer_uid = $3 AND direction = 'in' AND created_at <= $4
     ORDER BY id DESC LIMIT 3`,
    [workspaceId, shopId, customerUid, transferAt],
  );
  const question = inbound.reverse().map(r => r.content).join(' | ').trim().slice(0, 600);
  if (!question) return null;
  const dup = await row(
    db,
    'SELECT id FROM cs_agent_memories WHERE workspace_id = $1 AND shop_id = $2 AND customer_question = $3 AND human_reply = $4 LIMIT 1',
    [workspaceId, shopId, question, manual.content.trim()],
  );
  if (dup) return null;
  return row(
    db,
    `INSERT INTO cs_agent_memories (workspace_id, shop_id, customer_uid, trigger_reason, customer_question, human_reply)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id::text AS id, shop_id AS "shopId", trigger_reason AS "triggerReason", customer_question AS "customerQuestion", human_reply AS "humanReply", hit_count AS "hitCount", enabled, created_at AS "createdAt"`,
    [workspaceId, shopId, customerUid, String(triggerReason ?? '').slice(0, 200), question, manual.content.trim().slice(0, 2000)],
  );
}

export async function searchAgentMemories(db, workspaceId, shopId, query, limit = 5, customerUid = null) {
  const all = await rows(
    db,
    `SELECT id::text AS id, customer_question AS "customerQuestion", human_reply AS "humanReply", hit_count AS "hitCount"
     FROM cs_agent_memories WHERE workspace_id = $1 AND shop_id = $2 AND enabled = true AND (customer_uid='' OR customer_uid=$3) ORDER BY hit_count DESC, cs_agent_memories.id DESC LIMIT 40`,
    [workspaceId, shopId,customerUid],
  );
  if (!all.length) return [];
  const terms = searchTerms(String(query ?? ''));
  const scored = all
    .map(m => ({ ...m, score: terms.reduce((s, t) => s + (m.customerQuestion.toLowerCase().includes(t) ? 2 : m.humanReply.toLowerCase().includes(t) ? 1 : 0), 0) }))
    .filter(m => !terms.length || m.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  for (const hit of scored) {
    await db.query('UPDATE cs_agent_memories SET hit_count = hit_count + 1 WHERE id = $1', [hit.id]).catch(() => {});
  }
  return scored;
}

export async function createManualMemory(db, workspaceId, { shopId, customerQuestion, humanReply, triggerReason = '人工录入' }) {
  return row(
    db,
    `INSERT INTO cs_agent_memories (workspace_id, shop_id, customer_uid, trigger_reason, customer_question, human_reply)
     VALUES ($1,$2,'',$3,$4,$5)
     RETURNING id::text AS id, shop_id AS "shopId", trigger_reason AS "triggerReason", customer_question AS "customerQuestion", human_reply AS "humanReply", hit_count AS "hitCount", enabled, created_at AS "createdAt"`,
    [workspaceId, shopId, String(triggerReason).slice(0, 200), String(customerQuestion).trim().slice(0, 1000), String(humanReply).trim().slice(0, 2000)],
  );
}

export async function listAgentMemories(db, workspaceId, { shopId = null, limit = 100 } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  params.push(Math.min(Math.max(1, Number(limit) || 100), 300));
  return rows(
    db,
    `SELECT id::text AS id, shop_id AS "shopId", customer_uid AS "customerUid", trigger_reason AS "triggerReason", customer_question AS "customerQuestion", human_reply AS "humanReply", hit_count AS "hitCount", enabled, created_at AS "createdAt"
     FROM cs_agent_memories WHERE ${cond.join(' AND ')} ORDER BY cs_agent_memories.id DESC LIMIT $${params.length}`,
    params,
  );
}

export async function updateAgentMemory(db, workspaceId, id, patch) {
  const updated = await row(
    db,
    `UPDATE cs_agent_memories SET enabled = COALESCE($3, enabled), customer_question = COALESCE($4, customer_question), human_reply = COALESCE($5, human_reply), updated_at = now()
     WHERE workspace_id = $1 AND id = $2
     RETURNING id::text AS id, enabled, customer_question AS "customerQuestion", human_reply AS "humanReply"`,
    [workspaceId, id, patch.enabled ?? null, patch.customerQuestion ?? null, patch.humanReply ?? null],
  );
  if (!updated) throw notFound('CS memory');
  return updated;
}

export async function deleteAgentMemory(db, workspaceId, id) {
  const deleted = await row(db, 'DELETE FROM cs_agent_memories WHERE workspace_id = $1 AND id = $2 RETURNING id', [workspaceId, id]);
  if (!deleted) throw notFound('CS memory');
  return deleted;
}

export async function listCsKnowledge(db, workspaceId, { platform = null, shopId = null, kind = null } = {}, accountId=null) {
  const cond = ['workspace_id = $1',`(bridge_document_id IS NULL OR EXISTS(
    SELECT 1 FROM documents d WHERE d.workspace_id=$1 AND d.id=cs_knowledge.bridge_document_id
      AND ${documentVisible('d','$2')}))`];
  const params = [workspaceId,accountId];
  if (platform) { params.push(platform); cond.push(`platform = $${params.length}`); }
  if (shopId) { params.push(shopId); cond.push(`(shop_id = $${params.length} OR shop_id IS NULL)`); }
  if (kind) { params.push(kind); cond.push(`kind = $${params.length}`); }
  return rows(db, `SELECT ${KB_COLS} FROM cs_knowledge WHERE ${cond.join(' AND ')} ORDER BY kind, updated_at DESC`, params);
}

export async function createCsKnowledge(db, workspaceId, data) {
  if (data.shopId && !await row(db,'SELECT id FROM cs_shops WHERE workspace_id=$1 AND id=$2 AND platform=$3',
    [workspaceId,data.shopId,data.platform])) throw notFound('CS shop');
  return row(
    db,
    `INSERT INTO cs_knowledge (id, workspace_id, shop_id, platform, kind, goods_id, title, content, metadata, enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING ${KB_COLS}`,
    [randomUUID(), workspaceId, data.shopId ?? null, data.platform, data.kind, data.goodsId ?? '', data.title, data.content, JSON.stringify(data.metadata ?? {}), data.enabled !== false],
  );
}

export async function batchCreateCsKnowledge(db, workspaceId, { shopId = null, platform, kind = 'faq', items = [] }) {
  const inserted = [];
  for (const item of items) {
    const title = String(item?.title ?? '').trim().slice(0, 200);
    const content = String(item?.content ?? '').trim().slice(0, 8000);
    if (!title || !content) continue;
    const entry = await createCsKnowledge(db, workspaceId, {
      shopId,
      platform,
      kind: item.kind || kind,
      goodsId: String(item.goodsId ?? '').slice(0, 64),
      title,
      content,
      metadata: item.metadata ?? {},
      enabled: item.enabled !== false,
    });
    inserted.push(entry);
  }
  return inserted;
}

export async function updateCsKnowledge(db, workspaceId, id, patch) {
  const updated = await row(
    db,
    `UPDATE cs_knowledge SET title = COALESCE($3, title), content = COALESCE($4, content), goods_id = COALESCE($5, goods_id), metadata = COALESCE($6::jsonb, metadata), enabled = COALESCE($7, enabled), updated_at = now()
     WHERE workspace_id = $1 AND id = $2 AND bridge_source IS NULL RETURNING ${KB_COLS}`,
    [workspaceId, id, patch.title ?? null, patch.content ?? null, patch.goodsId ?? null, patch.metadata ? JSON.stringify(patch.metadata) : null, patch.enabled ?? null],
  );
  if (!updated) throw notFound('CS knowledge');
  return updated;
}

export async function deleteCsKnowledge(db, workspaceId, id) {
  const deleted = await row(db, `DELETE FROM cs_knowledge WHERE workspace_id = $1 AND id = $2
    AND bridge_document_id IS NULL AND bridge_source IS DISTINCT FROM 'catalog' RETURNING id`, [workspaceId, id]);
  if (!deleted) throw notFound('CS knowledge');
  return deleted;
}

export async function searchCsKnowledge(db, workspaceId, { shopId = null, platform = null, query = '', goodsId = '', limit = 6, faqOnly = false } = {}) {
  const cond = ['workspace_id = $1', 'enabled = true'];
  const params = [workspaceId];
  if (platform) { params.push(platform); cond.push(`platform = $${params.length}`); }
  if (shopId) { params.push(shopId); cond.push(`(shop_id = $${params.length} OR shop_id IS NULL)`); }
  if (shopId) cond.push("(shop_id IS NOT NULL OR (kind='faq' AND goods_id=''))");
  if (faqOnly) cond.push("kind='faq' AND goods_id=''");
  if (goodsId) { params.push(String(goodsId)); cond.push(`goods_id = $${params.length}`); }
  const items = await rows(db, `SELECT ${KB_COLS} FROM cs_knowledge WHERE ${cond.join(' AND ')} ORDER BY updated_at DESC LIMIT 80`, params);
  const terms = searchTerms(String(query || ''));
  const matched = items.filter(item => !query || goodsId || item.title.toLowerCase().includes(String(query).toLowerCase())
    || item.content.toLowerCase().includes(String(query).toLowerCase())
    || terms.some(t => (item.title + ' ' + item.content).toLowerCase().includes(t)));
  const results = matched.slice(0, limit).map(x => ({ source: 'cs_knowledge', kind: x.kind, goodsId: x.goodsId, title: x.title, content: x.content, metadata: x.metadata }));
  return results;
}
