import { postApproved, reviewer } from '../test-support/ops-approval.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { createModelVault } from '../src/runtime-models.js';
import { checkInviteCopy } from '../src/ops/ops-invite-engine.js';
import { checkPddSkus, checkSellingCopyClaims, validatePddTitle } from '../src/ops/ops-listing-checks.js';
import { countOf, toAccountOverview, toPromotion, toWriteOutcome, yuanOf } from '../src/ops/ops-pdd-ads.js';
import { isPlaceholderReview } from '../src/ops/ops-pdd-review.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('Ops pure validators guard PDD units, silent write failures, invite compliance & listing rules', () => {
  // PDD Ads: only read xxxWithUnit.value, null !== 0
  assert.equal(yuanOf({ unit: 'YUAN', value: '128.50', unitCode: 1 }), 128.5);
  assert.equal(countOf(null), null);
  assert.equal(countOf(undefined), null);
  assert.equal(countOf(0), 0);

  const promo = toPromotion({
    adId: 901, goodsId: 88, adName: '测试计划', dataOperateStatus: 1,
    maxCost: { unit: 'YUAN', value: 200 }, targetRoi: { unit: 'PER_ONE', value: 3.2 },
    goodsInfo: { goodsName: '建盏茶杯' },
    reportInfo: { orderSpend: { unit: 'YUAN', value: 50 }, netGmv: { unit: 'YUAN', value: 180 }, orderSpendNetRoi: { unit: 'PER_ONE', value: 3.6 } },
  });
  assert.equal(promo.maxCostYuan, 200);
  assert.equal(promo.report.roi, 3.6);
  assert.equal(toAccountOverview({ spendableBalanceWithUnit: { unit: 'YUAN', value: 999 } }).totalBalanceYuan, 999);

  // Silent write failure trap: outer success=true but failedList non-empty
  const outcome = toWriteOutcome({ successList: [], failedList: [{ adId: 901, errorMessage: '操作频繁' }] });
  assert.equal(outcome.recognized, true);
  assert.equal(outcome.ok.length, 0);
  assert.equal(outcome.failed[0].message, '操作频繁');
  assert.equal(toWriteOutcome({}).recognized, false);

  // Reviews & invites
  assert.equal(isPlaceholderReview('该用户觉得商品很好，给出5星好评'), true);
  assert.equal(isPlaceholderReview('釉色温润手感很棒'), false);
  assert.equal(checkInviteCopy('亲，返现5元请给个五星好评哦', true).ok, false);
  assert.equal(checkInviteCopy('您好，收到茶杯后使用还顺手吗？有任何问题随时找我们处理，欢迎分享真实体验~', true).ok, true);

  // Listing checks
  const titleBad = validatePddTitle('全网最低★天目杯天天用', '建盏');
  assert.ok(titleBad.issues.some(x => x.includes('全网最低')));
  assert.ok(titleBad.issues.some(x => x.includes('叠词')));
  assert.ok(titleBad.issues.some(x => x.includes('前 20 字')));

  const skuBad = checkPddSkus([
    { specValue: '1元体验装', price: 1, singlePrice: 1.5, quantity: 10 },
    { specValue: '礼盒装 江西产地', price: 50, singlePrice: 60, quantity: 10 },
  ]);
  assert.ok(skuBad.issues.some(x => x.includes('低价引流')));
  assert.ok(skuBad.issues.some(x => x.includes('2 倍')));
  assert.ok(skuBad.warnings.some(x => x.includes('产地')));

  const claimWarn = checkSellingCopyClaims([{ text: '0蔗糖更健康好喝', basis: '配料：乌龙茶、水' }], '配料：乌龙茶、水');
  assert.ok(claimWarn.length >= 1);
});

