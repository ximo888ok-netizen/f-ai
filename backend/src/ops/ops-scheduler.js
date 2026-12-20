import { randomUUID } from 'node:crypto';
import { row, rows } from '../db.js';
import { ApiError, bool, choice, invalid, notFound, object, page, paginate, route, text, uuid } from '../http.js';
import { audit } from '../merchant-audit.js';
import { requireFeature } from '../merchant-features.js';
import { notify } from '../notifications.js';
import { dailyReport, requireBook } from './ops-daily.js';

const common = { manager: true, feature: 'operations', tags: ['AI Operations'] };
const scheduleCols = `id, book_id AS "bookId", daily_time AS "dailyTime", time_zone AS timezone, enabled,
  CASE WHEN enabled THEN COALESCE(retry_at,next_run_at) END AS "nextRunAt",
  last_run_at AS "lastRunAt", last_summary AS "lastSummary"`;
const runCols = `id, schedule_id AS "scheduleId", shop_id AS "shopId", book_id AS "bookId", kind,
  run_day::text AS "runDay", status, attempts, error_code AS "errorCode", result, updated_at AS "updatedAt"`;
export const timingFields = {
  dailyTime: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
  timezone: text(80), enabled: bool,
};

// Today's slot is immediately eligible if already due. Retain the wall-clock
// time across DST by calculating each slot from a local date, never adding 24 h.
export async function scheduleAnchor(tx, dailyTime, timezone) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    const stamp = await row(tx, `SELECT ((now() AT TIME ZONE $1)::date + $2::time) AT TIME ZONE $1 AS anchor`,
      [timezone, dailyTime]);
    return stamp.anchor;
  } catch (err) {
    if (err instanceof RangeError || err.code === '22023' || err.code === '22007') throw invalid('无效的时区或时间');
    throw err;
  }
}

// Only consider synchronized low-score reviews. Reuse existing AI assessments
// without calling a paid model or sending customer data to a third party.
// Both modes share one inbox. New evidence may improve a pending suggestion
// but cannot reopen a decision the operator has already made.
async function inspectReviews(tx, job, runId) {
  const { workspace_id, shop_id, kind, report_type } = job;
  const shop = await row(tx, 'SELECT platform FROM cs_shops WHERE workspace_id=$1 AND id=$2 FOR SHARE', [workspace_id, shop_id]);
  if (!shop) throw notFound('Shop');
  const stats = await row(tx, `WITH candidates AS (
      SELECT id, ai_report_analysis AS ai, updated_at FROM ops_reviews
      WHERE workspace_id=$1 AND shop_id=$2 AND platform=$3 AND score BETWEEN 1 AND 3 AND NOT is_reported
    ), assessed AS (
      SELECT *, ($4='ai' AND ai->'shouldReport' IN ('true'::jsonb,'false'::jsonb)) IS TRUE AS has_analysis
      FROM candidates
    ), findings AS (
      INSERT INTO ops_review_findings(review_id,workspace_id,shop_id,run_id,source,recommendation,report_type)
      SELECT id,$1,$2,$5,CASE WHEN has_analysis THEN 'prior-analysis' ELSE 'rule' END,
        CASE WHEN has_analysis AND ai->'shouldReport'='true'::jsonb AND ai->>'reportType' IN ('1','2','3','8')
                    AND $3='pdd' THEN 'verify-evidence'
             WHEN $4='ai' AND NOT has_analysis THEN 'needs-analysis'
             ELSE 'service-follow-up' END,
        CASE WHEN has_analysis AND ai->'shouldReport'='true'::jsonb AND ai->>'reportType' IN ('1','2','3','8')
                    AND $3='pdd' THEN ai->>'reportType' END
      FROM assessed ORDER BY id
      ON CONFLICT (review_id) DO UPDATE SET source=EXCLUDED.source, run_id=EXCLUDED.run_id,
        recommendation=EXCLUDED.recommendation, report_type=EXCLUDED.report_type
      WHERE ops_review_findings.workspace_id=EXCLUDED.workspace_id AND ops_review_findings.shop_id=EXCLUDED.shop_id
        AND ops_review_findings.state='pending' AND ops_review_findings.source='rule' AND EXCLUDED.source='prior-analysis'
      RETURNING review_id
    ) SELECT count(*)::int AS inspected, count(*) FILTER (WHERE has_analysis)::int AS "withAnalysis",
      max(updated_at) AS "latestRecordAt", (SELECT count(*)::int FROM findings) AS "newOrUpdated" FROM assessed`,
    [workspace_id, shop_id, shop.platform, kind, runId]);
  return { ...stats, source: 'synced-reviews', delivery: 'manual-review-only', submitted: 0,
    configuredReportType: kind === 'scheduled' ? report_type : null };
}

