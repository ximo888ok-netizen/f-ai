import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, row, rows } from '../src/db.js';
import { dispatchOpsSchedules } from '../src/ops/ops-scheduler.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

// Deterministic, bounded clock replay for both Actions database lanes.
// This is not a prediction of production throughput. No store or model is called.
test('four competing workers, seven local dates, duplicate ticks and a 48-hour outage across same-name shops', async t => {
  const db = process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);
  app = await buildAuthTestApp({ db, serveStudio: 'none' });
  const ms = 86_400_000;
  const first = Date.parse('2025-01-30T01:00:00Z'); // 09:00 in Shanghai
  const date = n => new Date(first + n * ms).toISOString().slice(0, 10);
  const tenants = [];
  const days = 7;
  const shopsPerTenant = 3;
  const revokedDay = 1;
  const isSkipped = (i, d) => i === 1 && d === revokedDay;
  for (let i = 0; i < 2; i++) {
    const payload = await registrationPayload(app, {
      email: randomUUID() + '@example.test', displayName: 'Simulation', password: randomUUID() + 'xY8',
      type: 'enterprise', workspaceName: 'Same enterprise name',
    });
    const registered = await app.inject({ method: 'POST', url: '/v1/auth/register', payload });
    assert.equal(registered.statusCode, 201, registered.body);
    const { token, account, workspaces } = registered.json();
    const workspace = workspaces[0].id;
    const headers = { authorization: 'Bearer ' + token, 'x-workspace-id': workspace };
    const api = async (path, payload) => {
      const response = await app.inject({ method: payload ? 'POST' : 'GET', url: '/v1/ops/' + path, payload, headers });
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    const shops = [];
    const bookId = randomUUID();
    await db.query("INSERT INTO operation_books(id, workspace_id, name) VALUES ($1,$2,'Same ledger')", [bookId, workspace]);
    await db.query(`INSERT INTO account_plugin_entitlements(account_id,plugin_id,unlocked) VALUES ($1,'operations',true)
      ON CONFLICT (account_id,plugin_id) DO UPDATE SET unlocked=true`, [account.id]);
    await api('daily-reports/schedules', { bookId, dailyTime: '09:00' });
    for (let j = 0; j < shopsPerTenant; j++) {
      const shopId = randomUUID();
      // External IDs repeat in the other enterprise. Titles repeat in every shop.
      await db.query(`INSERT INTO cs_shops (id,workspace_id,platform,platform_shop_id,shop_name)
        VALUES ($1,$2,'pdd',$3,'Same shop')`, [shopId, workspace, 'same-' + j]);
      await api('reviews/schedules', { shopId, dailyTime: '09:00', mode: j % 2 ? 'scheduled' : 'ai' });
      shops.push({ shopId, expected: [] });
    }
    tenants.push({ workspace, accountId: account.id, shops, api, bookId, amount: 1234 + i });
  }

  for (const table of ['ops_review_schedules', 'ops_daily_schedules']) {
    await db.query(`UPDATE ${table} SET next_run_at=$1 WHERE workspace_id=ANY($2::uuid[])`,
      [new Date(first), tenants.map(t => t.workspace)]);
  }

  const race = async n => {
    const now = new Date(first + n * ms);
    const tick = () => dispatchOpsSchedules({ db, now });
    // Simulate process restarts by creating new dispatches without shared locks.
    for (let round = 0; round < 6; round++) {
      const counts = await Promise.all(Array.from({ length: 4 }, tick));
      if (counts.every(n => !n)) break;
    }
    assert.equal(await tick(), 0, 'a duplicate tick must find no eligible slots');
  };
  for (let d = 0; d < days; d++) {
    if (d === revokedDay || d === revokedDay + 1) {
      await db.query("UPDATE account_plugin_entitlements SET unlocked=$2 WHERE account_id=$1 AND plugin_id='operations'",
        [tenants[1].accountId, d !== revokedDay]);
    }
    for (const { workspace, shops, amount, bookId } of tenants) {
      await db.query(`INSERT INTO operation_records (book_id,kind,reference,details) VALUES ($1,'orders',$2,$3)`,
        [bookId, 'order-' + d, { day: date(d - 1), units: 1, paidMinor: amount + d, status: '已完成' }]);
      for (const { shopId, expected } of shops) {
        const id = randomUUID();
        await db.query(`INSERT INTO ops_reviews (id,workspace_id,shop_id,platform,review_id,score,goods_name,goods_id)
          VALUES ($1,$2,$3,'pdd',$4,1,'Same product','sku-1'), ($5,$2,$3,'pdd',$6,5,'Same product','sku-1')`,
        [id, workspace, shopId, 'low-' + d, randomUUID(), 'high-' + d]);
        expected.push(id);
      }
    }
    if (d === 3 || d === 4) continue;
    await race(d);
    for (const [i, tenant] of tenants.entries()) {
      const actual = await rows(db, `SELECT run_day::text AS day,status,attempts,error_code,result
        FROM ops_schedule_runs WHERE workspace_id=$1 ORDER BY run_day`, [tenant.workspace]);
      assert.equal(actual.length, (d + 1) * (shopsPerTenant + 1));
      for (const run of actual) {
        const denied = isSkipped(i, revokedDay) && run.day === date(revokedDay);
        assert.equal(run.attempts, 1);
        assert.equal(run.status, denied ? 'failed' : 'succeeded', JSON.stringify(run));
        assert.equal(run.error_code, denied ? 'PLUGIN_LOCKED' : null);
        if (denied) assert.deepEqual(run.result, {});
      }
    }
  }

  for (const [i, tenant] of tenants.entries()) {
    const sibling = tenants[1 - i];
    const { items } = await tenant.api('schedule-runs?limit=100');
    const events = await row(db, `SELECT count(*)::int AS n FROM merchant_events
      WHERE workspace_id=$1 AND action IN ('ops.schedule.succeeded','ops.schedule.failed')`, [tenant.workspace]);
    assert.equal(events.n, days * (shopsPerTenant + 1));
    const snapshots = items.filter(r => r.kind === 'daily');
    assert.equal(snapshots.length, days);
    for (let d = 0; d < days; d++) {
      const run = snapshots.find(x => x.runDay === date(d));
      assert.equal(run.bookId, tenant.bookId);
      if (!isSkipped(i, d)) {
        assert.equal(run.result.day, date(d - 1));
        assert.equal(run.result.current.paidMinor, String(tenant.amount + d));
      }
    }
    for (const { shopId, expected } of tenant.shops) {
      const runs = items.filter(x => x.shopId === shopId);
      assert.equal(new Set(runs.map(x => x.runDay)).size, days);
      assert.equal(runs.reduce((n, x) => n + (x.result.newOrUpdated ?? 0), 0), days);
      assert.ok(runs.every(x => !x.result.submitted));
      const path = 'reviews/findings?shopId=' + shopId;
      const findings = (await tenant.api(path)).items;
      assert.deepEqual(findings.map(x => x.reviewId).sort(), [...expected].sort());
      assert.ok(findings.every(f => runs.some(run => run.id === f.runId)));
      assert.deepEqual((await sibling.api(path)).items, []);
      assert.deepEqual((await sibling.api('schedule-runs?shopId=' + shopId)).items, []);
    }
    const touched = await row(db, `SELECT count(*)::int AS n FROM ops_reviews
      WHERE workspace_id=$1 AND (is_reported OR reply_status<>0)`, [tenant.workspace]);
    assert.equal(touched.n, 0);
  }
});
