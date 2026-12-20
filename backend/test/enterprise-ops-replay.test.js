import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres } from '../src/db.js';
import { createModelVault } from '../src/runtime-models.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

const stale = 'OPS_APPROVAL_STALE';
const busy = 'OPS_TARGET_BUSY';
const unknown = 'OPS_OUTCOME_UNKNOWN';
const proof = 'synthetic-private-receipt';
const proofPattern = /synthetic-private-receipt|synthetic-provider-error/;

// Hold a real HTTP request open inside the supplier adapter. The competing
// requests have to finish before the first response is allowed to arrive.
function deliveryGate() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  return {
    async hold() { entered.resolve(); await release.promise; },
    async during(first, check) {
      try {
        await Promise.race([entered.promise, first.then(() => assert.fail('supplier did not receive the write'))]);
        await check();
      } finally {
        release.resolve();
        await first;
      }
    },
  };
}

test('HTTP operations replay across approvals, account roles and enterprises', async t => {
  const db = process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);

  const bidGate = deliveryGate(), simultaneous = deliveryGate();
  const reportGate = deliveryGate(), editGate = deliveryGate();
  const bids = [], budgets = [], reports = [], enrollments = [];
  const reviews = ['101', '102', '103', '104', '105'].map(reviewId => ({
    reviewId, orderSn: 'order-' + reviewId, content: 'fixture-' + reviewId, score: 1,
  }));
  app = await buildAuthTestApp({
    db, serveStudio: 'none',
    csLoginOptions: {
      vault: await createModelVault({ secretHex: randomBytes(32).toString('hex') }),
      verifiers: { pdd: async () => ({ platformShopId: 'store-replay', shopName: 'Replay', accountName: 'Operator' }) },
    },
    opsOptions: {
      fetchImpl: async () => assert.fail('unexpected external HTTP request'),
      pddAdFactory: shop => ({
        async batchUpdateBid(items) {
          bids.push({ shop: shop.id, items });
          if (items.some(x => x.adId === '401')) await simultaneous.hold();
          if (bids.length === 1) {
            await bidGate.hold();
            throw new Error('synthetic-provider-error');
          }
          return { success: true, ok: items.map(x => x.adId), failed: [] };
        },
        async updateMaxCost(adId, cost) {
          budgets.push({ shop: shop.id, adId, cost });
          return { success: true, ok: [adId], failed: [] };
        },
      }),
      pddSaturnFactory: shop => ({
        async getReviewsList() { return { items: reviews, total: reviews.length }; },
        async reportReview({ reviewId }) {
          reports.push({ shop: shop.id, reviewId });
          if (reviewId === '104') await editGate.hold();
          if (reports.length === 1) {
            await reportGate.hold();
            throw new Error('synthetic-provider-error');
          }
          return reports.length === 2 ? {} : { ok: true };
        },
      }),
      pddEnrollFactory: () => ({
        async preCheck(_activityId, goodsIds) { return { passed: true, canEnrollGoods: goodsIds }; },
        async executeEnroll(activityId, goodsIds, priceMap) {
          enrollments.push({ activityId, goodsIds, priceMap });
          // The provider acknowledges only the first product of a multi-item request.
          return { success: true, successList: [{ goodsId: goodsIds[0] }], failList: [] };
        },
      }),
    },
  });

  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  async function request(actor, path, body, status = 200, code, approvalId) {
    const headers = actor ? { authorization: 'Bearer ' + actor.token, 'x-workspace-id': actor.workspace } : {};
    if (approvalId) headers['x-ops-approval-id'] = approvalId;
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(origin + '/v1/' + path, {
      method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000), redirect: 'error',
    });
    const raw = await res.text();
    assert.doesNotMatch(raw, proofPattern);
    const data = JSON.parse(raw);
    assert.ok([].concat(status).includes(res.status),
      path + ' expected ' + status + ', returned ' + res.status + ' ' + (data.error?.code ?? ''));
    if (code) assert.equal(data.error?.code, code, path);
    return { status: res.status, data, approval: res.headers.get('x-ops-approval-id') };
  }
  const get = async (actor, path) => (await request(actor, path)).data;
  async function register(type = 'enterprise') {
    const email = randomUUID() + '@example.test';
    const body = await registrationPayload(app, {
      email, password: randomUUID() + 'xY8', displayName: 'Replay', type,
      ...(type === 'enterprise' ? { workspaceName: 'Replay enterprise' } : {}),
    });
    const { data } = await request(null, 'auth/register', body, 201);
    return { email, token: data.token, workspace: data.workspaces[0].id, id: data.account.id };
  }
  const owner = await register(), admin = await register('personal'), foreign = await register();
  const invitation = await request(owner, 'invitations', { email: admin.email, role: 'admin' }, 201);
  const accepted = await request(admin, 'invitations/accept', { token: invitation.data.token });
  admin.workspace = accepted.data.workspaceId;
  assert.equal(admin.workspace, owner.workspace);
  const shop = async (actor, accountRole) => (await request(actor, 'cs/shops/import-cookie', {
    platform: 'pdd', accountRole, cookieText: 'PASS_ID=synthetic-' + accountRole,
  }, 201)).data.shop.id;
  const shopId = await shop(owner, 'ops'), sameShop = await shop(owner, 'cs'), otherShop = await shop(foreign, 'ops');
  assert.equal(new Set([shopId, sameShop, otherShop]).size, 3);

  async function approve(path, body) {
    const { approval: id } = await request(owner, path, body, 409, 'OPS_APPROVAL_REQUIRED');
    assert.ok(id);
    const base = 'ops/approvals/' + id;
    const { data } = await request(admin, base + '/decision', { decision: 'approve' });
    assert.equal(data.state, 'approved');
    assert.equal(data.reviewedBy, admin.id);
    return {
      id, base,
      send: (code, input = body, actor = owner) => request(actor, path, input, code ? 409 : 200, code, id),
      reconcile: (actor, state, status = 200) => request(actor, base + '/reconcile', { state, reference: proof }, status),
      cancel: () => request(owner, base + '/decision', { decision: 'cancel' }),
    };
  }
  async function alerts(active) {
    for (const actor of [owner, foreign]) {
      const { alerts } = await get(actor, 'diagnostics/alerts');
      assert.deepEqual(alerts.filter(x => x.startsWith('OPS_')),
        active && actor === owner ? ['OPS_RECONCILIATION_REQUIRED'] : []);
    }
  }
  const audit = async (actor, id) => (await get(actor, 'merchant/audit-events?targetId=' + id)).items;

  await t.test('plan overlap blocks concurrent, cross-role and unconfirmed writes, but unrelated work proceeds', async () => {
    const path = 'ops/ads/update-bid';
    const singleBody = { shopId, adId: '201', targetRoi: 1.25 };
    const batchBody = { shopId, items: [{ adId: '202', targetRoi: 1.4 }, { adId: '201', targetRoi: 1.3 }] };
    const single = await approve(path, singleBody);
    const batch = await approve(path, batchBody);
    const budget = await approve('ops/ads/update-budget', { shopId: sameShop, adId: '201', maxCostYuan: 10 });
    const unrelated = await approve('ops/ads/update-budget', { shopId, adId: '203', maxCostYuan: 11.25 });
    await single.send(stale, { ...singleBody, targetRoi: 8 });
    await single.send(stale, singleBody, admin);
    await request(foreign, path, singleBody, 404, 'NOT_FOUND', single.id);
    await request(foreign, single.base, undefined, 404);
    assert.equal(bids.length, 0);
    await bidGate.during(batch.send(unknown), async () => {
      assert.equal((await get(owner, batch.base)).state, 'running');
      await Promise.all([batch.send(stale), single.send(busy), budget.send(busy), unrelated.send()]);
      assert.deepEqual(bids, [{ shop: shopId, items: batchBody.items }]);
      assert.deepEqual(budgets, [{ shop: shopId, adId: '203', cost: 11.25 }]);
      await batch.reconcile(admin, 'succeeded', 409);
      await alerts(false);
    });
    assert.equal((await get(owner, batch.base)).state, 'unknown');
    await Promise.all([batch.send(stale), single.send(busy), budget.send(busy)]);
    await alerts(true);
    await batch.reconcile(owner, 'succeeded', 409);
    await batch.reconcile(foreign, 'succeeded', 409);
    await request(admin, batch.base + '/reconcile', { state: 'succeeded', reference: ' ' }, 400);
    await batch.reconcile(admin, 'succeeded');
    await batch.reconcile(admin, 'succeeded', 409);
    await alerts(false);
    await single.send(stale);
    await budget.send(stale);
    await single.cancel();
    const fresh = await approve(path, singleBody);
    assert.notEqual(fresh.id, single.id);
    await fresh.send();
    await fresh.send(stale);
    assert.equal(bids.length, 2);
    assert.equal(budgets.length, 1);
    const events = await audit(owner, batch.id);
    const verified = events.filter(e => e.action === 'ops.approval.reconciled');
    assert.equal(verified.length, 1);
    assert.equal(verified[0].actorId, admin.id);
    assert.match(verified[0].detail.referenceHash, /^[a-f0-9]{64}$/);
    assert.equal(events.filter(e => e.action === 'ops.approval.running').length, 1);
    assert.deepEqual(await audit(foreign, batch.id), []);
  });

  await t.test('a simultaneous claim race for two distinct approved writes has exactly one winner', async () => {
    const path = 'ops/ads/update-bid';
    const bodies = [
      { shopId, adId: '401', targetRoi: 1.1 },
      { shopId, items: [{ adId: '402', targetRoi: 1.3 }, { adId: '401', targetRoi: 1.2 }] },
    ];
    const grants = await Promise.all(bodies.map(input => approve(path, input)));
    assert.notEqual(grants[0].id, grants[1].id);
    const started = bids.length;
    const attempts = bodies.map((input, i) => request(owner, path, input, [200, 409], undefined, grants[i].id));
    const both = Promise.all(attempts);
    await simultaneous.during(both, async () => {
      const blocked = await Promise.race(attempts);
      assert.equal(blocked.data.error?.code, busy);
      assert.equal(bids.length, started + 1);
    });
    const results = await both;
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    await grants[results.findIndex(r => r.status === 409)].send(stale);
    assert.equal(bids.length, started + 1);
    await alerts(false);
  });

  await t.test('single and batch reports require per-target receipts, then a matching second-person decision', async () => {
    const sync = async (actor, id) => {
      await request(actor, 'ops/reviews/sync', { shopId: id });
      return (await get(actor, 'ops/reviews?shopId=' + id)).items;
    };
    const ids = items => Object.fromEntries(items.map(x => [x.reviewId, x.id]));
    const own = ids(await sync(owner, shopId));
    const alias = ids(await sync(owner, sameShop));
    const other = ids(await sync(foreign, otherShop));
    const report = id => 'ops/reviews/' + id + '/report';
    const body = { reportType: '8', describes: 'Synthetic case' };
    const bulk = { ...body, ids: [own[101], own[102]] };
    const first = await approve(report(own[101]), body);
    const second = await approve(report(alias[102]), body);
    const batch = await approve('ops/reviews/batch-report', bulk);
    const edited = await approve(report(own[103]), body);
    reviews[2].content += ' updated';
    await sync(owner, shopId);
    await edited.send(stale);
    await batch.send(stale, { ...bulk, describes: 'changed' });
    await batch.send(stale, { ...bulk, ids: [own[101]] });
    await request(owner, report(other[101]), body, 404);
    assert.equal(reports.length, 0);
    const list = async actor => (await get(actor, 'ops/deliveries')).items;
    await reportGate.during(batch.send(unknown), async () => {
      await Promise.all([first.send(busy), second.send(busy)]);
      assert.deepEqual(await list(owner), []);
      await alerts(false);
      assert.equal(reports.length, 1);
    });
    assert.deepEqual(reports, [{ shop: shopId, reviewId: '101' }, { shop: shopId, reviewId: '102' }]);
    const deliveries = await list(owner);
    assert.equal(deliveries.length, 2);
    assert.ok(deliveries.every(d => d.approvalId === batch.id && d.state === 'unknown' && d.kind === 'report'));
    assert.deepEqual(await list(foreign), []);
    const confirm = (actor, target, outcome, status = 200) => {
      const delivery = deliveries.find(d => d.targetId === target);
      assert.ok(delivery);
      return request(actor, 'ops/deliveries/' + delivery.id + '/reconcile', { outcome, reference: proof }, status);
    };
    await alerts(true);
    await batch.reconcile(admin, 'failed', 409);
    await confirm(owner, own[101], 'verified_absent', 409);
    await confirm(foreign, own[101], 'verified_absent', 409);
    await confirm(admin, own[101], 'verified_absent');
    await confirm(admin, own[101], 'verified_sent', 409);
    await batch.reconcile(admin, 'failed', 409);
    await first.send(busy);
    await confirm(admin, own[102], 'verified_sent');
    assert.deepEqual(await list(owner), []);
    await alerts(true);
    await first.send(busy);
    await batch.reconcile(admin, 'succeeded', 409);
    await batch.reconcile(admin, 'failed', 409);
    await batch.reconcile(owner, 'partial', 409);
    await batch.reconcile(admin, 'partial');
    await alerts(false);
    await first.send(stale);
    await second.send(stale);
    await request(owner, report(own[102]), body, 409, stale);
    await request(owner, report(alias[102]), body, 409, stale);
    await first.cancel();
    const fresh = await approve(report(own[101]), body);
    await fresh.send();
    await fresh.send(stale);
    assert.equal(reports.length, 3);
    assert.deepEqual(reports[2], { shop: shopId, reviewId: '101' });
    const reported = async (actor, id) => (await get(actor, 'ops/reviews?shopId=' + id))
      .items.filter(x => x.isReported).map(x => x.reviewId).sort();
    assert.deepEqual(await reported(owner, shopId), ['101', '102']);
    assert.deepEqual(await reported(foreign, otherShop), []);
    await alerts(false);

    // A review may be edited after claim, while the first item is in transit.
    const changed = await approve('ops/reviews/batch-report', { ...body, ids: [own[104], own[105]] });
    await editGate.during(changed.send(unknown), async () => {
      reviews.find(item => item.reviewId === '105').content += ' updated in flight';
      await sync(owner, shopId);
    });
    assert.deepEqual(reports.slice(3), [{ shop: shopId, reviewId: '104' }]);
    assert.deepEqual(await reported(owner, shopId), ['101', '102', '104']);
    await alerts(true);
    await changed.reconcile(admin, 'partial');
    await alerts(false);
  });

  await t.test('incomplete activity acknowledgments do not write fictitious enrollment records', async () => {
    const path = 'ops/enroll/execute';
    const body = { shopId, activityId: '91', goodsIds: ['301', '302'], priceMap: { 301: 100, 302: 120 } };
    const batch = await approve(path, body);
    const overlapping = await approve(path, {
      shopId: sameShop, activityId: '91', goodsIds: ['302'], priceMap: { 302: 130 },
    });
    await batch.send(stale, { ...body, priceMap: { 301: 100, 302: 121 } });
    assert.deepEqual(enrollments, []);
    await batch.send(unknown);
    await overlapping.send(busy);
    await alerts(true);
    assert.deepEqual((await get(owner, 'ops/enroll/records')).items, []);
    await batch.reconcile(admin, 'partial');
    await overlapping.send(stale);
    assert.equal(enrollments.length, 1);
    await alerts(false);
  });
});
