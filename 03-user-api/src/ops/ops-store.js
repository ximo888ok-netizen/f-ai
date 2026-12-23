import { randomUUID } from 'node:crypto';
import { row, rows } from '../db.js';
import { notFound } from '../http.js';

const REVIEW_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'platform', 'review_id AS "reviewId"',
  'order_sn AS "orderSn"', 'goods_id AS "goodsId"', 'goods_name AS "goodsName"', 'score', 'content', 'images',
  'reply_text AS "replyText"', 'reply_status AS "replyStatus"', 'is_reported AS "isReported"',
  'report_type AS "reportType"', 'report_reason AS "reportReason"', 'ai_draft AS "aiDraft"', 'knowledge_sources AS "knowledgeSources"',
  'ai_report_analysis AS "aiReportAnalysis"', 'review_time AS "reviewTime"',
  'created_at AS "createdAt"', 'updated_at AS "updatedAt"',
].join(', ');

const INVITE_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'platform', 'order_id AS "orderId"',
  'buyer_uid AS "buyerUid"', 'buyer_nick AS "buyerNick"', 'buyer_encode_id AS "buyerEncodeId"',
  'product_name AS "productName"', 'content', 'status', 'sent_at AS "sentAt"', 'error',
  'created_at AS "createdAt"', 'updated_at AS "updatedAt"',
].join(', ');

const HISTORY_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'platform', 'kind',
  'input_data AS "inputData"', 'output_data AS "outputData"', 'synced_to_kb AS "syncedToKb"',
  'created_at AS "createdAt"',
].join(', ');

export async function upsertOpsReviews(db, workspaceId, shopId, platform, items) {
  let inserted = 0;
  let updated = 0;
  for (const r of items) {
    if (!r?.reviewId) continue;
    const existing = await row(db, 'SELECT id FROM ops_reviews WHERE shop_id = $1 AND review_id = $2', [shopId, String(r.reviewId)]);
    await db.query(
      `INSERT INTO ops_reviews (
         id, workspace_id, shop_id, platform, review_id, order_sn, goods_id, goods_name,
         score, content, images, reply_text, reply_status, is_reported, review_time
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15)
       ON CONFLICT (shop_id, review_id) DO UPDATE SET
         goods_name = COALESCE(NULLIF(EXCLUDED.goods_name, ''), ops_reviews.goods_name),
         content = COALESCE(NULLIF(EXCLUDED.content, ''), ops_reviews.content),
         reply_text = COALESCE(NULLIF(EXCLUDED.reply_text, ''), ops_reviews.reply_text),
         reply_status = GREATEST(ops_reviews.reply_status, EXCLUDED.reply_status),
         is_reported = ops_reviews.is_reported OR EXCLUDED.is_reported,
         updated_at = now()`,
      [
        randomUUID(), workspaceId, shopId, platform, String(r.reviewId),
        String(r.orderSn ?? ''), String(r.goodsId ?? ''), String(r.goodsName ?? ''),
        Number(r.score ?? 5), String(r.content ?? ''), JSON.stringify(r.images ?? []),
        String(r.replyText ?? ''), Number(r.replyStatus ?? 0), Boolean(r.isReported),
        String(r.reviewTime ?? ''),
      ],
    );
    if (existing) updated += 1; else inserted += 1;
  }
  return { inserted, updated };
}

export async function listOpsReviews(db, workspaceId, { shopId = null, platform = null, minScore = null, maxScore = null, unrepliedOnly = false, repliedOnly = false, limit = 100 } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  if (platform) { params.push(platform); cond.push(`platform = $${params.length}`); }
  if (minScore != null) { params.push(Number(minScore)); cond.push(`score >= $${params.length}`); }
  if (maxScore != null) { params.push(Number(maxScore)); cond.push(`score <= $${params.length}`); }
  if (unrepliedOnly) cond.push('reply_status = 0');
  if (repliedOnly) cond.push('reply_status > 0');
  params.push(Math.min(Math.max(1, Number(limit) || 100), 300));
  return rows(db, `SELECT ${REVIEW_COLS} FROM ops_reviews WHERE ${cond.join(' AND ')} ORDER BY updated_at DESC LIMIT $${params.length}`, params);
}

export async function getOpsReview(db, workspaceId, id) {
  const item = await row(db, `SELECT ${REVIEW_COLS} FROM ops_reviews WHERE workspace_id = $1 AND id = $2`, [workspaceId, id]);
  if (!item) throw notFound('Ops review');
  return item;
}

export async function saveOpsReviewDraft(db, workspaceId, id, aiDraft, sources=[]) {
  const item = await row(
    db,
    `UPDATE ops_reviews SET ai_draft = $3, knowledge_sources=$4::jsonb, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING ${REVIEW_COLS}`,
    [workspaceId, id, String(aiDraft ?? '').slice(0, 1000),JSON.stringify(sources)],
  );
  if (!item) throw notFound('Ops review');
  return item;
}

export async function markOpsReviewReplied(db, workspaceId, id, replyText) {
  const item = await row(
    db,
    `UPDATE ops_reviews SET reply_text = $3, reply_status = 1, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING ${REVIEW_COLS}`,
    [workspaceId, id, String(replyText ?? '').slice(0, 1000)],
  );
  if (!item) throw notFound('Ops review');
  return item;
}