async function claim(tx, type, now) {
  const daily = type === 'daily';
  const table = daily ? 'ops_daily_schedules' : 'ops_review_schedules';
  const job = await row(tx, `SELECT s.*, ${daily ? "'daily'" : 's.mode'} AS kind,
      (s.next_run_at AT TIME ZONE s.time_zone)::date::text AS day,
      ($1::timestamptz AT TIME ZONE s.time_zone)::date::text AS today,
      ((s.next_run_at AT TIME ZONE s.time_zone)::date-1)::text AS yesterday
    FROM ${table} s WHERE s.enabled AND s.next_run_at <= $1 AND (s.retry_at IS NULL OR s.retry_at <= $1)
      AND NOT EXISTS (SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id=s.workspace_id)
    ORDER BY s.next_run_at,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED`, [now]);
  if (!job) return null;
  // Cutover takes an exclusive workspace lock before installing its route.
  // Recheck under a shared lock, including a cutover committed after the scan.
  await tx.query('SELECT id FROM workspaces WHERE id=$1 FOR SHARE', [job.workspace_id]);
  if (await row(tx, 'SELECT 1 FROM workspace_database_routes WHERE workspace_id=$1', [job.workspace_id])) return null;
  // A failed attempt is retried with the same run ID and original date.
  // A completed slot remains closed even after a settings edit or a restart.
  const run = await row(tx, `INSERT INTO ops_schedule_runs
      (id,workspace_id,account_id,schedule_id,shop_id,book_id,kind,run_day,status,attempts)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'retrying',1)
    ON CONFLICT (workspace_id,kind,schedule_id,run_day) DO UPDATE SET
      account_id=EXCLUDED.account_id,attempts=ops_schedule_runs.attempts+1
    WHERE ops_schedule_runs.status='retrying' AND ops_schedule_runs.attempts<3
    RETURNING id,attempts`, [randomUUID(), job.workspace_id, job.account_id, job.id,
    job.shop_id ?? null, job.book_id ?? null, job.kind, job.day]);
  return { table, job, run };
}

async function dispatchOne({ db, identityDb, now }, type) {
  return db.transaction(async tx => {
    const slot = await claim(tx, type, now);
    if (!slot) return false;
    const { table, job, run } = slot;
    const context = { workspaceId: job.workspace_id, accountId: job.account_id };
    let retry = null;
    let summary = null;
    if (run) {
      let result = {};
      let status = 'succeeded';
      let code = null;
      await tx.query('SAVEPOINT ops_job');
      try {
        const owner = await row(identityDb === db ? tx : identityDb, `SELECT m.role,
            (SELECT unlocked FROM account_plugin_entitlements WHERE account_id=m.account_id AND plugin_id='operations') AS unlocked
          FROM memberships m WHERE m.workspace_id=$1 AND m.account_id=$2 AND m.state='active'
            AND m.role IN ('owner','admin') FOR SHARE OF m`,
        [context.workspaceId, context.accountId]);
        if (!owner) throw new ApiError(403, 'MEMBERSHIP_REVOKED', 'Schedule owner can no longer manage this workspace');
        if (owner.unlocked === false) throw new ApiError(403, 'PLUGIN_LOCKED', 'Operations access revoked');
        await requireFeature(tx, context, 'operations', null, true);
        result = type === 'daily'
          ? await dailyReport(tx, context.workspaceId, job.book_id, job.yesterday, job.today)
          : await inspectReviews(tx, job, run.id);
        const alerts = type === 'daily' ? result.alerts.length : result.newOrUpdated;
        summary = type === 'daily'
          ? `${result.day} 经营日报已生成，${alerts} 项提醒`
          : `检查 ${result.inspected} 条已同步评价，新增或更新 ${alerts} 条人工复核建议，未外发`;
        if (alerts) await notify(tx, context.workspaceId, context.accountId, 'task', 'ops.attention',
          'ops:' + run.id, { runId: run.id, kind: job.kind, alerts, summary });
      } catch (err) {
        await tx.query('ROLLBACK TO SAVEPOINT ops_job');
        result = {};
        // Never store provider/SQL messages or customer information in errors.
        code = err instanceof ApiError ? err.code : 'OPS_EXECUTION_FAILED';
        if (run.attempts < 3 && !(err instanceof ApiError && err.statusCode < 500)) {
          status = 'retrying';
          retry = new Date(now.getTime() + (run.attempts === 1 ? 60_000 : 300_000));
        } else {
          status = 'failed';
        }
        summary = status === 'failed' ? '执行失败，请核对权限和数据' : '执行失败，等待自动重试';
      }
      await tx.query('RELEASE SAVEPOINT ops_job');
      await tx.query(`UPDATE ops_schedule_runs SET status=$2,result=$3,error_code=$4,updated_at=$5 WHERE id=$1`,
        [run.id, status, result, code, now]);
      await audit(tx, { context, id: run.id }, 'workspace', 'ops.schedule.' + status, job.id,
        { runId: run.id, kind: job.kind, day: job.day, attempt: run.attempts, code });
    }
    await tx.query(`UPDATE ${table} SET
      next_run_at=CASE WHEN $2::timestamptz IS NULL THEN (($3::date+1)+daily_time::time) AT TIME ZONE time_zone ELSE next_run_at END,
      retry_at=$2, last_run_at=CASE WHEN $4::text IS NULL THEN last_run_at ELSE $5 END,
      last_summary=COALESCE($4,last_summary) WHERE id=$1`, [job.id, retry, job.day, summary, now]);
    return true;
  });
}

