import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, row } from '../src/db.js';
import { dispatchOpsSchedules } from '../src/ops/ops-scheduler.js';
import { diagnoseDaily } from '../src/ops/ops-daily.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('daily alerts distinguish missing data from zero actual sales', () => {
  const baseline = { salesMinor: '10000000000000', visitors: '10' };
  const codes = data => diagnoseDaily(data, baseline, {}).map(a => a.code);
  assert.deepEqual(codes(null), ['NO_DAY_DATA']);
  assert.deepEqual(codes({ salesMinor: null }), []);
  assert.deepEqual(codes({ salesMinor: '0', visitors: '8' }), ['VISITOR_DROP', 'SALES_DROP']);
});

test('operations scheduling and reports stay local, scoped, durable and reviewable', async t => {
  const db = process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);
  app = await buildAuthTestApp({ db });
  async function register() {
    const payload = await registrationPayload(app, {
      email: randomUUID() + '@example.test', password: 'test-operations-workspace',
      type: 'enterprise', workspaceName: 'Test ops', displayName: 'Test owner',
    });
    const response = await app.inject({ method: 'POST', url: '/v1/auth/register', payload });
    assert.equal(response.statusCode, 201, response.body);
    const session = response.json();
    const id = session.workspaces[0].id;
    const headers = { authorization: 'Bearer ' + session.token, 'x-workspace-id': id };
    const api = async (path, payload, status = 200) => {
      const response = await app.inject({ method: payload ? 'POST' : 'GET', url: '/v1/ops/' + path, headers, payload });
      assert.equal(response.statusCode, status, path + ' ' + response.body);
      return response.json();
    };
    return { api, id, account: session.account.id };
  }
  const { id: workspace, api, account } = await register();
  const other = await register();
  const bookId = randomUUID(), shopId = randomUUID(), secondShop = randomUUID();
  await db.query("INSERT INTO operation_books (id,workspace_id,name) VALUES ($1,$2,'Test inventory')", [bookId, workspace]);
  for (const shop of [shopId, secondShop]) {
    await db.query("INSERT INTO cs_shops (id,workspace_id,platform,platform_shop_id) VALUES ($1,$2,'pdd',$3)", [shop, workspace, shop]);
  }
  const day = '2025-03-07';
  const previous = '2025-03-06';
  async function add(kind, reference, details) {
    await db.query('INSERT INTO operation_records (book_id,kind,reference,details) VALUES ($1,$2,$3,$4)',
      [bookId, kind, reference, { day, ...details }]);
  }
  await add('orders', 'tx-1', { units: 2, paidMinor: 1680, status: '待发货', shipBy: day });
  await add('orders', 'tx-2', { units: 8, paidMinor: 9000, status: '已取消' });
  await add('orders', 'tx-3', { units: 1, status: '已发货' });
  await add('inventory', 'SKU-1', { stock: 2, threshold: 2 });
  await add('performance', 'perf-1', { visitors: 10, buyers: 2, salesMinor: 1680, sku: 'SKU-1' });
  await add('performance', 'perf-2', { visitors: 30, buyers: 15, salesMinor: 9600, sku: 'SKU-1', day: previous });
  await add('returns', 'return-1', { status: '待处理' });
  await add('reviews', 'rev-1', { stars: 2 });
  const reviewId = randomUUID();
  await db.query(`INSERT INTO ops_reviews (id,workspace_id,shop_id,platform,review_id,score,is_reported,ai_report_analysis)
    VALUES ($1,$2,$3,'pdd','a',1,false,$4), ($5,$2,$3,'pdd','b',5,false,'{}'),
      ($6,$2,$3,'pdd','c',3,true,'{}'), ($7,$2,$8,'pdd','d',1,false,'{}'), ($9,$2,$3,'pdd','e',2,false,'{}')`,
  [reviewId, workspace, shopId, { shouldReport: true, reportType: '8' }, randomUUID(), randomUUID(), randomUUID(), secondShop, randomUUID()]);

  await t.test('manual reports are idempotent and do not merge unrelated metrics', async () => {
    await other.api('daily-reports', { bookId, day }, 404);
    const query = 'daily-reports/preview?bookId=' + bookId + '&day=' + day;
    await other.api(query, undefined, 404);
    const preview = await api(query);
    assert.equal(preview.current.orders, 2);
    assert.equal(preview.current.units, '3');
    assert.equal(preview.current.paidMinor, '1680');
    assert.equal(preview.current.conversionPercent, 20);
    assert.equal(preview.previous.conversionPercent, 50);
    assert.equal(preview.decliningSkus[0].sku, 'SKU-1');
    assert.equal(preview.snapshot.lowStockSkus[0].sku, 'SKU-1');
    for (const code of ['MISSING_PAYMENTS', 'LOW_STOCK', 'LOW_REVIEWS', 'OPEN_RETURNS',
      'LATE_ORDERS', 'VISITOR_DROP', 'SALES_DROP', 'CONVERSION_DROP']) {
      assert.ok(preview.alerts.some(alert => alert.code === code), code);
    }
    assert.deepEqual((await api('schedule-runs')).items, []);
    const first = await api('daily-reports', { bookId, day });
    assert.deepEqual(first.result, preview);
    assert.equal((await api('daily-reports', { bookId, day })).id, first.id);
    assert.deepEqual((await other.api('schedule-runs?runId=' + first.id)).items, []);
  });

  const review = { shopId, mode: 'ai', dailyTime: '09:00', enabled: true };
  const daily = { bookId, timezone: 'America/New_York', dailyTime: '09:00' };
  const due = new Date('2025-03-08T14:00:00Z');
  const tick = (ms = 0) => dispatchOpsSchedules({ db, now: new Date(due.getTime() + ms) });
  await t.test('verify schedule scope, input format and authorization', async () => {
    await other.api('reviews/schedules', review, 404);
    await other.api('daily-reports/schedules', daily, 404);
    await api('reviews/schedules', { ...review, dailyTime: '26:00' }, 400);
    await api('daily-reports/schedules', { ...daily, timezone: 'Invalid/Zone' }, 400);
    const { schedule, delivery } = await api('reviews/schedules', review);
    assert.equal(schedule.timezone, 'Asia/Shanghai');
    assert.equal(delivery, 'manual-review-only');
    await api('reviews/schedules', { ...review, shopId: secondShop, enabled: false });
    await api('daily-reports/schedules', daily);
    // Freeze only the next scheduled instant. All claim, retry and next-day logic runs normally.
    await db.query('UPDATE ops_review_schedules SET next_run_at=$1 WHERE workspace_id=$2', [due, workspace]);
    await db.query('UPDATE ops_daily_schedules SET next_run_at=$1 WHERE workspace_id=$2', [due, workspace]);
    assert.equal(await tick(-1), 0);
    await db.query(`INSERT INTO workspace_database_routes(workspace_id,database_key,binding_id,state)
      VALUES ($1,$2,$3,'preparing')`, [workspace, randomUUID(), randomUUID()]);
    assert.equal(await tick(), 0);
    await db.query('DELETE FROM workspace_database_routes WHERE workspace_id=$1', [workspace]);
  });

  await t.test('two workers execute one slot each, including DST rollover, local-only recommendations and notifications', async () => {
    const counts = await Promise.all([tick(), tick()]);
    assert.equal(counts[0] + counts[1], 2);
    assert.equal(await tick(), 0);
    const { items } = await api('schedule-runs');
    assert.equal(items.length, 3);
    assert.ok(items.every(x => x.status === 'succeeded'), JSON.stringify(items));
    const result = items.find(x => x.kind === 'ai').result;
    assert.equal(result.inspected, 2);
    assert.equal(result.withAnalysis, 1);
    assert.equal(result.submitted, 0);
    assert.equal(items.find(x => x.kind === 'daily').result.day, day);
    const schedules = await api('daily-reports/schedules?bookId=' + bookId);
    assert.equal(new Date(schedules.items[0].nextRunAt).toISOString(), '2025-03-09T13:00:00.000Z');
    const findingsUrl = 'reviews/findings?shopId=' + shopId;
    const { items: findings } = await api(findingsUrl);
    assert.equal(findings.length, 2);
    assert.equal(findings.find(x => x.reviewId === reviewId).recommendation, 'verify-evidence');
    assert.ok(findings.some(x => x.recommendation === 'needs-analysis'));
    assert.deepEqual((await other.api(findingsUrl)).items, []);
    assert.deepEqual((await api('reviews/findings?shopId=' + secondShop)).items, []);
    const resolve = 'reviews/findings/' + reviewId + '/resolve';
    const disposition = { shopId, state: 'dismissed' };
    await other.api(resolve, disposition, 404);
    await api(resolve, { ...disposition, shopId: secondShop }, 404);
    assert.equal((await api(resolve, disposition)).submitted, false);
    await api(resolve, disposition, 404);
    assert.equal((await api(findingsUrl)).items.length, 1);
    assert.equal((await row(db, 'SELECT is_reported FROM ops_reviews WHERE id=$1', [reviewId])).is_reported, false);
    assert.equal((await row(db, "SELECT count(*)::int AS n FROM notifications WHERE workspace_id=$1 AND type='ops.attention'", [workspace])).n, 2);
    assert.equal((await row(db, "SELECT count(*)::int AS n FROM merchant_events WHERE workspace_id=$1 AND action='ops.schedule.succeeded'", [workspace])).n, 2);
  });

  await t.test('a replay does not redeliver and a transient failure is recoverable on a fresh worker', async () => {
    await db.query('UPDATE ops_daily_schedules SET next_run_at=$1 WHERE workspace_id=$2', [due, workspace]);
    await tick();
    assert.equal((await api('schedule-runs')).items.length, 3);
    const next = new Date('2025-03-09T13:00:00Z');
    const now = new Date(next);
    await db.query('UPDATE ops_review_schedules SET enabled=false WHERE workspace_id=$1', [workspace]);
    const failedIdentity = { query: async () => { throw new Error('do not log backend internals'); } };
    await dispatchOpsSchedules({ db, now, identityDb: failedIdentity });
    const retry = (await api('schedule-runs?status=retrying')).items[0];
    assert.equal(retry.errorCode, 'OPS_EXECUTION_FAILED');
    assert.ok(!JSON.stringify(retry).includes('do not log'));
    assert.equal(await dispatchOpsSchedules({ db, now }), 0);
    await dispatchOpsSchedules({ db, now: new Date(next.getTime() + 60000) });
    const outcome = (await api('schedule-runs?runId=' + retry.id)).items[0];
    assert.equal(outcome.status, 'succeeded');
    assert.equal(outcome.attempts, 2);
    assert.equal(outcome.errorCode, null);
  });

  await t.test('revocation blocks scheduled processing even after the schedule was saved', async () => {
    await db.query("UPDATE memberships SET role='member' WHERE workspace_id=$1 AND account_id=$2", [workspace, account]);
    await dispatchOpsSchedules({ db, now: new Date('2025-03-10T13:00:00Z') });
    const blocked = await row(db, "SELECT status,error_code,result FROM ops_schedule_runs WHERE workspace_id=$1 AND run_day='2025-03-10'", [workspace]);
    assert.deepEqual(blocked, { status: 'failed', error_code: 'MEMBERSHIP_REVOKED', result: {} });
    await api('schedule-runs', undefined, 403);
  });
});