export async function saveOpsReviewReportAnalysis(db, workspaceId, id, analysis) {
  const item = await row(
    db,
    `UPDATE ops_reviews SET ai_report_analysis = $3::jsonb, updated_at = now() WHERE workspace_id = $1 AND id = $2 RETURNING ${REVIEW_COLS}`,
    [workspaceId, id, JSON.stringify(analysis ?? {})],
  );
  if (!item) throw notFound('Ops review');
  return item;
}

export async function markOpsReviewReported(db, workspaceId, id, { reportType, describes }) {
  const item = await row(
    db,
    `UPDATE ops_reviews SET is_reported = true, report_type = $3, report_reason = $4, updated_at = now()
     WHERE workspace_id = $1 AND id = $2 RETURNING ${REVIEW_COLS}`,
    [workspaceId, id, String(reportType ?? '8'), String(describes ?? '').slice(0, 1000)],
  );
  if (!item) throw notFound('Ops review');
  return item;
}

export async function upsertOpsInvites(db, workspaceId, shopId, platform, orders) {
  let collected = 0;
  for (const o of orders) {
    if (!o?.orderId) continue;
    const inserted = await row(
      db,
      `INSERT INTO ops_invites (
         id, workspace_id, shop_id, platform, order_id, buyer_uid, buyer_nick, buyer_encode_id, product_name
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (shop_id, order_id) DO UPDATE SET
         buyer_nick = COALESCE(NULLIF(EXCLUDED.buyer_nick, ''), ops_invites.buyer_nick),
         buyer_encode_id = COALESCE(NULLIF(EXCLUDED.buyer_encode_id, ''), ops_invites.buyer_encode_id),
         product_name = COALESCE(NULLIF(EXCLUDED.product_name, ''), ops_invites.product_name),
         updated_at = now()
       RETURNING id`,
      [
        randomUUID(), workspaceId, shopId, platform, String(o.orderId),
        String(o.buyerUid ?? ''), String(o.buyerNick ?? ''), String(o.buyerEncodeId ?? ''),
        String(o.productName ?? '').slice(0, 300),
      ],
    );
    if (inserted) collected += 1;
  }
  return collected;
}

export async function listOpsInvites(db, workspaceId, { shopId = null, status = null, limit = 100 } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  if (status) { params.push(status); cond.push(`status = $${params.length}`); }
  params.push(Math.min(Math.max(1, Number(limit) || 100), 300));
  return rows(db, `SELECT ${INVITE_COLS} FROM ops_invites WHERE ${cond.join(' AND ')} ORDER BY updated_at DESC LIMIT $${params.length}`, params);
}

export async function getOpsInvite(db, workspaceId, id) {
  const item = await row(db, `SELECT ${INVITE_COLS} FROM ops_invites WHERE workspace_id = $1 AND id = $2`, [workspaceId, id]);
  if (!item) throw notFound('Ops invite');
  return item;
}

export async function updateOpsInviteContent(db, workspaceId, id, content) {
  const item = await row(
    db,
    `UPDATE ops_invites SET content = $3, error = '', updated_at = now() WHERE workspace_id = $1 AND id = $2 AND status='pending' RETURNING ${INVITE_COLS}`,
    [workspaceId, id, String(content ?? '').slice(0, 1000)],
  );
  if (!item) throw notFound('Ops invite');
  return item;
}

export async function markOpsInviteStatus(db, workspaceId, id, { status, error = '', content = null }) {
  const item = await row(
    db,
    `UPDATE ops_invites
     SET status = $3,
         error = $4,
         content = COALESCE($5, content),
         sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE sent_at END,
         updated_at = now()
     WHERE workspace_id = $1 AND id = $2 AND (($3='sent' AND status='sending') OR ($3='skipped' AND status='pending')) RETURNING ${INVITE_COLS}`,
    [workspaceId, id, status, String(error ?? '').slice(0, 500), content],
  );
  if (!item) throw notFound('Ops invite');
  return item;
}

export async function countTodaySentInvites(db, shopId) {
  const res = await row(
    db,
    `SELECT COUNT(*)::int AS count FROM ops_invites WHERE shop_id=ANY($1::uuid[]) AND (status='sending' OR
      (status IN ('sent','reviewed') AND sent_at >= date_trunc('day',now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'))`,
    [Array.isArray(shopId)?shopId:[shopId]],
  );
  return Number(res?.count ?? 0);
}

export async function markInvitesReviewedByOrders(db, shopId, orderIds) {
  const ids = [...new Set(orderIds.filter(Boolean).map(String))];
  if (!ids.length) return;
  await db.query(
    `UPDATE ops_invites SET status = 'reviewed', updated_at = now()
     WHERE shop_id = $1 AND order_id = ANY($2::text[]) AND status IN ('sent','pending','failed')`,
    [shopId, ids],
  );
}

export async function recordOpsHistory(db, workspaceId, { shopId = null, platform = 'pdd', kind, inputData = {}, outputData = {}, syncedToKb = false }) {
  return row(
    db,
    `INSERT INTO ops_optimization_history (id, workspace_id, shop_id, platform, kind, input_data, output_data, synced_to_kb)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) RETURNING ${HISTORY_COLS}`,
    [randomUUID(), workspaceId, shopId, platform, kind, JSON.stringify(inputData), JSON.stringify(outputData), Boolean(syncedToKb)],
  );
}

export async function listOpsHistory(db, workspaceId, { kind = null, limit = 50 } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (kind) { params.push(kind); cond.push(`kind = $${params.length}`); }
  params.push(Math.min(Math.max(1, Number(limit) || 50), 200));
  return rows(db, `SELECT ${HISTORY_COLS} FROM ops_optimization_history WHERE ${cond.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`, params);
}
