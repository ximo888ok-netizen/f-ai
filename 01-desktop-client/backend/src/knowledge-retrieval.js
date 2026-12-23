import {queryVector,engine,configured,supportsVectors,vectorLive} from './knowledge-vector.js';
import { documentVisible } from './knowledge-access-policy.js';
import { rows } from './db.js';
import { searchTerms } from './customer-answer.js';

export const currentDocument = "d.publication='published' AND (d.expires_at IS NULL OR d.expires_at>now())";
const concepts = [
  [/退回地址|寄回哪里|寄给谁|寄到哪|往哪寄|退货地址/u,['寄回','退回地址','退货地址']],
  [/碎屏|屏幕|显示屏/u,['屏幕','碎屏','显示屏']],
  [/尺码|换大|换小|不合脚/u,['尺码','更换尺寸','换码']],
  [/破损|磕烂|损坏|压坏|外箱破裂/u,['破损','受损','损坏','破裂']],
  [/少发|漏发|少了|补寄|缺件|漏装/u,['少发','漏发','补寄','缺少','补发']],
  [/洗涤|机洗|手洗|洗衣机/u,['机洗','手洗','洗涤']],
  [/预售|尾款|定金|预购/u,['预售','预购','尾款']],
  [/瑕疵|质量问题/u,['瑕疵','质量问题']],

  [/退货|退换|退[吗么]|能退(?!款)|可退(?!款)|无理由|退回/u,['退货','退换','无理由','退回']],
  [/退款|退钱|退费/u,['退款','退钱','退费']],
  [/发票|开票|专票|普票|增值税/u,['发票','专票','普票','开票']],
  [/烹饪|煮|烹煮|煮制|煮熟/u,['烹饪','煮制','煮熟','煮沸','煮至']],
  [/发货|出库|发出|发快递/u,['发货','出库','发出']],
  [/保质期|能放多久|保鲜期|有效期/u,['保质期','保鲜期','有效期']],
  [/运费|包邮|邮费/u,['运费','包邮','邮费']],
  [/订单号|订单编号|订单编码/u,['订单编号','订单号','订单编码']],
  [/储存|贮存|存放|保存条件|怎么保存/u,['储存','贮存','存放','保存条件']],
  [/质保|保修/u,['质保','保修']],
];
const noise=/^(?:多久|能不能|时候|这个|一下|告诉|请问|需要|应该|支持|允许|进行|如何|多少|现在|有没有|问题|可能|我们|你们|还有|我要|几天|可以|不能|不了|一下子|能否|帮我|麻烦|有关|是否|如果|怎么办|请教|那样|想问|这里|关于|谢谢|想要|开始|你能|那么)$/u;
export function termsFor(query,strict=false,creation=false) {
  if(!creation && /(?:[零一二两三四五六七八九十百0-9]+)(?:天|分钟|小时|克|公斤|年)/u.test(query) && !/[?？吗呢]/u.test(query))return [query.toLowerCase()];
  const topics=concepts.filter(([re])=>re.test(query)).flatMap(([,words])=>words);
  const typed=searchTerms(query).filter(x=>!noise.test(x));
  return [...new Set([...(strict && topics.length?[]:typed),...topics])].slice(0,18);
}
export function rankedSentences(content,query,terms) {
  const sentences=content.split(/[\r\n。；;]+|(?<=\.)\s+/u).map(s=>s.trim()).filter(Boolean);
  if(!query)return sentences;
  const target=query.toLowerCase();
  return sentences.map((s,i)=>{
    const val=s.toLowerCase();
    const found=[target,...terms].map(t=>[val.indexOf(t),t]).filter(([at])=>at>=0);
    const score=found.reduce((n,[,t])=>n+(t===target?30:Math.min(8,t.length)),0);
    const at=found[0]?.[0]??0;
    if(at>65 && score)s='…'+Array.from(s.slice(0,at)).slice(-26).join('')+s.slice(at);
    return {s,i,score};
  }).sort((a,b)=>b.score-a.score||a.i-b.i).map(o=>o.s);
}
export function knowledgeConflict(records,query) {
  const facts=records.flatMap(r=>(r.snippet??r.content).split(/[。；;\n.!！]/u)).map(s=>s.normalize('NFKC').replace(/\s+/gu,''));
  for (const [question,terms] of concepts) {
    if(!question.test(query)) continue;
    const relevant=facts.filter(s=>terms.some(t=>s.includes(t)));
    const negative=s=>/不支持|不能|不允许|不可|无法|不予|不接受|禁止|不提供|不包邮|不退/.test(s);
    if(relevant.some(negative) && relevant.some(s=>!negative(s)&&/支持|允许|可|接受|提供|包邮/.test(s)))return true;
    const numbers=new Set(relevant.flatMap(s=>s.match(/\d+(?:小时|天|分钟|个月|年)/gu)??[]));
    if(relevant.length>1 && numbers.size>1)return true;
  }
  return false;
}
export async function meter(db,w,miss,conflict) {
  await db.query('INSERT INTO knowledge_statistics(workspace_id,queries,misses,conflicts) VALUES($1,1,$2,$3) ON CONFLICT(workspace_id,day) DO UPDATE SET queries=knowledge_statistics.queries+1, misses=knowledge_statistics.misses+excluded.misses, conflicts=knowledge_statistics.conflicts+excluded.conflicts',[w,Number(miss),Number(conflict)]);
}

