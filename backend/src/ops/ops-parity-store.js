import { randomUUID } from 'node:crypto';
import { row, rows } from '../db.js';
import { notFound } from '../http.js';
import { scheduleAnchor } from './ops-scheduler.js';

const SCHEDULE_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'mode',
  'daily_time AS "dailyTime"', 'report_type AS "reportType"', 'template', 'enabled',
  'time_zone AS "timezone"', 'CASE WHEN enabled THEN COALESCE(retry_at,next_run_at) END AS "nextRunAt"',
  'last_run_at AS "lastRunAt"', 'last_summary AS "lastSummary"', 'updated_at AS "updatedAt"',
].join(', ');

const TEMPLATE_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'platform', 'name', 'content', 'enabled',
  'created_at AS "createdAt"', 'updated_at AS "updatedAt"',
].join(', ');

const KOL_COLS = [
  'id', 'workspace_id AS "workspaceId"', 'shop_id AS "shopId"', 'daren_uid AS "darenUid"',
  'nickname', 'douyin_id AS "douyinId"', 'fans_count AS "fansCount"', 'gmv_30d AS "gmv30d"',
  'category', 'wechat', 'phone', 'status', 'pitch_draft AS "pitchDraft"', 'notes', 'updated_at AS "updatedAt"',
].join(', ');

export async function recordEnrollResults(db, workspaceId, shopId, activityId, activityName, rowsIn) {
  const saved = [];
  for (const item of rowsIn) {
    saved.push(await row(
      db,
      `INSERT INTO ops_enroll_records (id, workspace_id, shop_id, activity_id, activity_name, goods_id, goods_name, enroll_price, status, message)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id, shop_id AS "shopId", activity_id AS "activityId", activity_name AS "activityName", goods_id AS "goodsId", goods_name AS "goodsName", enroll_price AS "enrollPrice", status, message, created_at AS "createdAt"`,
      [
        randomUUID(), workspaceId, shopId, String(activityId), String(activityName ?? ''),
        String(item.goodsId), String(item.goodsName ?? ''), Number(item.enrollPrice ?? 0),
        String(item.status ?? 'failed'), String(item.message ?? '').slice(0, 400),
      ],
    ));
  }
  return saved;
}

export async function listEnrollRecords(db, workspaceId, { shopId = null, limit = 100 } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  params.push(Math.min(Math.max(1, Number(limit) || 100), 200));
  return rows(
    db,
    `SELECT id, shop_id AS "shopId", activity_id AS "activityId", activity_name AS "activityName", goods_id AS "goodsId", goods_name AS "goodsName", enroll_price AS "enrollPrice", status, message, created_at AS "createdAt"
     FROM ops_enroll_records WHERE ${cond.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`,
    params,
  );
}

export async function listReviewSchedules(db, workspaceId, { shopId = null } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  return rows(db, `SELECT ${SCHEDULE_COLS} FROM ops_review_schedules WHERE ${cond.join(' AND ')} ORDER BY updated_at DESC`, params);
}

export async function upsertReviewSchedule(db, workspaceId, {
  shopId, mode, dailyTime = '09:00', timezone = 'Asia/Shanghai', reportType = '8', template = '', enabled = true,
}, accountId) {
  const anchor = await scheduleAnchor(db, dailyTime, timezone);
  return row(
    db,
    `INSERT INTO ops_review_schedules (id, workspace_id, shop_id, mode, daily_time, report_type, template, enabled,
       account_id, time_zone, next_run_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (shop_id, mode) DO UPDATE SET
       account_id = EXCLUDED.account_id,
       time_zone = EXCLUDED.time_zone,
       next_run_at = EXCLUDED.next_run_at,
       retry_at = NULL,
       daily_time = EXCLUDED.daily_time,
       report_type = EXCLUDED.report_type,
       template = EXCLUDED.template,
       enabled = EXCLUDED.enabled,
       updated_at = now()
     WHERE ops_review_schedules.workspace_id = EXCLUDED.workspace_id
     RETURNING ${SCHEDULE_COLS}`,
    [randomUUID(), workspaceId, shopId, mode, dailyTime, reportType, template, Boolean(enabled), accountId, timezone, anchor],
  );
}

export async function listInviteTemplates(db, workspaceId, { platform = null } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (platform) { params.push(platform); cond.push(`(platform = $${params.length} OR platform = 'all')`); }
  return rows(db, `SELECT ${TEMPLATE_COLS} FROM ops_invite_templates WHERE ${cond.join(' AND ')} ORDER BY updated_at DESC`, params);
}

export async function createInviteTemplate(db, workspaceId, { platform = 'all', name, content }) {
  return row(
    db,
    `INSERT INTO ops_invite_templates (id, workspace_id, platform, name, content) VALUES ($1,$2,$3,$4,$5) RETURNING ${TEMPLATE_COLS}`,
    [randomUUID(), workspaceId, platform, name.trim(), content.trim()],
  );
}

