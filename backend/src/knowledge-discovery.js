import { rows } from './db.js';
import { documentVisible } from './knowledge-access-policy.js';
import { currentDocument } from './knowledge-retrieval.js';
import { imageFingerprint } from './knowledge-ingest.js';
import { invalid, route, object, array, uuid, integer, text } from './http.js';
import { searchTerms } from './customer-answer.js';

const root='/v1/knowledge/';
const scope={baseIds:array(uuid,20,1),productId:uuid};
const visible=`d.workspace_id=$1 AND ${currentDocument} AND ${documentVisible('d','$2')}
  AND ($3::uuid[] IS NULL OR d.base_id=ANY($3)) AND
  ($4::text IS NULL OR d.customer_scope->>'productId' IS NULL OR d.customer_scope->>'productId'=$4)`;
function args(request) {
  return [request.context.workspaceId,request.context.accountId,request.body.baseIds??null,request.body.productId?.toLowerCase()??null];
}

// Build the topic index on demand from exactly the currently authorized documents.
// The graph contains only explicit category/product relationships and shared terms.
export function topicMap(docs) {
  const nodes=new Map(),edges=[],topics=new Map();
  for(const doc of docs){
    const {id,name,category,product,excerpt,revision}=doc;
    nodes.set(id,{id,type:'document',name,revision});
    const terms=new Set(searchTerms(name));
    const labels=[category&&['category',category],product&&['product',product],...[...terms].map(t=>['keyword',t])].filter(Boolean);
    for(const [type,label] of labels){
      const target=type+':'+label;
      nodes.set(target,{id:target,type,name:label});
      edges.push({from:id,to:target,relation:type});
    }
    const topic=category||'未分类';
    if(!topics.has(topic))topics.set(topic,[]);
    topics.get(topic).push({documentId:id,revision,name,ordinal:0,excerpt});
  }
  const wiki=[...topics].map(([title,items])=>({title,items}));
  return {nodes:[...nodes.values()],edges,wiki};
}

export function registerDiscovery(app,db){
  route(app,'POST',root+'topics',{tags:['Knowledge'],summary:'Topic pages, graph and maintenance suggestions from visible documents',
    body:object({...scope,offset:integer(0,100000)},[]),accountRateLimit:20},async request=>{
    const docs=await rows(db,`SELECT d.id,d.name,d.category,d.revision,d.customer_scope->>'productId' AS product,
      left(c.content,240) AS excerpt,d.expires_at IS NOT NULL AND d.expires_at<=now()+interval '7 days' AS expiring
      FROM documents d JOIN document_chunks c ON d.id=c.document_id AND c.ordinal=0
      WHERE ${visible} ORDER BY d.id LIMIT 101 OFFSET $5`,[...args(request),request.body.offset??0]);
    const items=docs.slice(0,100);
    const suggestions=items.flatMap(d=>[...(d.expiring?[{documentId:d.id,reason:'expires_soon'}]:[]),
      ...(!d.category?[{documentId:d.id,reason:'uncategorized'}]:[])]);
    return {...topicMap(items),suggestions,more:docs.length>100};
  });
  route(app,'POST',root+'similar-images',{tags:['Knowledge'],summary:'Locate visually similar published images by local difference hash',
    body:object({...scope,dataBase64:text(960000),maxDistance:integer(0,16)},['dataBase64']),accountRateLimit:8},async request=>{
    const {dataBase64,maxDistance=8}=request.body;
    const bytes=Buffer.from(dataBase64,'base64');
    if(bytes.toString('base64')!==dataBase64)throw invalid('请上传有效图片。');
    let hash;
    try{hash=await imageFingerprint(bytes);}catch{throw invalid('请检查图片格式与尺寸。');}
    const candidates=await rows(db,`SELECT d.id AS "documentId",d.revision,d.name,c.ordinal,c.source->>'imageHash' AS hash
      FROM documents d JOIN document_chunks c ON c.document_id=d.id
      WHERE ${visible} AND c.source ? 'imageHash' ORDER BY d.id,c.ordinal LIMIT 5001`,args(request));
    const items=candidates.slice(0,5000).map(({hash:other,...hit})=>{
      let diff=BigInt('0x'+hash)^BigInt('0x'+other),distance=0;
      while(diff){diff&=diff-1n;distance++;}
      return {...hit,distance};
    }).filter(i=>i.distance<=maxDistance).sort((a,b)=>a.distance-b.distance).slice(0,20);
    return {items,truncated:candidates.length>5000,method:'dhash'};
  });

  route(app,'GET',root+'documents/:id/passages',{tags:['Knowledge'],summary:'Open visible passages at the cited revision',
    params:object({id:uuid}),querystring:object({revision:integer(1,2147483647),ordinal:integer(0,4999),limit:integer(1,25)},['revision'])},
    async request=>({items:await rows(db,`SELECT d.id AS "documentId",d.revision,c.ordinal,c.content,c.source-'imageHash' AS source
      FROM documents d JOIN document_chunks c ON d.id=c.document_id
      WHERE d.workspace_id=$1 AND d.id=$3 AND d.revision=$4 AND c.ordinal>=$5 AND ${currentDocument}
        AND ${documentVisible('d','$2')} ORDER BY c.ordinal LIMIT $6`,[request.context.workspaceId,request.context.accountId,
        request.params.id,request.query.revision,request.query.ordinal??0,request.query.limit??1])}));
}
