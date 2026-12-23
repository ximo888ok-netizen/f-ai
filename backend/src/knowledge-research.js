import { randomUUID } from 'node:crypto';
import { invalid, notFound, route, object, uuid, integer, text, array, choice, bool, ApiError } from './http.js';
import { rows, row } from './db.js';
import { documentVisible } from './knowledge-access-policy.js';
import { currentDocument, retrieve, rankedSentences, termsFor } from './knowledge-retrieval.js';
import { registerTable } from './knowledge-table.js';
import { registerDiscovery } from './knowledge-discovery.js';
import { catalog } from './catalog.js';
import { modelProviders } from './merchant-connections.js';

const common={tags:['Knowledge']};
const scope={baseIds:array(uuid,20,1),documentIds:array(uuid,20,1),productId:uuid,category:text(100)};
const question={...scope,query:text(300),previousQuestion:text(300),limit:integer(1,20),
  weights:array(object({baseId:uuid,weight:{type:'number',minimum:0.5,maximum:2}}),20),
  rerank:bool,compare:bool};
const rules = /^(?:那|那么|这个|它|还有|具体|继续|详细|再说|换成|为什么|如何处理|能否|上面|如果)/u;
function rewrite({query,previousQuestion}) {
  let q=query.trim().normalize('NFKC');
  if(!q)throw invalid('请输入问题。');
  if(previousQuestion && (rules.test(q)||q.endsWith('呢?')||q.endsWith('呢'))){
    const old=previousQuestion.replace(/\d+(?:\.\d+)?\s*(?:g|kg|克|公斤|天|小时|元)/giu,'');
    const topics=termsFor(old,true).filter(t=>!q.includes(t)).slice(0,4);
    if(topics.length)q+=' '+topics.join(' ');
  }
  return q;
}

// Only an explicit manager request and a deployment-approved, tenant-bound
// provider can send an excerpt to a model. A timeout never expands visibility.
async function orderByModel(providers,context,q,hits) {
  const id=process.env.FAI_KB_RERANK_MODEL;
  const provider=id && providers?.get('model:'+id);
  if(!provider || (provider.runtimeWorkspaceId??provider.info?.workspaceId)?.toLowerCase()!==context.workspaceId.toLowerCase() ||
    !provider.supports(catalog.get('model.rerank')))return null;
  const documents=hits.map(h=>h.snippet.slice(0,1000));
  let timer;
  try {
    const reply=await Promise.race([
      provider.run({id:'kb-'+randomUUID()},{capabilityId:'model.rerank',parameters:{query:q,documents,topN:documents.length},assets:[]}),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(null),5000);}),
    ]);
    const out=reply?.results;
    if(!Array.isArray(out)||out.length!==hits.length||new Set(out.map(x=>x.index)).size!==out.length ||
      out.some(x=>!Number.isInteger(x.index)||!hits[x.index]||!Number.isFinite(x.score)))return null;
    return out.sort((a,b)=>b.score-a.score).map(x=>hits[x.index]);
  }catch{return null;}finally{clearTimeout(timer);}
}

export async function research(db,context,body,providers) {
  const query=rewrite(body);
  if(body.rerank && context.role==='member')throw new ApiError(403,'FORBIDDEN','模型重排需要工作区管理权限。');
  const options={query,baseIds:body.baseIds,documentIds:body.documentIds,category:body.category,
    subjectId:body.productId,limit:40,externalOnly:!!body.rerank};
  const result=await retrieve(db,context,options);
  let hits=result.items;
  // A title match alone is a navigation hint, never evidence for an answer.
  hits=hits.filter(h=>h.matchedBy==='content');
  const weights=new Map((body.weights??[]).map(({baseId,weight})=>[baseId.toLowerCase(),weight]));
  const model=body.rerank && hits.length>1 ? await orderByModel(providers,context,query,hits) : null;
  const ranking=(model??hits).map((h,i)=>({h,rank:(model?1/(i+2):Math.max(1,h.score))*(weights.get(h.baseId)??1)}));
  ranking.sort((a,b)=>b.rank-a.rank);
  const limit=body.limit??(body.compare?20:5);
  const selected=ranking.slice(0,limit).map(r=>r.h);
  // Revalidate the returned versions and access immediately after external inference.
  if(body.rerank && selected.length){
    const current=await rows(db,`SELECT d.id,d.revision FROM documents d WHERE workspace_id=$1 AND d.id=ANY($3::uuid[])
      AND ${documentVisible('d','$2',true)} AND ${currentDocument}`,[context.workspaceId,context.accountId,selected.map(h=>h.documentId)]);
    if(selected.some(h=>!current.some(d=>d.id===h.documentId&&d.revision===h.revision)))
      throw new ApiError(409,'KNOWLEDGE_STALE','授权或资料已变化，请重新检索。');
  }
  const citations=selected.map(h=>{
    const [sentence]=rankedSentences(h.snippet,query,termsFor(query));
    return {baseId:h.baseId,documentId:h.documentId,revision:h.revision,ordinal:h.ordinal,
      source:h.source,name:h.name,quote:(sentence||h.snippet).slice(0,450)};
  });
  const status=result.conflict?'conflict':!citations.length?'empty':
    body.compare && body.documentIds?.some(id=>!citations.some(c=>c.documentId===id.toLowerCase()))?'incomplete':'answered';
  return {status,method:result.method,ranking:model?'model':body.rerank?'fallback':'local',
    rerankUnits:model?hits.length:0,query,citations,
    answer:status==='answered'?citations.map((c,i)=>'['+(i+1)+'] '+c.quote).join('\n'):null,
    action:status==='answered'?'cite':'review'};
}