test('All /v1/ops/* routes support reviews, ads, invites, listing AI & KB sync end-to-end', async t => {
  const db = new PGlite();
  await migrate(db);
  const vault = await createModelVault({ secretHex: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff' });
  const providers = createProviders();
  providers.set('model:ops-test', {
    info: { id: 'ops-test', model: 'ops-test', name: '运营大模型', protocol: 'chat-completions', kind: 'text', capabilities: ['model.chat'], preferred: true },
    signature: 'ops-test',
    supports: e => e.id === 'model.chat',
    async run(_req, input) {
      const sys = String(input.parameters.messages[0]?.content ?? '');
      if (sys.includes('恶意评价举报')) {
        return { text: JSON.stringify({ shouldReport: true, reportType: '8', confidence: 'high', describes: '同行业虚假差评，评价提及竞品链接并无实单核对', reasoning: '含同行引流特征' }) };
      }
      if (sys.includes('售后负责人') || sys.includes('店主')) {
        if (sys.includes('邀评') || sys.includes('回访')) {
          return { text: '您好，茶具收到后使用还顺手吗？如有磕碰随时联系我们售后，欢迎分享您的真实使用体验。' };
        }
        return { text: '非常抱歉给您带来不便，我们已安排专人核查打包流程，请联系在线客服为您补发处理。' };
      }
      if (sys.includes('投手顾问')) {
        return { text: JSON.stringify({ headline: '核心计划 ROI 3.8 表现健康', healthScore: 86, actions: [{ adId: 'ad-101', goodsName: '建盏茶杯', action: '提高日预算至250元', reason: '实际ROI高于目标ROI', priority: 'high' }], riskWarnings: ['周末注意流量波动'] }) };
      }
      if (sys.includes('标题优化')) {
        return { text: JSON.stringify({ title: '手工建盏茶杯家用主人单杯高白玉瓷功夫茶具礼盒装', reasons: ['前置核心词', '补齐场景词'] }) };
      }
      if (sys.includes('SKU 规格矩阵')) {
        return {
          text: JSON.stringify({
            specName: '规格', strategy: '2倍内阶梯定价',
            skus: [
              { specValue: '120ml 1只 尝鲜体验装', price: 29.9, singlePrice: 39.9, quantity: 300 },
              { specValue: '120ml 2只 礼盒送礼装', price: 49.9, singlePrice: 69.9, quantity: 200 },
            ],
          }),
        };
      }
      return {
        text: JSON.stringify({
          points: [
            { angle: 'L1', text: '汤色透亮茶香不串味', basis: '高白瓷1320度还原烧' },
            { angle: 'L2', text: '1320度高温高白玉瓷釉面', basis: '景德镇高岭土' },
          ],
          heroRecommendation: '1320度高白玉瓷主人杯，茶香不串味',
        }),
      };
    },
  });

  const replied = [];
  const reported = [];
  const budgetUpdates = [];
  const invitesSent = [];
  const app = await buildAuthTestApp({
    db,
    providers,
    csLoginOptions: {
      vault,
      verifiers: {
        pdd: async () => ({ platformShopId: 'pdd-ops-1', shopName: '拼多多茶器旗舰', accountName: 'pdd_ops' }),
        qianniu: async () => ({ platformShopId: 'qn-ops-1', shopName: '千牛茗茶专营', accountName: 'qn_ops' }),
      },
    },
    opsOptions: {
      pddSaturnFactory: () => ({
        async getReviewsList() {
          return {
            total: 1,
            items: [{ reviewId: 'rev-1', goodsId: 'g-101', goodsName: '手工建盏茶杯', orderSn: '2601-111', score: 1, content: '加v看低价同款 竞争对手', images: [], reviewTime: '2026-12-01', isReported: false, replyText: '', replyStatus: 0 }],
          };
        },
        async submitReviewReply(args) { replied.push(args); return { ok: true }; },
        async reportReview(args) { reported.push(args); return { ok: true }; },
      }),
      pddAdFactory: () => ({
        async getAccountOverview() { return { totalBalanceYuan: 1500, spendableYuan: 1200, lockedYuan: 300 }; },
        async listPromotions() {
          return {
            totalAdNum: 1,
            summary: { impression: 12000, click: 420, ctr: 3.5, cvr: 4.2, spendYuan: 260, gmvYuan: 988, orderNum: 18, roi: 3.8, costPerOrderYuan: 14.4 },
            promotions: [{ adId: 'ad-101', goodsId: 'g-101', adName: '建盏主推', running: true, operateStatusText: '推广中', maxCostYuan: 200, targetRoi: 3.0, goodsName: '建盏茶杯', report: { spendYuan: 260, gmvYuan: 988, roi: 3.8 } }],
          };
        },
        async updateMaxCost(adId, yuan) { budgetUpdates.push({ adId, yuan }); return { success: true, ok: [adId], failed: [], error: null }; },
        async batchUpdateBid() { return { success: true, ok: ['ad-101'], failed: [], error: null }; },
        async batchUpdateStatus() { return { success: true, ok: ['ad-101'], failed: [], error: null }; },
        async batchCreate() { return { success: true, ok: ['g-102'], failed: [], error: null }; },
      }),
      fetchImpl: async url => {
        if (String(url).includes('asyncSold')) {
          return new Response(JSON.stringify({
            page: { totalNumber: 1, totalPage: 1 },
            mainOrders: [{ id: '99887766', buyer: { nick: '买家张三', encodeId: 'enc-1' }, subOrders: [{ itemInfo: { title: '明前龙井礼盒' } }] }],
          }));
        }
        return new Response('{}');
      },
      inviteSendDeps: {
        qnClientFactory: () => ({
          myUid: '1001@cntaobao',
          async connect() {},
          async resolveConversation() { return { cid: '1001.1-2002.1#cntaobao@cntaobao', peer: '2002' }; },
          async sendText(cid, peer, txt) { invitesSent.push({ cid, peer, txt }); return 'qn-inv-1'; },
          close() {},
        }),
      },
    },
  });
  t.after(async () => { await app.close(); await db.close(); });

  const reg = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, { email: randomUUID() + '@ops.test', password: 'ops-test-password-123', type: 'enterprise', workspaceName: 'AI运营验收', displayName: '店长' }) });
  assert.equal(reg.statusCode, 201, reg.body);
  const { token, workspaces } = reg.json();
  const headers = { authorization: `Bearer ${token}`, 'x-workspace-id': workspaces[0].id };
  const reviewerHeaders = await reviewer(app,db,headers);

  const pddShop = (await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers, payload: { platform: 'pdd', cookieText: 'PASS_ID=p1' } })).json().shop;
  const qnShop = (await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers, payload: { platform: 'qianniu', cookieText: '_m_h5_tk=t_1; unb=qn1; cookie2=c2; sgcookie=s1' } })).json().shop;

  // 1. Reviews sync + AI draft + submit reply + analyze report + report
  const syncRev = await app.inject({ method: 'POST', url: '/v1/ops/reviews/sync', headers, payload: { shopId: pddShop.id } });
  assert.equal(syncRev.json().inserted, 1);
  const revId = (await app.inject({ method: 'GET', url: '/v1/ops/reviews', headers })).json().items[0].id;
  const revDraft = await app.inject({ method: 'POST', url: `/v1/ops/reviews/${revId}/draft-reply`, headers, payload: {} });
  assert.match(revDraft.json().text, /抱歉/);
  const revSend = await app.inject({ method: 'POST', url: `/v1/ops/reviews/${revId}/reply`, headers, payload: { content: revDraft.json().text } });
  assert.equal(revSend.json().ok, true);
  assert.equal(replied.length, 1);
  const repeatReply={id:revId,content:'再次回复'};
  const resend=items=>app.inject({method:'POST',url:'/v1/ops/reviews/batch-reply',headers,payload:{items}});
  assert.equal((await resend([repeatReply,repeatReply])).statusCode,400);
  assert.equal((await resend([repeatReply])).json().succeeded,0);
  assert.equal(replied.length,1);
  const revAna = await app.inject({ method: 'POST', url: `/v1/ops/reviews/${revId}/analyze-report`, headers, payload: {} });
  assert.equal(revAna.json().analysis.shouldReport, true);
  const revRep = await postApproved(app,headers,reviewerHeaders,`/v1/ops/reviews/${revId}/report`,{ reportType: '8', describes: revAna.json().analysis.describes });
  assert.equal(revRep.json().review.isReported, true);
  assert.equal(reported.length, 1);

  // 2. Ads overview + AI diagnosis + budget write
  const ads = await app.inject({ method: 'POST', url: '/v1/ops/ads/overview', headers, payload: { shopId: pddShop.id, beginDate: '2026-12-01', endDate: '2026-12-05' } });
  assert.equal(ads.json().overview.spendableYuan, 1200);
  const diag = await app.inject({ method: 'POST', url: '/v1/ops/ads/diagnose', headers, payload: { shopId: pddShop.id, beginDate: '2026-12-01', endDate: '2026-12-05' } });
  assert.equal(diag.json().diagnosis.healthScore, 86);
  const bud = await postApproved(app,headers,reviewerHeaders,'/v1/ops/ads/update-budget',{ shopId: pddShop.id, adId: 'ad-101', maxCostYuan: 250 });
  assert.equal(bud.json().success, true);
  assert.equal(budgetUpdates[0].yuan, 250);

  // 3. Qianniu invite collection + AI draft + guardrail + send
  const col = await app.inject({ method: 'POST', url: '/v1/ops/invites/collect', headers, payload: { shopId: qnShop.id } });
  assert.equal(col.json().collected, 1);
  const invId = (await app.inject({ method: 'GET', url: '/v1/ops/invites', headers })).json().items[0].id;
  const invDraft = await app.inject({ method: 'POST', url: `/v1/ops/invites/${invId}/draft`, headers, payload: {} });
  assert.equal(invDraft.json().verdict.ok, true);
  const invSend = await app.inject({ method: 'POST', url: `/v1/ops/invites/${invId}/send`, headers, payload: { content: invDraft.json().text } });
  assert.equal(invSend.json().invite.status, 'sent');
  assert.equal(invitesSent.length, 1);

  // 4. Listing title/SKU/selling points + sync to CS knowledge base
  const optTitle = await app.inject({ method: 'POST', url: '/v1/ops/listing/optimize-title', headers, payload: { shopId: pddShop.id, productName: '建盏茶杯' } });
  assert.ok(optTitle.json().charCount <= 60);
  const optSkus = await app.inject({ method: 'POST', url: '/v1/ops/listing/optimize-skus', headers, payload: { shopId: pddShop.id, productName: '建盏茶杯', basePrice: 29.9, splitCount: 2 } });
  assert.equal(optSkus.json().issues.length, 0);
  const pts = await app.inject({ method: 'POST', url: '/v1/ops/listing/selling-points', headers, payload: { shopId: pddShop.id, productName: '建盏茶杯', materialSpecs: '景德镇高岭土，1320度还原烧' } });
  assert.ok(pts.json().points.length >= 2);
  await app.inject({ method: 'POST', url: '/v1/ops/listing/sync-kb', headers, payload: { shopId: pddShop.id, platform: 'pdd', goodsId: 'g-101', title: '建盏茶杯', content: optTitle.json().title } });
  const csKb = (await app.inject({ method: 'GET', url: '/v1/cs/knowledge?platform=pdd', headers })).json().items;
  assert.ok(csKb.some(k => k.title === '建盏茶杯'));
});
