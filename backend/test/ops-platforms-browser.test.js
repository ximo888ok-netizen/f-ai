import { approvedHeaders, reviewer } from '../test-support/ops-approval.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelVault } from '../src/runtime-models.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const playwrightPath = process.env.FAI_TEST_PLAYWRIGHT_PATH;

test('Commerce workbench renders unified AI Ops tabs: reviews, PDD ads, invites & listing optimizer + KB sync',
  { skip: !playwrightPath, timeout: 120000 }, async t => {
    const vault = await createModelVault({ secretHex: 'aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900' });
    const replied = [];
    const budgetWrites = [];
    const sentInvites = [];

    const fixture = await createStudioFixture(t, {
      csLoginOptions: {
        vault,
        verifiers: {
          pdd: async () => ({ platformShopId: 'pdd-ui-ops', shopName: '拼多多建盏主店', accountName: 'ops_boss' }),
        },
      },
      opsOptions: {
        pddSaturnFactory: () => ({
          async getReviewsList() {
            return {
              total: 1,
              items: [{ reviewId: 'ui-rev-1', goodsId: 'g-200', goodsName: '大师建盏茶杯', orderSn: '2602-888', score: 2, content: '疑似同行恶意水军差评', images: [], reviewTime: '2026-12-02', isReported: false, replyText: '', replyStatus: 0 }],
            };
          },
          async submitReviewReply(args) { replied.push(args); return { ok: true }; },
          async reportReview() { return { ok: true }; },
        }),
        pddAdFactory: () => ({
          async getAccountOverview() { return { totalBalanceYuan: 2400, spendableYuan: 2000, lockedYuan: 400 }; },
          async listPromotions() {
            return {
              totalAdNum: 1,
              summary: { spendYuan: 180, gmvYuan: 756, orderNum: 12, roi: 4.2, costPerOrderYuan: 15 },
              promotions: [{ adId: 'ui-ad-1', goodsId: 'g-200', adName: '建盏主推计划', running: true, operateStatusText: '推广中', maxCostYuan: 150, targetRoi: 3.5, goodsName: '大师建盏茶杯', report: { spendYuan: 180, gmvYuan: 756, roi: 4.2 } }],
            };
          },
          async updateMaxCost(adId, maxCostYuan) { budgetWrites.push({ adId, maxCostYuan }); return { success: true, ok: [adId], failed: [], error: null }; },
        }),
        fetchImpl: async url => {
          if (String(url).includes('recentOrderList')) {
            return new Response(JSON.stringify({ success: true, result: { pageItems: [{ order_sn: '2602-999', uid: 'buyer-ui-1', receive_name: '陈茶友', goods_name: '大师建盏茶杯' }] } }));
          }
          return new Response('{}');
        },
        inviteSendDeps: {
          pddSenderFactory: () => ({
            async sendText(uid, content) { sentInvites.push({ uid, content }); return { success: true, msgId: 'ui-inv-1' }; },
          }),
        },
      },
      configureProviders(providers) {
        providers.set('model:ops-ui-model', {
          info: { id: 'ops-ui-model', model: 'ops-ui-model', name: 'UI 运营模型', protocol: 'chat-completions', kind: 'text', capabilities: ['model.chat'], preferred: true },
          signature: 'ops-ui',
          supports: e => e.id === 'model.chat',
          async run(_req, input) {
            const sys = String(input.parameters.messages[0]?.content ?? '');
            if (sys.includes('回访')) return { text: '您好，茶杯收到还满意吗？有问题随时联系我们处理，欢迎分享真实使用感受。' };
            if (sys.includes('售后负责人')) return { text: '十分抱歉影响您的体验，请联系在线客服核对订单，我们第一时间为您处理。' };
            if (sys.includes('投手顾问')) return { text: JSON.stringify({ headline: 'ROI 4.2 建议小幅加预算', healthScore: 90, actions: [{ adId: 'ui-ad-1', goodsName: '大师建盏茶杯', action: '日预算加至220元', reason: 'ROI 达 4.2', priority: 'high' }], riskWarnings: [] }) };
            if (sys.includes('标题优化')) return { text: JSON.stringify({ title: '建盏茶杯家用高白玉瓷功夫主人杯单杯礼盒装', reasons: ['突出材质场景'] }) };
            return { text: JSON.stringify({ points: [{ angle: 'L1', text: '高白玉瓷不夺茶香', basis: '1320度高温烧制' }], heroRecommendation: '高白玉瓷主人杯不夺茶香' }) };
          },
        });
      },
    });

    const { page, open, api } = fixture;
    const {shop} = await api('POST', '/v1/cs/shops/import-cookie', { platform: 'pdd', cookieText: 'PASS_ID=ui-ops-1' });
    await open('commerce', '#scene-operations-books-tab');

    // 1. Reviews tab
    await page.locator('#scene-operations-reviews-tab').click();
    await page.locator('[data-ops-rev-sync]').click();
    await page.locator('[data-ops-rev-list]').getByText('大师建盏茶杯').waitFor();
    await page.locator('[data-rev-draft]').first().click();
    await page.waitForFunction(() => document.querySelector('[data-rev-input]')?.value.includes('在线客服'));
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/v1/ops/reviews/') && r.url().endsWith('/reply')),
      page.locator('[data-rev-send]').first().click(),
    ]);
    assert.equal(replied.length, 1);

    // 2. Ads tab + AI diagnosis + budget write confirmation dialog
    await page.locator('#scene-operations-ads-tab').click();
    await page.locator('[data-ops-ad-load]').click();
    await page.locator('[data-ops-ad-list]').getByText('建盏主推计划').waitFor();
    await page.locator('[data-ops-ad-diagnose]').click();
    await page.locator('[data-ops-ad-ai]').getByText('ROI 4.2').waitFor();
    const review = await reviewer(fixture.app,fixture.db,fixture.headers);
    const approved = await approvedHeaders(fixture.app,fixture.headers,review,'/v1/ops/ads/update-budget',
      {shopId:shop.id,adId:'ui-ad-1',maxCostYuan:220});
    // The current UI has no approval inbox yet. Supply the second manager's real
    // authorization reference on this one request, while exercising the original dialog.
    await page.route('**/v1/ops/ads/update-budget', route => route.continue({
      headers:{...route.request().headers(),'x-ops-approval-id':approved['x-ops-approval-id']},
    }),{times:1});
    await page.locator('[data-ad-budget-val]').first().fill('220');
    await page.locator('[data-ad-budget-btn]').first().click();
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/v1/ops/ads/update-budget')),
      page.locator('dialog.ui-dialog[open]').getByRole('button', { name: '继续', exact: true }).click(),
    ]);
    assert.equal(budgetWrites[0].maxCostYuan, 220);

    // 3. Invites tab
    await page.locator('#scene-operations-invites-tab').click();
    await page.locator('[data-ops-inv-collect]').click();
    await page.locator('[data-ops-inv-list]').getByText('2602-999').waitFor();
    await page.locator('[data-inv-draft]').first().click();
    await page.waitForFunction(() => document.querySelector('[data-inv-input]')?.value.includes('真实使用感受'));
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/v1/ops/invites/') && r.url().endsWith('/send')),
      page.locator('[data-inv-send]').first().click(),
    ]);
    assert.equal(sentInvites.length, 1);

    // 4. Listing optimizer tab + sync to CS knowledge base
    await page.locator('#scene-operations-listing-tab').click();
    const titleForm = page.locator('[data-form="ops-opt-title"]');
    await titleForm.locator('[name="productName"]').fill('建盏茶杯');
    await titleForm.getByRole('button', { name: '生成并合规校验标题' }).click();
    await page.locator('[data-ops-lst-output]').getByText('功夫主人杯').waitFor();
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/v1/ops/listing/sync-kb')),
      page.locator('[data-ops-sync-kb]').click(),
    ]);
    const kb = (await api('GET', '/v1/cs/knowledge?platform=pdd')).items;
    assert.ok(kb.some(x => x.title === '建盏茶杯'));
  });
