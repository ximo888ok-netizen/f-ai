import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID,createHash } from 'node:crypto';
import { zipSync,strToU8 } from 'fflate';
import { createCanvas } from '@napi-rs/canvas';
import { PGlite } from '@electric-sql/pglite';
import { buildAuthTestApp,registrationPayload } from '../test-support/identity-fixture.js';
import { migrate,postgres,row,rows } from '../src/db.js';
import { parseKnowledgeFile,processKnowledgeIngest,imageFingerprint } from '../src/knowledge-ingest.js';
import { draftGroups } from '../src/knowledge-ingest-worker.js';

function samplePdf(commands){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length '+commands.length+' >>\nstream\n'+commands+'\nendstream','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let data='%PDF-1.5\n';
  const offsets=objects.map((obj,i)=>{
    const start=data.length;
    data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';
    return String(start).padStart(10,'0')+' 00000 n \n';
  });
  const index=data.length;
  return Buffer.from(data+'xref\n0 6\n0000000000 65535 f \n'+offsets.join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+index+'\n%%EOF');
}

test('PDF page numbers survive extraction and an image-only page cannot be silently dropped',async()=>{
  const page=await parseKnowledgeFile('leaflet.pdf',samplePdf('BT /F1 16 Tf 20 80 Td (Catalog A04) Tj ET'));
  assert.equal(page.segments[0].source.page,1);
  assert.match(page.content,/Catalog A04/);
  const ocr=process.env.FAI_KB_OCR;
  try{
    delete process.env.FAI_KB_OCR;
    const scan=samplePdf('q 100 0 0 100 25 25 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID abc EI Q');
    await assert.rejects(parseKnowledgeFile('scan.pdf',scan),{code:'OCR_UNAVAILABLE'});
  }finally{if(ocr!==undefined)process.env.FAI_KB_OCR=ocr;}
});

test('imports preserve physical rows, spreadsheet gaps, headings, transcript cues and image identity',async()=>{
  const parse=(name,source)=>parseKnowledgeFile(name,Buffer.from(source));
  const csv=await parse('catalog.csv','SKU,规格,备注\r\nA01,250克,"含逗号,和\n换行"\r\nA02,500克,"大""包"');
  assert.equal(csv.segments[0].source.row,2);
  assert.equal(csv.segments[0].source.cells.备注,'含逗号,和\n换行');
  assert.equal(csv.segments[1].source.row,4);
  assert.equal(csv.segments[1].source.cells.备注,'大"包');
  await assert.rejects(parse('duplicate.csv','a,a\n1,2'),{code:'INVALID_TABLE'});
  await assert.rejects(parse('unterminated.csv','a,b\n"abc,def'),{code:'INVALID_TABLE'});
  const xlsx=zipSync({
    'xl/worksheets/sheet1.xml':strToU8('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>SKU</t></is></c><c r="C1" t="inlineStr"><is><t>售价</t></is></c></row>'+
      '<row r="9"><c r="A9" t="inlineStr"><is><t>A02</t></is></c><c r="C9"><v>19.5</v></c></row></sheetData></worksheet>'),
  });
  const excel=await parse('price.xlsx',xlsx);
  assert.deepEqual(excel.segments[0].source,{sheet:'1',row:9,file:'price.xlsx',cells:{SKU:'A02',列2:'',售价:'19.5'}});
  const docx=zipSync({'word/document.xml':strToU8('<w:document><w:body><w:p><w:pStyle w:val="Heading1"/><w:t>退换</w:t></w:p><w:p><w:t>请保存凭证</w:t></w:p></w:body></w:document>')});
  const word=await parse('rules.docx',docx);
  assert.deepEqual(word.segments[1].source,{heading:'退换',paragraph:2,file:'rules.docx'});
  const srt=await parse('meeting.srt','1\n00:00:01,100 --> 00:00:06,100\n顾客提出换货\n');
  assert.equal(srt.segments[0].source.startMs,1100);
  assert.equal(srt.segments[0].source.endMs,6100);
  await assert.rejects(parse('meeting.vtt','WEBVTT\n\n02:11.500 --> 02:10.000\n反向时间'),{code:'INVALID_TIMELINE'});
  const canvas=createCanvas(100,100);
  canvas.getContext('2d').fillRect(50,0,50,100);
  const bytes=await canvas.encode('png');
  const image=await parse('sku.png',bytes);
  assert.equal(image.segments[0].source.imageHash,await imageFingerprint(bytes));
  assert.match(image.segments[0].source.imageHash,/^[0-9a-f]{16}$/);
  const text='纸'.repeat(199998)+'😀继续';
  const docs=draftGroups([{text,source:{page:3}}]);
  assert.equal(docs.length,2);
  assert.equal(docs[1].content,'😀继续');
  assert.equal(docs[1].segments[0].source.page,3);
});

