import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildAuthTestApp as buildApp, registrationPayload } from '../test-support/identity-fixture.js';
import { migrate, postgres, row } from '../src/db.js';
import { installModels } from '../src/models.js';
import { createProviders } from '../src/providers.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';
import { checkStoryboard, localStoryboard, matrix, normalizeInput } from '../src/product-storyboard-contract.js';

const root='/v1/media/product-storyboards';
const brief={text:'以杯盖的使用动作为开场，展示通勤场景。',dur:15,ratio:'9:16',style:'清爽科技感',
  audience:'通勤者',emphasis:'单手开盖',tone:'平实',shotPref:'微距推近'};
const product=assets=>({title:'随行杯',price:'79 元',category:'水具',points:['便携','宽口','单手开盖'],
  specs:'容量 500 mL',cta:'查看商品详情',assets});
const img=Buffer.from('89504e470d0a1a0a','hex');
const mp4=Buffer.from('000000186674797069736f6d00000000','hex');
const mp3=Buffer.from('4944330400','hex');

test('a bounded local timeline exactly meets each supported duration and retains the product intent',()=>{
  const assets=['主图','细节','场景','包装'].map(role=>({id:randomUUID(),name:role+'.png',role}));
  for(const count of [1,4]) for(let dur=10;dur<=60;dur++) {
    const {product:p,brief:b}=normalizeInput(product(assets.slice(0,count)),{...brief,dur});
    const board=localStoryboard(p,b);
    assert.equal(board.shots.reduce((sum,s)=>sum+s.dur,0),dur);
    assert.ok(board.shots.every(s=>s.dur>=2 && s.dur<=8 && assets.some(a=>a.id===s.assetId)));
    assert.deepEqual(board.shots.map(s=>s.idx),board.shots.map((s,i)=>i+1));
    assert.equal(board.shots[0].beat,'hook');
    assert.ok(board.shots[0].dur<=3);
    assert.match(board.shots[0].vo,/单手开盖/);
    assert.equal(board.shots.at(-1).beat,'cta');
    assert.match(board.prompts.user,/通勤者/);
    assert.match(board.shots.find(s=>s.beat==='feature').visual,/微距推近/);
    const checks=checkStoryboard(board);
    assert.equal(checks.length,8);
    assert.equal(checks.filter(c=>!c.passed).length,count===1 ? 1 : 0);
  }
});

