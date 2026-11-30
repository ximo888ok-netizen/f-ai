import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { compliance, fingerprint, grams, near, similarity } from '../src/sales-content-rules.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

const cs='/v1/customer-service';
const copy='/v1/copywriting';

async function call(app,member,method,url,status,payload) {
  const response=await app.inject({method,url,payload,headers:member?{
    authorization:'Bearer '+member.token,'x-workspace-id':member.workspaces[0].id,
  }:{}});
  assert.equal(response.statusCode,status,response.body);
  return response.json();
}

async function register(app) {
  return call(app,null,'POST','/v1/auth/register',201,await registrationPayload(app,{
    email:randomUUID()+'@example.test',password:'synthetic-passphrase',displayName:'闭环验收',type:'personal',
  }));
}

test('rule normalization distinguishes case, word boundaries, the brand allowlist and rewrites',()=>{
  assert.equal(compliance('國　家－級：百分百').severity,'A');
  assert.equal(compliance('支持 ＳＯＮＹ 设备').severity,'A');
  assert.equal(compliance('适合 SONYA 使用').severity,'none');
  assert.equal(compliance('索尼设备',['Sony']).severity,'none');
  assert.equal(compliance('頂級杯具').severity,'B');
  assert.equal(compliance('商品保证 １００％').severity,'A');
  const text=grams('实物杯身正面');
  assert.equal(similarity(text,text),1);
  assert.equal(near(fingerprint(text),fingerprint(text)),true);
});