// Only local, transactional work is performed while holding the row lock.
// Death of a worker rolls back the run and leaves the same slot eligible.
export async function dispatchOpsSchedules({ db, identityDb = db, now = new Date() }) {
  let count = 0;
  for (const type of ['review', 'daily']) {
    for (let i = 0; i < 5; i++) {
      if (!await dispatchOne({ db, identityDb, now }, type)) break;
      count++;
    }
  }
  return count;
}

async function saveDailySchedule(tx, req) {
  const { workspaceId, accountId } = req.context;
  const { bookId, dailyTime = '09:00', timezone = 'Asia/Shanghai', enabled = true } = req.body;
  await requireBook(tx, workspaceId, bookId);
  const anchor = await scheduleAnchor(tx, dailyTime, timezone);
  const schedule = await row(tx, `INSERT INTO ops_daily_schedules
      (id,workspace_id,account_id,book_id,daily_time,time_zone,enabled,next_run_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (book_id) DO UPDATE SET account_id=EXCLUDED.account_id, daily_time=EXCLUDED.daily_time,
      time_zone=EXCLUDED.time_zone, enabled=EXCLUDED.enabled, next_run_at=EXCLUDED.next_run_at,
      retry_at=NULL, updated_at=now()
    WHERE ops_daily_schedules.workspace_id=EXCLUDED.workspace_id RETURNING ${scheduleCols}`,
  [randomUUID(), workspaceId, accountId, bookId, dailyTime, timezone, enabled, anchor]);
  await audit(tx, req, 'workspace', 'ops.daily.schedule', schedule.id, { bookId, dailyTime, timezone, enabled });
  return { schedule };
}

async function manualReport(tx, req, preview) {
  const { bookId, day } = preview ? req.query : req.body;
  const { workspaceId, accountId } = req.context;
  const { today } = await row(tx, "SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS today");
  if (day > today || day < '0001-01-02') throw invalid('请选择有效的历史日期');
  if (preview) return dailyReport(tx, workspaceId, bookId, day, today);
  const run = await row(tx, `INSERT INTO ops_schedule_runs
      (id,workspace_id,account_id,schedule_id,book_id,kind,run_day,status,attempts)
    VALUES ($1,$2,$3,$4,$4,'manual',$5,'succeeded',1)
    ON CONFLICT DO NOTHING RETURNING id`, [randomUUID(), workspaceId, accountId, bookId, day]);
  if (run) {
    const result = await dailyReport(tx, workspaceId, bookId, day, today);
    await tx.query('UPDATE ops_schedule_runs SET result=$1 WHERE id=$2', [result, run.id]);
    await audit(tx, req, 'workspace', 'ops.daily.manual', run.id, { day, bookId, alerts: result.alerts.length });
  }
  return row(tx, `SELECT ${runCols} FROM ops_schedule_runs
    WHERE workspace_id=$1 AND kind='manual' AND schedule_id=$2 AND run_day=$3`, [workspaceId, bookId, day]);
}

