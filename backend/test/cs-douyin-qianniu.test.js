import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  DOUYIN_LOGIN_REQUIRED,
  parseDouyinOrder,
  parseDouyinReceptionPage,
  readDouyinReceptionOrders,
} from '../src/cs/douyin-im-protocol.js';
import {
  createMtopClient,
  createQianniuImClient,
  extractQianniuPushCids,
  parseQianniuConversation,
} from '../src/cs/qianniu-im-protocol.js';
import { createCsKnowledge } from '../src/cs/cs-ops-store.js';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { createModelVault } from '../src/runtime-models.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

function fakeQianniuWsFactory() {
  const sentFrames = [];
  let client = null;
  let seqNo = 1;
  const open = () => {
    const listeners = new Map();
    const emit = (type, ev = {}) => { for (const fn of listeners.get(type) ?? []) fn(ev); };
    client = {
      readyState: 1,
      addEventListener(type, fn, opts) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        const wrapped = opts?.once ? ev => { listeners.get(type).delete(wrapped); fn(ev); } : fn;
        listeners.get(type).add(wrapped);
      },
      send(raw) {
        const frame = JSON.parse(String(raw));
        sentFrames.push(frame);
        const mid = frame.headers?.mid;
        if (frame.lwp === '/reg') {
          queueMicrotask(() => emit('message', { data: JSON.stringify({ code: 200, headers: { mid, 'reg-uid': '2001@cntaobao' }, body: {} }) }));
        } else if (frame.lwp === '/r/Conversation/listNewestPagination') {
          queueMicrotask(() => emit('message', {
            data: JSON.stringify({
              code: 200, headers: { mid },
              body: {
                userConvs: [{
                  singleChatUserConversation: {
                    modifyTime: Date.now(),
                    singleChatConversation: {
                      cid: '2001.1-9002.1#cntaobao@cntaobao',
                      extension: { accountRoleMap: '{2001:"seller",9002:"buyer"}' },
                    },
                    lastMessage: {
                      messageId: 'qn-msg-init', cid: '2001.1-9002.1#cntaobao@cntaobao',
                      sender: { uid: '9002@cntaobao' }, extension: { sender_nick: '买家阿强' },
                      content: { contentType: 1, text: { content: '在吗' } }, createAt: Date.now(),
                    },
                  },
                }],
              },
            }),
          }));
        } else if (frame.lwp === '/r/MessageManager/listUserMessages') {
          const models = state.messages.map(m => ({
            messageId: m.id, cid: '2001.1-9002.1#cntaobao@cntaobao',
            sender: { uid: m.sender }, extension: { sender_nick: m.nick || '' },
            content: { contentType: 1, text: { content: m.text } }, createAt: m.at,
          }));
          queueMicrotask(() => emit('message', { data: JSON.stringify({ code: 200, headers: { mid }, body: { userMessageModels: models } }) }));
        } else if (frame.lwp === '/r/MessageSend/sendByReceiverScope') {
          const id = `qn-sent-${seqNo++}`;
          state.sentTexts.push(frame.body?.[0]?.content?.text?.content ?? '');
          queueMicrotask(() => emit('message', { data: JSON.stringify({ code: 200, headers: { mid }, body: { messageId: id } }) }));
        }
      },
      close() { this.readyState = 3; emit('close'); },
      pushCid(cid) {
        emit('message', {
          data: JSON.stringify({
            lwp: '/s/sync',
            headers: { mid: `srv-${seqNo++} 0`, 'app-key': '8d61cc42f808efef5d0b87a4a044065e' },
            body: { syncPushPackage: { data: [{ data: Buffer.from(cid, 'utf-8').toString('base64') }] } },
          }),
        });
      },
    };
    queueMicrotask(() => emit('open'));
    return client;
  };
  const state = {
    sentFrames, sentTexts: [],
    messages: [{ id: 'qn-m1', sender: '9002@cntaobao', nick: '买家阿强', text: '在吗，有运费险吗？', at: Date.now() - 5000 }],
    pushNewBuyerMessage(text) {
      state.messages.push({ id: `qn-m-${seqNo++}`, sender: '9002@cntaobao', nick: '买家阿强', text, at: Date.now() });
      client.pushCid('2001.1-9002.1#cntaobao@cntaobao');
    },
  };
  return { wsFactory: open, state };
}

