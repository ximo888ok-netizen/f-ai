import { postApproved, reviewer } from '../test-support/ops-approval.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { createModelVault } from '../src/runtime-models.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const browser = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 120000 };

function createParityProviders() {
  const providers = createProviders();
  providers.set('model:parity-test', {
    info: { id: 'parity-test', model: 'parity-test', name: 'Parity 模型', protocol: 'chat-completions', kind: 'text', capabilities: ['model.chat'], preferred: true },
    signature: 'parity-test',
    supports: e => e.id === 'model.chat',
    async run(_req, input) {
      const sys = String(input.parameters.messages[0]?.content ?? '');
      if (sys.includes('商务总监')) return { text: '您好，我们有一款手工茶具礼盒，佣金 25% 支持免费寄样体验！' };
      if (sys.includes('恶意评价举报')) return { text: JSON.stringify({ shouldReport: true, reportType: '8', confidence: 'high', describes: '同行恶意竞争差评', reasoning: '同行引流' }) };
      if (sys.includes('邀评') || sys.includes('回访')) return { text: '您好，茶具收到后使用还顺手吗？如有问题随时联系我们处理，欢迎分享真实体验~' };
      return { text: '您好，已经收到您的反馈，我们会第一时间核实并为您妥善处理！' };
    },
  });
  return providers;
}

