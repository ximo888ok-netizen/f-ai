import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelVault } from '../src/runtime-models.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const playwrightPath = process.env.FAI_TEST_PLAYWRIGHT_PATH;

test('Customer workbench renders unified 3-platform tabs, shop import, AI draft, manual send & rules UI',
  { skip: !playwrightPath, timeout: 120000 }, async t => {
    const vault = await createModelVault({ secretHex: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210' });
    const dySent = [];

    const fixture = await createStudioFixture(t, {
      csLoginOptions: {
        vault,
        verifiers: {
          pdd: async () => ({ platformShopId: 'pdd-901', shopName: '拼多多陶瓷总店', accountName: 'pdd_kf' }),
          douyin: async () => ({ platformShopId: 'dy-902', shopName: '抖店禅茶专营', accountName: 'dy_kf' }),
          qianniu: async () => ({ platformShopId: 'qn-903', shopName: '千牛名茶旗舰', accountName: 'qn_kf' }),
        },
        launchBrowser: async ({ startUrl }) => {
          let closed = false;
          return {
            async clearCookies() {},
            async navigate() {},
            async evaluate() { return { accountId: 'dy-902', shopName: '抖店禅茶专营' }; },
            async getTarget() {
              return { type: 'page', url: startUrl.includes('pinduoduo') ? 'https://mms.pinduoduo.com/home/' : startUrl, webSocketDebuggerUrl: 'ws://127.0.0.1:0/p' };
            },
            async getCookies() { return [{ name: 'PASS_ID', value: 'pdd-ui-secret', domain: '.pinduoduo.com', path: '/' }]; },
            async isAlive() { return !closed; },
            async close() { closed = true; },
          };
        },
      },
      csRuntimeOptions: {
        pdd: { fetchImpl: async () => new Response(JSON.stringify({ success: true })) },
        douyin: {
          pollMs: 60000,
          transportFactory: async () => ({
            async read() {
              return [{
                id: 'dy-ui-msg-1', conversationId: 'conv-ui-1', buyerId: 'buyer-ui-1', buyerName: '林清茶友',
                direction: 'buyer', kind: 'text', content: '这款礼盒防破损吗？', at: Date.now() - 4000,
              }];
            },
            async send({ text }) { dySent.push(text); return { id: `dy-ui-sent-${dySent.length}` }; },
            async close() {},
          }),
        },
      },
      configureProviders(providers) {
        providers.set('model:ui-cs-model', {
          info: { id: 'ui-cs-model', model: 'ui-cs-model', name: 'UI 客服大模型', protocol: 'chat-completions', kind: 'text', capabilities: ['model.chat'], preferred: true },
          signature: 'ui-cs-model',
          supports: e => e.id === 'model.chat',
          async run() { return { text: '您好，茶具礼盒均带防破损包装，48小时内顺丰发出。' }; },
        });
      },
    });
    const { page, open, api } = fixture;

    await open('customer', '#scene-customer-inbox-tab');
    await page.locator('#scene-customer-platforms-tab').click();
    await page.locator('[data-cs-shops-root]').waitFor();

    const importForm = page.locator('[data-form="cs-import-cookie"]');
    for (const [platform, shopName, cookieText] of [
      ['pdd', '拼多多陶瓷总店', 'PASS_ID=p1; JSESSIONID=j1'],
      ['douyin', '抖店禅茶专营', 'sessionid=d1'],
      ['qianniu', '千牛名茶旗舰', '_m_h5_tk=tk_1; unb=qn-903; cookie2=c2; sgcookie=s1'],
    ]) {
      await importForm.locator('[name="platform"]').selectOption(platform);
      await importForm.locator('[name="shopName"]').fill(shopName);
      await importForm.locator('[name="cookieText"]').fill(cookieText);
      const [resp] = await Promise.all([
        page.waitForResponse(r => r.url().includes('/v1/cs/shops/import-cookie') && r.request().method() === 'POST'),
        importForm.getByRole('button', { name: '校验并导入' }).click(),
      ]);
      assert.equal(resp.status(), 201);
      await page.locator('[data-cs-shop-list]').getByText(shopName).waitFor();
    }

    await page.locator('[data-cs-filter="douyin"]').click();
    assert.equal(await page.locator('.cs-shop-card').count(), 1);
    await page.locator('[data-cs-filter=""]').click();
    assert.equal(await page.locator('.cs-shop-card').count(), 3);

    await page.locator('[data-form="cs-browser-login"] [name="platform"]').selectOption('pdd');
    await page.locator('[data-form="cs-browser-login"]').getByRole('button', { name: '打开登录浏览器' }).click();
    await page.locator('[data-cs-login-status]').getByText(/登录成功|完成|登录/i).waitFor();

    const shopList = (await api('GET', '/v1/cs/shops')).items;
    const dyShop = shopList.find(s => s.platform === 'douyin');
    await api('POST','/v1/cs/knowledge',{shopId:dyShop.id,platform:'douyin',kind:'faq',
      title:'礼盒防破损',content:'您好，茶具礼盒均带防破损包装。'});
    const dyCard = page.locator('.cs-shop-card').filter({ hasText: '抖店禅茶专营' });
    await Promise.all([
      page.waitForResponse(r => r.url().includes(`/v1/cs/shops/${dyShop.id}/start`)),
      dyCard.getByRole('button', { name: '启动接管' }).click(),
    ]);
    await dyCard.getByText('接管中').waitFor();

    // Switch to 3-platform live reception tab and verify buyer conversation, AI draft & manual reply
    await page.locator('#scene-customer-live-tab').click();
    await page.locator('[data-cs-live-root]').waitFor();
    await page.locator('[data-cs-refresh-live]').click();
    await page.locator('[data-cs-conv-list]').getByText('林清茶友').waitFor();
    await page.locator('[data-cs-live-stream]').getByText('这款礼盒防破损吗？').waitFor();

    await Promise.all([
      page.waitForResponse(r => r.url().includes('/draft') && r.request().method() === 'POST'),
      page.locator('[data-cs-live-draft]').click(),
    ]);
    await page.waitForFunction(() => document.querySelector('[data-cs-live-send] [name="content"]')?.value.includes('防破损包装'));

    await Promise.all([
      page.waitForResponse(r => r.url().includes('/send') && r.request().method() === 'POST'),
      page.locator('[data-cs-live-send]').getByRole('button', { name: '发送回复' }).click(),
    ]);
    assert.equal(dySent.length, 1);
    await page.locator('[data-cs-live-stream]').getByText('防破损包装').waitFor();

    // Rules & knowledge management
    await page.locator('#scene-customer-engine-tab').click();
    await page.locator('[data-cs-ops-root]').waitFor();
    const ruleForm = page.locator('[data-form="cs-add-rule"]');
    await ruleForm.locator('[name="ruleType"]').selectOption('keyword');
    await ruleForm.locator('[name="pattern"]').fill('包邮吗');
    await ruleForm.locator('[name="reply"]').fill('本店全场满59元包邮哦~');
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/v1/cs/rules') && r.request().method() === 'POST'),
      ruleForm.getByRole('button', { name: '添加规则' }).click(),
    ]);
    await page.locator('[data-cs-ops-list]').getByText('包邮吗').waitFor();

    await page.locator('[data-cs-ops-tab="knowledge"]').click();
    const kbForm = page.locator('[data-form="cs-add-kb"]');
    await kbForm.locator('[name="platform"]').selectOption('qianniu');
    await kbForm.locator('[name="title"]').fill('茶叶保存方法');
    await kbForm.locator('[name="content"]').fill('密封避光冷藏可保存18个月。');
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/v1/cs/knowledge') && r.request().method() === 'POST'),
      kbForm.getByRole('button', { name: '录入客服知识' }).click(),
    ]);
    await page.locator('[data-cs-ops-list]').getByText('茶叶保存方法').waitFor();
  });