test('Douyin page parser preserves 64-bit IDs, roles, orders and handles auth errors', async () => {
  const rawJson = `{
    "code": 0, "total": 1,
    "data": [{
      "parentConShortId": 7123456789012345678,
      "securityBizConversationId": "0:1:7123456789012345678:9876543210987654321",
      "securityPigeonUid": "buyer-sec-1",
      "msgList": [
        {
          "serverMessageId": 7000000000000000001,
          "messageBody": {
            "createTime": 1730000000000,
            "content": "发错货了怎么办",
            "securitySender": "buyer-sec-1",
            "ext": { "s:sender_biz_role": "Buyer", "nickname": "抖店林女士", "type": "text" }
          }
        },
        {
          "serverMessageId": 7000000000000000002,
          "messageBody": {
            "createTime": 1730000005000,
            "content": "核对订单卡片",
            "ext": { "type": "template_card", "bury_order_id": 6912345678901234567, "req_id": "ACK_ORDER_ADDRESS_6912345678901234567" }
          }
        }
      ]
    }]
  }`;
  const parsed = parseDouyinReceptionPage({ status: 200, responseUrl: 'https://pigeon.jinritemai.com/', text: rawJson });
  assert.equal(parsed.events.length, 2);
  assert.equal(parsed.events[0].message.conversationId, '7123456789012345678');
  assert.equal(parsed.events[0].message.buyerId, 'buyer-sec-1');
  assert.equal(parsed.events[1].message.kind, 'order');
  assert.equal(parsed.events[1].message.orderId, '6912345678901234567');

  assert.throws(
    () => parseDouyinReceptionPage({ status: 200, responseUrl: 'https://pigeon.jinritemai.com/', text: '{"code":10005,"data":[]}' }),
    err => err.code === DOUYIN_LOGIN_REQUIRED,
  );

  const ord = parseDouyinOrder({
    shop_order_id: '6912345678901234567', order_status: 3,
    order_status_info: { order_status_text: '已发货' },
    product_item: [{ product_name: '景德镇建盏' }], actual_pay_amount: 12800,
    latest_logistic_info: { tracking_number: 'SF123456', carrier_name: '顺丰速运' },
  }, '6912345678901234567');
  assert.equal(ord.trackingNumber, 'SF123456');

  const combined = await readDouyinReceptionOrders('buyer-sec-1', [
    { buyerId: 'buyer-sec-1', kind: 'order', direction: 'system', orderId: '6912345678901234567', content: '' },
    { buyerId: 'buyer-sec-1', kind: 'text', direction: 'buyer', content: '顺便查下 6912345678901239999' },
  ], async id => (id === '6912345678901234567' ? ord : null));
  assert.equal(combined[0].verified, true);
  assert.equal(combined[1].verified, false);
});

test('Qianniu MTOP signing + token refresh retry + LWP client parsing work end-to-end', async () => {
  let calls = 0;
  const fetchImpl = async url => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ ret: ['FAIL_SYS_TOKEN_EXOIRED::过期'] }), {
        status: 200, headers: { 'set-cookie': '_m_h5_tk=newtok123_999999; Path=/' },
      });
    }
    assert.ok(url.includes('sign='));
    return new Response(JSON.stringify({ ret: ['SUCCESS::调用成功'], data: { result: { accessToken: 'qn-im-tok' } } }), { status: 200 });
  };
  const mtop = createMtopClient({ cookieHeader: '_m_h5_tk=oldtok_1; unb=2001', fetchImpl });
  const tok = await mtop.mintImToken();
  assert.equal(tok.token, 'qn-im-tok');
  assert.equal(calls, 2);

  const mock = fakeQianniuWsFactory();
  const client = createQianniuImClient({ cookieHeader: '_m_h5_tk=t_1; unb=2001', fetchImpl: async () => new Response(JSON.stringify({ ret: ['SUCCESS'], data: { result: { accessToken: 'tok' } } })), wsFactory: mock.wsFactory });
  await client.connect();
  assert.equal(client.myUid, '2001@cntaobao');
  const convs = await client.listConversations();
  assert.equal(convs[0].peerUid, '9002');
  const pushedCids = extractQianniuPushCids({ body: { syncPushPackage: { data: [{ data: Buffer.from('2001.1-9002.1#cntaobao@cntaobao').toString('base64') }] } } });
  assert.deepEqual(pushedCids, ['2001.1-9002.1#cntaobao@cntaobao']);
  client.close();
});

