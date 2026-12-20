import { randomUUID } from 'node:crypto';
import { row, rows } from '../db.js';
import { notFound } from '../http.js';

const CONV_COLUMNS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'platform',
  'customer_uid AS "customerUid"', 'customer_name AS "customerName"',
  'conversation_key AS "conversationKey"', 'last_message AS "lastMessage"',
  'last_direction AS "lastDirection"', 'unread_count AS "unreadCount"',
  'handoff_active AS "handoffActive"', 'handoff_reason AS "handoffReason"',
  'handoff_at AS "handoffAt"', 'last_message_at AS "lastMessageAt"',
  'control_revision::text AS "controlRevision"',
  'updated_at AS "updatedAt"',
].join(', ');

const MSG_COLUMNS = [
  'id::text AS id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"',
  'conversation_id AS "conversationId"', 'customer_uid AS "customerUid"',
  'msg_id AS "msgId"', 'direction', 'msg_type AS "msgType"', 'content',
  'raw_content AS "rawContent"', 'media_url AS "mediaUrl"',
  'replied_by AS "repliedBy"', 'created_at AS "createdAt"',
  'goods_ref AS "goodsRef"', 'sku_ref AS "skuRef"', 'answer_source AS "answerSource"', 'quality_label AS "qualityLabel"',
  'reply_state AS "replyState"',
].join(', ');

export async function upsertConversation(db, {
  workspaceId, shopId, platform, customerUid, customerName = '', conversationKey = '',
  lastMessage = '', lastDirection = 'in', incrementUnread = false,
}) {
  const key = conversationKey || `${platform}:${shopId}:${customerUid}`;
  return row(
    db,
    `INSERT INTO cs_conversations (
       id, workspace_id, shop_id, platform, customer_uid, customer_name, conversation_key,
       last_message, last_direction, unread_count, last_message_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())
     ON CONFLICT (shop_id, conversation_key) DO UPDATE SET
       customer_name = COALESCE(NULLIF(EXCLUDED.customer_name, ''), cs_conversations.customer_name),
       last_message = COALESCE(NULLIF(EXCLUDED.last_message, ''), cs_conversations.last_message),
       last_direction = EXCLUDED.last_direction,
       unread_count = CASE WHEN $11 THEN cs_conversations.unread_count + 1 ELSE 0 END,
       last_message_at = now(),
       updated_at = now()
     WHERE cs_conversations.workspace_id=EXCLUDED.workspace_id AND cs_conversations.customer_uid=EXCLUDED.customer_uid
     RETURNING ${CONV_COLUMNS}`,
    [
      randomUUID(), workspaceId, shopId, platform, customerUid, customerName, key,
      String(lastMessage).slice(0, 500), lastDirection, incrementUnread ? 1 : 0, incrementUnread,
    ],
  );
}

export async function isDuplicateCsMsg(db, shopId, msgId) {
  if (!msgId) return false;
  const hit = await row(db, 'SELECT id FROM cs_messages WHERE shop_id = $1 AND msg_id = $2 LIMIT 1', [shopId, String(msgId)]);
  return Boolean(hit);
}

export async function findRecentCsOutbound(db, shopId, customerUid, content, windowMs = 30000) {
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  return row(
    db,
    `SELECT id::text AS id, replied_by AS "repliedBy", msg_id AS "msgId"
     FROM cs_messages
     WHERE shop_id = $1 AND customer_uid = $2 AND direction = 'out' AND content = $3 AND created_at >= $4
     ORDER BY cs_messages.id DESC LIMIT 1`,
    [shopId, customerUid, content, cutoff],
  );
}

export async function backfillCsMsgId(db, id, msgId) {
  if (!id || !msgId) return;
  await db.query("UPDATE cs_messages SET msg_id = $2 WHERE id = $1 AND msg_id = ''", [id, String(msgId)]).catch(() => {});
}

