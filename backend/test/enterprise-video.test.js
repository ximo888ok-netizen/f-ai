import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createCanvas } from '@napi-rs/canvas';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { migrate, postgres, row } from '../src/db.js';
import { dispatchVideoBatch } from '../src/enterprise-video.js';
import { storyboardIssues } from '../src/enterprise-video-quality.js';
import { localStoryboard, matrix, normalizeInput } from '../src/product-storyboard-contract.js';

const root = '/v1/media/product-video-batches';
const boards = '/v1/media/product-storyboards';
const product = {title:'测试水杯',price:'39.90 元',specs:'容量 500 毫升',points:['防滑杯底']};
function board(asset) {
  const normalized = normalizeInput({...product,assets:[asset]},{text:'杯底细节',dur:12,ratio:'9:16'});
  return localStoryboard(normalized.product,normalized.brief);
}

// No provider request, no FFmpeg process and no customer data. The renderer
// contract is exercised separately by product-storyboard-renderer.test.js.
function renderFixture({shots}) {
  const outputs = matrix.map(({ratio,w,h})=>({ratio,width:w,height:h,bytes:Buffer.from('000000186674797069736f6d00000000','hex')}));
  return {outputs,meta:{
    durationMs:12000,fps:25,formats:outputs.map(({ratio,width,height})=>({ratio,width,height})),
    shots:shots.map(s=>({imageAssetId:s.assetId,durationMs:s.durationMs})),
    ai_disclosure:{explicit:true,implicit_metadata:true},
  }};
}

test('product video checks normalized units, SKU facts and the model clip reference',()=>{
  const id = randomUUID();
  const draft = board({id,name:'cup.png',role:'主图'});
  const dimensions = new Map([[id,{width:900,height:900}]]);
  const record = {name:product.title,description:'容量 0.5 L'};
  const clip = randomUUID();
  const failures = origins => storyboardIssues(draft,record,dimensions,origins).filter(x=>x.blocking).map(x=>x.code);
  Object.assign(draft.shots[1],{vo:'0.5 L 容量',subtitle:'￥39.9',videoAssetId:clip});
  assert.deepEqual(failures(new Map([[clip,[id]]])),[]);
  Object.assign(draft.shots[1],{vo:'1升容量',subtitle:'79 元'});
  record.description = '容量 250ml';
  assert.deepEqual(new Set(failures(new Map([[clip,[randomUUID()]]]))),
    new Set(['SKU_SPEC_MISMATCH','CLIP_REFERENCE_MISMATCH','SPEC_MISMATCH','PRICE_MISMATCH']));
});