// Scope and authorization are applied in SQL before ranking, including on fallback.
export async function retrieve(db,context,{query,mode='search',baseIds=null,category=null,subjectId=null,limit=3,offset=0,lexicalOnly=false,shopId=null,goodsId='',skuId='',documentIds=null,externalOnly=false}) {
  if(!query?.trim()||!limit)return {items:[],conflict:false,method:'keyword'};
  const service=mode==='customer',creation=mode==='creation';
  // A complete alphanumeric product reference can be the only meaningful word in
  // a polite question. Require a token boundary so QAP009 never hits QAP0091.
  const codes=service ? [...new Set(query.toLowerCase().match(/(?<![a-z0-9_-])[a-z]{2,}[-_]?\d{3,}(?![a-z0-9_-])/g) ?? [])] : [];
  const terms=codes.length ? codes : termsFor(query,service,creation);
  const topical=concepts.some(([re])=>re.test(query));
  const minimum=!creation&&!topical&&terms.length>1?2:1;
  const bounds=service?"b.purpose IN ('customer','general') AND (d.customer_scope->>'productId'=$7 OR d.customer_scope='{\"general\":true}'::jsonb)"
    :creation?"b.purpose IN ('creation','general') AND (d.customer_scope->>'productId' IS NULL OR d.customer_scope->>'productId'=$7)"
    :"($7::text IS NULL OR d.customer_scope->>'productId' IS NULL OR d.customer_scope->>'productId'=$7)";
  const vector=!lexicalOnly && vectorLive() && await supportsVectors(db)
    ?await queryVector(query,context.workspaceId):null;
  const title=service?'0':"(CASE WHEN strpos(lower(d.name),lower($5))>0 THEN 20 ELSE 0 END)+(SELECT count(*)::int FROM unnest($6::text[]) t WHERE strpos(lower(d.name),t)>0)";
  const args=[context.workspaceId,context.accountId,context.role!=='member',baseIds,query,terms,subjectId?.toLowerCase()??null,category,Math.max(limit,20),offset];
  const fixed=/\d+\s*(?:克|g\b|kg\b|公斤|分钟|小时|天|年)|[a-z]+[-_]\d+/i.test(query);
  const allowSemantic=!codes.length && !fixed && query.length>=4 && !(service&&topical) && (!creation||!!baseIds);
  const natural=query.length>=6 && /吗|呢|怎么|多久|咋|哪里|如何|什么|多长|谁|哪|为什么|几个|多少|行不行|[?？]|能否/.test(query);
  const threshold=service?0.75:creation?0.74:natural?0.50:0.65;
  const semantic=vector?`, nearest AS (
    SELECT p.document_id,p.ordinal,max(1-(p.embedding::vector(512) <=> $11::vector(512))) AS similarity
    FROM knowledge_passages p JOIN permitted k ON k.id=p.document_id AND k.revision=p.revision
    WHERE p.workspace_id=$1 AND p.engine=$12 GROUP BY p.document_id,p.ordinal
  )`:'';
  if(vector)args.push(JSON.stringify(vector),engine);
  let scope = '';
  if (service || creation) {
    const sid = args.push(shopId), gid = args.push(goodsId), sku = args.push(skuId);
    scope = `AND (d.bridge_shop_id IS NULL OR (d.bridge_shop_id=$${sid} AND
      (d.bridge_goods_id='' OR (d.bridge_goods_id=$${gid} AND d.bridge_sku_id=$${sku}))))`;
  }
  if(documentIds)scope += ` AND d.id=ANY($${args.push(documentIds)}::uuid[])`;
  const result=await rows(db,`WITH permitted AS MATERIALIZED (
    SELECT d.id,d.base_id,b.name AS "baseName",d.name,d.category,d.customer_scope,d.revision,d.updated_at,${title} AS title_score
    FROM documents d JOIN knowledge_bases b ON b.workspace_id=d.workspace_id AND b.id=d.base_id
    WHERE d.workspace_id=$1 AND ($4::uuid[] IS NULL OR d.base_id=ANY($4))
      AND ($8::text IS NULL OR d.category=$8) AND ${bounds} AND ${currentDocument}
      AND ${documentVisible('d','$2',service || creation || externalOnly)} ${scope}
      AND EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id=d.workspace_id AND m.account_id=$2 AND m.state='active' AND
         (($3 AND m.role<>'member') OR EXISTS (SELECT 1 FROM knowledge_grants g WHERE g.workspace_id=d.workspace_id AND g.base_id=d.base_id AND g.account_id=m.account_id)))
  ) ${semantic}, candidates AS MATERIALIZED (
    SELECT k.base_id AS "baseId",k."baseName",k.id AS "documentId",k.name,k.category,k.customer_scope AS "customerScope",k.revision,
      c.ordinal,c.content AS snippet,c.source - 'cells' - 'imageHash' AS source,k.updated_at,k.title_score,
      ${vector?'coalesce(n.similarity,0)':'0::real'} AS similarity,
      (CASE WHEN strpos(lower(c.content),lower($5))>0 THEN 12 ELSE 0 END)+
      (SELECT count(*)::int FROM unnest($6::text[]) t WHERE strpos(lower(c.content),t)>0) AS body_score
    FROM permitted k JOIN document_chunks c ON c.document_id=k.id
    ${vector?'LEFT JOIN nearest n ON n.document_id=c.document_id AND n.ordinal=c.ordinal':''}
    ${codes.length ? "WHERE regexp_split_to_array(lower(c.content),'[^a-z0-9_-]+') @> $6::text[]" : ''}
  ), scored AS (
    SELECT *, (title_score+body_score>=${minimum} AND (body_score>0 OR ordinal=0)) AS keyword,
      (title_score+body_score+CASE WHEN "customerScope"->>'productId'=$7 THEN 5 ELSE 0 END
      +round(greatest(0,similarity-0.48)*20))::int AS score FROM candidates
  ), best AS (
    SELECT DISTINCT ON ("documentId") * FROM scored
      WHERE keyword ${allowSemantic && vector?'OR similarity>='+threshold:''}
      ORDER BY "documentId",keyword DESC,body_score DESC,similarity DESC,ordinal
  ), hits AS (
    SELECT DISTINCT ON (md5(snippet)) * FROM best ORDER BY md5(snippet),keyword DESC,score DESC,updated_at DESC,"documentId"
  ) SELECT * FROM hits ORDER BY (score+CASE WHEN keyword THEN 2 ELSE 0 END) DESC,similarity DESC,updated_at DESC,"documentId" LIMIT $9 OFFSET $10`,args);
  const bestSimilarity=Math.max(0,...result.map(x=>x.similarity));
  const filtered=result.filter(r=>r.keyword || r.similarity>=bestSimilarity-0.035);
  const conflict=knowledgeConflict(filtered,query);
  const items=filtered.slice(0,limit).map(({updated_at,body_score,title_score,keyword,similarity,...hit})=>
    ({...hit,matchedBy:!keyword?'semantic':body_score?'content':'title'}));
  return {items,conflict,terms,method:vector?'hybrid':configured()?'fallback':'keyword'};
}
