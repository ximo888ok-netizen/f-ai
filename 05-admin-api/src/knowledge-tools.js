import {engine,vectorState,supportsVectors} from './knowledge-vector.js';
import {registerAcceptance} from './knowledge-acceptance.js';
import { execFile } from 'node:child_process';
import { imageSize } from 'image-size';
import { row, rows } from './db.js';
import { ApiError, invalid, object, route, text, uuid, page, paginate, integer, notFound } from './http.js';
import { checkAgentFile, checkAgentText } from './agent-file-policy.js';
import { currentDocument } from './knowledge-retrieval.js';
import { documentVisible } from './knowledge-access-policy.js';

let busy=false;
export async function recognize(bytes){
  const root=process.env.FAI_KB_OCR;
  if(!root)throw new ApiError(503,'OCR_UNAVAILABLE','当前服务尚未启用图片识别。');
  if(busy)throw new ApiError(429,'OCR_BUSY','已有图片正在识别，请稍后重试。');
  try {
    const {type,width,height}=imageSize(bytes);
    if(!['jpg','png'].includes(type)||!width||!height||width*height>6000000||Math.max(width,height)>6000)throw Error();
  } catch{ throw invalid('请选择有效的 JPEG 或 PNG 图片，最多 600 万像素。'); }
  busy=true;
  try{
    const output=await new Promise((resolve,reject)=>{
      const child=execFile('/usr/bin/prlimit',['--as=536870912','--cpu=12','--',root+'/usr/bin/tesseract','stdin','stdout','-l','chi_sim+eng','--psm','6'],
        {env:{LANG:'C.UTF-8',OMP_THREAD_LIMIT:'1',LD_LIBRARY_PATH:root+'/usr/lib/x86_64-linux-gnu',TESSDATA_PREFIX:root+'/usr/share/tesseract-ocr/4.00/tessdata'},
         encoding:'utf8',timeout:15000,killSignal:'SIGKILL',maxBuffer:256000},(e,result)=>e?reject(e):resolve(result));
      child.stdin.on('error',()=>{});
      child.stdin.end(bytes);
    });
    if(!output.trim()||output.length>32000)throw Error();
    return output.trim();
  }catch{throw invalid('无法完整识别，请将文字区域裁清晰后重试。');}
  finally{busy=false;}
}
export function registerKnowledgeTools(app,db) {
  const tags=['Knowledge'];
  registerAcceptance(app,db);
  route(app,'GET','/v1/knowledge/summary',{tags,summary:'Read authorized cloud totals without downloading document text'},async request=>{
    const {workspaceId,accountId,role}=request.context;
    const counts=await row(db,`SELECT count(distinct b.id)::int AS bases,
      (count(d.id) FILTER(WHERE ${currentDocument}))::int AS documents,
      (count(d.id) FILTER(WHERE $3 AND d.publication='pending'))::int AS pending,
      (count(d.id) FILTER(WHERE $3 AND d.expires_at<=now()))::int AS expired
      FROM knowledge_bases b LEFT JOIN documents d ON d.base_id=b.id AND d.workspace_id=b.workspace_id
        AND ${documentVisible('d','$2')}
      WHERE b.workspace_id=$1 AND ($3 OR EXISTS(SELECT 1 FROM knowledge_grants g WHERE g.workspace_id=b.workspace_id AND g.base_id=b.id AND g.account_id=$2))`,
      [workspaceId,accountId,role!=='member']);
    if(role!=='member')counts.week=await row(db,'SELECT coalesce(sum(queries),0)::int AS queries,coalesce(sum(misses),0)::int AS misses,coalesce(sum(conflicts),0)::int AS conflicts FROM knowledge_statistics WHERE workspace_id=$1 AND day>=CURRENT_DATE-6',[workspaceId]);
    counts.retrieval=vectorState();
    if(counts.retrieval==='hybrid' && !await supportsVectors(db))counts.retrieval='fallback';
    const report=await row(db,`SELECT count(*)::int AS total,count(v.document_id)::int AS indexed FROM documents d
      JOIN knowledge_bases b ON d.base_id=b.id AND d.workspace_id=b.workspace_id
      JOIN document_chunks c ON c.document_id=d.id
      LEFT JOIN knowledge_passages v ON v.document_id=c.document_id AND v.ordinal=c.ordinal AND v.workspace_id=d.workspace_id
        AND v.part=0 AND v.engine=$4 AND v.revision=d.revision
      WHERE d.workspace_id=$1 AND ${currentDocument} AND ${documentVisible('d','$2')}
        AND ($3 OR EXISTS(SELECT 1 FROM knowledge_grants g WHERE g.workspace_id=b.workspace_id AND g.base_id=b.id AND g.account_id=$2))`,
      [workspaceId,accountId,role!=='member',engine]);
    return {...counts,indexed:report.indexed,chunks:report.total};
  });
  route(app,'GET','/v1/knowledge/bases/:id/documents/:documentId/versions',{
    manager:true,tags,summary:'List historical revisions or read one before restoring it',params:object({id:uuid,documentId:uuid}),querystring:object({...page.properties,revision:integer(1,2147483647)},[])
  },async request=>{
    const {id,documentId}=request.params;
    const keys=[request.context.workspaceId,id,documentId];
    if(!await row(db,`SELECT id FROM documents d WHERE workspace_id=$1 AND base_id=$2 AND id=$3
      AND ${documentVisible('d','$4')}`,[...keys,request.context.accountId]))throw notFound('Document');
    const items=await rows(db,`SELECT revision,snapshot->>'name' AS name,snapshot->>'updated_at' AS "updatedAt",snapshot->>'publication' AS publication,
      CASE WHEN $3::integer IS NOT NULL THEN snapshot->>'content' END AS content FROM knowledge_versions WHERE workspace_id=$1 AND document_id=$2 AND ($3 IS NULL OR revision=$3)
        AND EXISTS(SELECT 1 FROM documents d WHERE d.workspace_id=$1 AND d.id=$2 AND ${documentVisible('d','$6')})
      ORDER BY revision DESC LIMIT $4 OFFSET $5`,[keys[0],documentId,request.query.revision??null,...paginate(request.query),request.context.accountId]);
    return {items};
  });
  route(app,'POST','/v1/knowledge/recognize',{tags,manager:true,accountRateLimit:6,summary:'Preview OCR on an image, without saving the source',body:object({name:text(255),dataBase64:text(960000)})},async request=>{
    const {workspaceId,accountId}=request.context;
    const {name,dataBase64}=request.body;
    const settings=await row(db,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2',[workspaceId,accountId]);
    try{checkAgentFile(settings?.preferences,name);}catch(e){throw new ApiError(403,'AGENT_FILE_DENIED',e.message);}
    const bytes=Buffer.from(dataBase64,'base64');
    if(!bytes.length||bytes.toString('base64')!==dataBase64)throw invalid('图片数据无效。');
    const value=await recognize(bytes);
    try{checkAgentText(settings?.preferences,value);}catch(e){throw new ApiError(403,'AGENT_SENSITIVE_CONTENT',e.message);}
    return {text:value};
  });
}