test('owned product storyboards generate, persist, re-open, render once and recheck rights on downloads',async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  t.after(()=>db.close());
  let malformed=false;
  let upstream=0;
  const server=createServer(async (request,response)=>{
    const payload=await new Response(request).json();
    if (request.url!=='/v1/chat/completions' || payload.model!=='fixture-product-planner') {
      response.writeHead(400); response.end(); return;
    }
    upstream++;
    const {sequence}=JSON.parse(payload.messages.at(-1).content);
    const text=malformed?'invalid json':JSON.stringify({user:'为通勤者展示单手开盖。',
      shots:sequence.map(({beat})=>({visual:'模型分镜：'+beat,vo:'单手开盖',subtitle:'使用细节',motion:'微距平移'}))});
    response.writeHead(200,{'content-type':'application/json'});
    response.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'\x60\x60\x60json\n'+text+'\n\x60\x60\x60'}}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const providers=installModels(createProviders(),[{id:'story-planner',model:'fixture-product-planner',protocol:'chat-completions',
    baseUrl:'http://127.0.0.1:'+server.address().port+'/v1/',capabilities:['model.chat']}]);
  const shops=new Map();
  let renders=0;
  const videoDelivery=Object.assign(()=>{}, {async productStoryboard({product,shots}) {
    renders++;
    assert.equal(product.title,'随行杯');
    assert.equal(shots[0].kind,'hook');
    assert.deepEqual(shots[0].bytes,img);
    assert.deepEqual(shots[0].clip,mp4);
    assert.deepEqual(shots[0].voice,{mediaType:'audio/mpeg',bytes:mp3});
    assert.equal(shots[0].caption,shots[0].subtitle);
    return {outputs:matrix.map(({ratio,w,h})=>({ratio,width:w,height:h,bytes:mp4})),meta:{fps:25,checks:[]}};
  }});
  await migrate(db);
  const cloudAssets=new Map();
  const app=await buildApp({db,providers,shops,videoDelivery,cloudAssets});
  t.after(()=>app.close());
  const call=(who,method,url,payload)=>app.inject({method,url,payload,headers:who?.headers ?? {}});
  async function json(who,method,url,status,payload) {
    const response=await call(who,method,url,payload);
    assert.equal(response.statusCode,status,response.body);
    return response.json();
  }
  async function account() {
    const session=await json(null,'POST','/v1/auth/register',201,await registrationPayload(app,{
      type:'personal',displayName:'分镜测试',email:randomUUID()+'@example.test',password:'synthetic-storyboards-123',
    }));
    const accountId=session.account.id,workspaceId=session.workspaces[0].id;
    return {workspaceId,accountId,headers:{authorization:'Bearer '+session.token,'x-workspace-id':workspaceId}};
  }
  const owner=await account(),other=await account();
  const copies=new Map();
  cloudAssets.set(owner.workspaceId,{fingerprint:'fixture-storyboards',write:async(k,v)=>copies.set(k,v),read:async k=>copies.get(k)});
  const upload=(name,mediaType,bytes)=>json(owner,'POST','/v1/assets',201,{
    name,mediaType,source:'Synthetic fixture',purpose:'Test',dataBase64:bytes.toString('base64'),
  });
  const a=await upload('主图.png','image/png',img),b=await upload('细节.png','image/png',img),c=await upload('场景.png','image/png',img);
  const clip=await upload('镜头.mp4','video/mp4',mp4),voice=await upload('配音.mp3','audio/mpeg',mp3);
  const assets=[a,b,c].map(({name,id},i)=>({name,id,role:['主图','细节','场景'][i]}));
  const input={product:product(assets),brief,idempotencyKey:randomUUID(),modelId:'story-planner'};
  const draft=await json(owner,'POST',root+'/generate',200,{...input,mode:'local'});
  assert.equal(draft.generation.source,'local');
  assert.equal(draft.storyboard.schema,'storyboard/v1');
  assert.deepEqual(draft.storyboard.ai_disclosure,{visible:'AI 生成',explicit:true,implicit_metadata:true});
  await json(other,'POST',root+'/generate',404,input);
  await json(other,'POST',root+'/check',404,{storyboard:draft.storyboard});
  const unavailable=await json(owner,'POST',root+'/generate',200,{...input,modelId:'unavailable-model'});
  assert.equal(unavailable.generation.source,'local');
  await provisionCredits(db,owner.workspaceId,owner.accountId,30,'storyboard-'+randomUUID());
  const job=await json(owner,'POST',root+'/generate',202,input);
  assert.equal(job.generation.source,'local');
  assert.equal((await json(owner,'POST',root+'/generate',202,input)).taskId,job.taskId);
  assert.equal(await workOnce({db,providers,shops}),true);
  await json(owner,'POST',root+'/generate',404,{...input,taskId:randomUUID()});
  await json(owner,'POST',root+'/generate',409,{...input,taskId:job.taskId,brief:{...brief,text:'另一条意图'}});
  const completed=await json(owner,'POST',root+'/generate',200,{...input,taskId:job.taskId});
  assert.equal(completed.generation.source,'model');
  assert.equal(completed.generation.modelId,'story-planner');
  assert.equal(upstream,1);
  assert.match(completed.storyboard.shots[0].visual,/模型分镜/);
  malformed=true;
  const retry={...input,idempotencyKey:randomUUID()};
  const bad=await json(owner,'POST',root+'/generate',202,retry);
  await workOnce({db,providers,shops});
  const fallback=await json(owner,'POST',root+'/generate',200,{...retry,taskId:bad.taskId});
  assert.equal(fallback.generation.source,'local');
  assert.match(fallback.generation.reason,/结构/);

  const board=completed.storyboard;
  // An original portable v1 file can omit the studio's asset IDs, stable shot IDs and beat names.
  const portable=structuredClone(board);
  for(const image of portable.product.assets) delete image.id;
  for(const shot of portable.shots) {delete shot.assetId; delete shot.id; delete shot.beat;}
  const normalized=await json(owner,'POST',root+'/check',200,{storyboard:portable});
  assert.equal(normalized.checks.length,8);
  assert.equal(normalized.storyboard.shots[0].beat,'hook');
  board.shots[0].videoAssetId=clip.id;
  board.shots[0].audioAssetId=voice.id;
  const invalidBoard=structuredClone(board);
  invalidBoard.shots[0].audioAssetId=a.id;
  await json(owner,'POST',root+'/check',400,{storyboard:invalidBoard});
  const long=structuredClone(board);
  Object.assign(long.shots[0],{vo:'口'.repeat(27),subtitle:'字'.repeat(17),visual:'绝对第一',negative:''});
  assert.deepEqual((await json(owner,'POST',root+'/check',200,{storyboard:long})).checks.filter(c=>!c.passed)
    .map(c=>c.id),['voice-length','subtitle-length','ad-terms','negative-prompts']);
  const path=root+'/'+randomUUID();
  const saved=await json(owner,'PUT',path,200,{revision:0,storyboard:board});
  assert.equal(saved.revision,1);
  assert.equal((await json(owner,'GET',root,200)).items[0].id,saved.id);
  assert.deepEqual((await json(owner,'GET',path,200)).storyboard,saved.storyboard);
  await json(other,'GET',path,404);
  await json(other,'POST',path+'/export',404,{revision:1});
  await json(owner,'PUT',path,409,{revision:0,storyboard:long});
  await json(owner,'POST',path+'/export',409,{revision:2});
  const delivery=await json(owner,'POST',path+'/export',200,{revision:1});
  assert.deepEqual(delivery.outputs.map(o=>o.ratio),matrix.map(m=>m.ratio));
  assert.equal(delivery.meta.storyboardChecks.length,8);
  assert.deepEqual((await json(owner,'GET',path,200)).delivery,delivery);
  const noop=await json(owner,'PUT',path,200,{revision:1,storyboard:saved.storyboard});
  assert.equal(noop.revision,1); assert.deepEqual(noop.delivery,delivery);
  assert.deepEqual(await json(owner,'POST',path+'/export',200,{revision:1}),delivery);
  assert.equal(renders,1);
  const removed=delivery.outputs[1].assetId;
  assert.equal((await call(owner,'DELETE','/v1/assets/'+removed)).statusCode,204);
  const repaired=await json(owner,'POST',path+'/export',200,{revision:1});
  assert.equal(renders,2);
  assert.notEqual(repaired.outputs[1].assetId,removed);
  assert.equal(repaired.outputs[0].assetId,delivery.outputs[0].assetId);
  assert.equal(repaired.outputs[2].assetId,delivery.outputs[2].assetId);
  const download=delivery.outputs[0].downloadUrl;
  assert.deepEqual((await call(owner,'GET',download)).rawPayload,mp4);
  await json(other,'GET',download,404);
  const backup='/v1/cloud-assets/'+delivery.outputs[0].assetId;
  await json(owner,'PUT',backup,200,{confirmed:true});
  await db.query("UPDATE assets SET consent_expires_at=now()-interval '1 second',consent_reference='fixture' WHERE id=$1",[a.id]);
  await json(owner,'POST',path+'/export',404,{revision:1});
  await json(owner,'GET',download,404);
  await json(owner,'GET',backup+'/content',404);
  await json(owner,'POST',backup+'/restore',404,{confirmed:true});
  assert.equal((await json(owner,'GET',path,200)).delivery,null);
  await db.query('UPDATE assets SET consent_expires_at=NULL,consent_reference=NULL WHERE id=$1',[a.id]);
  const update=await json(owner,'PUT',path,200,{revision:1,storyboard:long});
  assert.equal(update.revision,2); assert.equal(update.delivery,null);
  await db.query('UPDATE assets SET rights_restricted=true WHERE id=$1',[clip.id]);
  await json(owner,'GET',download,404);
  await json(owner,'POST',path+'/export',404,{revision:2});
  assert.equal((await row(db,"SELECT count(*)::int AS n FROM assets WHERE workspace_id=$1 AND source='storyboard/v1'",[owner.workspaceId])).n,3);
});