test('resumable uploads are account-scoped, digest-checked, lease-safe and save only complete drafts',async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL?postgres(process.env.FAI_TEST_DATABASE_URL):new PGlite();
  let app;
  t.after(async()=>{await app?.close();await db.close();});
  await migrate(db);
  app=await buildAuthTestApp({db,serveStudio:'none'});
  async function signIn(name){
    const payload=await registrationPayload(app,{email:name+'@example.test',password:randomUUID()+'Aa1',displayName:name,type:'enterprise',workspaceName:name});
    const result=await app.inject({method:'POST',url:'/v1/auth/register',payload});
    assert.equal(result.statusCode,201);
    const user=result.json();
    return {authorization:'Bearer '+user.token,'x-workspace-id':user.workspaces[0].id};
  }
  const owner=await signIn('importer'),other=await signIn('foreign');
  async function api(method,url,payload,status=200,headers=owner){
    const result=await app.inject({method,url,headers,...(payload?{payload}:{})});
    assert.equal(result.statusCode,status,method+' '+url+' '+(result.statusCode>=400?result.body:''));
    return result.body?result.json():null;
  }
  const base=await api('POST','/v1/knowledge/bases',{name:'导入草稿'},201);
  const path='/v1/knowledge/bases/'+base.id+'/imports';
  const root='/v1/knowledge/imports/';
  const csv=Buffer.from('SKU,规格,售价\nA01,250克,9.9\nA02,500克,18');
  const large=Buffer.from('甲'.repeat(180000));
  const files=[{name:'价格.csv',size:csv.length,sha256:createHash('sha256').update(csv).digest('hex')},
    {name:'资料.txt',size:large.length},{name:'wrong.txt',size:csv.length,sha256:'0'.repeat(64)}];
  const {items:[sheet,book,bad]}=await api('POST',path,{files},201);
  const upload=(id,n,bytes,status)=>api('PUT',root+id+'/parts/'+n,{dataBase64:bytes.toString('base64')},status);
  const complete=(id,status)=>api('POST',root+id+'/complete',undefined,status);
  const get=id=>api('GET',root+id);
  await api('GET',root+sheet.id,undefined,404,other);
  assert.equal(book.partCount,2);
  await upload(book.id,1,large.subarray(book.partSize));
  assert.deepEqual((await get(book.id)).received,[1]);
  await complete(book.id,409);
  await upload(sheet.id,0,csv);
  await upload(sheet.id,0,csv);
  await upload(sheet.id,0,Buffer.alloc(csv.length),409);
  await complete(sheet.id);
  await complete(sheet.id);
  const scope={workspaceId:owner['x-workspace-id']};
  const worked=await Promise.all([processKnowledgeIngest(db,scope),processKnowledgeIngest(db,scope)]);
  assert.equal(worked.filter(Boolean).length,1);
  const done=await get(sheet.id);
  assert.equal(done.state,'completed',done.errorCode);
  assert.equal(done.documents.length,1);
  assert.deepEqual(done.received,[]);
  assert.deepEqual((await complete(sheet.id)).documents,done.documents);
  const doc=await row(db,'SELECT publication,classification FROM documents WHERE id=$1',[done.documents[0]]);
  assert.deepEqual(doc,{publication:'draft',classification:'internal'});
  const chunks=await rows(db,'SELECT content,source FROM document_chunks WHERE document_id=$1 ORDER BY ordinal',[done.documents[0]]);
  assert.equal(chunks.length,2);
  assert.equal(chunks[1].source.row,3);
  assert.equal(chunks[1].source.cells.SKU,'A02');
  assert.doesNotMatch(chunks[0].content,/A02/);
  await upload(book.id,0,large.subarray(0,book.partSize));
  await complete(book.id);
  // A dedicated tenant must never be consumed by the shared worker.
  await db.query("INSERT INTO workspace_database_routes(workspace_id,database_key,binding_id,state) VALUES($1,'import-test',$2,'preparing')",
    [scope.workspaceId,randomUUID()]);
  assert.equal(await processKnowledgeIngest(db,scope),false);
  await db.query('DELETE FROM workspace_database_routes WHERE workspace_id=$1',[scope.workspaceId]);
  await db.query("UPDATE knowledge_ingest_jobs SET state='running',lease_until=now()-interval '1 minute',lease_id=$2 WHERE id=$1",[book.id,randomUUID()]);
  assert.equal(await processKnowledgeIngest(db,scope),true);
  const uploaded=await get(book.id);
  assert.equal(uploaded.state,'completed',uploaded.errorCode);
  assert.equal((await row(db,'SELECT content FROM documents WHERE id=$1',[uploaded.documents[0]])).content.length,180000);
  await upload(bad.id,0,csv);
  await complete(bad.id);
  await processKnowledgeIngest(db,scope);
  const failed=await get(bad.id);
  assert.equal(failed.errorCode,'INTEGRITY_MISMATCH');
  assert.deepEqual(failed.documents,[]);
  await api('DELETE',root+bad.id,undefined,204);
  await api('GET',root+bad.id,undefined,404);
  assert.equal((await row(db,'SELECT count(*)::integer AS n FROM documents WHERE base_id=$1',[base.id])).n,2);
});