export async function deleteInviteTemplate(db, workspaceId, id) {
  const d = await row(db, 'DELETE FROM ops_invite_templates WHERE workspace_id = $1 AND id = $2 RETURNING id', [workspaceId, id]);
  if (!d) throw notFound('Invite template');
  return d;
}

export async function listInviteBlacklist(db, workspaceId, { shopId = null } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  return rows(
    db,
    `SELECT id, shop_id AS "shopId", platform, buyer_uid AS "buyerUid", buyer_nick AS "buyerNick", reason, created_at AS "createdAt"
     FROM ops_invite_blacklist WHERE ${cond.join(' AND ')} ORDER BY created_at DESC`,
    params,
  );
}

export async function addInviteBlacklist(db, workspaceId, { shopId, platform, buyerUid, buyerNick = '', reason = '' }) {
  return row(
    db,
    `INSERT INTO ops_invite_blacklist (id, workspace_id, shop_id, platform, buyer_uid, buyer_nick, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (shop_id, buyer_uid) DO UPDATE SET reason = EXCLUDED.reason, buyer_nick = COALESCE(NULLIF(EXCLUDED.buyer_nick, ''), ops_invite_blacklist.buyer_nick)
     RETURNING id, shop_id AS "shopId", platform, buyer_uid AS "buyerUid", buyer_nick AS "buyerNick", reason, created_at AS "createdAt"`,
    [randomUUID(), workspaceId, shopId, platform, String(buyerUid), buyerNick, reason],
  );
}

export async function removeInviteBlacklist(db, workspaceId, id) {
  const d = await row(db, 'DELETE FROM ops_invite_blacklist WHERE workspace_id = $1 AND id = $2 RETURNING id', [workspaceId, id]);
  if (!d) throw notFound('Invite blacklist');
  return d;
}

export async function listBlacklistedBuyerUids(db, shopId) {
  const list = await rows(db, 'SELECT buyer_uid AS "buyerUid" FROM ops_invite_blacklist WHERE shop_id = $1', [shopId]);
  return new Set(list.map(x => String(x.buyerUid)));
}

export async function isBuyerBlacklisted(db, shopId, buyerUid) {
  const hit = await row(db, 'SELECT id FROM ops_invite_blacklist WHERE shop_id=ANY($1::uuid[]) AND buyer_uid=$2 LIMIT 1',
    [Array.isArray(shopId)?shopId:[shopId],String(buyerUid)]);
  return Boolean(hit);
}

export async function listKolDarens(db, workspaceId, { shopId = null, status = null } = {}) {
  const cond = ['workspace_id = $1'];
  const params = [workspaceId];
  if (shopId) { params.push(shopId); cond.push(`shop_id = $${params.length}`); }
  if (status) { params.push(status); cond.push(`status = $${params.length}`); }
  return rows(db, `SELECT ${KOL_COLS} FROM ops_kol_darens WHERE ${cond.join(' AND ')} ORDER BY updated_at DESC`, params);
}

export async function upsertKolDaren(db, workspaceId, data) {
  return row(
    db,
    `INSERT INTO ops_kol_darens (id, workspace_id, shop_id, daren_uid, nickname, douyin_id, fans_count, gmv_30d, category, wechat, phone, status, pitch_draft, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (shop_id, daren_uid) DO UPDATE SET
       nickname = COALESCE(NULLIF(EXCLUDED.nickname, ''), ops_kol_darens.nickname),
       douyin_id = COALESCE(NULLIF(EXCLUDED.douyin_id, ''), ops_kol_darens.douyin_id),
       fans_count = COALESCE(NULLIF(EXCLUDED.fans_count, 0), ops_kol_darens.fans_count),
       wechat = COALESCE(NULLIF(EXCLUDED.wechat, ''), ops_kol_darens.wechat),
       phone = COALESCE(NULLIF(EXCLUDED.phone, ''), ops_kol_darens.phone),
       notes = COALESCE(NULLIF(EXCLUDED.notes, ''), ops_kol_darens.notes),
       updated_at = now()
     RETURNING ${KOL_COLS}`,
    [
      randomUUID(), workspaceId, data.shopId, String(data.darenUid).trim(), String(data.nickname ?? ''),
      String(data.douyinId ?? ''), Number(data.fansCount ?? 0), String(data.gmv30d ?? ''),
      String(data.category ?? ''), String(data.wechat ?? ''), String(data.phone ?? ''),
      data.status ?? 'none', String(data.pitchDraft ?? ''), String(data.notes ?? ''),
    ],
  );
}

export async function updateKolDaren(db, workspaceId, id, patch) {
  const updated = await row(
    db,
    `UPDATE ops_kol_darens SET
       status = COALESCE($3, status), wechat = COALESCE($4, wechat), phone = COALESCE($5, phone),
       pitch_draft = COALESCE($6, pitch_draft), notes = COALESCE($7, notes), updated_at = now()
     WHERE workspace_id = $1 AND id = $2 RETURNING ${KOL_COLS}`,
    [workspaceId, id, patch.status ?? null, patch.wechat ?? null, patch.phone ?? null, patch.pitchDraft ?? null, patch.notes ?? null],
  );
  if (!updated) throw notFound('KOL daren');
  return updated;
}

