import assert from 'node:assert/strict';
import test from 'node:test';
import { agentImageContext, agentTools, createAgentTools, parseAgentTool, registerAgentImage } from '../../前端设计审查/live-agent-actions.js';

const product = { id: 'private-product-id', name: '托特包', sku: 'BAG', description: '帆布 https://private.internal/report token=example-secret' };
const toolCall = (name, args = {}) => ({ id: 'call-' + name, name, arguments: JSON.stringify(args) });
const imageArguments = { prompt: '托特包正面', imageType: '白底图', platform: '淘宝/天猫',
  size: '900x1200', count: 2, referenceImages: ['图1'] };

function fixture(api) {
  const requests = [];
  const ctx = {
    navigation: { 商品档案: 'products', 任务记录: 'tasks', 管理: 'admin', 外链: 'https://private.internal' },
    go() { assert.fail('Navigation must wait for the turn to finish'); },
    async all(url) {
      requests.push([url]);
      if (url === '/v1/studio/products') return [product];
      if (url === '/v1/assets?query=' + encodeURIComponent('配色')) return [{ id: 'image-id-2', name: '配色.png', mediaType: 'image/png' },
        { id: 'secret-video', name: '配色.mp4', mediaType: 'video/mp4' }];
      assert.fail('Unknown collection ' + url);
    },
    async api(url, options) {
      requests.push([url, options]);
      if (api) return api(url, options);
      assert.fail('Unexpected API ' + url);
    },
  };
  const thread = { knowledgeBaseId: 'bound-base' };
  const original = registerAgentImage(thread, { id: 'image-id-1', name: '托特包.png' }, '用户上传');
  return { ctx, requests, thread, original, tools: createAgentTools(ctx, thread) };
}

test('tool declarations reject unknown keys, invalid values, and fabricated asset IDs', async () => {
  assert.equal(agentTools.length, 12);
  for (const tool of agentTools) assert.equal(tool.parameters.additionalProperties, false);
  for (const call of [
    toolCall('search_products', { query: '', limit: '2' }),
    toolCall('search_products', { query: '', limit: 21 }),
    toolCall('list_tasks', { state: 'pending' }),
    toolCall('list_drafts', { bypass: true }),
    toolCall('get_balance', null),
    toolCall('search_knowledge', { query: ' ' }),
    toolCall('search_assets', { query: '字'.repeat(161) }),
    toolCall('open_page'),
    toolCall('generate_image', { ...imageArguments, size: '32x32' }),
    toolCall('generate_image', { ...imageArguments, referenceImages: ['图1', '图1'] }),
    toolCall('generate_image', { ...imageArguments, referenceImages: ['asset-fabricated'] }),
    toolCall('create_listing_draft', { title: '测试', image: '图1', productRef: 'uuid' }),
    toolCall('resize_image', { image: '图1', width: 31, height: 1921 }),
    toolCall('remember', { content: '字'.repeat(501), scope: 'personal' }),
  ]) assert.throws(() => parseAgentTool(call), /工具参数/);
  assert.throws(() => parseAgentTool({ name: 'list_tasks', arguments: '{"__proto__":{}}' }), /工具参数/);
  assert.throws(() => parseAgentTool({ name: 'exec', arguments: '{}' }), /未登记/);
  const { requests, tools } = fixture();
  await assert.rejects(tools.perform(toolCall('generate_image', { ...imageArguments, referenceImages: ['图12'] })), /没有「图12」/);
  await assert.rejects(tools.perform(toolCall('resize_image', { image: '图12', width: 320, height: 320 })), /没有「图12」/);
  await assert.rejects(tools.perform(toolCall('remember', { content: '默认拼多多', scope: 'enterprise' })), /管理员/);
  assert.equal(requests.length, 0);
});

