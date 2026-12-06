import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { createModelVault } from '../src/runtime-models.js';
import { createReplyEngine, RiskControl } from '../src/cs/cs-reply-engine.js';
import { createCsRule } from '../src/cs/cs-ops-store.js';
import { parsePddFrame, unwrapPddFrames } from '../src/cs/pdd-message-parser.js';
import { buildWsFrame, CMD_SESSION, COMPRESS_NONE, encodeTitanUpstream, gzipCompress, parseWsFrame } from '../src/cs/pdd-titan-proto.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

function fakeWsFactory(sentFrames) {
  return (_url, _opts) => {
    const listeners = new Map();
    const sock = {
      readyState: 1,
      binaryType: 'arraybuffer',
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      send(data) { sentFrames.push(Buffer.from(data)); },
      close() {
        sock.readyState = 3;
        for (const fn of listeners.get('close') ?? []) fn({});
      },
    };
    queueMicrotask(() => {
      for (const fn of listeners.get('open') ?? []) fn({});
    });
    return sock;
  };
}

test('PDD Titan proto binary frame & message parser cover all PDD frame kinds', () => {
  const upstream = encodeTitanUpstream({ command: CMD_SESSION, compress: COMPRESS_NONE, host: 'mms.pinduoduo.com', upstreamSeq: 7 });
  const frame = buildWsFrame(42, upstream);
  const decoded = parseWsFrame(frame);
  assert.equal(decoded.ctx, 42);
  assert.ok(decoded.payload.command === ''); // Downstream vs upstream fields decoded without crash

  // Synthetic downstream protobuf payload: field 1 command='titan.push', field 6 compress=1, field 10 body=gzip('hello')
  const cmdBuf = Buffer.from('titan.push', 'utf8');
  const bodyGz = gzipCompress(Buffer.from('hello-titan', 'utf8'));
  const downstreamBuf = Buffer.concat([
    Buffer.from([0x0a, cmdBuf.length]), cmdBuf,
    Buffer.from([0x30, 0x01]),
    Buffer.from([0x52, bodyGz.length]), bodyGz,
  ]);
  const parsedDown = parseWsFrame(buildWsFrame(99, downstreamBuf));
  assert.equal(parsedDown.ctx, 99);
  assert.equal(parsedDown.payload.command, 'titan.push');
  assert.equal(parsedDown.payload.body.toString('utf8'), 'hello-titan');

  const wrapped = unwrapPddFrames({
    push_data: {
      data: [
        { message: { msg_id: 'm1', type: 0, sub_type: 0, content: 'https://mobile.yangkeduo.com/goods.html?goods_id=556677', from: { role: 'user', uid: 'u1' }, to: { role: 'mall_cs', uid: 'cs1' }, info: { goodsName: '景德镇茶壶' } } },
        { message: { msg_id: 'm2', type: 1002, content: '撤回了一条消息', from: { role: 'user', uid: 'u1' } } },
        { message: { msg_id: 'm3', type: 24, content: '会话已转移', from: { role: 'mall_cs', uid: 'cs1' }, to: { role: 'user', uid: 'u1' }, info: { origin_id: 'c1', target_id: 'c2' } } },
        { message: { msg_id: 'm4', type: 1, content: 'https://img.pdd.test/a.jpg', from: { role: 'user', uid: 'u1' } } },
        { message: { msg_id: 'm5', type: 0, sub_type: 1, content: '', from: { role: 'user', uid: 'u1' }, info: { orderSequenceNo: '260915-152693696863189', afterSalesStatus: '退款中' } } },
      ],
    },
  });
  const parsed = wrapped.map(parsePddFrame).map(x => x.message);
  assert.equal(parsed[0].kind, 'goods_inquiry');
  assert.equal(parsed[0].productId, '556677');
  assert.equal(parsed[1].kind, 'withdraw');
  assert.equal(parsed[2].kind, 'mall_cs');
  assert.equal(parsed[2].payload.transfer, true);
  assert.equal(parsed[3].kind, 'image');
  assert.equal(parsed[3].mediaUrl, 'https://img.pdd.test/a.jpg');
  assert.equal(parsed[4].kind, 'order_info');
  assert.match(parsed[4].content, /260915-152693696863189/);
});

