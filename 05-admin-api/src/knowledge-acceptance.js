import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, choice, invalid, notFound, object, route, text, uuid } from './http.js';
import { documentVisible } from './knowledge-access-policy.js';
import { retrieve } from './knowledge-retrieval.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { lockKnowledgeBase } from './knowledge-categories.js';
import { checkAgentText } from './agent-file-policy.js';

const path='/v1/knowledge/bases/:id/acceptance';
const meta={manager:true,tags:['Knowledge'],params:object({id:uuid})};
async function cases(db,request){
  const args=[request.context.workspaceId,request.params.id];
  if(!await row(db,'SELECT 1 FROM knowledge_bases WHERE workspace_id=$1 AND id=$2',args))throw notFound('Knowledge base');
  return rows(db,`SELECT id,question,expectation,document_id AS "documentId",product_id AS "productId"
    FROM knowledge_acceptance_cases a WHERE workspace_id=$1 AND base_id=$2
    AND (document_id IS NULL OR EXISTS (SELECT 1 FROM documents d WHERE d.id=a.document_id AND d.workspace_id=a.workspace_id
      AND ${documentVisible('d','$3')})) ORDER BY created_at,id LIMIT 200`,[...args,request.context.accountId]);
}
export function registerAcceptance(app,db){
  route(app,'GET',path,{...meta,summary:'Read administrator curated retrieval checks'},async request=>({items:await cases(db,request)}));
  route(app,'POST',path,{...meta,summary:'Save a business question with an expected result',
    body:object({question:text(160),expectation:choice('match','empty','conflict'),documentId:uuid,productId:uuid},['question','expectation'])},async (request,reply)=>{
    const {workspaceId,accountId}=request.context;
    const {expectation,documentId,productId}=request.body;
    const question=request.body.question.trim();
    if(!question||!!documentId!==(expectation==='match'))throw invalid('请填写问题并选择匹配的预期结果。');
    try{checkAgentText({},question);}catch{throw invalid('测试问题中禁止包含密钥。');}
    const id=randomUUID(),base=request.params.id;
    await db.transaction(async tx=>{
      await lockKnowledgeBase(tx,workspaceId,base);
      if(documentId&&!await row(tx,`SELECT 1 FROM documents d WHERE workspace_id=$1 AND base_id=$2 AND id=$3 AND ${documentVisible('d','$4')}`,[workspaceId,base,documentId,accountId]))throw notFound('Document');
      if(productId&&!await row(tx,'SELECT 1 FROM studio_products WHERE workspace_id=$1 AND id=$2',[workspaceId,productId]))throw notFound('Product');
      if((await row(tx,'SELECT count(*)::int AS n FROM knowledge_acceptance_cases WHERE workspace_id=$1 AND base_id=$2',[workspaceId,base])).n>=200)throw invalid('每库最多 200 个验收问题。');
      const result=await row(tx,`INSERT INTO knowledge_acceptance_cases(id,workspace_id,base_id,question,expectation,document_id,product_id,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,[id,workspaceId,base,question,expectation,documentId??null,productId??null,accountId]);
      if(!result)throw new ApiError(409,'DUPLICATE_CASE','已保存该商品下的同一问题。');
      await auditWorkspaceResource(tx,request,'knowledge-test.created',id,{baseId:base,expectation});
    });
    reply.code(201);return {id};
  });
  route(app,'DELETE',path+'/:caseId',{...meta,summary:'Remove one test question',params:object({id:uuid,caseId:uuid})},async (request,reply)=>{
    await db.transaction(async tx=>{
      const {id,caseId}=request.params;
      if(!await row(tx,`DELETE FROM knowledge_acceptance_cases a WHERE a.workspace_id=$1 AND a.base_id=$2 AND a.id=$3
        AND (document_id IS NULL OR NOT EXISTS(SELECT 1 FROM documents d WHERE d.id=a.document_id)
        OR EXISTS(SELECT 1 FROM documents d WHERE d.id=a.document_id AND d.workspace_id=a.workspace_id
          AND ${documentVisible('d','$4')})) RETURNING id`,[request.context.workspaceId,id,caseId,request.context.accountId]))throw notFound('Case');
      await auditWorkspaceResource(tx,request,'knowledge-test.deleted',caseId,{baseId:id});
    });
    reply.code(204).send();
  });
  route(app,'POST',path+'/run',{...meta,summary:'Verify real retrieval against expected documents without billing or changing analytics',accountRateLimit:4},async request=>{
    const items=[];
    for(const c of await cases(db,request)){
      const result=await retrieve(db,request.context,{baseIds:[request.params.id],subjectId:c.productId,query:c.question,limit:3});
      const ids=result.items.map(hit=>hit.documentId),rank=ids.indexOf(c.documentId)+1;
      const pass=c.expectation==='match'?rank>0&&!result.conflict:c.expectation==='conflict'?result.conflict:!ids.length&&!result.conflict;
      items.push({id:c.id,pass,rank,conflict:result.conflict,method:result.method,ids});
    }
    return {items,passed:items.filter(i=>i.pass).length,total:items.length};
  });
}
