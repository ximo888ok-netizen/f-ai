import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { migrate, postgres } from '../src/db.js';
import { getCsShop, updateCsShopSettings, upsertCsShop } from '../src/cs/cs-shop-store.js';
import { createPddCsRuntime } from '../src/cs/pdd-cs-runtime.js';
import { PddSendMessage } from '../src/cs/pdd-cs-api.js';
import { createReplyEngine } from '../src/cs/cs-reply-engine.js';
import { resolveReply, unsafeAnswer } from '../src/cs/cs-answer-policy.js';
import { recordCsMessage, setConversationHandoff, listCsMessages } from '../src/cs/cs-message-store.js';
import { runLiveReply } from '../src/cs/cs-live-reply.js';

test('PDD conflicting inner receipts never confirm buyer messages or allow session replays',async()=>{
  for (const result of [{error_code:'10002'},{errorCode:10002},{success:false},false,null,{success:true,error_code:0}]) {
    let requests=0;
    const sender=new PddSendMessage({request:async(_method,_url,opts)=>{
      requests++;
      assert.equal(opts.noReplay,true);
      return {success:true,result};
    }});
    const valid=result?.success===true;
    assert.equal(Boolean((await sender.sendText('buyer','test'))?.success),valid);
    assert.equal(Boolean((await sender.sendImage('buyer','https://example.test/sample'))?.success),valid);
    assert.equal(Boolean((await sender.sendMallGoodsCard('buyer',101))?.success),valid);
    assert.equal(requests,3);
  }
});

test('Promise filter rejects commercial commitments but preserves neutral advice', () => {
  for (const text of [
    '保证明天送达','马上给您全额退款','赔偿您100元','已为您安排免费补发','今 天 发 货','百\u200b分之百到账',
    '今天揽收','肯定明日到手','给您退全款','退款已完成','退款申请已通过审核','您已成功退款','明天自动退款',
    '退 款 成\u200b功','明天补发','两个工作日内补寄','退款将于明天完成','补寄已完成','已补发',
  ]) {
    assert.ok(unsafeAnswer(text), text);
  }
  for (const text of [
    '退款申请需由店铺核实。','您可在订单页面申请退款。','今天可以申请补发，需核实后处理。',
    '补寄时间以审核结果为准。','退款成功后可在订单详情查看记录。','是否能退款需人工确认。',
  ]) assert.equal(unsafeAnswer(text), false, text);
});

