import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate,postgres } from '../src/db.js';
import { registrationPayload,buildAuthTestApp } from '../test-support/identity-fixture.js';
import { research } from '../src/knowledge-research.js';
import { chunkDocument } from '../src/knowledge-chunks.js';
import { pollKnowledgeSource } from '../src/knowledge-sources.js';

test('chunk boundaries respect headings, Unicode and sheet rows',()=>{
  const a='莓'.repeat(700)+'\n## 下一款\n'+'🍎'.repeat(820);
  const b='C04';
  const chunks=chunkDocument(a+b,[{text:a,source:{row:2}},{text:b,source:{row:3}}]);
  assert.equal(chunks.length,3);
  assert.equal(chunks[0].source.end,chunks[1].source.start);
  assert.equal(chunks[1].source.end,Array.from(a).length);
  assert.equal(chunks[2].source.row,3);
  assert.equal(chunks[0].content+chunks[1].content,a);
});

test('versioned source changes, scoped rerank and 60 synthetic answer checks',async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL?postgres(process.env.FAI_TEST_DATABASE_URL):new PGlite();
  let app;
  t.after(async()=>{await app?.close();await db.close();});
  await migrate(db);
  const feishu=new Map(),cloudAssets=new Map();
  app=await buildAuthTestApp({db,serveStudio:'none',feishu,cloudAssets});
  const payload=await registrationPayload(app,{email:'kb-insights@example.test',password:randomUUID()+'Ab1',
    displayName:'Knowledge editor',type:'enterprise',workspaceName:'Test shop'});
  const owner=(await app.inject({method:'POST',url:'/v1/auth/register',payload})).json();
  const workspaceId=owner.workspaces[0].id;
  const headers={authorization:'Bearer '+owner.token,'x-workspace-id':workspaceId};
  async function api(method,path,body,status=200){
    const response=await app.inject({method,url:'/v1/knowledge/'+path,headers,...(body?{payload:body}:{})});
    assert.equal(response.statusCode,status,method+' '+path+' '+response.body.slice(0,300));
    return response.json();
  }
  const base=await api('POST','bases',{name:'知识研究',purpose:'general'},201);
  const baseIds=[base.id];
  const docs='bases/'+base.id+'/documents';
  const source=await api('POST','sources',{kind:'web',name:'品牌资料',baseId:base.id},201);
  const sync=(cursor,change,status=200)=>api('POST','sources/'+source.id+'/sync',{cursor,changes:[change]},status);
  const clip={key:'doc-1',name:'退货政策',url:'https://example.test/policy',version:1,content:'退货需要原外箱。'};
  await sync('0',{...clip,url:'file:///tmp/a'},400);
  const first=await sync('0',clip);
  const id=first.items[0].documentId;
  const ask=(query,extra={})=>api('POST','ask',{query,baseIds,...extra});
  assert.equal((await ask('退货')).status,'empty');
  await api('PATCH',docs+'/'+id,{revision:1,publication:'published'});
  const answer=await ask('退货');
  assert.equal(answer.status,'answered');
  assert.equal(answer.citations[0].source.url,clip.url);
  assert.match(answer.answer,/原外箱/);
  await api('PUT','outcomes/'+answer.id,{label:'correct'});
  const stats=await api('GET','insights');
  assert.equal(stats.correct,1);
  assert.equal(stats.missing,1);
  assert.equal(stats.suggestions[0].topic,'退换和退款');
  await sync('0',clip,409);
  assert.equal((await sync('1',clip)).items[0].state,'unchanged');
  await sync('2',{...clip,content:'改动'},409);
  const restricted=await sync('2',{...clip,version:2,principals:[]});
  assert.equal((await ask('退货')).status,'empty');
  await api('GET',docs+'/'+id,null,404);
  await api('GET',docs+'/'+restricted.items[0].documentId,null,404);
  await sync('3',{key:clip.key,version:3,deleted:true});
  await sync('4',clip,409);
  const a=await api('POST',docs,{name:'春季',content:'青花陶瓷支持礼盒包装。'},201);
  const b=await api('POST',docs,{name:'秋季',content:'青花陶瓷支持普通包装。'},201);
  const compare=await ask('青花陶瓷',{compare:true,documentIds:[a.id,b.id],weights:[{baseId:base.id,weight:2}]});
  assert.equal(compare.citations.length,2);
  assert.equal((await ask('青花陶瓷',{compare:true,documentIds:[id,b.id]})).status,'incomplete');
  const old=process.env.FAI_KB_RERANK_MODEL;
  try{
    process.env.FAI_KB_RERANK_MODEL='fixture';
    const provider={runtimeWorkspaceId:workspaceId,supports:()=>true,run:async(_,payload)=>({
      results:payload.parameters.documents.map((s,index)=>({index,score:s.includes('礼盒')?1:0}))})};
    const run=()=>research(db,{workspaceId,accountId:owner.account.id,role:'owner'},
      {query:'青花陶瓷',baseIds,rerank:true},new Map([['model:fixture',provider]]));
    const ranked=await run();
    assert.equal(ranked.ranking,'model');
    assert.equal(ranked.citations[0].documentId,a.id);
    provider.runtimeWorkspaceId=randomUUID();
    assert.equal((await run()).ranking,'fallback');
  }finally{
    if(old===undefined)delete process.env.FAI_KB_RERANK_MODEL;
    else process.env.FAI_KB_RERANK_MODEL=old;
  }
  const cases=[];
  for(let i=0;i<40;i++){
    const code='MAT'+(71000+i);
    const doc=await api('POST',docs,{name:'款式 '+i,content:code+' 配件代号为 L'+i+'。'},201);
    cases.push({baseIds,query:code,expected:'answered',documentId:doc.id,phrase:'代号为 L'+i,ordinal:0});
  }
  for(let i=0;i<10;i++)cases.push({baseIds,query:'UNKNOWN'+(7000+i),expected:'empty'});
  for(let i=0;i<10;i++){
    const conflictBase=await api('POST','bases',{name:'冲突 '+i},201);
    for(const content of ['支持退货。','不支持退货。'])
      await api('POST','bases/'+conflictBase.id+'/documents',{name:'政策',content},201);
    cases.push({baseIds:[conflictBase.id],query:'能退货吗',expected:'conflict'});
  }
  const result=await api('POST','evaluate',{cases});
  assert.equal(result.items.length,60);
  assert.deepEqual(result.items.filter(i=>!i.pass),[]);
  assert.equal(result.mrr,1);
  assert.equal(result.correctAbstention,1);
  assert.equal(result.accuracy,1);
  assert.equal(result.recallAt5,1);
  const bindings={feishu,cloudAssets};
  const connector='test-inbox';
  const configured={id:connector,workspaceId,fingerprint:'fixture'};
  feishu.set(connector,configured);
  const feed=await api('POST','sources',{kind:'feishu',name:'联络记录',baseId:base.id},201);
  const watch=(body,status)=>api('PUT','sources/'+feed.id+'/watch',body,status);
  const watchOptions={enabled:true,connector,peer:'selected'};
  await watch(watchOptions);
  await db.query(`INSERT INTO feishu_messages(workspace_id,connector_id,event_id,binding_hash,chat_id,remote_message_id,content)
    VALUES ($1,$2,'one','fixture','selected','1','拣货流程更新'),($1,$2,'two','fixture','elsewhere','2','其他会话')`,[workspaceId,connector]);
  assert.equal(await pollKnowledgeSource(db,bindings),true);
  const imported=async sourceId=>(await db.query(`SELECT d.content,d.publication,d.source_principals FROM knowledge_source_items i
    JOIN documents d ON i.document_id=d.id WHERE source_id=$1`,[sourceId])).rows;
  assert.deepEqual(await imported(feed.id),[{content:'拣货流程更新',publication:'draft',source_principals:['user:'+owner.account.id]}]);
  await watch({enabled:false});
  assert.equal(await pollKnowledgeSource(db,bindings),false);
  await watch(watchOptions);
  feishu.delete(connector);
  assert.equal(await pollKnowledgeSource(db,bindings),false);
  assert.equal((await imported(feed.id)).length,1);
  await db.query("DELETE FROM feishu_messages WHERE workspace_id=$1 AND event_id='one'",[workspaceId]);
  feishu.set(connector,configured);
  await watch(watchOptions);
  assert.equal(await pollKnowledgeSource(db,bindings),true);
  assert.deepEqual(await imported(feed.id),[]);
  await watch({enabled:false});
  const fileName='sample.txt',file=Buffer.from('仓库上架流程');
  cloudAssets.set(workspaceId,{fingerprint:'fixture',read:async()=>file});
  const assetId=randomUUID();
  await db.query(`INSERT INTO asset_cloud_copies(workspace_id,account_id,asset_id,binding_hash,name,media_type,source,purpose,sha256,size_bytes,state)
    VALUES ($1,$2,$3,'fixture',$4,'text/plain','test','test',$5,$6,'ready')`,
    [workspaceId,owner.account.id,assetId,fileName,'a'.repeat(64),file.length]);
  const drive=await api('POST','sources',{kind:'webdav',name:'自动文件',baseId:base.id},201);
  await api('PUT','sources/'+drive.id+'/watch',{enabled:true,fileName});
  assert.equal(await pollKnowledgeSource(db,bindings),true);
  assert.equal((await imported(drive.id))[0].content,'仓库上架流程');
});