test('scoped video batches preflight, serialize, recover, cancel, recheck rights and never call paid models',async t=>{
  const db = process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  t.after(()=>db.close());
  await migrate(db);
  let renders = 0;
  let behavior = renderFixture;
  const videoDelivery = Object.assign(()=>{}, {productStoryboard(input) {renders++; return behavior(input);}});
  const app = await buildAuthTestApp({db,videoDelivery});
  t.after(()=>app.close());
  async function register() {
    const payload = await registrationPayload(app,{type:'enterprise',displayName:'合成测试',workspaceName:'生产队列测试',
      email:randomUUID()+'@example.test',password:'synthetic-batch-test-123'});
    const response = await app.inject({method:'POST',url:'/v1/auth/register',payload});
    assert.equal(response.statusCode,201,response.body);
    const session = response.json();
    return {authorization:'Bearer '+session.token,'x-workspace-id':session.workspaces[0].id};
  }
  const owner = await register(),other = await register();
  const workspace = owner['x-workspace-id'];
  const call = (method,url,payload,headers=owner) => app.inject({method,url,payload,headers});
  async function send(method,url,status,payload,headers) {
    const response = await call(method,url,payload,headers);
    assert.equal(response.statusCode,status,response.body);
    return response.json();
  }
  const wallet = () => row(db,'SELECT balance,reserved FROM wallets WHERE workspace_id=$1',[workspace]);
  const before = await wallet();
  const source = await send('POST','/v1/assets',201,{name:'cup.png',mediaType:'image/png',source:'Synthetic',purpose:'Test',
    dataBase64:createCanvas(720,720).toBuffer('image/png').toString('base64')});
  const itemBoard = board({id:source.id,name:'cup.png',role:'主图'});
  const catalog = await send('POST','/v1/studio/products',201,{sku:'SYNTH-500',name:product.title,description:'500ml'});
  async function save(storyboard=itemBoard) {
    const record = await send('PUT',boards+'/'+randomUUID(),200,{revision:0,storyboard});
    return {storyboardId:record.id,revision:record.revision,productId:catalog.id,sku:catalog.sku};
  }
  const preview = items => send('POST',root+'/preflight',200,{items});
  async function request(items) {
    const checked = await preview(items);
    assert.equal(checked.passed,true,JSON.stringify(checked.items));
    return {items,reviewToken:checked.reviewToken,idempotencyKey:randomUUID()};
  }
  const read = id => send('GET',root+'/'+id,200);
  const tick = options => dispatchVideoBatch({db,videoDelivery,...options});
  const queue = async item => (await send('POST',root,202,await request([item]))).id;
  const wrong = structuredClone(itemBoard);
  wrong.shots[0].subtitle = '到手价 88 元';
  const bad = await save(wrong), first = await save(), second = await save();
  const badReview = await preview([first,bad]);
  assert.equal(badReview.passed,false);
  assert.ok(badReview.items[1].issues.some(i=>i.code==='PRICE_MISMATCH' && i.shot===1));
  await send('POST',root,422,{items:[first,bad],reviewToken:badReview.reviewToken,idempotencyKey:randomUUID()});
  assert.equal((await send('GET',root,200)).items.length,0);
  await send('POST',root+'/preflight',404,{items:[first]},other);
  await send('POST',root+'/preflight',404,{items:[{...first,sku:'SYNTH-250'}]});
  await send('POST',root+'/preflight',400,{items:[first,first]});
  const payload = await request([first,second]);
  const responses = await Promise.all([call('POST',root,payload),call('POST',root,payload)]);
  assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,202],responses.map(r=>r.body).join('\n'));
  const {id} = responses[0].json();
  assert.equal(id,responses[1].json().id);
  await send('GET',root+'/'+id,404,undefined,other);
  await send('POST',root,409,{...payload,idempotencyKey:randomUUID()});
  await send('POST',root,409,{...payload,items:[first]});
  await send('POST',boards+'/'+first.storyboardId+'/export',409,{revision:1});
  assert.equal(await tick(),true);
  assert.equal((await read(id)).completed,1);
  behavior = () => new Promise(()=>{});
  await tick({timeoutMs:5});
  let status = await read(id);
  assert.equal(status.items[1].state,'queued');
  assert.equal(status.items[1].errorCode,'VIDEO_EXPORT_TIMEOUT');
  await db.query(`UPDATE product_video_batch_items SET available_at=now() WHERE batch_id=$1 AND position=2`,[id]);
  behavior = renderFixture;
  assert.equal((await Promise.all([tick(),tick()])).filter(Boolean).length,1);
  status = await read(id);
  assert.equal(status.counts.succeeded,2);
  assert.equal(status.items[1].attempts,2);
  assert.equal(status.items[0].outputs.length,3);
  assert.equal(renders,3);
  const cached = await queue(first);
  await tick();
  assert.deepEqual((await read(cached)).items[0].outputs,status.items[0].outputs);
  assert.equal(renders,3);
  const failed = await queue(await save());
  behavior = input=>{
    const fixture = renderFixture(input);
    fixture.meta.ai_disclosure.explicit = false;
    return fixture;
  };
  await tick();
  assert.equal((await read(failed)).items[0].errorCode,'VIDEO_QUALITY_FAILED');
  const cancelled = await queue(await save());
  behavior = async input=>{
    await send('POST',root+'/'+cancelled+'/cancel',200);
    return renderFixture(input);
  };
  await tick();
  assert.equal((await read(cancelled)).counts.cancelled,1);
  const recovered = await queue(await save());
  await db.query(`UPDATE product_video_batch_items SET state='running',attempts=1,lease_id=$2,
    lease_until=now()-interval '1 second' WHERE batch_id=$1`,[recovered,randomUUID()]);
  behavior = renderFixture;
  await tick();
  assert.equal((await read(recovered)).counts.succeeded,1);
  assert.equal((await read(recovered)).items[0].attempts,2);
  const revoked = await queue(await save());
  behavior = async input=>{
    await db.query('UPDATE assets SET rights_restricted=true WHERE id=$1',[source.id]);
    return renderFixture(input);
  };
  await tick();
  assert.equal((await read(revoked)).counts.failed,1);
  assert.equal((await read(id)).items[0].outputs,null);
  await send('GET',status.items[0].outputs[0].downloadUrl,404);
  const count = await row(db,`SELECT count(*)::int AS n FROM assets WHERE workspace_id=$1 AND purpose='video.export'`,[workspace]);
  assert.equal(count.n,9);
  assert.deepEqual(await wallet(),before);
  assert.equal((await row(db,'SELECT count(*)::int AS n FROM tasks WHERE workspace_id=$1',[workspace])).n,0);
  assert.equal((await row(db,`SELECT count(*)::int AS n FROM merchant_events WHERE workspace_id=$1 AND action='video.item-succeeded'`,[workspace])).n,4);

  // A different tenant exercises version changes, revocation during rendering,
  // and exhaustion of the last lease. No finished asset may survive these cases.
  const otherWorkspace = other['x-workspace-id'];
  const image = await send('POST','/v1/assets',201,{name:'image.png',mediaType:'image/png',source:'Synthetic',purpose:'Test',
    dataBase64:createCanvas(720,720).toBuffer('image/png').toString('base64')},other);
  const draft = board({id:image.id,name:'image.png',role:'主图'});
  const newItems = [];
  for (let n=0;n<3;n++) {
    const storyboardId = randomUUID();
    await send('PUT',boards+'/'+storyboardId,200,{revision:0,storyboard:draft},other);
    newItems.push({storyboardId,revision:1});
  }
  const {reviewToken} = await send('POST',root+'/preflight',200,{items:newItems},other);
  const batch = await send('POST',root,202,{items:newItems,reviewToken,idempotencyKey:randomUUID()},other);
  await send('PUT',boards+'/'+newItems[0].storyboardId,200,{revision:1,
    storyboard:{...draft,product:{...draft.product,price:'48 元'}}},other);
  const prior = renders;
  await tick();
  assert.equal(renders,prior);
  behavior = async input=>{
    await db.query(`INSERT INTO account_plugin_entitlements(account_id,plugin_id,unlocked)
      SELECT account_id,'video',false FROM memberships WHERE workspace_id=$1
      ON CONFLICT (account_id,plugin_id) DO UPDATE SET unlocked=false`,[otherWorkspace]);
    return renderFixture(input);
  };
  await tick();
  await send('GET',root+'/'+batch.id,403,undefined,other);
  await db.query(`UPDATE account_plugin_entitlements SET unlocked=true WHERE plugin_id='video'
    AND account_id IN (SELECT account_id FROM memberships WHERE workspace_id=$1)`,[otherWorkspace]);
  await db.query(`UPDATE product_video_batch_items SET state='running',attempts=3,lease_id=$2,
    lease_until=now()-interval '1 second' WHERE batch_id=$1 AND position=3`,[batch.id,randomUUID()]);
  await tick();
  const stopped = await send('GET',root+'/'+batch.id,200,undefined,other);
  assert.deepEqual(stopped.items.map(i=>i.errorCode),['STORYBOARD_CHANGED','PLUGIN_LOCKED','VIDEO_LEASE_EXPIRED']);
  assert.equal((await row(db,`SELECT count(*)::int AS n FROM assets WHERE workspace_id=$1 AND purpose='video.export'`,[otherWorkspace])).n,0);
});