export async function recordCsMessage(db, {
  workspaceId, shopId, platform, customerUid, customerName = '', conversationKey = '',
  msgId = '', direction, msgType = 'text', content, rawContent = '', mediaUrl = '', repliedBy = '',
  goodsRef = '', skuRef = '', answerSource = null, replyTo = null, manualDeliveryId = null,
}) {
  return db.transaction(async tx => {
    const shop = await row(tx, 'SELECT id FROM cs_shops WHERE workspace_id=$1 AND id=$2 AND platform=$3 FOR UPDATE',[workspaceId,shopId,platform]);
    if (!shop) throw notFound('CS shop');
    if (msgId) {
      // Serialize duplicate websocket and polling deliveries before mutating unread counts.
      if (await isDuplicateCsMsg(tx,shopId,msgId)) return {inserted:false,message:null,conversation:null};
    }
    const text = String(content ?? '').slice(0, 8000);
    const conv = await upsertConversation(tx, {
      workspaceId, shopId, platform, customerUid, customerName, conversationKey,
      lastMessage: text, lastDirection: direction, incrementUnread: direction === 'in',
    });
    if (!conv) throw notFound('CS conversation');
    const inserted = await row(
      tx,
      `INSERT INTO cs_messages (
         workspace_id, shop_id, conversation_id, customer_uid, msg_id, direction, msg_type,
         content, raw_content, media_url, replied_by, goods_ref, sku_ref, answer_source
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
       ON CONFLICT (shop_id, msg_id) WHERE msg_id <> '' DO NOTHING
       RETURNING ${MSG_COLUMNS}`,
      [workspaceId, shopId, conv.id, customerUid, String(msgId || ''), direction, msgType, text, rawContent, mediaUrl, repliedBy,
        String(goodsRef??''),String(skuRef??''),answerSource?JSON.stringify(answerSource):null],
    );
    if (replyTo && direction==='out') {
      await tx.query(`UPDATE cs_messages SET reply_state='confirmed' WHERE workspace_id=$1
        AND conversation_id=$2 AND id=$3 AND reply_state='sending'`,[workspaceId,conv.id,replyTo]);
    }
    // Commit the transcript and the terminal manual receipt together.
    if (manualDeliveryId) {
      if (!inserted || direction!=='out' || repliedBy!=='manual' ||
          !await row(tx,`UPDATE cs_manual_deliveries SET state='confirmed',message_id=$5,pending_body=NULL,updated_at=now()
            WHERE workspace_id=$1 AND shop_id=$2 AND conversation_id=$3 AND id=$4 AND state='sending' RETURNING id`,
          [workspaceId,shopId,conv.id,manualDeliveryId,inserted.id])) throw notFound('Pending manual delivery');
    }
    return { inserted: Boolean(inserted), message: inserted ?? null, conversation: conv };
  });
}

export async function listCsConversations(db, workspaceId, { shopId = null, platform = null, handoffOnly = false, limit = 50 } = {}) {
  const filters = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); filters.push(`shop_id = $${params.length}`); }
  if (platform) { params.push(platform); filters.push(`platform = $${params.length}`); }
  if (handoffOnly) filters.push('handoff_active = true');
  params.push(Math.min(Math.max(1, Number(limit) || 50), 200));
  return rows(
    db,
    `SELECT ${CONV_COLUMNS} FROM cs_conversations WHERE ${filters.join(' AND ')} ORDER BY last_message_at DESC LIMIT $${params.length}`,
    params,
  );
}

export async function getCsConversation(db, workspaceId, id) {
  const conv = await row(db, `SELECT ${CONV_COLUMNS} FROM cs_conversations WHERE workspace_id = $1 AND id = $2`, [workspaceId, id]);
  if (!conv) throw notFound('CS conversation');
  return conv;
}

export async function listCsMessages(db, workspaceId, conversationId, limit = 100) {
  const cap = Math.min(Math.max(1, Number(limit) || 100), 300);
  const items = await rows(
    db,
    `SELECT ${MSG_COLUMNS} FROM cs_messages WHERE workspace_id = $1 AND conversation_id = $2 ORDER BY cs_messages.id DESC LIMIT $3`,
    [workspaceId, conversationId, cap],
  );
  return items.reverse();
}

export async function getManualMessage(db, workspaceId, conversationId, id) {
  return row(db, `SELECT ${MSG_COLUMNS} FROM cs_messages
    WHERE workspace_id=$1 AND conversation_id=$2 AND id=$3 AND direction='out' AND replied_by='manual'`,
  [workspaceId,conversationId,id]);
}

