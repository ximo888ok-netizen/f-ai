import test from 'node:test';
import assert from 'node:assert/strict';
import { respond } from '../../前端设计审查/live-agent-dialogue.js';
import { referencedChat } from '../../前端设计审查/live-agent-model.js';

test('draft conversations reuse the selected product and keep a stable write ID across retries', async () => {
  const writes = [], thread = { messages: [] };
  const ctx = {
    all: async url => url === '/v1/assets' ? [{ id:'image-one', name:'托特包.jpg', mediaType:'image/jpeg' }] :
      [{ id:'product-one', name:'米白托特包', sku:'TOTE', description:'通勤款' }],
    api: async (url, { method, body }) => {
      assert.equal(method, 'PUT'); writes.push([url, body]);
      if (writes.length === 1) throw new Error('服务暂不可用');
      return { id:'saved', title:body.title };
    },
  };
  assert.equal((await respond(ctx, thread, '查商品：托特包')).items.length, 1);
  await respond(ctx, thread, '把第一个商品建成草稿');
  await respond(ctx, thread, '选第一张');
  await respond(ctx, thread, '标题改为春季上新');
  assert.equal(writes.length, 0);
  await assert.rejects(respond(ctx, thread, '保存草稿'));
  const saved = await respond(ctx, thread, '保存草稿');
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(writes[1][1], { title:'春季上新', sku:'TOTE', description:'通勤款', revision:0, images:[{ role:'main', assetId:'image-one' }] });
  assert.equal(saved.items[0].route, 'drafts/saved');
  assert.equal(thread.draft, null);
});

test('cancel and failed image rendering do not report an output or lose the editable request', async () => {
  const thread = { messages:[], attachment:{ id:'image-one', name:'主图.jpg' } };
  const ctx = { api:async () => ({ items:[{state:'failed'}] }) };
  await respond(ctx, thread, '裁切图片 640×640');
  assert.equal(thread.cover.width, 640);
  await assert.rejects(respond(ctx, thread, '开始出图'), /未成功/);
  assert.equal(thread.cover.image.id, 'image-one');
  await respond(ctx, thread, '取消');
  assert.equal(thread.cover, null);
});

test('regular messages send recent conversation to the selected model and show the reply directly', async () => {
  const thread = {messages:[
    {role:'user',text:'我要做一款茶杯的主图。'}, {role:'assistant',text:'可以用浅木桌和自然侧光。'},
    {role:'user',text:'那应该怎么布光？'},
  ]};
  const ctx = {api:async (url, options) => {
    assert.equal(url, '/v1/tasks');
    assert.equal(options.body.modelId, 'selected-model');
    const [system, ...history] = options.body.parameters.messages;
    assert.match(system.content,/直接回答/);
    assert.deepEqual(history, thread.messages.map(({role,text:content}) => ({role,content})));
    return {id:'model-task',state:'succeeded',result:{text:'把柔光灯放在杯子左后方。'}};
  }};
  assert.deepEqual(await respond(ctx, thread, thread.messages.at(-1).text, {modelId:'selected-model'}),
    {text:'把柔光灯放在杯子左后方。'});
});

test('gateway enhancement sends a real chat task without a named provider override', async () => {
  const ctx = {api:async (url,{body}) => {
    assert.equal(url,'/v1/tasks');
    assert.equal(Object.hasOwn(body,'modelId'),false);
    assert.equal(body.parameters.messages.at(-1).content,'写主图说明');
    return {id:'gateway-task',state:'succeeded',result:{text:'写一段突出材质的主图说明。'}};
  }};
  assert.equal(await referencedChat(ctx, {}, null, {draft:'写主图说明'}),'写一段突出材质的主图说明。');
});