test('Unified 3-platform runtime routes power Douyin & Qianniu sync, 3-tool agent, draft, handoff & reply', async t => {
  const db = new PGlite();
  await migrate(db);
  const vault = await createModelVault({ secretHex: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' });

  const dySent = [];
  const dyWire = [{ id: 'dy-init-1', conversationId: '71001', buyerId: 'buyer-dy-1', buyerName: '小抖', direction: 'buyer', kind: 'text', content: '有现货吗？', at: Date.now() - 10000 }];
  const dyTransport = {
    async read() { return [...dyWire]; },
    async send({ text }) { dySent.push(text); return { id: `dy-sent-${dySent.length}` }; },
    async close() {},
  };

  const qnMock = fakeQianniuWsFactory();
  const providers = createProviders();
  providers.set('model:cs-m3-model', {
    info: { id: 'cs-m3-model', model: 'cs-m3-model', name: 'M3 测试对话模型', protocol: 'chat-completions', kind: 'text', capabilities: ['model.chat'], toolCalls: true, preferred: true },
    signature: 'm3-test',
    supports: e => e.id === 'model.chat',
    async run(_req, input) {
      const msgs = input.parameters.messages;
      const last = msgs.at(-1);
      const hasDyTool = (input.parameters.tools ?? []).some(x => x.name === 'find_shop_products');
      if (hasDyTool && last?.role === 'user' && String(last.content).includes('天目杯')) {
        return { text: '', toolCalls: [{ id: 'tc-1', name: 'find_shop_products', arguments: JSON.stringify({ keyword: '天目杯' }) }] };
      }
      if (last?.role === 'tool' && String(last.content).includes('天目杯')) {
        return { text: '您好，天目杯目前现货充足，48小时内发货。' };
      }
      return { text: '您好，本店商品支持七天无理由与运费险服务。' };
    },
  });
  const app = await buildAuthTestApp({
    db,
    providers,
    csLoginOptions: {
      vault,
      verifiers: {
        douyin: async () => ({ platformShopId: 'dy-shop-1', shopName: '抖店瓷器工坊', accountName: 'dy_acct', platformUserId: 'dy-shop-1' }),
        qianniu: async () => ({ platformShopId: '2001', shopName: '千牛茶叶总店', accountName: 'qn_acct', platformUserId: '2001' }),
      },
    },
    csRuntimeOptions: {
      douyin: { pollMs: 40, transportFactory: async () => dyTransport },
      qianniu: {
        pollMs: 25,
        wsFactory: qnMock.wsFactory,
        fetchImpl: async url => url.includes('login.token.get')
          ? new Response(JSON.stringify({ ret: ['SUCCESS'], data: { result: { accessToken: 'tok-live' } } }))
          : new Response(JSON.stringify({ mainOrders: [] })),
      },
    },
  });
  t.after(async () => { await app.close(); await db.close(); });

  const reg = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, { email: randomUUID() + '@m3.test', password: 'cs-test-password-123', type: 'enterprise', workspaceName: '三平台客服公司', displayName: '主管' }) });
  assert.equal(reg.statusCode, 201, reg.body);
  const { token, workspaces } = reg.json();
  const wsId = workspaces[0].id;
  const headers = { authorization: `Bearer ${token}`, 'x-workspace-id': wsId };

  const impDy = await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers, payload: { platform: 'douyin', cookieText: 'sessionid=dy1' } });
  const impQn = await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers, payload: { platform: 'qianniu', cookieText: '_m_h5_tk=tk_1; unb=2001; cookie2=c; sgcookie=s' } });
  assert.equal(impDy.statusCode, 201);
  assert.equal(impQn.statusCode, 201);
  const dyShop = impDy.json().shop;
  const qnShop = impQn.json().shop;
  await app.inject({ method: 'PATCH', url: `/v1/cs/shops/${dyShop.id}`, headers, payload: { aiEnabled: true } });
  await app.inject({ method: 'PATCH', url: `/v1/cs/shops/${qnShop.id}`, headers, payload: { aiEnabled: true } });

  await createCsKnowledge(db, wsId, { shopId: dyShop.id, platform: 'douyin', kind: 'product', goodsId: 'g-1', title: '手工天目杯', content: '规格120ml，现货充足，48小时发顺丰' });

  const startDy = await app.inject({ method: 'POST', url: `/v1/cs/shops/${dyShop.id}/start`, headers });
  const startQn = await app.inject({ method: 'POST', url: `/v1/cs/shops/${qnShop.id}/start`, headers });
  assert.equal(startDy.statusCode, 200);
  assert.equal(startQn.statusCode, 200);
  assert.equal(startDy.json().state, 'running');
  assert.equal(startQn.json().state, 'running');

  // Inject live Douyin buyer message & Qianniu push
  dyWire.push({ id: 'dy-live-2', conversationId: '71001', buyerId: 'buyer-dy-1', buyerName: '小抖', direction: 'buyer', kind: 'text', content: '天目杯有货吗多久发货', at: Date.now() });
  qnMock.state.pushNewBuyerMessage('这批龙井茶带运费险吗');

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && (!dySent.length || !qnMock.state.sentTexts.length)) await sleep(40);
  assert.match(dySent[0] ?? '', /天目杯.*48小时/);
  assert.ok(qnMock.state.sentTexts.length >= 1);

  const convList = (await app.inject({ method: 'GET', url: '/v1/cs/conversations', headers })).json().items;
  const qnConv = convList.find(c => c.platform === 'qianniu');
  assert.ok(qnConv);

  const drafted = await app.inject({ method: 'POST', url: `/v1/cs/conversations/${qnConv.id}/draft`, headers });
  assert.equal(drafted.statusCode, 200);
  assert.match(drafted.json().text, /运费险|服务/);

  const sentManual = await app.inject({ method: 'POST', url: `/v1/cs/conversations/${qnConv.id}/send`, headers, payload: { content: '店主人工补充：已为您备注加急发出。' } });
  assert.equal(sentManual.statusCode, 201);
  assert.equal(sentManual.json().delivered, true);

  const runStatuses = (await app.inject({ method: 'GET', url: '/v1/cs/runtime/status', headers })).json().items;
  assert.equal(runStatuses.length, 2);

  await app.inject({ method: 'POST', url: `/v1/cs/shops/${dyShop.id}/stop`, headers });
  await app.inject({ method: 'POST', url: `/v1/cs/shops/${qnShop.id}/stop`, headers });
});