export async function listRecentCustomerTurns(db, workspaceId, shopId, customerUid, limit = 16) {
  const items = await rows(
    db,
    `SELECT direction, msg_type AS "msgType", content, media_url AS "mediaUrl", replied_by AS "repliedBy"
     FROM cs_messages
     WHERE workspace_id = $1 AND shop_id = $2 AND customer_uid = $3
     ORDER BY cs_messages.id DESC LIMIT $4`,
    [workspaceId, shopId, customerUid, limit],
  );
  return items.reverse();
}

export async function setConversationHandoff(db, workspaceId, shopId, customerUid, { active, reason = '' }) {
  return row(
    db,
    `UPDATE cs_conversations
     SET handoff_active = $4,
         control_revision = control_revision + 1,
         handoff_reason = CASE WHEN $4 THEN $5 ELSE '' END,
         handoff_at = CASE WHEN $4 THEN now() ELSE NULL END,
         updated_at = now()
     WHERE workspace_id = $1 AND shop_id = $2 AND customer_uid = $3
     RETURNING ${CONV_COLUMNS}`,
    [workspaceId, shopId, customerUid, active === true, String(reason ?? '').slice(0, 300)],
  );
}

export async function listActiveHandoffs(db, workspaceId, shopId = null) {
  const params = [workspaceId];
  const filter = shopId ? (params.push(shopId), ` AND shop_id = $${params.length}`) : '';
  return rows(
    db,
    `SELECT ${CONV_COLUMNS} FROM cs_conversations WHERE workspace_id = $1 AND handoff_active = true${filter} ORDER BY handoff_at DESC NULLS LAST`,
    params,
  );
}

export async function loadSyncSeq(db, shopId) {
  const r = await row(db, 'SELECT last_seq AS "lastSeq" FROM cs_sync_state WHERE shop_id = $1', [shopId]);
  return r ? Number(r.lastSeq) : 0;
}

export async function saveSyncSeq(db, shopId, seq) {
  await db.query(
    `INSERT INTO cs_sync_state (shop_id, last_seq, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (shop_id) DO UPDATE SET last_seq = GREATEST(cs_sync_state.last_seq, EXCLUDED.last_seq), updated_at = now()`,
    [shopId, Number(seq) || 0],
  );
}

export async function recordSyncGap(db, shopId, fromSeq, toSeq) {
  await db.query('INSERT INTO cs_sync_gaps (shop_id, from_seq, to_seq) VALUES ($1, $2, $3)', [shopId, fromSeq, toSeq]);
}

export async function listOpenSyncGaps(db, shopId) {
  return rows(
    db,
    'SELECT id::text AS id, from_seq AS "fromSeq", to_seq AS "toSeq" FROM cs_sync_gaps WHERE shop_id = $1 AND resolved = false ORDER BY cs_sync_gaps.id ASC',
    [shopId],
  );
}

export async function resolveSyncGap(db, id) {
  await db.query('UPDATE cs_sync_gaps SET resolved = true WHERE id = $1', [id]);
}

export async function insertRiskLog(db, workspaceId, shopId, category, reason, detail = '') {
  return row(
    db,
    `INSERT INTO cs_risk_logs (workspace_id, shop_id, category, reason, detail)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING id::text AS id, shop_id AS "shopId", category, reason, detail, created_at AS "createdAt"`,
    [workspaceId, shopId, category, String(reason).slice(0, 500), String(detail ?? '').slice(0, 2000)],
  );
}

export async function listRiskLogs(db, workspaceId, { shopId = null, limit = 100 } = {}) {
  const params = [workspaceId];
  const filter = shopId ? (params.push(shopId), ` AND shop_id = $${params.length}`) : '';
  params.push(Math.min(Math.max(1, Number(limit) || 100), 300));
  return rows(
    db,
    `SELECT id::text AS id, shop_id AS "shopId", category, reason, detail, created_at AS "createdAt"
     FROM cs_risk_logs WHERE workspace_id = $1${filter} ORDER BY cs_risk_logs.id DESC LIMIT $${params.length}`,
    params,
  );
}
