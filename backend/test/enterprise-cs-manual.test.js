import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, row } from '../src/db.js';
import { createModelVault } from '../src/runtime-models.js';
import { recordCsMessage } from '../src/cs/cs-message-store.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('manual CS delivery serializes clicks, replays receipts and quarantines lost acknowledgments',async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  let app;
  t.after(async()=>{await app?.close();await db.close();});
  await migrate(db);
  const verify=async()=>({platformShopId:'fixture',shopName:'合成测试',accountName:'测试客服'});
  const writes=[];
  let prepareFails=true;
  app=await buildAuthTestApp({db,serveStudio:'none',
    csLoginOptions:{vault:await createModelVault({secretHex:randomBytes(32).toString('hex')}),
      verifiers:{pdd:verify,douyin:verify,qianniu:verify}},
    csRuntimeOptions:{
      fetchImpl:async(url,options)=>{
        const message=JSON.parse(options.body).data.message;
        writes.push(['pdd',message.to.uid,message.content]);
        if(message.content==='掉线') throw Error('PRIVATE_TEST_MARKER');
        return Response.json({success:true,result:{msg_id:'pdd-'+writes.length}});
      },
      douyin:{transportFactory:async()=>{
        if (prepareFails) throw Error('PRIVATE_TEST_MARKER');
        return {async send({buyerId,text}){
          writes.push(['douyin',buyerId,text]);
          return text==='掉线'?{}:{id:'dy-'+writes.length};
        }};
      }},
      qianniu:{clientFactory:()=>({connected:true,async connect(){},onPush(){},onDisconnect(){},close(){},
        async sendText(_cid,buyer,text){ writes.push(['qianniu',buyer,text]);return 'qn-'+writes.length; }})},
    }});
  const register=async()=>{
    const res=await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app,{
      email:randomUUID()+'@example.test',password:randomUUID()+'Ab1',type:'enterprise',
      displayName:'测试客服',workspaceName:'测试企业',
    })});
    assert.equal(res.statusCode,201,res.body);
    return {authorization:'Bearer '+res.json().token,'x-workspace-id':res.json().workspaces[0].id};
  };
  const owner=await register(),other=await register(),workspaceId=owner['x-workspace-id'];
  const api=(method,url,payload,headers=owner)=>app.inject({method,url,headers,...(payload?{payload}:{})});
  const store=async platform=>{
    const login=await api('POST','/v1/cs/shops/import-cookie',{platform,cookieText:'PASS_ID=fixture'});
    assert.equal(login.statusCode,201,login.body);
    const shopId=login.json().shop.id;
    const incoming=()=>recordCsMessage(db,{workspaceId,shopId,platform,customerUid:platform+'-buyer',
      direction:'in',msgId:randomUUID(),content:'请问发货时间？'});
    const turn=await incoming();
    const endpoint='/v1/cs/conversations/'+turn.conversation.id+'/send';
    const send=(content,requestId)=>api('POST',endpoint,{content,requestId});
    return {shopId,turn,incoming,endpoint,send};
  };
  const pdd=await store('pdd');
  const key=randomUUID();
  assert.equal((await api('POST',pdd.endpoint,{content:'测试'},other)).statusCode,404);
  assert.equal((await api('POST',pdd.endpoint,{requestId:key,kind:'image',content:''})).statusCode,400);
  await db.query("UPDATE cs_messages SET reply_state='sending' WHERE id=$1",[pdd.turn.message.id]);
  assert.equal((await pdd.send('稍等',key)).statusCode,409);
  await db.query("UPDATE cs_messages SET reply_state='unconfirmed' WHERE id=$1",[pdd.turn.message.id]);
  assert.equal((await pdd.send('稍等',key)).statusCode,409);
  await db.query("UPDATE cs_messages SET reply_state='verified_absent' WHERE id=$1",[pdd.turn.message.id]);
  assert.equal(writes.length,0);
  const attempts=await Promise.all(Array.from({length:5},()=>pdd.send('稍等',key)));
  const sent=attempts.filter(r=>r.statusCode===201);
  assert.equal(sent.length,1,attempts.map(r=>r.body).join(' '));
  assert.ok(attempts.every(r=>[201,200,409].includes(r.statusCode)));
  const receipt=sent[0].json();
  assert.equal(receipt.delivered,true);
  const replay=await api('POST',pdd.endpoint,{content:'稍等'},{...owner,'idempotency-key':key});
  assert.equal(replay.statusCode,200,replay.body);
  assert.equal(replay.json().message.id,receipt.message.id);
  assert.equal((await pdd.send('改内容',key)).json().error.code,'CS_MANUAL_KEY_CONFLICT');
  assert.equal((await pdd.send('稍等')).json().replayed,true);
  assert.deepEqual(writes,[['pdd','pdd-buyer','稍等']]);
  await pdd.incoming();
  assert.equal((await pdd.send('稍等',key)).json().deliveryId,receipt.deliveryId);
  assert.equal((await pdd.send('稍等')).statusCode,201);
  assert.equal((await pdd.send('稍等')).statusCode,200);
  assert.equal(writes.length,2);
  const lost=await pdd.send('掉线','lost');
  assert.equal(lost.json().error?.code,'CS_MANUAL_UNCONFIRMED',lost.body);
  assert.doesNotMatch(lost.body,/PRIVATE_TEST_MARKER/);
  assert.equal((await pdd.send('掉线','lost')).statusCode,409);
  assert.equal((await pdd.send('掉线')).statusCode,409);
  assert.equal((await pdd.send('换内容也须先核对')).statusCode,409);
  assert.equal(writes.length,3);
  const queue='/v1/cs/quality/manual-reconciliation?shopId='+pdd.shopId;
  assert.equal((await api('GET',queue,null,other)).json().items.length,0);
  const items=(await api('GET',queue)).json().items;
  assert.equal(items.length,1);
  assert.equal(items[0].message.content,'掉线');
  const resolve=id=>'/v1/cs/manual-deliveries/'+id+'/reconciliation';
  const proof={outcome:'verified_sent',reference:'PRIVATE_TEST_MARKER'};
  assert.equal((await api('PUT',resolve(items[0].id),proof,other)).statusCode,404);
  const stats=async()=>(await api('GET','/v1/cs/quality')).json();
  assert.equal((await stats()).manualPending,1);
  assert.ok((await api('GET','/v1/diagnostics/alerts')).json().alerts.includes('CS_RECONCILIATION_REQUIRED'));
  assert.equal((await api('PUT',resolve(items[0].id),proof)).statusCode,200);
  assert.equal((await stats()).manualPending,0);
  assert.equal((await api('PUT',resolve(items[0].id),proof)).statusCode,404);
  assert.equal((await pdd.send('掉线','lost')).json().deliveryState,'verified_sent');
  assert.equal((await api('GET',queue)).json().items.length,0);
  assert.equal(writes.length,3);
  const dy=await store('douyin');
  assert.equal((await dy.send('回复','prepared')).json().error?.code,'CS_MANUAL_NOT_SENT');
  prepareFails=false;
  const prepared=await dy.send('回复','prepared');
  assert.equal(prepared.statusCode,201,prepared.body);
  assert.equal((await dy.send('掉线','uncertain')).statusCode,409);
  const pending=(await api('GET','/v1/cs/quality/manual-reconciliation?shopId='+dy.shopId)).json().items[0];
  const absent={...proof,outcome:'verified_absent'};
  assert.equal((await api('PUT',resolve(pending.id),absent)).statusCode,200);
  assert.equal((await dy.send('掉线','uncertain')).json().error?.code,'CS_MANUAL_KEY_CLOSED');
  assert.equal((await dy.send('改为人工重发','fresh')).statusCode,201);
  const qn=await store('qianniu');
  assert.equal((await qn.send('回复')).statusCode,201);
  assert.equal((await qn.send('回复')).statusCode,200);
  assert.equal(writes.length,7);
  const audit=await row(db,`SELECT count(*)::int AS n,string_agg(detail,'') AS details FROM cs_risk_logs
    WHERE workspace_id=$1 AND category='cs_manual_reconciled'`,[workspaceId]);
  assert.equal(audit.n,2);
  assert.doesNotMatch(audit.details,/PRIVATE_TEST_MARKER/);
  const transcript=await row(db,"SELECT count(*)::int AS n FROM cs_messages WHERE workspace_id=$1 AND direction='out'",[workspaceId]);
  assert.equal(transcript.n,5);
});