test('CS & Ops parity APIs isolate platforms, support roles/QR/notes/deck/enroll/schedules/templates/KOL', async () => {
  const db = new PGlite();
  await migrate(db);
  const vault = await createModelVault({ secretHex: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff' });
  const providers = createParityProviders();
  const notedOrders = [];
  const enrolledLog = [];
  const reportedReviews = [];
  const sentInvites = [];
  let qrScanPollCount = 0;

  const pddFetchMock = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : {};
    if (u.includes('/scan/login/qrcode')) {
      return new Response(JSON.stringify({ success: true, result: { uri: 'https://mms.pinduoduo.com/qr?data=ticket-88' } }), { status: 200 });
    }
    if (u.includes('/scan/login/query')) {
      qrScanPollCount += 1;
      const status = qrScanPollCount === 1 ? 2 : 3;
      return new Response(JSON.stringify({
        success: true,
        result: { status, userInfoVO: status === 3 ? { mallId: 'mall-scan-1', username: '扫码测试客服' } : {} },
      }), { status: 200, headers: { 'set-cookie': 'PASS_ID=scanpass; Path=/; Domain=.pinduoduo.com' } });
    }
    if (u.includes('getAssignCsList')) {
      return new Response(JSON.stringify({ success: true, result: { csList: [{ csUid: 'cs-1', nickname: '小雅', username: 'pdd_cs' }] } }), { status: 200 });
    }
    if (u.includes('/latitude/order/userAllOrder')) {
      return new Response(JSON.stringify({ success: true, result: { total: 1, orders: [{ orderSn: '260101-123456789012345', orderStatusStr: '已发货', orderAmount: 4990, orderGoodsList: { goodsName: '建盏杯' } }] } }), { status: 200 });
    }
    if (u.includes('/pizza/order/remarkTag/query')) {
      return new Response(JSON.stringify({ success: true, result: [{ id: '2', name: '绿色加急' }, { id: '5', name: '紫色VIP' }] }), { status: 200 });
    }
    if (u.includes('/pizza/order/noteTag/update')) {
      notedOrders.push(body);
      return new Response(JSON.stringify({ success: true, result: true }), { status: 200 });
    }
    if (u.includes('/pizza/order/noteTag/query')) {
      return new Response(JSON.stringify({ success: true, result: { remark: '旧备注', remarkTag: '1' } }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, result: {} }), { status: 200 });
  };

  const app = await buildAuthTestApp({
    db,
    providers,
    csLoginOptions: {
      vault,
      pddScanFetchImpl: pddFetchMock,
      verifiers: {
        pdd: async (_c, { fallbackShopName }) => ({ platformShopId: 'mall-shared-1', shopName: fallbackShopName || '拼多多茶器', accountName: 'pdd_acc' }),
        douyin: async (_c, { fallbackShopName }) => ({ platformShopId: 'dy-100', shopName: fallbackShopName || '抖店茶室', accountName: 'dy_acc' }),
        qianniu: async (_c, { fallbackShopName }) => ({ platformShopId: 'qn-100', shopName: fallbackShopName || '千牛瓷坊', accountName: 'qn_acc' }),
      },
    },
    csRuntimeOptions: { orders: { fetchImpl: pddFetchMock } },
    opsOptions: {
      pddSaturnFactory: () => ({
        async getReviewsList() { return { total: 1, items: [{ reviewId: 'rev-p1', goodsId: 'g-1', goodsName: '手工杯', orderSn: '2601-R1', score: 1, content: '同行刷单差评', images: [], reviewTime: '2026-12-01', isReported: false, replyText: '', replyStatus: 0 }] }; },
        async submitReviewReply() { return { ok: true }; },
        async reportReview(args) { reportedReviews.push(args); return { ok: true }; },
      }),
      pddEnrollFactory: () => ({
        async listProducts() { return [{ goodsId: 'g-1', goodsName: '手工建盏茶杯', currentMinPrice: 3900 }]; },
        async getActivityDetail() { return { detail: { activityName: '年货百亿补贴' } }; },
        async fetchRules(_actId, goodsIds) { return goodsIds.map(goodsId => ({ goodsId, skus: [{ skuId: 's1', suggestActivityPrice: 3200 }] })); },
        async preCheck(_actId, goodsIds) { return { passed: true, canEnrollGoods: goodsIds, warnings: [] }; },
        async executeEnroll(actId, goodsIds, priceMap) {
          enrolledLog.push({ actId, goodsIds, priceMap });
          return { successList: goodsIds.map(goodsId => ({ goodsId })), failList: [] };
        },
      }),
      inviteSendDeps: {
        pddSenderFactory: () => ({
          async sendText(uid, content) {
            sentInvites.push({ uid, content });
            if (uid === 'uid-uncertain') throw new Error('synthetic upstream disconnected after accepting');
            return { success: true, msgId: 'pdd-inv-1' };
          },
        }),
      },
    },
  });

  const reg = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
    email: randomUUID() + '@example.test', password: 'parity-test-password',
    type: 'enterprise', workspaceName: 'Parity企业', displayName: '运营负责人',
  }) });
  assert.equal(reg.statusCode, 201);
  const s = reg.json();
  const h = { authorization: 'Bearer ' + s.token, 'x-workspace-id': s.workspaces[0].id };
  const reviewerHeaders = await reviewer(app,db,h);

  // 1. Multi-role PDD coexistence (cs + ops) + isolated platform filtering + logout
  const pddCs = (await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers: h, payload: { platform: 'pdd', accountRole: 'cs', shopName: '拼多多客服店', cookieText: 'PASS_ID=cs1' } })).json().shop;
  const pddOps = (await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers: h, payload: { platform: 'pdd', accountRole: 'ops', shopName: '拼多多运营号', cookieText: 'PASS_ID=ops1' } })).json().shop;
  const dyShop = (await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers: h, payload: { platform: 'douyin', cookieText: 'sessionid=dy1' } })).json().shop;
  assert.equal(pddCs.accountRole, 'cs');
  assert.equal(pddOps.accountRole, 'ops');
  assert.notEqual(pddCs.id, pddOps.id);

  const pddOnly = (await app.inject({ method: 'GET', url: '/v1/cs/shops?platform=pdd', headers: h })).json().items;
  assert.equal(pddOnly.length, 2);
  assert.ok(pddOnly.every(x => x.platform === 'pdd'));

  // 2. PDD QR Scan lifecycle
  const qrStart = await app.inject({ method: 'POST', url: '/v1/cs/shops/pdd/qrcode', headers: h, payload: { accountRole: 'cs' } });
  assert.ok([200, 201].includes(qrStart.statusCode));
  const { scanId, qrcodeUri } = qrStart.json();
  assert.ok(qrcodeUri.includes('ticket-88'));
  const poll1 = (await app.inject({ method: 'GET', url: `/v1/cs/shops/pdd/qrcode/${scanId}`, headers: h })).json();
  assert.equal(poll1.status, 'scanned');
  const poll2 = (await app.inject({ method: 'GET', url: `/v1/cs/shops/pdd/qrcode/${scanId}`, headers: h })).json();
  assert.equal(poll2.status, 'done');

  // 3. PDD order notes, remark tags, CS info & risk audit
  const csInfo = (await app.inject({ method: 'GET', url: `/v1/cs/shops/${pddCs.id}/cs-info`, headers: h })).json();
  assert.equal(csInfo.csList[0].nickname, '小雅');
  const tagsRes = (await app.inject({ method: 'GET', url: `/v1/cs/shops/${pddCs.id}/remark-tags`, headers: h })).json();
  assert.equal(tagsRes.tags.length, 2);
  const noteRes = await app.inject({ method: 'POST', url: `/v1/cs/shops/${pddCs.id}/order-note`, headers: h, payload: { orderSn: '260101-123456789012345', remark: '加急发顺丰', remarkTag: '2', remarkTagName: '绿色加急' } });
  assert.equal(noteRes.statusCode, 200);
  assert.equal(notedOrders.length, 1);

  // 4. Manual customer memory + batch KB + enhanced summary
  const memRes = await app.inject({ method: 'POST', url: '/v1/cs/memories', headers: h, payload: { shopId: pddCs.id, customerQuestion: '有礼盒装吗？', humanReply: '亲，支持定制青瓷礼盒装哦' } });
  assert.equal(memRes.statusCode, 201);
  const batchKb = await app.inject({ method: 'POST', url: '/v1/cs/knowledge/batch', headers: h, payload: { platform: 'pdd', kind: 'faq', items: [{ title: '发货时效', content: '当日16点前下单当天发顺丰' }] } });
  assert.equal(batchKb.statusCode, 201);
  const summary = (await app.inject({ method: 'GET', url: '/v1/cs/summary', headers: h })).json();
  assert.ok(summary.knowledgeCount >= 1);

  const scope = [s.workspaces[0].id, pddCs.id, dyShop.id];
  await db.query(`INSERT INTO cs_conversations(id, workspace_id, shop_id, platform, customer_uid,
    conversation_key, unread_count, handoff_active)
    SELECT gen_random_uuid(), $1, shop.id, shop.platform, n::text, n::text, 2, true
    FROM cs_shops shop CROSS JOIN LATERAL generate_series(1, CASE WHEN shop.id = $2 THEN 105 ELSE 1 END) n
    WHERE shop.id IN ($2, $3)`, scope);
  await db.query(`INSERT INTO cs_tickets(workspace_id, shop_id, customer_uid, issue, status)
    SELECT $1, shop.id, n::text, 'summary fixture', CASE WHEN n > 22 THEN 'closed' ELSE 'open' END
    FROM cs_shops shop CROSS JOIN LATERAL generate_series(1, CASE WHEN shop.id = $2 THEN 25 ELSE 1 END) n
    WHERE shop.id IN ($2, $3)`, scope);
  const totals = async query => {
    const result = await app.inject({ method: 'GET', url: '/v1/cs/summary' + query, headers: h });
    assert.equal(result.statusCode, 200, result.body);
    const { sessions, unread, activeHandoffs, openTickets } = result.json();
    return { sessions, unread, activeHandoffs, openTickets };
  };
  assert.deepEqual(await totals(''), { sessions: 106, unread: 212, activeHandoffs: 106, openTickets: 23 });
  assert.deepEqual(await totals('?shopId=' + pddCs.id), { sessions: 105, unread: 210, activeHandoffs: 105, openTickets: 22 });


  // 5. Command Deck strict platform isolation
  const deckPdd = (await app.inject({ method: 'GET', url: '/v1/ops/deck?platform=pdd', headers: h })).json();
  const deckDy = (await app.inject({ method: 'GET', url: '/v1/ops/deck?platform=douyin', headers: h })).json();
  assert.ok(deckPdd.fleet.every(x => x.platform === 'pdd'));
  assert.equal(deckDy.fleet.length, 1);
  assert.equal(deckDy.fleet[0].id, dyShop.id);

  // 6. PDD Activity Enrollment
  const enProds = (await app.inject({ method: 'GET', url: `/v1/ops/enroll/products?shopId=${pddOps.id}`, headers: h })).json();
  assert.equal(enProds.items.length, 1);
  await postApproved(app,h,reviewerHeaders,'/v1/ops/enroll/execute',{ shopId: pddOps.id, activityId: '9988', activityName: '年货节', goodsIds: ['g-1'], priceMap: { 'g-1': 3200 } });
  assert.equal(enrolledLog.length, 1);
  const recs = (await app.inject({ method: 'GET', url: `/v1/ops/enroll/records?shopId=${pddOps.id}`, headers: h })).json();
  assert.equal(recs.items.length, 1);

  // 7. Reviews batch report & patrol schedules
  await app.inject({ method: 'POST', url: '/v1/ops/reviews/sync', headers: h, payload: { shopId: pddCs.id } });
  const revList = (await app.inject({ method: 'GET', url: `/v1/ops/reviews?shopId=${pddCs.id}`, headers: h })).json().items;
  await app.inject({method:'POST',url:'/v1/ops/reviews/sync',headers:h,payload:{shopId:pddOps.id}});
  const mirror=(await app.inject({method:'GET',url:'/v1/ops/reviews?shopId='+pddOps.id,headers:h})).json().items[0];
  assert.ok(mirror && mirror.id!==revList[0].id);
  const double=await app.inject({method:'POST',url:'/v1/ops/reviews/batch-report',headers:h,
    payload:{ids:[revList[0].id,mirror.id],reportType:'8',describes:'测试重复目标'}});
  assert.equal(double.statusCode,400);
  assert.equal(reportedReviews.length,0);
  const replyTo=id=>app.inject({method:'POST',url:'/v1/ops/reviews/'+id+'/reply',headers:h,payload:{content:'已收到您的反馈'}});
  assert.equal((await replyTo(revList[0].id)).statusCode,200);
  assert.equal((await replyTo(mirror.id)).statusCode,409);
  const br = (await postApproved(app,h,reviewerHeaders,'/v1/ops/reviews/batch-report',{ ids: [revList[0].id], reportType: '8', describes: '恶意竞争差评' })).json();
  assert.equal(br.succeeded, 1);
  assert.equal(reportedReviews.length, 1);
  const sched = await app.inject({ method: 'POST', url: '/v1/ops/reviews/schedules', headers: h, payload: { shopId: pddCs.id, mode: 'scheduled', dailyTime: '09:30', reportType: '8', template: '定期核实恶意评价', enabled: true } });
  assert.equal(sched.statusCode, 200);

  // 8. Invite templates + blacklist enforcement + batch send
  const tplBad = await app.inject({ method: 'POST', url: '/v1/ops/invite-templates', headers: h, payload: { platform: 'all', name: '违规', content: '返现5元请给五星好评谢谢老板支持' } });
  assert.equal(tplBad.statusCode, 400);
  const tplOk = await app.inject({ method: 'POST', url: '/v1/ops/invite-templates', headers: h, payload: { platform: 'all', name: '售后关怀', content: '您好，请问收到的茶杯使用顺手吗？有任何问题请随时联系我们' } });
  assert.equal(tplOk.statusCode, 201);

  await db.query(`INSERT INTO ops_invites (id, workspace_id, shop_id, platform, order_id, buyer_uid, buyer_nick, product_name, status) VALUES ($1,$2,$3,'pdd','ORD-BL','uid-ban','黑名单买家','建盏','pending'), ($4,$2,$3,'pdd','ORD-OK','uid-ok','正常买家','建盏','pending')`, [randomUUID(), s.workspaces[0].id, pddCs.id, randomUUID()]);
  await app.inject({ method: 'POST', url: '/v1/ops/invite-blacklist', headers: h, payload: { shopId: pddCs.id, buyerUid: 'uid-ban', reason: '敏感客户' } });
  const invItems = (await app.inject({ method: 'GET', url: `/v1/ops/invites?shopId=${pddCs.id}`, headers: h })).json().items;
  const okInv = invItems.find(x => x.buyerUid === 'uid-ok');
  const banInv = invItems.find(x => x.buyerUid === 'uid-ban');
  const batchInv = (await app.inject({ method: 'POST', url: '/v1/ops/invites/batch-send', headers: h, payload: { ids: [banInv.id, okInv.id], content: '您好，收到茶杯后使用顺手吗？欢迎分享体验' } })).json();
  assert.equal(batchInv.succeeded, 1);
  assert.equal(batchInv.failed, 1);
  assert.equal(sentInvites.length, 1);
  const message = '您好，收到茶杯后使用顺手吗？欢迎分享体验';
  const invitePost=(path,payload)=>app.inject({method:'POST',headers:h,url:'/v1/ops/invites/'+path,payload});
  assert.equal((await invitePost(okInv.id+'/send',{content:message})).statusCode,409);
  const seed=async (uid,shopId=pddCs.id,order=uid)=>{
    const id=randomUUID();
    await db.query(`INSERT INTO ops_invites(id,workspace_id,shop_id,platform,order_id,buyer_uid)
      VALUES($1,$2,$3,'pdd',$4,$5)`,[id,h['x-workspace-id'],shopId,order,uid]);
    return id;
  };
  const concurrent=await seed('uid-race');
  assert.equal((await invitePost('batch-send',{ids:[concurrent,concurrent],content:message})).statusCode,400);
  const concurrentResult=await Promise.all([
    invitePost(concurrent+'/send',{content:message}),invitePost(concurrent+'/send',{content:message}),
  ]);
  assert.deepEqual(concurrentResult.map(r=>r.statusCode).sort(),[200,409]);
  assert.equal(sentInvites.length,2);
  const skipped=await seed('uid-skip');
  assert.equal((await invitePost(skipped+'/skip')).statusCode,200);
  assert.equal((await invitePost(skipped+'/send',{content:message})).statusCode,409);
  const lost=await seed('uid-uncertain');
  assert.equal((await invitePost(lost+'/send',{content:message,dailyLimit:2})).statusCode,409);
  assert.equal(sentInvites.length,2);
  const missing=await invitePost(lost+'/send',{content:message});
  assert.equal(missing.statusCode,409);
  assert.equal(missing.json().error.code,'OPS_OUTCOME_UNKNOWN');
  assert.equal((await invitePost('batch-send',{ids:[lost],content:message})).json().failed,1);
  const pendingUrl='/v1/ops/deliveries?shopId='+pddCs.id;
  const entries=async()=>(await app.inject({method:'GET',headers:h,url:pendingUrl})).json().items;
  const pending=await entries();
  assert.deepEqual(pending.map(x=>x.targetId),[lost]);
  const reconcile=()=>app.inject({method:'POST',headers:reviewerHeaders,url:'/v1/ops/deliveries/'+pending[0].id+'/reconcile',
    payload:{outcome:'verified_sent',reference:'synthetic-confirmation-001'}});
  assert.equal((await reconcile()).statusCode,200);
  assert.equal((await reconcile()).statusCode,409);
  assert.equal((await invitePost(lost+'/send',{content:message})).statusCode,409);
  assert.deepEqual(await entries(),[]);
  assert.equal(sentInvites.length,3);
  const mirrorInvite=await seed('uid-ok',pddOps.id,'ORD-OK');
  const mirrorBanned=await seed('uid-ban',pddOps.id,'ORD-BANNED-ALIAS');
  const mirrorQuota=await seed('uid-new',pddOps.id,'ORD-FRESH');
  assert.equal((await invitePost(mirrorInvite+'/send',{content:message})).statusCode,409);
  assert.equal((await invitePost(mirrorBanned+'/send',{content:message})).statusCode,400);
  assert.equal((await invitePost(mirrorQuota+'/send',{content:message,dailyLimit:3})).statusCode,409);
  assert.equal(sentInvites.length,3);

  // 9. Douyin KOL outreach & AI pitch
  const kolCreated = await app.inject({ method: 'POST', url: '/v1/ops/kol/darens', headers: h, payload: { shopId: dyShop.id, darenUid: 'd-77', nickname: '茶道阿哲', fansCount: 52000, category: '茶具', wechat: 'azhe_wx' } });
  assert.equal(kolCreated.statusCode, 201);
  const darenId = kolCreated.json().daren.id;
  const pitched = (await app.inject({ method: 'POST', url: '/v1/ops/kol/draft-pitch', headers: h, payload: { darenId, productName: '天目建盏茶杯', commission: '25%' } })).json();
  assert.ok(pitched.pitch.includes('25%'));

  // 10. Shop logout resets auth status
  await app.inject({ method: 'POST', url: `/v1/cs/shops/${dyShop.id}/logout`, headers: h });
  const afterLogout = (await app.inject({ method: 'GET', url: '/v1/cs/shops?platform=douyin', headers: h })).json().items[0];
  assert.equal(afterLogout.status, 'logged_out');
  await app.close();
  await db.close();
});