test('read tools send scoped requests, list model-safe fields, preserve numbering, and defer navigation', async () => {
  const { tools, requests, thread } = fixture((url, options) => {
    if (url === '/v1/tasks?limit=5&state=failed') return { items: [{ id: 'task-id', capabilityId: 'image.main-image', state: 'failed' }] };
    if (url === '/v1/plugins') return { items: [{ capabilities: [{ id: 'image.main-image', name: '商品图' }] }], models: { capabilities: [] } };
    if (url === '/v1/studio/pinduoduo-drafts?limit=5') return { items: [{ id: 'draft-id', title: '托特包草稿' }] };
    if (url === '/v1/credits/wallet') return { available: 12, reserved: 2, secret: 'private-secret' };
    if (url === '/v1/knowledge/search') {
      assert.deepEqual(options, { method: 'POST', body: { query: '托特包', baseIds: ['bound-base'] } });
      return { items: [{ baseId: 'base-id', documentId: 'document-id', name: '商品说明', baseName: '产品知识库', snippet: '帆布材质' }] };
    }
    assert.fail('Unexpected API ' + url);
  });
  const products = await tools.perform(toolCall('search_products', { query: '托特包' }));
  assert.equal(products.footer.route, 'products');
  assert.equal(products.products[0].ref, '商品1');
  assert.deepEqual(JSON.parse(products.model), { total: 1, items: [{ ref: '商品1', name: '托特包', sku: 'BAG',
    description: '帆布 [链接] [凭证]' }] });
  const tasks = await tools.perform(toolCall('list_tasks', { state: 'failed' }));
  assert.equal(tasks.items[0].route, 'tasks/task-id');
  assert.doesNotMatch(tasks.model, /task-id/);
  const drafts = await tools.perform(toolCall('list_drafts'));
  assert.equal(drafts.items[0].route, 'drafts/draft-id');
  assert.doesNotMatch(drafts.model, /draft-id/);
  assert.deepEqual(JSON.parse((await tools.perform(toolCall('get_balance'))).model), { available: 12, reserved: 2 });
  assert.deepEqual(JSON.parse((await tools.perform(toolCall('search_knowledge', { query: '托特包' }))).model),
    { items: [{ name: '商品说明', base: '产品知识库', snippet: '帆布材质' }] });
  const first = await tools.perform(toolCall('search_assets', { query: '配色' }));
  const second = await tools.perform(toolCall('search_assets', { query: '配色' }));
  assert.deepEqual(JSON.parse(first.model), { items: [{ ref: '图2', name: '配色.png' }] });
  assert.deepEqual(first.pictures, second.pictures);
  assert.match(agentImageContext(thread), /图1 托特包\.png（用户上传）\n图2 配色\.png（素材库）/);
  assert.doesNotMatch(agentImageContext(thread), /image-id/);
  const open = await tools.perform(toolCall('open_page', { page: '商品档案', query: 'A/B' }));
  assert.equal(open.navigateTo, 'products');
  await assert.rejects(tools.perform(toolCall('open_page', { page: '管理' })), /未找到/);
  await assert.rejects(tools.perform(toolCall('open_page', { page: '外链' })), /未找到/);
  assert.equal(requests.length, 8);
});

