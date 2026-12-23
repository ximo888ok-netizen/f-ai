import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { resolveReply } from '../src/cs/cs-answer-policy.js';
import { recordCsMessage } from '../src/cs/cs-message-store.js';
import { upsertOpsReviews } from '../src/ops/ops-store.js';

test('Synthetic listing, enterprise review, shop knowledge and operations share scoped evidence', async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  await migrate(db);
  const providers=createProviders(),calls=[];
  let title='演示面食';
  providers.set('model:bridge-test',{
    signature:'bridge-test',supports:cap=>cap.id==='model.chat',
    info:{id:'bridge-test',kind:'text',preferred:true,model:'bridge-test',capabilities:['model.chat']},
    async run(_req,{parameters:{messages}}){
      calls.push(messages);
      const system=messages[0].content;
      if(system.includes('FAQ')) return {text:JSON.stringify([{title:'发票申请',content:'发票请在订单页申请。',enabled:true,kind:'product'}])};
      if(system.includes('标题优化')) return {text:JSON.stringify({title})};
      if(system.includes('L1-L4')) return {text:JSON.stringify({points:[{angle:'L1',text:'面条口感柔韧'}]})};
      return {text:'谢谢您的支持。'};
    },
  });
  const app=await buildAuthTestApp({db,providers,serveStudio:'none'});
  t.after(async()=>{await app.close();await db.close();});
  async function register(){
    const payload=await registrationPayload(app,{email:randomUUID()+'@example.test',password:randomUUID()+'Aa1',
      type:'enterprise',displayName:'Bridge QA',workspaceName:'Bridge QA'});
    const response=await app.inject({method:'POST',url:'/v1/auth/register',payload});
    assert.equal(response.statusCode,201);
    return response.json();
  }
  const owner=await register(),reviewer=await register(),workspaceId=owner.workspaces[0].id;
  const call=async(method,url,payload,expected,actor=owner,w=workspaceId)=>{
    const response=await app.inject({method,url,headers:{authorization:'Bearer '+actor.token,'x-workspace-id':w},
      ...(payload?{payload}:{})});
    assert.ok(expected?response.statusCode===expected:response.statusCode<300,method+' '+url+' '+response.body);
    return response.body?response.json():null;
  };
  await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,'admin')",[workspaceId,reviewer.account.id]);
  const base=await call('POST','/v1/knowledge/bases',{name:'两店资料',purpose:'general'});
  const prefix='/v1/knowledge/bases/'+base.id;
  const brand=await call('POST',prefix+'/documents',{name:'品牌口径',content:'品牌规范采用清风系列。禁用词：不实用语。'});
  await call('PATCH',prefix,{reviewRequired:true});
  const links=[];
  for (const skuId of ['250','500']) {
    const product=await call('POST','/v1/studio/products',{name:'演示面食',sku:'BRIDGE-'+skuId});
    links.push({goodsId:'same',skuId,productId:product.id});
  }
  const sync='/v1/ops/listing/sync-kb',shops=[];
  const createShop=async(role='cs',platformId=randomUUID())=>{
    const shop={id:randomUUID(),workspaceId,platform:'pdd',platformId};
    await db.query(`INSERT INTO cs_shops(id,workspace_id,platform,platform_shop_id,account_role)
      VALUES($1,$2,'pdd',$3,$4)`,[shop.id,workspaceId,platformId,role]);
    return shop;
  };
  for(let i=0;i<2;i++){
    const shop=await createShop();
    await call('PUT','/v1/cs/shops/'+shop.id+'/knowledge-scope',{revision:0,baseIds:[base.id],links});
    shops.push(shop);
  }
  const paired=await createShop('ops',shops[0].platformId);
  const ask=(i,sku,content)=>resolveReply(db,workspaceId,shops[i],{
    workspaceId,shopId:shops[i].id,direction:'in',goodsRef:'same',skuRef:sku,content,
  });
  const input={platform:'pdd',title:'演示面食',content:'煮制需要6分钟。'};
  const saved=await call('POST',sync,input,201);
  assert.equal(saved.status,'needs_mapping');
  assert.equal(saved.entry.enabled,false);
  const candidatePath='/v1/cs/knowledge/'+saved.entry.id;
  await call('PATCH',candidatePath,{enabled:true},404);
  const target={shopId:paired.id,baseId:base.id,...links[0],scopeRevision:1};
  await call('POST',sync,{...input,...target},404,reviewer,reviewer.workspaces[0].id);
  await call('POST',sync,{...input,...target,scopeRevision:2},409);
  await call('POST',sync,{...input,...target,productId:links[1].productId},409);
  const docs=[];
  for(let i=0;i<2;i++){
    for(let k=0;k<2;k++){
      const {skuId}=links[k],minutes=6+i*7+k*3;
      const body={...input,shopId:shops[i].id,baseId:base.id,...links[k],content:'煮制需要'+minutes+'分钟。'};
      const pending=(i===0 && k===0) ? await call('POST',candidatePath+'/submit',target) : await call('POST',sync,body);
      assert.equal(pending.status,'pending');
      assert.equal(pending.entry.enabled,false);
      assert.equal((await ask(i,skuId,'煮多久')).blocked,'cs_no_evidence');
      const repeat=(i===0 && k===0) ? await call('POST',candidatePath+'/submit',target) : await call('POST',sync,body);
      assert.equal(repeat.documentId,pending.documentId);
      const url=prefix+'/documents/'+pending.documentId;
      const publish={revision:1,publication:'published'};
      await call('PATCH',url,publish,409);
      await call('PATCH',url,publish,200,reviewer);
      docs.push({url,id:pending.documentId,minutes,i,skuId});
    }
  }
  assert.equal((await call('GET',candidatePath+'/status')).status,'active');
  // 4 store/variant pairings x 13 buyer questions. Validate both the returned
  // answer and the exact document and revision selected by the live resolver.
  const questions=['煮多久','请问煮几分钟','大概煮多长时间','如何煮','怎么煮','烹饪需要几分钟',
    '烹饪要多久','煮熟要多久','煮制时间','建议煮多久','需要煮几分钟','煮制需要几分钟','煮多长时间'];
  for(const {i,skuId,id,minutes} of docs){
    for(const question of questions){
      const answer=await ask(i,skuId,question);
      assert.equal(answer.text,'煮制需要'+minutes+'分钟',question);
      assert.equal(answer.source.documentId,id);
      assert.equal(answer.source.revision,2);
    }
  }
  assert.equal((await ask(0,'777','煮多久')).blocked,'cs_ambiguous');
  assert.equal((await ask(0,'500','降落伞在哪里领取')).blocked,'cs_no_evidence');

  const brief={shopId:paired.id,productName:'演示面食',...links[0],knowledgeBaseIds:[base.id]};
  for(const endpoint of ['optimize-title','selling-points']) {
    const result=await call('POST','/v1/ops/listing/'+endpoint,brief);
    assert.ok(result.sources.some(s=>s.documentId===brand.id));
    assert.match(calls.at(-1)[1].content,/清风系列/);
  }
  title='演示面食不实用语';
  await call('POST','/v1/ops/listing/optimize-title',brief,409);
  await upsertOpsReviews(db,workspaceId,paired.id,'pdd',[
    {reviewId:'test',goodsId:'same',goodsName:'演示面食',score:5,content:'煮多久'},
  ]);
  const reviews='/v1/ops/reviews';
  const review=(await call('GET',reviews)).items[0];
  const draft=await call('POST',reviews+'/'+review.id+'/draft-reply',{skuId:'250'});
  assert.ok(draft.sources.some(s=>s.documentId===docs[0].id));
  assert.doesNotMatch(calls.at(-1)[1].content,/需要9分钟|需要13分钟/);
  await call('PATCH',docs[0].url,{revision:2,publication:'archived'});
  assert.equal((await ask(0,'250','煮多久')).blocked,'cs_no_evidence');
  assert.equal((await call('GET',candidatePath+'/status')).status,'withdrawn');
  assert.equal((await call('GET',reviews)).items[0].aiDraft,'');
  await call('POST',reviews+'/'+review.id+'/reply',{content:draft.text},409);

  const conversation={workspaceId,shopId:shops[0].id,platform:'pdd',customerUid:'synthetic-buyer'};
  await recordCsMessage(db,{...conversation,direction:'in',content:'发票怎么开'});
  await recordCsMessage(db,{...conversation,direction:'out',repliedBy:'manual',content:'发票请在订单页申请。'});
  const learned=await call('POST','/v1/cs/knowledge/ai-learn',{shopId:shops[0].id,baseId:base.id});
  assert.equal(learned.learned,1);
  assert.equal(learned.items[0].enabled,false);
  assert.equal(learned.items[0].kind,'faq');
  assert.equal((await ask(0,'500','发票如何开')).blocked,'cs_no_evidence');
  await call('PATCH',prefix+'/documents/'+learned.items[0].documentId,{revision:1,publication:'published'},200,reviewer);
  assert.match((await ask(0,'500','发票如何开')).text,/订单页/);
  assert.equal((await ask(1,'500','发票如何开')).blocked,'cs_no_evidence');

  const now=Date.now();
  const snap=(n,extra={})=>({title:'演示面食250克',goodsId:'same',skuId:'250',stock:5,priceMinor:995,available:true,
    observedAt:new Date(now+n).toISOString(),...extra});
  const update=(items,expected)=>call('POST','/v1/cs/knowledge/catalog',{shopId:shops[0].id,items},expected);
  assert.equal((await update([snap(-3600000)])).synced,1);
  assert.equal((await ask(0,'250','多少钱')).blocked,'cs_no_evidence');
  await update([snap(-500)]);
  assert.match((await ask(0,'250','多少钱')).text,/9\.95/);
  assert.equal((await update([snap(-500)])).synced,0);
  await update([snap(-500,{stock:4})],409);
  await update([snap(-200,{priceMinor:1080,stock:0})]);
  assert.equal((await update([snap(-500)])).synced,0);
  assert.match((await ask(0,'250','价格和库存')).text,/10\.80.*缺货/);
  assert.equal((await ask(1,'250','价格和库存')).blocked,'cs_no_evidence');
  await update([snap(0,{available:false})]);
  assert.equal((await ask(0,'250','价格和库存')).blocked,'cs_no_evidence');
  const entries=(await call('GET','/v1/cs/knowledge?platform=pdd')).items;
  assert.equal(entries.filter(e=>e.bridgeSource==='catalog').length,1);
});