test('scene routing and copy attribution form a persisted workspace and product scoped loop',async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL?postgres(process.env.FAI_TEST_DATABASE_URL):new PGlite();
  t.after(()=>db.close());
  await migrate(db);
  const providerCalls=[];
  const providers=createProviders();
  const modelId='synthetic-content';
  providers.set('model:'+modelId,{
    info:{id:modelId,kind:'text',capabilities:['copywriting.generate']},
    supports:capability=>capability.id==='copywriting.generate',
    async run(_task,payload) {
      const data=JSON.parse(payload.parameters.messages.at(-1).content);
      providerCalls.push(data);
      const always='。关于掉色，请核对商品页的材质说明。';
      return {type:'text',text:JSON.stringify(['看洗护指引','对照商品详细规格','建议核对日常使用情况',
        '选购前请比较款式信息','确认所选规格的店铺说明'].map(value=>value+always))};
    },
  });
  const app=await buildAuthTestApp({db,providers});
  t.after(()=>app.close());
  const owner=await register(app);
  const outsider=await register(app);
  const request=(method,url,status,body)=>call(app,owner,method,url,status,body);
  const category=await request('POST','/v1/studio/categories',201,{name:'合成杯具'});
  const product=await request('POST','/v1/studio/products',201,{name:'合成杯具',sku:'BLUE-FIXTURE',categoryId:category.id});
  const other=await request('POST','/v1/studio/products',201,{name:'合成杯具',sku:'GRAY-FIXTURE',categoryId:category.id});
  const scenes=await request('GET',cs+'/scenes',200);
  assert.equal(scenes.items.length,20);
  assert.equal(scenes.items.filter(card=>card.safe).length,12);
  const conversations=cs+'/conversations';
  const start=(subject,id=product.id)=>request('POST',conversations,201,{subject,productId:id,routingMode:'scenes'});
  const ask=(session,content,clientId=randomUUID(),status=201)=>request('POST',conversations+'/'+session.id+'/messages',status,{content,clientId});
  const decisionUrl=session=>conversations+'/'+session.id+'/scene-decisions';
  const decisions=async session=>(await request('GET',decisionUrl(session),200)).items;
  const latest=async session=>(await decisions(session))[0];
  const state=(session,action)=>request('POST',conversations+'/'+session.id+'/scene-state',200,{action});
  const withdraw=(session,id)=>request('POST',decisionUrl(session)+'/'+id+'/feedback',200,{reason:'withdraw'});
  const help=await start('买家咨询');
  assert.equal((await ask(help,'在吗')).state,'human');
  assert.equal((await latest(help)).reason,'first_turn');
  await ask(help,'几天到');
  assert.equal((await latest(help)).reason,'human_mode');
  assert.ok((await latest(help)).candidates[0]);
  await state(help,'resume');
  const sent=await ask(help,'多长时间发货？几天到');
  assert.ok(sent.assistant.content);
  assert.deepEqual((await latest(help)).quality[0].map(check=>check.rule),
    ['promise','compliance','privacy','price_leak','tone','length']);
  await ask(help,'几天到');
  assert.equal((await latest(help)).reason,'repeat_pause');
  assert.equal((await latest(help)).action,'suggested');
  const complaintKey=randomUUID();
  const complaint=await ask(help,'这款买来会掉色吗？我有件东西坏了',complaintKey);
  const high=await latest(help);
  assert.equal(high.action,'suggested');
  assert.equal(high.reason,'high_risk');
  assert.equal(high.light,true);
  assert.equal(complaint.assistant,null);
  await ask(help,'这款买来会掉色吗？我有件东西坏了',complaintKey,200);
  const voc=(await request('GET',cs+'/voc?productId='+product.id,200)).items;
  assert.equal(voc.find(value=>value.tag==='掉色').hits,1);
  assert.equal((await request('GET',cs+'/voc?productId='+other.id,200)).items.length,0);
  await ask(help,'qzxwevt');
  assert.equal((await latest(help)).reason,'low_confidence');

  for (let index=1;index<=3;index++) {
    const service=await start('撤回测试 '+index);
    await ask(service,'你好');
    await state(service,'resume');
    const key=randomUUID();
    const answer=await ask(service,'几天到',key);
    assert.ok(answer.assistant);
    assert.deepEqual(await withdraw(service,answer.message.id),{count:index,stopped:index===3});
    assert.deepEqual(await withdraw(service,answer.message.id),{count:index,stopped:index===3});
    assert.equal((await ask(service,'几天到',key,200)).assistant,null);
  }
  const paused=await start('暂停场景');
  await ask(paused,'您好');
  await state(paused,'resume');
  await ask(paused,'几天到');
  assert.equal((await latest(paused)).reason,'withdraw_pause');
  const training=(await request('GET',cs+'/training-samples?status=pending',200)).items;
  assert.equal(training.filter(value=>value.reason==='withdraw').length,3);
  const review=await request('POST',cs+'/training-samples/'+training[0].id+'/review',200,{
    decision:'approved',answer:'请在订单页面核对预计送达时间。',sceneVersion:1,
  });
  assert.equal(review.reviewVersion,2);
  const recovered=await ask(paused,'几天到');
  assert.equal(recovered.assistant.content,'请在订单页面核对预计送达时间。');
  await request('PUT',cs+'/scenes-policy',200,{autoReplyThreshold:1});
  await ask(paused,'您好');
  assert.equal((await latest(paused)).reason,'manual_threshold');
  await request('PUT',cs+'/scenes-policy',200,{autoReplyThreshold:0.85});
  await state(paused,'resume');
  const unsafe=await request('PUT',cs+'/scenes/unsafe_fixture',200,{version:0,label:'待质检场景',
    keywords:['核对试样'],answer:'保证有效，请拨打 13800000000。',mode:'auto',risk:'low',skillGroup:'presale',productId:product.id});
  assert.equal(unsafe.version,1);
  const held=await ask(paused,'核对试样');
  assert.equal(held.assistant,null);
  const reviewDecision=await latest(paused);
  assert.equal(reviewDecision.reason,'quality_hold');
  assert.equal(reviewDecision.quality[0].find(value=>value.rule==='privacy').passed,false);
  const heldSample=(await request('GET',cs+'/training-samples?status=pending',200)).items.find(value=>value.reason==='qc_fail');
  assert.ok(heldSample.botAnswer.includes('[隐私信息]'));
  const qc=await request('GET',cs+'/quality',200);
  assert.ok(qc.assistantReplies>0);
  assert.equal(qc.checkedReplies,qc.assistantReplies);
  await state(paused,'close');
  await ask(paused,'几天到',randomUUID(),409);
  await call(app,outsider,'GET',decisionUrl(help),404);

  await request('PUT',copy+'/keywords/'+category.id,200,{items:[
    {word:'保温杯',kind:'core',volume:20},{word:'通勤随行',kind:'scene',volume:10},{word:'租房自用',kind:'audience',volume:8},
  ]});
  const titleInput={productId:product.id,requestKey:randomUUID(),kind:'title',platform:'pinduoduo',
    seed:'國・家・級保温杯第一',attributes:['蓝色陶瓷','杯盖可拆']};
  const batch=await request('POST',copy+'/generate',200,titleInput);
  assert.equal(batch.variants.length,5);
  assert.ok(batch.blocked.some(value=>value.review.hits.some(hit=>hit.word==='国家级')));
  assert.equal((await request('POST',copy+'/generate',200,titleInput)).batchId,batch.batchId);
  await request('POST',copy+'/generate',409,{...titleInput,kind:'script'});
  for (const [i,a] of batch.variants.entries()) {
    assert.equal(a.text.split('保温杯').length,2);
    assert.ok(Array.from(a.text).length<=30);
    for(const b of batch.variants.slice(i+1)) {
      assert.ok(similarity(grams(a.text),grams(b.text))<0.78);
      assert.equal(near(fingerprint(grams(a.text)),fingerprint(grams(b.text))),false);
    }
  }
  const blocked=batch.blocked[0];
  await request('POST',copy+'/variants/'+blocked.id+'/draft',409);
  await request('POST',copy+'/variants/'+blocked.id+'/mark-published',409);
  const variant=batch.variants[0];
  const draft=await request('POST',copy+'/variants/'+variant.id+'/draft',200);
  assert.equal((await request('GET',copy+'/drafts/'+draft.id,200)).content,variant.text);
  await request('POST',copy+'/feedback',409,{variantId:variant.id,impressions:1000,clicks:37,orders:4});
  await request('POST',copy+'/variants/'+variant.id+'/mark-published',200);
  const stats={variantId:variant.id,impressions:1000,clicks:37,orders:4,rankPos:12};
  const expected={ok:true,ctr:0.037,cvr:4/37,isWin:true};
  assert.deepEqual(await request('POST',copy+'/feedback',200,stats),expected);
  assert.deepEqual(await request('POST',copy+'/feedback',200,stats),expected);
  const report=await request('GET',copy+'/report?productId='+product.id,200);
  assert.ok(report.batches[0].variants[0].editable);
  assert.equal(report.templateRank[0].id,variant.strategy);
  assert.equal(report.templateRank[0].winRate,0.3);
  const retry=await request('POST',copy+'/generate',200,{...titleInput,seed:variant.text,requestKey:randomUUID()});
  assert.ok(retry.blocked.some(value=>value.text===variant.text && value.status==='duplicate'));
  const offline=await request('POST',copy+'/generate',200,{productId:product.id,requestKey:randomUUID(),kind:'detail',platform:'pinduoduo'});
  assert.ok(offline.variants.length>=3);
  assert.ok(offline.variants.every(value=>value.text.includes('掉色')));
  // Use a second product complaint set so the model fixture knows exactly which concern it must cover.
  const second=await start('另一个规格',other.id);
  await ask(second,'会掉色吗');
  const modeled=await request('POST',copy+'/generate',200,{productId:other.id,requestKey:randomUUID(),kind:'bullet',
    platform:'pinduoduo',generation:'model',modelId});
  assert.ok(modeled.variants.length>=3);
  assert.deepEqual(providerCalls[0].顾客疑虑,['掉色']);
  await call(app,outsider,'GET',copy+'/report?productId='+product.id,404);
});