export async function getOpsDeckSnapshot(db, workspaceId, platform) {
  const [shops, convs, reviews, invites, risks, enrolls] = await Promise.all([
    rows(db, 'SELECT id, platform, shop_name AS "shopName", platform_shop_id AS "platformShopId", account_name AS "accountName", account_role AS "accountRole", status, ai_enabled AS "aiEnabled" FROM cs_shops WHERE workspace_id = $1 AND platform = $2 ORDER BY created_at DESC', [workspaceId, platform]),
    rows(db, 'SELECT shop_id AS "shopId", unread_count AS "unreadCount", handoff_active AS "handoffActive" FROM cs_conversations WHERE workspace_id = $1 AND platform = $2', [workspaceId, platform]),
    rows(db, 'SELECT shop_id AS "shopId", score, reply_status AS "replyStatus", is_reported AS "isReported" FROM ops_reviews WHERE workspace_id = $1 AND platform = $2', [workspaceId, platform]),
    rows(db, 'SELECT shop_id AS "shopId", status FROM ops_invites WHERE workspace_id = $1 AND platform = $2', [workspaceId, platform]),
    rows(db, 'SELECT r.shop_id AS "shopId", r.reason, r.created_at AS "createdAt" FROM cs_risk_logs r JOIN cs_shops s ON s.id = r.shop_id WHERE r.workspace_id = $1 AND s.platform = $2 ORDER BY r.id DESC LIMIT 20', [workspaceId, platform]),
    rows(db, 'SELECT e.shop_id AS "shopId", e.status, e.goods_name AS "goodsName" FROM ops_enroll_records e JOIN cs_shops s ON s.id = e.shop_id WHERE e.workspace_id = $1 AND s.platform = $2 AND e.status = \'failed\' ORDER BY e.created_at DESC LIMIT 20', [workspaceId, platform]),
  ]);

  const signals = [];
  const fleet = shops.map(s => {
    const sConvs = convs.filter(c => c.shopId === s.id);
    const unread = sConvs.reduce((n, c) => n + (Number(c.unreadCount) || 0), 0);
    const handoffs = sConvs.filter(c => c.handoffActive).length;
    const sRevs = reviews.filter(r => r.shopId === s.id);
    const unreplied = sRevs.filter(r => !r.replyStatus).length;
    const badPending = sRevs.filter(r => r.score <= 3 && !r.isReported).length;
    const sInvs = invites.filter(v => v.shopId === s.id);
    const invPending = sInvs.filter(v => v.status === 'pending').length;
    const invSent = sInvs.filter(v => v.status === 'sent').length;
    const invReviewed = sInvs.filter(v => v.status === 'reviewed').length;
    const sRisks = risks.filter(r => r.shopId === s.id).length;
    const sEnrollFails = enrolls.filter(e => e.shopId === s.id).length;
    const pendingTotal = handoffs + badPending + invPending + sEnrollFails;

    if (s.status !== 'logged_in') {
      signals.push({ id: `auth-${s.id}`, level: 'critical', kind: '店铺授权', shopId: s.id, shopName: s.shopName, title: `${s.shopName} 登录态需要更新`, desc: '当前平台凭据未就绪或已失效，请前往店铺管理重登。', count: 1, targetTab: 'shops' });
    }
    if (handoffs > 0) {
      signals.push({ id: `ho-${s.id}`, level: 'critical', kind: '转人工', shopId: s.id, shopName: s.shopName, title: `${handoffs} 条会话等待人工接管`, desc: '买家请求人工或情绪波动，请前往 AI 客服处理。', count: handoffs, targetRoute: 'customer/live' });
    }
    if (badPending > 0) {
      signals.push({ id: `rev-${s.id}`, level: 'attention', kind: '评价处理', shopId: s.id, shopName: s.shopName, title: `${badPending} 条 1–3 星中差评待处理`, desc: '可前往评价与回评生成安抚回复或核查举报。', count: badPending, targetTab: 'reviews' });
    }
    if (invPending > 0) {
      signals.push({ id: `inv-${s.id}`, level: 'info', kind: '合规邀评', shopId: s.id, shopName: s.shopName, title: `${invPending} 笔已收货订单待邀评`, desc: '点击进入合规邀评批量生成温和回访文案。', count: invPending, targetTab: 'invites' });
    }

    return {
      ...s,
      pending: pendingTotal,
      metrics: {
        sessions: sConvs.length, unread, handoffs, unrepliedReviews: unreplied,
        badPending, invPending, invSent, invReviewed, risks: sRisks, enrollFailed: sEnrollFails,
      },
    };
  });

  return { platform, fleet, signals };
}
