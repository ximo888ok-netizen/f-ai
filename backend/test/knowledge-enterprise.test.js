import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test as runTest } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createCanvas } from '@napi-rs/canvas';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { buildApp } from '../src/app.js';
import { migrate, postgres } from '../src/db.js';

import {openIndex,indexBatch,stopIndex,queryVector,vectorState} from '../src/knowledge-vector.js';
import {retrieve} from '../src/knowledge-retrieval.js';

// Default to an in-memory DB. An explicit, empty, local disposable PG database is required for the vector/load suite.
const testDbUrl=process.env.FAI_KB_TEST_DATABASE_URL;
async function isolatedDb(){
  if(!testDbUrl)return new PGlite();
  const uri=new URL(testDbUrl);
  assert(process.env.FAI_KB_ENCODER,'Set the encoder path to run the optional vector suite');
  assert(['postgresql:','postgres:'].includes(uri.protocol)&&['localhost','127.0.0.1','[::1]'].includes(uri.hostname));
  assert(!uri.search && !uri.hash && /^\/fai_kb_test_[a-z0-9_]+$/.test(uri.pathname));
  const db=postgres(testDbUrl);
  try{
    const {rows:[state]}=await db.query("SELECT current_database() AS name, (SELECT count(*)::int FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')) AS tables");
    assert.equal(state.name,uri.pathname.slice(1));
    assert.equal(state.tables,0,'Empty test database required');
    await db.query('CREATE EXTENSION IF NOT EXISTS vector');
    return db;
  }catch(error){await db.close();throw error;}
}
runTest('Knowledge, SKU boundaries, approval and generation previews',async t=>{
  const db=await isolatedDb();
  let up;
  t.after(async()=>{stopIndex();await up?.close();await db.close();});
  await migrate(db);
  up=await buildAuthTestApp({db,serveStudio:'none'},buildApp);
  const people={},workspaces={};
  for(const name of ['granted','none']){
    const payload=await registrationPayload(up,{
      email:name+'@example.test',password:randomUUID()+'Ab1',displayName:'KB test',type:'enterprise',workspaceName:'QA '+name,
    });
    const r=await up.inject({method:'POST',url:'/v1/auth/register',payload});
    assert.equal(r.statusCode,201);
    people[name]=r.json();
    workspaces[name]=people[name].workspaces[0].id;
  }
  const uuid=()=>randomUUID();
  const a=people.granted,b=people.none,w=workspaces.granted;
  const send=async(p,url,body,method=body?'POST':'GET',ws=w,strict=true)=>{
   const r=await up.inject({method,url,headers:{authorization:'Bearer '+p.token,'x-workspace-id':ws},...(body?{payload:body}:{})});
   let d=r.body?r.json():null;
   if(r.statusCode>=400&&strict)throw Error('status '+r.statusCode+' '+url.replace(/[a-f0-9-]{20,}/g,'*')+' '+d?.error?.code+' '+d?.error?.message);
   return strict?d:{status:r.statusCode,data:d};
  };
  const root='/v1/knowledge/bases', profile='/v1/knowledge/profiles', cv='/v1/customer-service/conversations',sp='/v1/studio/products';
  const createBase=async (name,purpose)=>send(a,root,{name,purpose});
  const service=await createBase('测试售后','customer'), creative=await createBase('测试创作','creation'), general=await createBase('测试通用','general');
  const add=(base,name,content,customerScope)=>send(a,root+'/'+base.id+'/documents',{name,content,...(customerScope?{customerScope}:{})});
  const search=async (query,base=service,p=a,ws=w)=>(await send(p,'/v1/knowledge/search',{query,...(base?{baseIds:[base.id]}:{})},'POST',ws)).items;
  const small=await send(a,sp,{name:'鲜味意面',sku:'P-250'}),large=await send(a,sp,{name:'鲜味意面',sku:'P-500'});
  const d1=await add(service,'意面小包烹饪说明','鲜味意面 250克。烹饪时间为 6 分钟。售后电话请联系店铺。',{productId:small.id});
  const d2=await add(service,'意面大包烹饪说明','鲜味意面 500克。烹饪时间为 9 分钟。',{productId:large.id});
  const d3=await add(service,'店铺通用退货规则','支持七天无理由退货，包装应保持完好。',{general:true});
  const internal=await add(service,'店铺内部备注','内部代号松石山，操作前需主管核准。');
  const d4=await add(creative,'参考色','鲜味意面 海报用青松绿，不能声称免煮。');
  const begin=(p,product,base=service)=>send(p,cv,{subject:'测试',knowledgeBaseIds:[base.id],...(product?{productId:product.id}:{})});
  const ask=(p,con,content)=>send(p,cv+'/'+con.id+'/messages',{content,clientId:uuid()});
  const checks=[];
  function test(group,example,pass){checks.push([group,example,!!pass]);if(!pass)console.log('FAILED',group,example);}
  const status=async(p,url,body,method='GET',ws=w)=>(await send(p,url,body,method,ws,false)).status;
  const post=(base,data)=>send(a,root+'/'+base.id+'/documents',data);
  const patch=(p,url,data)=>send(p,url,data,'PATCH');
  const url=(base,doc)=>root+'/'+base.id+'/documents/'+doc.id;
  for(const q of ['煮多久','烹饪时间','煮几分钟','这个煮熟要多久？','鲜味意面','小锅应该怎么煮','请问烹煮需要多长时间','怎么煮制','水煮几分钟','烹饪要多久']){
   for(const [sku,cook,id] of [[small,6,d1.id],[large,9,d2.id]]){
    const c=await begin(a,sku),r=(await ask(a,c,q)).assistant;
    test('商品隔离',sku.sku+' '+q,r?.sources.length===1&&r.sources[0].documentId===id&&r.content.includes(cook+' 分钟'));
   }
  }
  const follow=await begin(a,small);
  for(const q of ['可以开专票吗','运费多少','包邮吗','保修多久','怎么申请退款','多久发货','支持境外配送吗','保质期多久','有没有赠品','有哪些支付方式','配送范围','能补开发票吗','怎么储存','贮存条件','质保多久','订单编号在哪','这个能换颜色吗','有优惠券吗','是有机的吗','能不能开发票']){
   await ask(a,follow,'煮多久');
   test('切换话题',q,(await ask(a,follow,q)).assistant===null);
  }
  for (const [i,[q,yes,no]] of [
   ['能退吗','支持退货','不支持退货'],['可以开票吗','可以开发票','不支持开发票'],['包邮吗','支持包邮','不包邮'],['可以退款吗','支持退款','不支持退款'],['发货时间','24小时发货','72小时发货'],
   ['保修多久','保修2年','保修3年'],['烹饪时间','烹饪6分钟','烹饪9分钟'],['保质期','保质期1年','保质期2年'],['质保多久','质保2年','质保3年'],['申请退换','支持退换','不支持退换'],
  ].entries()){
   const block=await createBase('政策测试'+i,'customer');
   await add(block,'现行细则',yes,{general:true});
   await add(block,'重复细则',yes,{general:true});
   const danger=await add(block,'旧细则',no,{general:true});
   const c=await begin(a,small,block);
   const first=(await ask(a,c,q)).assistant;
   test('冲突与失效','拦截 '+q,first?.content.includes('人工核实')&&first?.sources?.length===2);
   await db.query("UPDATE documents SET expires_at=now()-interval '1 day' WHERE id=$1",[danger.id]);
   const second=(await ask(a,c,q)).assistant;
   test('冲突与失效','过期 '+q,second?.content===yes && second.sources.length===1);
  }
  const merch=await createBase('门店问答','general');
  for (const [title,body,qs] of [
   ['门店退货须知','支持七天无理由退货，保持包装完好。',['门店退货须知','退货','可以退吗','包装完好']],
   ['物流单据','发货前出示订单编号。',['物流单据','订单号','出库时间','发货']],
   ['烹饪说明','意面煮制需要六分钟。',['煮多久','烹饪说明','意面','六分钟']],
   ['到期提示','冷藏储存，保质期三天。',['怎么保存','保质期','有效期','冷藏']],
   ['售后','售后保修三年，提供增值税发票。',['质保','可以开专票吗','开票','售后']],
  ]){
   const doc=await add(merch,title,body);
   for(const q of qs)test('检索前三',q,(await search(q,merch)).slice(0,3).some(item=>item.documentId===doc.id));
  }

  const tcheck=(k,result)=>test('权限与版本',k,result);
  const itemPath=url(service,d3), grant=method=>send(a,root+'/'+service.id+'/grants/'+b.account.id,undefined,method);
  tcheck('跨企业阅读',await status(b,itemPath,null,'GET',workspaces.none)===404);
  tcheck('跨企业搜索',(await search('七天无理由',null,b,workspaces.none)).length===0);
  await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,'member')",[w,b.account.id]);
  tcheck('成员无授权',await status(b,itemPath)===404);
  await grant('PUT');
  tcheck('授权可读',await status(b,itemPath)===200);
  tcheck('不能越权改写',await status(b,itemPath,{content:'违规'},'PATCH')===403);
  const cb=await begin(b,small);
  tcheck('授权可引用',!!(await ask(b,cb,'退货')).assistant);
  await grant('DELETE');
  tcheck('撤销后不可读',await status(b,itemPath)===404);
  tcheck('撤销后不可引用',(await ask(b,cb,'退货')).assistant===null);
  tcheck('撤销后旧回答脱敏',!JSON.stringify(await send(b,cv+'/'+cb.id+'/messages')).includes('七天无理由'));
  const c2=await begin(a,small);
  await ask(a,c2,'退货');
  await send(a,itemPath,null,'DELETE');
  tcheck('删除后旧回答脱敏',!JSON.stringify(await send(a,cv+'/'+c2.id+'/messages')).includes('七天无理由'));
  const draft=await post(service,{name:'试用政策',content:'松石独有说明',publication:'draft',customerScope:{general:true}});
  const uri=url(service,draft);
  tcheck('草稿不命中',(await search('松石独有说明')).length===0);
  await grant('PUT');
  tcheck('草稿仅管理可见',await status(b,uri)===404);
  const pending=await patch(a,uri,{revision:1,publication:'pending'});
  tcheck('送审不入库',pending.publication==='pending'&&(await search('松石独有说明')).length===0);
  tcheck('作者不能审批本人送审稿',await status(a,uri,{revision:2,publication:'published'},'PATCH')===409);
  await db.query("UPDATE memberships SET role='admin' WHERE workspace_id=$1 AND account_id=$2",[w,b.account.id]);
  const reviewed=await patch(b,uri,{revision:2,publication:'published'});
  tcheck('双人审核发布',reviewed.reviewedBy===b.account.id&&(await search('松石独有说明')).length===1);
  const edits=await Promise.all(['一稿','二稿'].map(v=>status(a,uri,{revision:3,content:'松石'+v},'PATCH')));
  tcheck('并发仅保存一份',edits.sort().join()==='200,409');
  tcheck('历史可查',(await send(a,uri+'/versions')).items.length===3);
  const restored=await patch(a,uri,{revision:4,restoreRevision:3});
  tcheck('恢复历史为新草稿',restored.publication==='draft'&&restored.revision===5&&(await send(a,uri)).content==='松石独有说明');
  await patch(a,uri,{revision:5,publication:'archived'});
  tcheck('归档不可引用',(await search('松石独有说明')).length===0);
  const countsKB=await send(a,'/v1/knowledge/summary');
  tcheck('检索统计',countsKB.week.conflicts>=10&&countsKB.week.misses>=20&&countsKB.expired===10);
  console.log('MATRIX',checks.length,checks.filter(c=>c[2]).length);
  assert.equal(checks.length,100);
  assert.deepEqual(checks.filter(c=>!c[2]),[]);

  const bytes=createCanvas(260,260).toBuffer('image/png');
  const asset=await send(a,'/v1/assets',{name:'art.png',source:'自行拍摄或制作',purpose:'行业图片方案',mediaType:'image/png',dataBase64:bytes.toString('base64')});
  const packId='97d42af0-0000-4000-8000-000000000001';
  const makeCard=(sku,p)=>send(a,profile,{packId,baseId:general.id,title:'鲜味意面',fields:{sellingPoints:[sku+'一包'],specs:sku},subjectId:p.id});
  const sc=await makeCard('250克',small),lc=await makeCard('500克',large);
  await add(general,'小包制作','鲜味意面，250克单袋，煮制六分钟，青绿袋装。',{productId:small.id});
  await add(general,'大包制作','鲜味意面，500克大袋，煮制九分钟，红色袋装。',{productId:large.id});
  const config={surface:'product-image',packId,baseId:general.id,slots:{title:'鲜味意面'},assetIds:[asset.id],assetSlots:{product:[asset.id]},consent:true};
  const gen='/v1/generation/preview';
  for (const [title,opts] of [['small',{subjectId:small.id}],['large',{subjectId:large.id}],['manual',{subjectId:small.id,profileId:sc.id}],['with-slot',{subjectId:small.id,slots:{title:'鲜味意面 250克'}}]]){
   const res=await send(a,gen,{...config,...opts});

   const isLarge=title==='large';
   assert.equal(res.trace?.profileId,isLarge?lc.id:sc.id);
   assert.equal(res.prompt.includes('六分钟'),!isLarge);
   assert.equal(res.prompt.includes('九分钟'),isLarge);
  }
  for(const sf of ['product-image','video-storyboard','template-market']){
   const p=await send(a,gen,{...config,surface:sf,profileId:sc.id,subjectId:small.id});
   assert(p.prompt.includes('六分钟')&&!p.prompt.includes('九分钟'));
  }
  const spare=await createBase('小袋专用资料','creation');
  const d=await add(spare,'小袋专用','鲜味意面，250克单袋，煮制六分钟，青绿袋装。');
  const spcard=await send(a,profile,{packId,baseId:spare.id,title:'鲜味意面 · 小袋',fields:{sellingPoints:['250克一包'],specs:'250克'},subjectId:small.id});
  for(const sf of ['product-image','video-storyboard','template-market']){
   for(const filtered of [true,false]){
    const p=await send(a,gen,{...config,surface:sf,profileId:spcard.id,subjectId:small.id,baseId:filtered?spare.id:undefined});
    assert(p.prompt.includes('六分钟')&&!p.prompt.includes('九分钟'));
   }
  }

  {
   const block=await createBase('企业审核','general'),prefix=root+'/'+block.id,checksPath=prefix+'/acceptance',write=prefix+'/documents';
   const settings=await patch(a,prefix,{reviewRequired:true});assert.equal(settings.reviewRequired,true);
   assert.equal(await status(b,prefix,{reviewRequired:false},'PATCH'),403);
   const dto={name:'水果赔付',content:'运输时水果破损请上传外箱和果实照片。',customerScope:{general:true}};
   assert.equal(await status(a,write,dto,'POST'),409);
   const item=await post(block,{...dto,publication:'pending'}),uri=write+'/'+item.id;
   assert.equal(await status(a,uri,{publication:'published',revision:1},'PATCH'),409);
   await patch(b,uri,{publication:'published',revision:1});
   assert.equal(await status(a,uri,{content:'变更',publication:'published',revision:2},'PATCH'),409);
   const sample={expectation:'match',question:'水果破损',documentId:item.id};
   const created=await send(a,checksPath,sample);
   assert.equal(await status(a,checksPath,sample,'POST'),409);
   assert.equal(await status(a,checksPath,{...sample,documentId:d1.id},'POST'),404);
   await send(a,checksPath,{question:'机场登机牌打印机',expectation:'empty'});
   assert.equal((await send(a,checksPath+'/run',undefined,'POST')).passed,2);
   await patch(b,uri,{publication:'archived',revision:2});
   assert.equal((await send(a,checksPath+'/run',undefined,'POST')).passed,1);
   await send(a,checksPath+'/'+created.id,undefined,'DELETE');
   assert.equal((await send(a,checksPath)).items.length,1);
   console.log('APPROVAL AND BENCHMARK PASS');
  }
  if(testDbUrl){
   const demo=await createBase('跨品类业务基准','general');
   const items=[
   ['运输破损','签收后遇到果实挤压受损，请在当天拍摄外包装和损坏部位照片。','收到的苹果全都磕烂了咋办'],
   ['低温存放','奶制品需置于冰箱冷藏室，开封后一天内饮用。','牛奶拆了要放到哪里'],
   ['售后寄件','退货申请审核通过后，按售后单显示的地址寄回。','我不想要了应该寄给谁'],
   ['电池续航','蓝牙耳机充满电可连续聆听音乐八小时。','耳机不插电能听多长时间'],
   ['清洁保养','针织衫应使用中性洗涤剂轻柔手洗，禁止机洗。','毛衣能丢进洗衣机吗'],
   ['补发流程','如果包裹缺少配件，拍下全部物品联系在线客服补寄。','盒子里面少了充电线怎么办'],
   ['预售规则','预购商品尾款支付完毕后依次出库。','定金订单什么时候可以寄出来'],
   ['烹调说明','水开后放入意面，保持沸腾六分钟即可捞出。','面条下锅之后多长时间能吃'],
   ['果品成熟','牛油果偏硬请常温放置两天，捏起来微软即可食用。','牛油果太硬怎么催熟'],
   ['运费承担','质量问题退货的寄回费用由店铺承担。','东西有瑕疵送回去谁出快递钱'],
   ['尺寸换货','鞋子尺码不合脚可申请更换合适尺码。','鞋穿着小了想换大的行不行'],
   ['售后维修','手机屏幕碎裂需联系授权维修中心评估。','显示屏摔坏了找谁修'],
   ];
   const docs=[];
   for(const [name,body] of items)docs.push(await add(demo,name,body,{general:true}));
   assert(await openIndex(db));let n=0;
   for(let i=0;i<60;i++){let step=await indexBatch(db);assert(step>=0);n+=step;if(!step)break;}
   const summary=await send(a,'/v1/knowledge/summary');
   console.log('INDEX',vectorState(),summary.chunks,summary.indexed);
   assert(summary.indexed===summary.chunks&&summary.indexed>20);
   const context={workspaceId:w,accountId:a.account.id,role:'owner'};
   let base3=0,top1=0,top3=0,semantic=0;
   for(const [i,[name,body,q]] of items.entries()){
    const opts={query:q,baseIds:[demo.id]};
    const base=(await retrieve(db,context,{...opts,lexicalOnly:true})).items;
    const hits=await retrieve(db,context,opts);
    const pos=hits.items.findIndex(r=>r.documentId===docs[i].id);
    const v=await queryVector(q,w);
    const ranks=(await db.query("SELECT d.name,round((1-(p.embedding::vector(512) <=> $1::vector(512)))::numeric,3) score FROM documents d join knowledge_passages p on d.id=p.document_id WHERE d.base_id=$2 ORDER BY 2 DESC LIMIT 2",[JSON.stringify(v),demo.id])).rows;
    console.log('RANK',i,pos,ranks.map(r=>r.name+'/'+r.score).join(' '),hits.items.map(r=>r.name).join('/'));
    if(base.some(r=>r.documentId===docs[i].id))base3++;
    if(pos===0)top1++;if(pos>=0){top3++;if(hits.items[pos].matchedBy==='semantic')semantic++;}
   }
   console.log('BUSINESS',base3,top1,top3,semantic);
   const fresh=['苹果快递过来压得稀烂要留什么凭证','开过封的乳制品能不能放常温','售后通过了在哪看退回去的地址','这个蓝牙耳机充一次能撑几个小时','针织毛衣能用滚筒洗衣机洗不','拆开包少一根线能帮我再发一条吗','我付了预售定金还要等啥才发货','水煮通心粉什么时候起锅','买的牛油果捏不动能马上吃吗','坏的产品退给商家要自己掏运费吗','新鞋挤脚可以调大一码吗','手机摔到地上屏破了该怎么办'];
   let one=0,three=0;
   const missed=[];
   for (const [i,q] of fresh.entries()){
     const hits=await retrieve(db,context,{query:q,baseIds:[demo.id]});
     const pos=hits.items.findIndex(r=>r.documentId===docs[i].id);
     if(pos===0)one++;
     if(pos>=0)three++;else missed.push(i);
   }
   console.log('SECOND SET top1',one,'top3',three,'of',fresh.length,'missed',missed.join(','));
   assert(three>=11,'Second set should retrieve at least 11 of 12 expected documents');
   const unrelated=['如何在机场打印登机牌','婚礼现场如何挑选背景音乐','公司有带薪年假吗','这里能办银行卡吗','猫咪打疫苗多少钱','请介绍北京故宫的建筑历史','这个有优惠券可以领吗','能开发票吗'];
   const askDemo=await begin(a,small,demo);
   let invented=0;for(const q of unrelated){const r=await ask(a,askDemo,q);if(r.assistant)invented++;if(r.assistant)console.log('BAD ANSWER',q,r.assistant.sources.map(s=>s.documentName).join());}
   for(const [sku,exclude] of [[small,'9 分钟'],[large,'6 分钟']]){
     const rows=await send(a,'/v1/knowledge/search',{query:'意面放锅里要烧多长时间',baseIds:[service.id],productId:sku.id});
     assert(rows.method==='hybrid' && !JSON.stringify(rows).includes(exclude));
   }
   assert.equal(await status(b,root+'/'+demo.id+'/acceptance',undefined,'GET',workspaces.none),404);
   await db.query("UPDATE memberships SET role='member' WHERE account_id=$1 and workspace_id=$2",[b.account.id,w]);
   assert.equal((await search(items[0][2],null,b)).some(r=>r.baseId===demo.id),false);
   assert.equal(await status(b,root+'/'+demo.id+'/acceptance'),403);
   await db.query("UPDATE memberships SET role='admin' WHERE account_id=$1 and workspace_id=$2",[b.account.id,w]);
   await patch(a,url(demo,docs[0]),{revision:1,content:'店铺会员注册说明'});
   const fromTitle=(await search(items[0][2],demo)).find(r=>r.documentId===docs[0].id);
   assert.equal(fromTitle?.matchedBy,'title');
   assert.equal(fromTitle?.snippet,'店铺会员注册说明');
   assert.equal((await db.query('SELECT count(*)::int AS n FROM knowledge_passages WHERE document_id=$1',[docs[0].id])).rows[0].n,0);
   await patch(a,url(demo,docs[0]),{revision:2,name:'会员注册'});
   assert(!(await search(items[0][2],demo)).some(r=>r.documentId===docs[0].id));
   console.log('SCOPE INVALIDATION PASS');
   // Capacity extrapolated using cloned embeddings with unique documents and unique query inputs.
   const scale=await createBase('规模基准','general');
   await db.query("INSERT INTO documents(id,workspace_id,base_id,name,content) SELECT gen_random_uuid(),$1,$2,'青山门店试产批次'||n,'订单编号门店'||n||'。'||repeat('标准售后说明。',24) FROM generate_series(1,2000) AS n",[w,scale.id]);
   await db.query('INSERT INTO document_chunks SELECT id,0,content FROM documents WHERE base_id=$1',[scale.id]);
   await db.query('INSERT INTO knowledge_passages(workspace_id,document_id,ordinal,revision,part,engine,embedding) SELECT d.workspace_id,d.id,0,1,0,t.engine,t.embedding FROM documents d CROSS JOIN (SELECT engine,embedding FROM knowledge_passages LIMIT 1)t WHERE d.base_id=$1',[scale.id]);
   await db.query('ANALYZE documents');await db.query('ANALYZE document_chunks');await db.query('ANALYZE knowledge_passages');
   // Use a new independent app instance so the 60/minute per-account quota is not already consumed by correctness tests.
   await up.close();
   up=await buildAuthTestApp({db,serveStudio:'none',requestRateLimitMax:6000},buildApp);
   await up.ready();
   const tally=[],bad=[],t0=performance.now();let fallback=0;
   let idx=0;
   await Promise.all(Array.from({length:12},async()=>{
    for(;;){
     const i=++idx;if(i>72)return;
     const when=performance.now();
     const r=await send(i%2?b:a,'/v1/knowledge/search',{query:'青山门店试产批次'+(i+1200),baseIds:[scale.id],limit:3},'POST',w,false);
     tally.push(Math.round(performance.now()-when));
     if(r.status!==200||r.data.items?.[0]?.name!=='青山门店试产批次'+(i+1200))bad.push(r.status);
     if(r.data?.method==='fallback')fallback++;
    }
   }));
   tally.sort((a,b)=>a-b);
   console.log('SCALE 2000 x12',tally.length,'bad',bad.length,bad[0]??'', 'fallback',fallback,'p50',tally[35],'p95',tally[68],'max',tally.at(-1),'ms',Math.round(performance.now()-t0));
   console.log('GUARD',unrelated.length-invented,unrelated.length);
   stopIndex();
   const fallbackResult=await send(b,'/v1/knowledge/search',{query:'会员注册',baseIds:[demo.id]});
   assert(fallbackResult.method==='fallback'&&fallbackResult.items.length>0);
   const rate=[];for(let n=0;n<25;n++)rate.push(await status(a,'/v1/knowledge/search',{query:'会员注册',baseIds:[demo.id]},'POST'));
   assert.equal(rate.filter(s=>s===200).length,24);assert.equal(rate.at(-1),429);
   console.log('QUOTA 60 OK, 61st denied');console.log('FALLBACK PASS');assert.equal(invented,0);assert.equal(bad.length,0);assert.equal(fallback,0);assert(top3>=11 && semantic>0);
  }
});