test('Playwright UI renders isolated 3-platform shops, QR modal, 3-col CS inspector & Command Deck', browser, async t => {
  const vault = await createModelVault({ secretHex: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff' });
  const { page, open, api } = await createStudioFixture(t, {
    configureProviders: async providers => {
      for (const [k, v] of createParityProviders().entries()) providers.set(k, v);
    },
    csLoginOptions: {
      vault,
      pddScanFetchImpl: async () => new Response(JSON.stringify({ success: true, result: { uri: 'https://mms.pinduoduo.com/qr?data=ui-qr-1' } }), { status: 200 }),
      verifiers: {
        pdd: async (_c, { fallbackShopName }) => ({ platformShopId: 'ui-pdd-1', shopName: fallbackShopName || '拼多多 UI 店', accountName: 'ui_pdd' }),
        douyin: async (_c, { fallbackShopName }) => ({ platformShopId: 'ui-dy-1', shopName: fallbackShopName || '抖店 UI 店', accountName: 'ui_dy' }),
      },
    },
  });

  await api('POST', '/v1/cs/shops/import-cookie', { platform: 'pdd', accountRole: 'cs', shopName: '拼多多主店', cookieText: 'PASS_ID=1' });
  await api('POST', '/v1/cs/shops/import-cookie', { platform: 'douyin', shopName: '抖店旗舰店', cookieText: 'sessionid=2' });

  await open('customer/platforms', '[data-cs-shops-root]');
  await page.waitForSelector('.cs-platform-section[data-plat-section="pdd"] [data-platform="pdd"]');
  await page.waitForSelector('.cs-platform-section[data-plat-section="douyin"] [data-platform="douyin"]');
  assert.equal(await page.locator('.cs-platform-section[data-plat-section="pdd"] [data-platform="douyin"]').count(), 0);

  await page.click('[data-cs-pdd-qrcode]');
  await page.waitForSelector('dialog.cs-modal[open] .cs-qr-box svg');
  await page.click('dialog.cs-modal[open] [data-qr-cancel]');

  await open('customer', '#scene-customer-live-tab');
  await page.click('#scene-customer-live-tab');
  await page.waitForSelector('.cs-workspace-3col');
  assert.equal(await page.locator('[data-cs-inspector] [data-cs-ins-tab]').count(), 5);
  await page.click('[data-cs-ins-tab="orders"]');
  assert.equal(await page.locator('[data-cs-ins-tab="orders"]').getAttribute('aria-pressed'), 'true');

  await open('commerce/deck', '[data-ops-deck-root]');
  await page.waitForSelector('.ops-fleet-item');
  await page.click('[data-deck-plat="douyin"]');
  await page.waitForTimeout(150);
  const fleetText = await page.locator('[data-deck-fleet]').innerText();
  assert.ok(fleetText.includes('抖店旗舰店'));
  assert.ok(!fleetText.includes('拼多多主店'));

  await page.click('#scene-operations-reviews-tab');
  await page.waitForSelector('[data-ops-reviews-root] [data-rev-batch-draft]');
  await page.click('#scene-operations-invites-tab');
  await page.waitForSelector('[data-ops-invites-root] [data-inv-save-tpl]');
  await page.click('#scene-operations-enroll-tab');
  await page.waitForSelector('[data-ops-enroll-root] [data-en-steps]');
  await page.click('#scene-operations-kol-tab');
  await page.waitForSelector('[data-ops-kol-root] [name="kolShop"]');
});