test('9-level reply engine respects exact priority, angry sentiment override, risk release & replyOnce', async t => {
  const db = new PGlite();
  await migrate(db);
  t.after(() => db.close());

  const wsId = randomUUID();
  const shopId = randomUUID();
  await db.query("INSERT INTO workspaces(id,name,kind) VALUES($1,'E','enterprise')", [wsId]);
  await db.query("INSERT INTO cs_shops(id,workspace_id,platform,platform_shop_id,shop_name) VALUES($1,$2,'pdd','mall-1','茶器店')", [shopId, wsId]);

  await createCsRule(db, wsId, { shopId, ruleType: 'blacklist', pattern: 'bad-user' });
  await createCsRule(db, wsId, { shopId, ruleType: 'filter', pattern: '刷单广告' });
  await createCsRule(db, wsId, { shopId, ruleType: 'keyword', pattern: '发货', reply: '48小时内发货' });
  await createCsRule(db, wsId, { shopId, ruleType: 'product', productId: '9988', pattern: '材质', reply: '高白玉瓷' });
  await createCsRule(db, wsId, { shopId, ruleType: 'default', reply: '您好，请稍候~', replyOnce: true });

  let aiShouldFail = false;
  let aiCalls = 0;
  let openHours = true;
  const fallbackLogs = [];
  const riskLogs = [];
  const rc = new RiskControl({ perSessionWindow: 60, perSessionMaxReply: 5, perShopWindow: 60, perShopMaxReply: 100 });
  const engine = createReplyEngine({
    db, workspaceId: wsId, riskControl: rc,
    hoursCheck: () => openHours,
    agent: {
      async reply(ctx) {
        aiCalls += 1;
        if (aiShouldFail) throw new Error('upstream 502');
        return `AI(${ctx.sentiment.level}): 已为您核实`;
      },
    },
    onRiskLog: (_ctx, r) => riskLogs.push(r),
    onAiFallback: (_ctx, err) => fallbackLogs.push(err.message),
  });

  // L0
  assert.equal((await engine.process({ shopId, senderId: 'u1', content: '撤回', kind: 'withdraw' })).level, 'no-match');
  // L1
  assert.equal((await engine.process({ shopId, senderId: 'bad-user', content: '发货吗' })).level, 'blacklist');
  // L2
  assert.equal((await engine.process({ shopId, senderId: 'u1', content: '专业刷单广告' })).level, 'filtered');
  // L3
  openHours = false;
  assert.equal((await engine.process({ shopId, senderId: 'u1', content: '发货吗' })).level, 'off-hours');
  openHours = true;
  // L5 keyword
  const kw = await engine.process({ shopId, senderId: 'u1', content: '什么时候发货' });
  assert.equal(kw.level, 'keyword');
  assert.equal(kw.content, '48小时内发货');
  // L4.5 angry customer overrides L5 keyword to reach L7 AI
  const angry = await engine.process({ shopId, senderId: 'u1', content: '再不发货我要投诉差评工商12315!!!', aiEnabled: true });
  assert.equal(angry.level, 'ai');
  assert.match(angry.content, /AI\(angry\)/);
  assert.equal(aiCalls, 1);
  // L6 product-specific
  assert.equal((await engine.process({ shopId, senderId: 'u1', content: '这个材质好吗', productId: '9988' })).level, 'product');
  // L7 error releases risk quota & falls back to L8 replyOnce
  aiShouldFail = true;
  const fallback = await engine.process({ shopId, senderId: 'u2', content: '你好呀', aiEnabled: true });
  assert.equal(fallback.level, 'default');
  assert.equal(fallbackLogs.length, 1);
  const secondDefault = await engine.process({ shopId, senderId: 'u2', content: '你好呀', aiEnabled: false });
  assert.equal(secondDefault.level, 'no-match');
  // L4 risk limit hit after 5 replies for u1
  await engine.process({ shopId, senderId: 'u1', content: '发货' });
  await engine.process({ shopId, senderId: 'u1', content: '发货' });
  const limited = await engine.process({ shopId, senderId: 'u1', content: '发货' });
  assert.equal(limited.level, 'risk');
  assert.equal(riskLogs.length, 1);
});

