import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import { PGlite } from '@electric-sql/pglite';
import { buildAuthTestApp,registrationPayload } from '../test-support/identity-fixture.js';
import { migrate,postgres } from '../src/db.js';
import { processKnowledgeIngest } from '../src/knowledge-ingest.js';

test('authorized discovery follows published source rows, image hashes, topic links and current revisions',async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL?postgres(process.env.FAI_TEST_DATABASE_URL):new PGlite();
  let app;
  t.after(async()=>{await app?.close();await db.close();});
  await migrate(db);
  app=await buildAuthTestApp({db,serveStudio:'none'});
  const payload=await registrationPayload(app,{email:'kb-discovery@example.test',password:randomUUID()+'Ab1',
    displayName:'Library QA',type:'enterprise',workspaceName:'Discovery QA'});
  const registered=await app.inject({method:'POST',url:'/v1/auth/register',payload});
  assert.equal(registered.statusCode,201);
  const owner=registered.json(),workspaceId=owner.workspaces[0].id;
  const headers={authorization:'Bearer '+owner.token,'x-workspace-id':workspaceId};
  async function api(method,path,body,status=200){
    const result=await app.inject({method,url:'/v1/knowledge/'+path,headers,...(body?{payload:body}:{})});
    assert.equal(result.statusCode,status,method+' '+path+' '+(result.statusCode>=400?result.body:''));
    return result.json();
  }
  const base=await api('POST','bases',{name:'样品库'},201);
  const prefix='bases/'+base.id+'/';
  const baseIds=[base.id];
  const update=(doc,publication)=>api('PATCH',prefix+'documents/'+doc.id,{revision:doc.revision,publication});
  async function upload(name,bytes){
    const {items:[job]}=await api('POST',prefix+'imports',{files:[{name,size:bytes.length,category:'目录'}]},201);
    const path='imports/'+job.id;
    await api('PUT',path+'/parts/0',{dataBase64:bytes.toString('base64')});
    await api('POST',path+'/complete');
    assert.equal(await processKnowledgeIngest(db,{workspaceId}),true);
    const receipt=await api('GET',path);
    assert.equal(receipt.state,'completed',receipt.errorCode);
    return {id:receipt.documents[0],revision:1};
  }

  // One row spans two text chunks. Neither the stock total nor the margin may
  // count that row twice, and searching another SKU must not cite either chunk.
  const csv='SKU,商品,规格,成本价,售价,库存,描述\nA01,意面,250克,4,8,3,'+'甲'.repeat(1200)+'\n'+
    'A02,意面,500克,5,20,9,乙\nB01,茶包,200克,1,0,0,丙\nB02,茶包,400克,=2+1,6,2,丁';
  const sheet=await upload('报价.csv',Buffer.from(csv));
  const table=(body,status)=>api('POST','table/query',{documentId:sheet.id,...body},status);
  const topics=()=>api('POST','topics',{baseIds});
  assert.deepEqual((await topics()).nodes,[]);
  await table({operation:'count'},400);
  const live=await update(sheet,'published');
  const margin=await table({question:'500克意面的毛利率是多少'});
  assert.equal(margin.status,'answered');
  assert.equal(margin.value,75);
  assert.equal(margin.unit,'%');
  const [source]=margin.items;
  assert.equal(source.cells.SKU,'A02');
  assert.equal(source.sheet,'CSV');
  assert.equal(source.row,3);
  assert.equal(source.documentId,sheet.id);
  assert.equal(source.revision,live.revision);
  assert.equal(source.ordinal,2);
  const sum=await table({operation:'sum',column:'库存',filters:[{column:'商品',value:'意面'}]});
  assert.equal(sum.count,2);
  assert.equal(sum.value,12);
  assert.equal((await table({question:'A02 250克毛利率'})).status,'empty');
  await table({question:'A02 999克意面毛利率'},400);
  await table({question:'意面毛利率'},400);
  await table({question:'B01毛利率'},400);
  await table({question:'B02毛利率'},400);
  await table({operation:'sum',column:'不存在'},400);
  const passages=revision=>api('GET','documents/'+sheet.id+'/passages?revision='+revision+'&ordinal='+source.ordinal);
  assert.deepEqual((await passages(live.revision-1)).items,[]);
  const [passage]=(await passages(live.revision)).items;
  assert.match(passage.content,/A02/);
  assert.doesNotMatch(passage.content,/A01/);
  assert.equal(passage.source.row,3);
  const citation=await api('POST','ask',{query:'A02',documentIds:[sheet.id]});
  assert.equal(citation.status,'answered');
  assert.equal(citation.citations[0].ordinal,source.ordinal);
  assert.equal(citation.citations[0].source.row,3);
  assert.equal(citation.citations[0].source.cells,undefined);
  assert.match(citation.answer,/500克/);
  assert.equal((await api('POST','ask',{query:'A02 250克',documentIds:[sheet.id]})).status,'empty');

  const canvas=createCanvas(80,80);
  const ctx=canvas.getContext('2d');
  ctx.fillRect(48,0,32,80);
  const bytes=await canvas.encode('png');
  const photo=await upload('实物.png',bytes);
  const byImage=()=>api('POST','similar-images',{baseIds,dataBase64:bytes.toString('base64'),maxDistance:0});
  assert.deepEqual((await byImage()).items,[]);
  const livePhoto=await update(photo,'published');
  const [hit]=(await byImage()).items;
  assert.equal(hit.documentId,photo.id);
  assert.equal(hit.distance,0);
  assert.equal(hit.hash,undefined);
  await api('POST','similar-images',{dataBase64:Buffer.from('not an image').toString('base64')},400);
  const graph=await topics();
  assert.equal(graph.wiki.find(page=>page.title==='目录').items.length,2);
  for(const {id} of [sheet,photo]){
    assert(graph.nodes.some(n=>n.id===id && n.type==='document'));
    assert(graph.edges.some(e=>e.from===id && e.to==='category:目录'));
  }
  await update(livePhoto,'archived');
  await update(live,'archived');
  assert.deepEqual((await topics()).wiki,[]);
  assert.deepEqual((await byImage()).items,[]);
  assert.deepEqual((await passages(live.revision)).items,[]);
  await table({operation:'count'},400);
});