test('image cards persist task keys before writing, resume accepted tasks and retry ambiguous submissions', async () => {
  let durable;
  const posts = [];
  const calibrated = [];
  const { ctx, thread, tools, requests } = fixture((url, options) => {
    if (url === '/v1/tasks') {
      assert.equal(durable.status, 'running');
      const body = options.body;
      assert.ok(durable.jobs.some(job => job.requestId === body.idempotencyKey));
      assert.equal(body.mode, 'chat');
      assert.equal(body.modelId, 'selected-model');
      assert.deepEqual(body.parameters.assetIds, ['image-id-1']);
      assert.match(body.parameters.prompt, /更新后的要求.*\n.*淘宝\/天猫/);
      posts.push(body.idempotencyKey);
      if (posts.length === 2) throw new Error('disconnected');
      return { id: 'task-' + (posts.length === 1 ? 1 : 2), state: 'queued' };
    }
    if (url.startsWith('/v1/tasks/task-')) {
      const id = url.at(-1);
      return { id: 'task-' + id, state: 'succeeded', result: { assetId: 'raw-' + id, mediaType: 'image/png' } };
    }
    if (url === '/v1/media/images/batches') {
      const { id, items } = options.body;
      assert.ok(durable.jobs.some(job => job.resizeId === id && job.taskId));
      assert.deepEqual(items[0], { key: '主图', assetIds: [items[0].assetIds[0]], fit: 'contain', width: 900, height: 1200, format: 'png' });
      const number = items[0].assetIds[0].at(-1);
      calibrated.push(number);
      return { items: [{ state: 'succeeded', assetId: 'done-' + number, width: 900, height: 1200 }] };
    }
    assert.fail('Unexpected API ' + url);
  });
  const { card, model, kind } = await tools.perform(toolCall('generate_image', imageArguments));
  assert.equal(kind, 'write');
  assert.deepEqual(JSON.parse(model), { status: 'awaiting_confirmation' });
  assert.equal(requests.length, 0);
  await assert.rejects(tools.confirm(card, { save: async () => { throw new Error('storage unavailable'); } }), /storage unavailable/);
  assert.equal(requests.length, 0);
  const save = current => async patch => {
    durable = structuredClone(Object.assign(current, patch));
  };
  await tools.confirm(card, { save: save(card), prompt: '更新后的要求', modelId: 'selected-model' });
  const restored = structuredClone(durable);
  const resumed = createAgentTools(ctx, thread);
  await resumed.advance(restored, save(restored));
  assert.equal(restored.status, 'retry');
  assert.deepEqual(calibrated, ['1']);
  assert.equal(restored.jobs[0].picture.ref, '图2');
  await resumed.confirm(restored, { save: save(restored), prompt: '忽略后来输入' });
  assert.deepEqual(posts, [restored.jobs[0].requestId, restored.jobs[1].requestId, restored.jobs[1].requestId]);
  await resumed.advance(restored, save(restored));
  assert.deepEqual(calibrated, ['1', '2']);
  assert.equal(restored.status, 'completed');
  assert.match(restored.outcome.text, /已生成 2 张：图2 白底图 1、图3 白底图 2/);
  assert.doesNotMatch(restored.outcome.model, /done-1|task-1/);
});

test('confirmed draft, crop, and memory write their validated snapshots and personal memory supports undo', async () => {
  const { ctx, tools, requests } = fixture((url, options) => {
    if (url.startsWith('/v1/studio/pinduoduo-drafts/')) {
      assert.deepEqual(options.body.images, [{ role: 'main', assetId: 'image-id-1' }]);
      assert.equal(options.body.sku, product.sku);
      return { title: options.body.title, id: url.split('/').at(-1) };
    }
    if (url === '/v1/media/images/batches') {
      assert.deepEqual(options.body.items[0], { key: '商品主图', assetIds: ['image-id-1'], width: 800, height: 800, fit: 'cover', format: 'png' });
      return { items: [{ state: 'succeeded', assetId: 'cropped' }] };
    }
    if (url === '/v1/memory') return { id: 'private-memory-id' };
    assert.deepEqual([url, options], ['/v1/memory/private-memory-id', { method: 'DELETE' }]);
  });
  Object.assign(ctx, { manager: true, enterprise: true });
  await tools.perform(toolCall('search_products', { query: '' }));
  const actions = [
    ['create_listing_draft', { image: '图1', productRef: '商品1', title: '托特包上新' }],
    ['resize_image', { image: '图1', width: 800, height: 800 }],
    ['remember', { content: '默认拼多多', scope: 'personal' }],
    ['remember', { content: '品牌口吻用简体中文', scope: 'enterprise' }],
  ];
  const cards = await Promise.all(actions.map(async ([name, args]) => (await tools.perform(toolCall(name, args))).card));
  assert.ok(requests.every(([url]) => url === '/v1/studio/products'));
  for (const card of cards) {
    await tools.confirm(card, { save: async patch => Object.assign(card, patch) });
    assert.equal(card.status, 'completed');
  }
  assert.match(cards[0].outcome.text, /已保存/);
  assert.equal(cards[1].outcome.pictures[0].ref, '图2');
  assert.doesNotMatch(cards[2].outcome.model, /private-memory-id/);
  assert.equal(cards[3].outcome.undo, undefined);
  await tools.undo(cards[2], async patch => Object.assign(cards[2], patch));
  assert.equal(cards[2].status, 'undone');
  assert.equal(cards[2].outcome.text, '已撤销这条记忆。');
});

