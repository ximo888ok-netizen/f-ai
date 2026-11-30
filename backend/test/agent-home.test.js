import test from 'node:test';
import assert from 'node:assert/strict';
import { localAgentReply, localIntent } from '../../前端设计审查/live-agent-dialogue.js';
import { referencedChat } from '../../前端设计审查/live-agent-model.js';

test('local conversation fallback can search, navigate, and check balances without a model',async ()=>{
  const thread={messages:[],products:[]};
  const ctx={
    navigation:{'后台':'admin','商品档案':'products'},
    all:async url=>{
      assert.equal(url,'/v1/studio/products');
      return [{id:'product-one',name:'合成托特包',sku:'QA',description:'通勤款'}];
    },
    api:async url=>{
      assert.equal(url,'/v1/credits/wallet');
      return {available:40,reserved:2};
    },
  };
  assert.equal((await localAgentReply(ctx,thread,'查商品：托特包')).items[0].title,'合成托特包');
  assert.equal((await localAgentReply(ctx,thread,'打开我的项目')).navigateTo,'projects');
  assert.equal(await localAgentReply(ctx,thread,'打开后台'),null);
  assert.match((await localAgentReply(ctx,thread,'看积分')).text,/40/);
});

test('local fallback never enters write states, even when a prior card is still waiting',async ()=>{
  const thread={messages:[],products:[]};
  const ctx={all:async()=>{throw new Error('Unexpected catalog query');},api:async()=>{throw new Error('Unexpected API write');}};
  assert.equal(localIntent('新建商品草稿'),null);
  assert.equal(localIntent('裁切图片 640×640'),null);
  assert.equal(await localAgentReply(ctx,thread,'用第一张图生成主图'),null);
  assert.equal(await localAgentReply(ctx,thread,'确认保存草稿'),null);
});

test('gateway enhancement sends a real chat task without a named provider override',async ()=>{
  const ctx={api:async (url,{body})=>{
    assert.equal(url,'/v1/tasks');
    assert.equal(Object.hasOwn(body,'modelId'),false);
    assert.equal(body.parameters.messages.at(-1).content,'写主图说明');
    return {id:'gateway-task',state:'succeeded',result:{text:'写一段突出材质的主图说明。'}};
  }};
  assert.equal(await referencedChat(ctx,{},null,{draft:'写主图说明'}),'写一段突出材质的主图说明。');
});