async function evaluate(db,context,cases) {
  const items=[];
  for(const example of cases){
    const start=performance.now();
    const {expected,documentId,phrase,ordinal,...body}=example;
    const result=await research(db,context,{...body,limit:5});
    const position=result.citations.findIndex(hit=>hit.documentId===documentId && (ordinal==null||hit.ordinal===ordinal));
    const rank=position+1;
    const pass=result.status===expected && (expected!=='answered'||(rank>0&&result.citations[position].quote.includes(phrase)));
    items.push({pass,rank,status:result.status,expected,ms:Math.round(performance.now()-start)});
  }
  const positives=items.filter(i=>i.expected==='answered');
  const negatives=items.filter(i=>i.expected!=='answered');
  const mean=(list,score)=>list.length?list.reduce((acc,v)=>acc+Number(score(v)),0)/list.length:null;
  return {items,accuracy:mean(items,i=>i.pass),recallAt5:mean(positives,i=>i.rank>0),
    mrr:mean(positives,i=>i.rank?1/i.rank:0),correctAbstention:mean(negatives,i=>i.status!=='answered'),
    p95ms:items.map(i=>i.ms).sort((a,b)=>a-b)[Math.ceil(items.length*0.95)-1]};
}

export function registerKnowledgeResearch(app,db,providers,identity) {
  registerTable(app,db);
  registerDiscovery(app,db);
  route(app,'POST','/v1/knowledge/ask',{...common,accountRateLimit:40,summary:'Answer from visible, versioned extracts only',
    body:object(question,['query'])},async request=>{
    const start=performance.now(),id=randomUUID(),{workspaceId,accountId}=request.context;
    const available=request.body.rerank && request.context.role!=='member'
      ? await modelProviders(db,workspaceId,providers,{accountId,identity}) : null;
    const result=await research(db,request.context,request.body,available);
    await db.query(`INSERT INTO knowledge_outcomes(workspace_id,account_id,id,outcome,method,latency_ms,documents,rerank_units)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[workspaceId,accountId,id,result.status,result.method,Math.round(performance.now()-start),
      result.citations.length,result.rerankUnits]);
    return {...result,id};
  });
  route(app,'POST','/v1/knowledge/evaluate',{...common,manager:true,accountRateLimit:2,summary:'Score a temporary evaluation set without retaining examples',
    body:object({cases:array(object({...scope,query:text(300),previousQuestion:text(300),expected:choice('answered','empty','conflict'),
      documentId:uuid,phrase:text(450),ordinal:integer(0,4999)},['query','expected']),100,1)})},async request=>{
    if(request.body.cases.some(c=>c.expected==='answered'&&(!c.documentId||!c.phrase)))throw invalid('正例需要指定文档和预期答案片段。');
    return evaluate(db,request.context,request.body.cases);
  });
  route(app,'PUT','/v1/knowledge/outcomes/:id',{...common,summary:'Rate your answer',params:object({id:uuid}),
    body:object({label:choice('correct','incorrect','missing','unsafe')})},async request=>{
    const changed=await row(db,'UPDATE knowledge_outcomes SET label=$4 WHERE workspace_id=$1 AND account_id=$2 AND id=$3 RETURNING label',
      [request.context.workspaceId,request.context.accountId,request.params.id,request.body.label]);
    if(!changed)throw notFound('Answer');
    return changed;
  });
  route(app,'GET','/v1/knowledge/insights',{...common,manager:true,summary:'Seven-day knowledge quality, latency and rerank usage'},async request=>{
    const result=await row(db,`SELECT count(*)::int AS total,
      count(*) FILTER(WHERE outcome='empty' OR label='missing')::int AS missing,
      count(*) FILTER(WHERE outcome='conflict')::int AS conflicts,
      count(*) FILTER(WHERE label='correct')::int AS correct,
      count(*) FILTER(WHERE label IN ('incorrect','unsafe'))::int AS "needsReview",
      coalesce(sum(rerank_units),0)::int AS "rerankUnits",
      percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms) AS "p95ms"
      FROM knowledge_outcomes WHERE workspace_id=$1 AND created_at>=now()-interval '7 days'`,[request.context.workspaceId]);
    const unit=Number(process.env.FAI_KB_RERANK_CNY_PER_DOCUMENT);
    return {...result,estimatedRerankCny:Number.isFinite(unit)&&unit>=0?unit*result.rerankUnits:null};
  });
}