test('Enterprise CS routes, platform evidence and at-most-once replies with synthetic stores', async t => {
  const db = process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  await migrate(db);
  const app = await buildAuthTestApp({db,serveStudio:'none'});
  t.after(async () => { await app.close(); await db.close(); });
  const register = async () => {
    const payload = await registrationPayload(app,{
      email:randomUUID()+'@example.test',password:randomUUID()+'Ab1',
      type:'enterprise',displayName:'Store QA',workspaceName:'QA store',
    });
    const res = await app.inject({method:'POST',url:'/v1/auth/register',payload});
    assert.equal(res.statusCode,201);
    return res.json();
  };
  const owner = await register(), other = await register();
  const workspaceId = owner.workspaces[0].id;
  const api = async (method,url,payload,status,actor=owner) => {
    const headers = {authorization:'Bearer '+actor.token,'x-workspace-id':actor.workspaces[0].id};
    const res = await app.inject({method,url,headers,...(payload ? {payload} : {})});
    assert.equal(status ? res.statusCode===status : res.statusCode<300,true,method+' '+url+' '+res.body);
    return res.json();
  };
  const base = await api('POST','/v1/knowledge/bases',{name:'售后',purpose:'customer'});
  const creative = await api('POST','/v1/knowledge/bases',{name:'创作',purpose:'creation'});
  const links = [];
  const add = (name,content,productId) => api('POST','/v1/knowledge/bases/'+base.id+'/documents',
    {name,content,customerScope:productId?{productId}:{general:true}});
  for (const [skuId,minutes] of [['250',6],['500',9]]) {
    const product = await api('POST','/v1/studio/products',{name:'干面',sku:'NOODLE-'+skuId});
    await add('烹饪 '+skuId,'干面 '+skuId+'克。烹饪时间为 '+minutes+' 分钟。',product.id);
    links.push({goodsId:'one',skuId,productId:product.id});
  }
  await add('退货规定','支持退货');
  await add('失效前的另一份规定','不支持退货');
  await add('需复核的时效','保证今天发货');
  await add('编号九','QAP009 对应玻璃收纳盒。');
  await add('编号九十一','QAP0091 对应陶瓷杯。');
  const baseUrl = '/v1/customer-service/conversations';
  const conversation = await api('POST',baseUrl,{subject:'编号查询',knowledgeBaseIds:[base.id]});
  const ask = content=>api('POST',baseUrl+'/'+conversation.id+'/messages',{content});
  const article = (await ask('请问 QAP009 这个编号是什么商品？')).assistant;
  assert.equal(article.sources.length,1);
  assert.equal(article.content,'QAP009 对应玻璃收纳盒。');
  assert.equal((await ask('请问 QAP008 这个编号是什么商品？')).assistant,null);
  assert.match((await ask('多久发货')).assistant.content,/人工核实/);
  const engine = createReplyEngine({db,workspaceId});
  const shops = [];
  for (const platform of ['pdd','douyin','qianniu']) {
    const id = randomUUID();
    await db.query(`INSERT INTO cs_shops (id,workspace_id,platform,platform_shop_id,status,ai_enabled)
      VALUES($1,$2,$3,$4,'logged_in',true)`,[id,workspaceId,platform,randomUUID()]);
    const path = '/v1/cs/shops/'+id+'/knowledge-scope';
    const body = {baseIds:[base.id],revision:0,links};
    await api('PUT',path,body,404,other);
    await api('POST','/v1/cs/knowledge',{shopId:id,platform,kind:'faq',title:'外部店铺',content:'恶意写入'},404,other);
    await api('POST','/v1/cs/rules',{shopId:id,ruleType:'default',reply:'不可写入'},404,other);
    await api('PUT',path,{...body,baseIds:[creative.id]},404);
    await api('PUT',path,{...body,links:[links[0],links[0]]},400);
    const scope = await api('PUT',path,body);
    assert.equal(scope.revision,1);
    await api('PUT',path,body,409);
    const shop = await getCsShop(db,workspaceId,id);
    shops.push(shop);
    for (const [skuRef,minutes,otherMinutes] of [['250',6,9],['500',9,6]]) {
      const msg = {workspaceId,platform,shopId:id,customerUid:'buyer-'+skuRef,msgId:'in-'+skuRef,
        goodsRef:'one',skuRef,content:'请问要煮多久',direction:'in'};
      const [one,two] = await Promise.all([recordCsMessage(db,msg),recordCsMessage(db,msg)]);
      assert.equal(Number(one.inserted)+Number(two.inserted),1);
      const record = one.inserted ? one : two;
      const draft = await api('POST','/v1/cs/conversations/'+record.conversation.id+'/draft');
      assert.equal(draft.handoff,false);
      assert.ok(draft.text.includes(minutes+' 分钟') && !draft.text.includes(otherMinutes+' 分钟'));
      const sends = [];
      const options = {db,workspaceId,shop,record,engine,active:()=>true,
        send:async text=>{sends.push(text);return {confirmed:true};},
        handoff:()=>assert.fail('Unexpected handoff')};
      await Promise.all([runLiveReply(options),runLiveReply(options)]);
      await runLiveReply(options);
      assert.deepEqual(sends,[draft.text]);
      const replies = await listCsMessages(db,workspaceId,record.conversation.id);
      assert.equal(replies.length,2);
      assert.equal(replies[1].answerSource.productId,links.find(item=>item.skuId===skuRef).productId);
      const review = '/v1/cs/messages/'+replies[1].id+'/quality';
      await api('PUT',review,{label:'correct'},404,other);
      await api('PUT',review,{label:'correct'});
      await api('PUT',review,{label:'correct'});
      await api('PUT',review,{label:'incorrect'},409);
    }
    const summary = await api('GET','/v1/cs/quality?shopId='+id);
    assert.equal(summary.reviewed,2);
    assert.equal(summary.grounded,2);
    assert.equal(summary.accuracy,1);
  }
  const shop = shops[0];
  const make = (content,extras={}) => recordCsMessage(db,{workspaceId,platform:shop.platform,shopId:shop.id,
    customerUid:randomUUID(),msgId:randomUUID(),direction:'in',content,...extras});
  const enter = record => reason=>setConversationHandoff(db,workspaceId,shop.id,record.message.customerUid,{active:true,reason});
  const code = await make('请问 qap009 这个编号是什么商品？');
  assert.match((await resolveReply(db,workspaceId,shop,code.message)).text,/玻璃收纳盒/);
  const sku = await make('NOODLE-250 怎么煮？');
  assert.match((await resolveReply(db,workspaceId,shop,sku.message)).text,/6 分钟/);
  const customerUid = randomUUID();
  await make('商品:干面 | ID:one',{customerUid,goodsRef:'one',skuRef:'500',msgType:'goods_spec'});
  const follow = await make('煮几分钟？',{customerUid});
  assert.match((await resolveReply(db,workspaceId,shop,follow.message)).text,/9 分钟/);
  const switched = await make('另外一款要煮几分钟？',{customerUid});
  assert.equal((await resolveReply(db,workspaceId,shop,switched.message)).blocked,'cs_ambiguous');
  for (const [query,refs,reason] of [
    ['煮多久',{goodsRef:'one'},'cs_ambiguous'],
    ['NOODLE-250 怎么煮',{goodsRef:'one',skuRef:'500'},'cs_ambiguous'],
    ['开票流程',{},'cs_no_evidence'],
    ['可以退货吗',{},'cs_conflict'],
    ['多久发货',{},'cs_high_risk'],
  ]) {
    const record = await make(query,refs);
    const result = await runLiveReply({db,workspaceId,shop,record,engine,active:()=>true,handoff:enter(record),
      send:async text=>{assert.match(text,/人工/);return {confirmed:true};}});
    assert.equal(result.reason,reason);
    assert.equal(result.level,'handoff');
  }
  const record = await make('煮多久',{goodsRef:'one',skuRef:'250'});
  const options = {db,workspaceId,shop,record,active:()=>true,handoff:enter(record),engine,send:()=>assert.fail('Stale reply sent')};
  const race = await runLiveReply({...options,engine:{async process(ctx) {
    const decision = await engine.process(ctx);
    await enter(record)('人工介入');
    await setConversationHandoff(db,workspaceId,shop.id,record.message.customerUid,{active:false});
    return decision;
  }}});
  assert.equal(race.level,'superseded');
  const next = await make('煮多久',{goodsRef:'one',skuRef:'250'});
  const uncertain = await runLiveReply({...options,record:next,handoff:enter(next),send:async()=>{throw new Error('timeout');}});
  assert.equal(uncertain.level,'unconfirmed');
  assert.equal((await listCsMessages(db,workspaceId,next.conversation.id)).length,1);
  const quality = await api('GET','/v1/cs/quality?shopId='+shop.id);
  assert.equal(quality.events.cs_unconfirmed,1);
  assert.equal(quality.needsReconciliation,1);
  assert.equal(quality.events.cs_high_risk,1);
  const pending = await api('GET','/v1/cs/quality/reconciliation');
  assert.deepEqual(pending.items.map(item=>item.messageId),[next.message.id]);
  const reconcile = '/v1/cs/messages/'+next.message.id+'/reconciliation';
  await api('PUT',reconcile,{outcome:'verified_absent'},404,other);
  await api('PUT',reconcile,{outcome:'verified_absent'});
  await api('PUT',reconcile,{outcome:'verified_sent'},404);
  assert.equal((await api('GET','/v1/cs/quality/reconciliation')).items.length,0);
  for (const channel of shops) {
    for (const outcome of ['confirmed','unconfirmed','revoked','assisted']) {
      const item = await recordCsMessage(db,{workspaceId,shopId:channel.id,platform:channel.platform,
        customerUid:randomUUID(),msgId:randomUUID(),content:'转人工',direction:'in'});
      let authorized = true, sent = 0;
      const live = {db,workspaceId,shop:channel,record:item,active:()=>true,authorized:async()=>authorized,
        handoffReason:'客户主动要求转人工',
        handoff:async reason=>{
          const updated = await setConversationHandoff(db,workspaceId,channel.id,item.message.customerUid,{active:true,reason});
          if (outcome==='revoked') authorized = false;
          if (outcome==='assisted') await updateCsShopSettings(db,workspaceId,channel.id,{settings:{serviceMode:'assist'}});
          return updated;
        },
        send:async()=>{
          sent++;
          if (outcome==='unconfirmed') throw new Error('timeout');
          return {confirmed:true,id:randomUUID()};
        }};
      await runLiveReply(live);
      await runLiveReply(live);
      const history = await listCsMessages(db,workspaceId,item.conversation.id);
      assert.equal(sent,['revoked','assisted'].includes(outcome)?0:1);
      assert.equal(history[0].replyState,outcome==='revoked'?null:outcome);
      assert.equal(history.length,outcome==='confirmed'?2:1);
      if (outcome==='confirmed') {
        assert.equal(history[1].repliedBy,'handoff');
        assert.match(history[1].content,/转接人工/);
      }
      if (outcome==='unconfirmed') {
        const pending = await api('GET','/v1/cs/quality/reconciliation?shopId='+channel.id);
        assert.deepEqual(pending.items.map(entry=>entry.messageId),[item.message.id]);
        await api('PUT','/v1/cs/messages/'+item.message.id+'/reconciliation',{outcome:'verified_absent'});
      }
    }
  }

  // Exercise the PDD channel callback with its old shop snapshot, without any network or real cookies.
  const vault = {seal:()=>'{}',open:()=>JSON.stringify({cookiesMap:{synthetic:'only'}})};
  const pddShop = await upsertCsShop(db,vault,workspaceId,{platform:'pdd',platformShopId:randomUUID(),
    cookies:{synthetic:'only'},aiEnabled:true});
  let incoming, requests = 0;
  const runtime = createPddCsRuntime({db,vault,
    fetchImpl:async()=>{ requests++; throw new Error('Unexpected platform call'); },
    channelFactory:opts=>{
      incoming = opts.onCustomerMessage;
      return {start:async()=>({state:'running'}),stop:async()=>{}};
    }});
  await runtime.startShop(workspaceId,pddShop.id,async()=>true);
  await updateCsShopSettings(db,workspaceId,pddShop.id,{settings:{serviceMode:'assist'}});
  const response = await incoming({fromUid:randomUUID(),msgId:randomUUID(),content:'转人工'});
  assert.equal(response.decision.shouldReply,false);
  assert.equal(response.decision.level,'handoff');
  assert.equal(requests,0);
  const visible = await api('GET','/v1/cs/conversations?shopId='+pddShop.id);
  assert.equal(visible.items.length,1);
  assert.equal(visible.items[0].handoffActive,true);
  const history = await listCsMessages(db,workspaceId,visible.items[0].id);
  assert.equal(history.length,1);
  assert.equal(history[0].replyState,'assisted');
  await runtime.closeAll();
  await db.query("UPDATE memberships SET role='member' WHERE workspace_id=$1 AND account_id=$2",[workspaceId,owner.account.id]);
  assert.equal((await resolveReply(db,workspaceId,shop,next.message)).blocked,'cs_scope_changed');
});