test('draft confirmation durably saves the edited title and keeps the ID and title across retries', async () => {
  let durable;
  const { ctx, tools, thread, requests } = fixture((url, options) => {
    assert.equal(durable.status, 'running');
    assert.equal(url, '/v1/studio/pinduoduo-drafts/' + durable.id);
    assert.equal(options.method, 'PUT');
    assert.equal(options.body.title, '修改后的托特包标题');
    assert.equal(durable.args.title, options.body.title);
    if (requests.length === 1) throw new Error('connection lost');
    return { title: options.body.title, id: durable.id };
  });
  const { card } = await tools.perform(toolCall('create_listing_draft', { image: '图1', title: '原标题' }));
  const save = current => async patch => { durable = structuredClone(Object.assign(current, patch)); };
  for (const title of ['   ', '字'.repeat(201)]) {
    await assert.rejects(tools.confirm(card, { save: save(card), title }), /工具参数无效：title/);
  }
  assert.equal(requests.length, 0);
  await tools.confirm(card, { save: save(card), title: '  修改后的托特包标题  ' });
  assert.equal(card.status, 'retry');
  const restored = structuredClone(durable);
  await createAgentTools(ctx, thread).confirm(restored, { save: save(restored), title: '旧输入框的值' });
  assert.equal(restored.id, card.id);
  assert.equal(restored.status, 'completed');
  assert.equal(restored.outcome.items[0].title, '修改后的托特包标题');
});

test('an external image can be archived on retry without a second generation or storing the signed URL in chat', async () => {
  let generated=0, archived=0;
  const task={id:'external-task',state:'succeeded',result:{type:'image',url:'https://images.example.test/temporary.png?token=temporary-secret'}};
  const { tools } = fixture((url, options) => {
    if(url==='/v1/tasks'){assert.equal(options.method,'POST');generated++;return task;}
    if(url==='/v1/tasks/external-task')return task;
    if(url==='/v1/tasks/external-task/image-asset'){
      if(++archived===1)throw new Error('Image CDN temporarily unavailable');
      return {type:'image',assetId:'archived-image',mediaType:'image/png'};
    }
    if(url==='/v1/media/images/batches')return {items:[{state:'succeeded',assetId:'final-image',width:900,height:1200}]};
    assert.fail('Unexpected API '+url);
  });
  const { card } = await tools.perform(toolCall('generate_image', { ...imageArguments, count: 1 }));
  await tools.confirm(card, { save: async patch => Object.assign(card, patch) });
  assert.equal(card.status, 'completed');
  assert.equal(card.jobs[0].taskId, 'external-task');
  assert.equal(card.jobs[0].external, true);
  assert.match(card.outcome.text, /已生成 1 张。外链图 1 张/);
  assert.doesNotMatch(JSON.stringify(card), /images\.example\.test|temporary-secret/);
  await tools.archive(card,0,async patch=>Object.assign(card,patch));
  assert.equal(archived,2);assert.equal(generated,1);
  assert.equal(card.jobs[0].picture.id,'final-image');
  assert.equal(card.jobs[0].external,undefined);
});

test('turning off assistant personal memory also guards existing cards and keeps enterprise memory scoped',async()=>{
  const {ctx,thread}=fixture();
  ctx.chatPreferences={cloudMemory:false};
  const call=toolCall('remember',{scope:'personal',content:'测试偏好'});
  const tools=createAgentTools(ctx,thread);
  assert.ok(!tools.definitions.some(def=>def.name==='remember'));
  await assert.rejects(tools.perform(call),/关闭/);
  await assert.rejects(tools.confirm({name:'remember',status:'pending',args:{scope:'personal'}},
    {save:()=>assert.fail('must not write a disabled memory')}),/关闭/);
  ctx.enterprise=ctx.manager=true;
  const def=createAgentTools(ctx,thread).definitions.find(def=>def.name==='remember');
  assert.deepEqual(def.parameters.properties.scope.enum,['enterprise']);
  assert.ok(def.parameters.required.includes('scope'));
});