test('PDD full runtime: sync poller, 9 tools via F/AI provider, human handoff & memory distillation', async t => {
  const db = new PGlite();
  await migrate(db);
  const vault = await createModelVault({ secretHex: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789' });
  const sentPddRequests = [];
  const syncQueue = [
    {
      seq: 101,
      frames: [
        { message: { msg_id: 'pdd-in-1', type: 0, sub_type: 0, content: '帮我查一下我的订单和售后', ts: Math.floor(Date.now() / 1000), from: { role: 'user', uid: 'buyer-88' }, to: { role: 'mall_cs', uid: 'cs-1' }, nickname: '爱喝茶的王先生' } },
      ],
    },
  ];
  const fetchImpl = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url.includes('/plateau/sync/get_init_state')) return new Response(JSON.stringify({ success: true, result: { init_sync_value: [{ seq_type: 1, seq_id: 100 }] } }));
    if (url.includes('/plateau/sync/message')) {
      const batch = syncQueue.shift();
      return new Response(JSON.stringify({ success: true, result: { sync_data: [{ seq_type: 1, seq_id: batch?.seq ?? 101, has_more: false, has_gap: false, data: batch?.frames ?? [] }] } }));
    }
    if (url.includes('/janus/api/subSystem/getAuthToken')) return new Response(JSON.stringify({ success: true, result: { authToken: 'titan-tok' } }));
    if (url.includes('/plateau/chat/set_csstatus')) return new Response(JSON.stringify({ success: true }));
    if (url.includes('/plateau/chat/getCsStatusSetting')) return new Response(JSON.stringify({ success: true, result: { status: 1 } }));
    if (url.includes('/latitude/order/userAllOrder')) {
      return new Response(JSON.stringify({
        errorCode: 1000000,
        result: { total: 1, historyTotal: 0, orders: [{ orderSn: '260915-152693696863189', orderStatusStr: '已发货，等待收货', orderAmount: 19900, shippingTime: 1700000000, trackingNumber: 'SF123456789', orderGoodsList: { goodsName: '手绘白瓷茶壶', spec: '礼盒装', goodsNumber: 1 } }] },
      }));
    }
    if (url.includes('/plateau/chat/send_message') || url.includes('/plateau/message/send/mallGoodsCard')) {
      sentPddRequests.push({ url, body });
      return new Response(JSON.stringify({ success: true, result: {} }));
    }
    return new Response(JSON.stringify({ success: true, result: {} }));
  };

  const providers = createProviders();
  let seenSystemPrompts = [];
  let llmRound = 0;
  providers.set('model:cs-llm', {
    info: { id: 'cs-llm', kind: 'text', model: 'cs-llm-v1', capabilities: ['model.chat'], toolCalls: true, vision: false, preferred: true },
    supports: c => c.id === 'model.chat',
    async run(_task, payload) {
      llmRound += 1;
      const msgs = payload.parameters.messages;
      seenSystemPrompts.push(msgs[0].content);
      const last = msgs.at(-1);
      if (last.role === 'user' && last.content.includes('我的订单')) {
        return { text: '', toolCalls: [{ id: 'tc-1', name: 'get_customer_orders', arguments: '{}' }] };
      }
      if (last.role === 'tool' && last.name === 'get_customer_orders') {
        assert.match(last.content, /SF123456789/);
        return { text: '', toolCalls: [{ id: 'tc-2', name: 'search_customer_service_knowledge', arguments: JSON.stringify({ query: '退换货' }) }] };
      }
      if (last.role === 'tool' && last.name === 'search_customer_service_knowledge') {
        assert.match(last.content, /七天无理由/);
        return { text: '<think>内部推理不该发出</think>您好，您的手绘白瓷茶壶已发货，顺丰单号 SF123456789，本店支持七天无理由退换。' };
      }
      return { text: '好的，已为您核对并转交处理。' };
    },
  });

  const titanFrames = [];
  const app = await buildAuthTestApp({
    db, providers,
    csLoginOptions: {
      vault,
      verifiers: { pdd: async () => ({ platformShopId: 'mall-live-1', shopName: '拼多多茶具总店', accountName: 'pdd_op', platformUserId: '8801' }) },
    },
    csRuntimeOptions: { fetchImpl, wsFactory: fakeWsFactory(titanFrames) },
  });
  t.after(async () => { await app.close(); await db.close(); });

  async function api(status, method, url, acc, payload) {
    const res = await app.inject({
      method, url, payload,
      headers: acc ? { authorization: 'Bearer ' + acc.token, 'x-workspace-id': acc.workspaces[0].id } : {},
    });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  }

  const acc = await api(201, 'POST', '/v1/auth/register', null, await registrationPayload(app, {
    email: randomUUID() + '@cs.test', password: 'pw-cs-123456', type: 'enterprise', workspaceName: '客服测试店', displayName: '店主',
  }));
  const { shop } = await api(201, 'POST', '/v1/cs/shops/import-cookie', acc, {
    platform: 'pdd', cookieText: 'PASS_ID=pdd_live_ck; JSESSIONID=js_live',
  });
  await api(200, 'PATCH', `/v1/cs/shops/${shop.id}`, acc, { aiEnabled: true });
  await api(201, 'POST', '/v1/cs/knowledge', acc, {
    platform: 'pdd', shopId: shop.id, kind: 'faq', title: '退换货政策', content: '签收7天内不影响二次销售支持七天无理由退换货。',
  });

  const started = await api(200, 'POST', `/v1/cs/shops/${shop.id}/start`, acc);
  assert.equal(started.state, 'running');
  assert.ok(titanFrames.length >= 1);

  // Verify AI replied via tools + stripped <think>
  const { items: convs } = await api(200, 'GET', `/v1/cs/conversations?shopId=${shop.id}`, acc);
  assert.equal(convs.length, 1);
  const { items: msgs1 } = await api(200, 'GET', `/v1/cs/conversations/${convs[0].id}/messages`, acc);
  const aiOut = msgs1.find(m => m.direction === 'out' && m.repliedBy === 'ai');
  assert.ok(aiOut);
  assert.ok(!aiOut.content.includes('<think>'));
  assert.match(aiOut.content, /SF123456789/);
  assert.ok(sentPddRequests.some(r => r.url.includes('send_message') && r.body.data.message.content.includes('SF123456789')));

  // Simulate buyer requesting handoff, then operator sending manual reply -> distills memory!
  await api(200, 'POST', `/v1/cs/conversations/${convs[0].id}/handoff`, acc, { active: true, reason: '破损补发协商' });
  const manual = await api(201, 'POST', `/v1/cs/conversations/${convs[0].id}/send`, acc, {
    content: '亲，拍照发我看一下茶壶盖子，今天优先给您免费补发一个！',
  });
  assert.equal(manual.delivered, true);
  assert.ok(manual.distilled);
  assert.match(manual.distilled.humanReply, /免费补发/);

  const memories = await api(200, 'GET', `/v1/cs/memories?shopId=${shop.id}`, acc);
  assert.equal(memories.items.length, 1);
  const risks = await api(200, 'GET', `/v1/cs/risk-logs?shopId=${shop.id}`, acc);
  assert.ok(risks.items.some(r => r.category === 'transfer'));

  // End handoff, deliver another message -> verify memory injected into AI system prompt!
  await api(200, 'POST', `/v1/cs/conversations/${convs[0].id}/handoff`, acc, { active: false });
  syncQueue.push({
    seq: 102,
    frames: [{ message: { msg_id: 'pdd-in-2', type: 0, sub_type: 0, content: '我的订单售后怎么处理', ts: Math.floor(Date.now() / 1000), from: { role: 'user', uid: 'buyer-88' }, to: { role: 'mall_cs', uid: 'cs-1' } } }],
  });
  const stopped = await api(200, 'POST', `/v1/cs/shops/${shop.id}/stop`, acc);
  assert.equal(stopped.state, 'stopped');
  // Re-start to consume seq 102
  llmRound = 0;
  seenSystemPrompts = [];
  await api(200, 'POST', `/v1/cs/shops/${shop.id}/start`, acc);
  assert.ok(seenSystemPrompts.some(p => p.includes('免费补发')));

  const summary = await api(200, 'GET', `/v1/cs/summary?shopId=${shop.id}`, acc);
  assert.equal(summary.memories, 1);
  await api(200, 'POST', `/v1/cs/shops/${shop.id}/stop`, acc);
});