export function registerOpsScheduler(app, db) {
  const report = object({ bookId: uuid, day: { type: 'string', format: 'date' } });
  route(app, 'GET', '/v1/ops/daily-reports/preview', { ...common, querystring: report, accountRateLimit: 20 },
    req => db.transaction(tx => manualReport(tx, req, true)));
  route(app, 'POST', '/v1/ops/daily-reports', { ...common, body: report, accountRateLimit: 10 },
    req => db.transaction(tx => manualReport(tx, req, false)));
  route(app, 'POST', '/v1/ops/daily-reports/schedules', {
    ...common, body: object({ bookId: uuid, ...timingFields }, ['bookId']),
  }, req => db.transaction(tx => saveDailySchedule(tx, req)));
  route(app, 'GET', '/v1/ops/daily-reports/schedules', {
    ...common, querystring: object({ bookId: uuid, ...page.properties }, []),
  }, async req => ({ items: await rows(db, `SELECT ${scheduleCols} FROM ops_daily_schedules
    WHERE workspace_id=$1 AND ($2::uuid IS NULL OR book_id=$2) ORDER BY updated_at DESC,id LIMIT $3 OFFSET $4`,
  [req.context.workspaceId, req.query.bookId ?? null, ...paginate(req.query)]) }));
  route(app, 'GET', '/v1/ops/schedule-runs', {
    ...common, querystring: object({ shopId: uuid, bookId: uuid, scheduleId: uuid, runId: uuid,
      status: choice('succeeded', 'failed', 'retrying'), ...page.properties }, []),
  }, async req => {
    const { shopId, bookId, scheduleId, runId, status } = req.query;
    return { items: await rows(db, `SELECT ${runCols} FROM ops_schedule_runs WHERE workspace_id=$1
      AND ($2::uuid IS NULL OR shop_id=$2) AND ($3::uuid IS NULL OR book_id=$3)
      AND ($4::uuid IS NULL OR schedule_id=$4) AND ($5::uuid IS NULL OR id=$5)
      AND ($6::text IS NULL OR status=$6) ORDER BY updated_at DESC,id LIMIT $7 OFFSET $8`,
    [req.context.workspaceId, shopId ?? null, bookId ?? null, scheduleId ?? null, runId ?? null, status ?? null, ...paginate(req.query)]) };
  });
  route(app, 'GET', '/v1/ops/reviews/findings', {
    ...common, querystring: object({ shopId: uuid, state: choice('pending','reviewed','dismissed'), ...page.properties }, ['shopId']),
  }, async req => ({ items: await rows(db, `SELECT f.review_id AS "reviewId", f.run_id AS "runId", f.source,
      f.recommendation, f.report_type AS "reportType", f.state, f.resolved_at AS "resolvedAt", f.created_at AS "createdAt"
    FROM ops_review_findings f JOIN ops_reviews r ON r.id=f.review_id AND r.shop_id=f.shop_id AND r.workspace_id=f.workspace_id
    WHERE f.workspace_id=$1 AND f.shop_id=$2 AND f.state=$3 AND (f.state<>'pending' OR NOT r.is_reported)
    ORDER BY f.created_at,f.review_id LIMIT $4 OFFSET $5`, [req.context.workspaceId, req.query.shopId, req.query.state ?? 'pending', ...paginate(req.query)]) }));
  route(app, 'POST', '/v1/ops/reviews/findings/:id/resolve', {
    ...common, params: object({ id: uuid }), body: object({ shopId: uuid, state: choice('reviewed','dismissed') }),
  }, req => db.transaction(async tx => {
    const finding = await row(tx, `UPDATE ops_review_findings SET state=$4,resolved_at=now(),resolved_by=$5
      WHERE workspace_id=$1 AND shop_id=$2 AND review_id=$3 AND state='pending'
      RETURNING review_id AS "reviewId",state,run_id AS "runId"`,
    [req.context.workspaceId, req.body.shopId, req.params.id, req.body.state, req.context.accountId]);
    if (!finding) throw notFound('Pending finding');
    await audit(tx, req, 'workspace', 'ops.finding.' + finding.state, req.params.id, { runId: finding.runId });
    return { finding, submitted: false };
  }));
}
