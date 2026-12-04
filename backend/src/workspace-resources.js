import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { accessibleBase } from './workspace.js';
import { ApiError, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';

const root = '/v1/resources';
const options = { tags: ['Workspace resources'] };
const params = object({ id: uuid });
const limit = 8 * 1024 * 1024;
const formats = ['docx','xlsx','pptx','md','html','csv'];
const accessible = 'r.workspace_id=$1 AND (r.account_id=$2 OR r.shared)';
const fields = `r.id,r.name,r.kind,r.format,r.url,r.shared,r.revision,
  CASE WHEN r.account_id=$2 THEN r.parent_id END AS "parentId",
  r.account_id=$2 AS owned,a.display_name AS "ownerName",
  r.created_at AS "createdAt",r.updated_at AS "updatedAt",octet_length(r.data) AS "sizeBytes",
  coalesce(m.favorite,false) AS favorite,m.opened_at AS "openedAt"`;
const source = `FROM workspace_resources r JOIN accounts a ON a.id=r.account_id
  LEFT JOIN workspace_resource_marks m ON m.workspace_id=r.workspace_id AND m.account_id=$2 AND m.resource_id=r.id`;
const scope = request => [request.context.workspaceId, request.context.accountId];

async function reserveStorage(tx, workspace, difference, creating=false) {
  const usage=await row(tx,'SELECT count(*)::int AS entries,coalesce(sum(octet_length(data)),0) AS bytes FROM workspace_resources WHERE workspace_id=$1',[workspace]);
  if ((creating && usage.entries>=10000) || Number(usage.bytes)+difference>1024**3) {
    throw new ApiError(413,'RESOURCE_QUOTA','资料存储空间不足。');
  }
}

function validName(value) {
  const name = value.trim();
  if (!name || /[\u0000-\u001f/\\]/.test(name)) throw invalid('名称不能为空，也不能包含路径分隔符。');
  return name;
}

function parseLink(value) {
  let url;
  try { url = new URL(value); } catch { throw invalid('请输入完整的网址。'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw invalid('请输入不含凭据的网页地址。');
  return url.href;
}

async function fileData(body, name) {
  if (body.template) {
    if (body.dataBase64 !== undefined) throw invalid('请选择新建或上传其中一项。');
    if (['docx','xlsx','pptx'].includes(body.template)) {
      return readFile(new URL('./document-templates/blank.' + body.template, import.meta.url));
    }
    if (body.template === 'html') return Buffer.from('<!doctype html>\n<html lang="zh-CN"><meta charset="utf-8"><title>新网页</title><body></body></html>\n');
    return Buffer.from(body.template === 'md' ? '# ' + name.replace(/\.md$/i, '') + '\n' : '\uFEFF');
  }
  if (body.dataBase64 === undefined) throw invalid('请选择要上传的文件。');
  const bytes = Buffer.from(body.dataBase64, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== body.dataBase64) throw invalid('文件超过 8 MiB 或编码无效。');
  return bytes;
}

async function lookup(db, request, lock = '') {
  const record = await row(db, 'SELECT ' + fields + ' ' + source + ' WHERE ' + accessible + ' AND r.id=$3 ' + lock,
    [...scope(request), request.params.id]);
  if (!record) throw notFound('Resource');
  return record;
}

export function registerWorkspaceResources(app, db) {
  route(app,'GET','/v1/resources/knowledge-bookmarks',{...options,summary:'List favorite knowledge bases still visible to this member'},async request=>({
    items:await rows(db,`SELECT b.id,b.name FROM workspace_knowledge_bookmarks m JOIN knowledge_bases b ON b.id=m.base_id AND b.workspace_id=m.workspace_id
      WHERE m.workspace_id=$1 AND m.account_id=$2 AND ($3::boolean OR EXISTS(SELECT 1 FROM knowledge_grants g WHERE g.base_id=b.id AND g.account_id=$2)) ORDER BY b.name,b.id`,
    [...scope(request),request.context.role!=='member']),
  }));
  route(app,'PUT','/v1/resources/knowledge-bookmarks/:id',{...options,params,summary:'Set a personal bookmark for a knowledge base',
    body:object({favorite:bool})},async(request,reply)=>{
    await db.transaction(async tx=>{
      await accessibleBase(tx,request.context,request.params.id);
      const args=[...scope(request),request.params.id];
      if(request.body.favorite)await tx.query('INSERT INTO workspace_knowledge_bookmarks(workspace_id,account_id,base_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',args);
      else await tx.query('DELETE FROM workspace_knowledge_bookmarks WHERE workspace_id=$1 AND account_id=$2 AND base_id=$3',args);
    });reply.code(204).send();
  });
  route(app,'GET',root,{...options,summary:'List authorized resources, folders and personal marks',
    querystring:object({...page.properties,view:choice('mine','recent','shared','favorites'),parentId:uuid,q:text(160,0),
      type:text(30),order:choice('name','recent')},[])}, async request => {
    const {view='mine',parentId,q,type,order} = request.query;
    const where = {mine:'r.account_id=$2',recent:'m.opened_at IS NOT NULL',shared:'r.shared AND r.account_id<>$2',favorites:'m.favorite'}[view];
    const sorting = order==='name' ? 'lower(r.name)' : view==='recent' ? 'm.opened_at DESC' : 'r.updated_at DESC';
    return {items:await rows(db,`SELECT ${fields} ${source} WHERE ${accessible} AND ${where}
      AND ($3::uuid IS NULL OR r.parent_id=$3)
      AND ($4::boolean OR r.parent_id IS NULL)
      AND strpos(lower(r.name),lower($5))>0 AND ($6::text IS NULL OR r.format=$6 OR r.kind=$6)
      ORDER BY ${sorting},r.id LIMIT $7 OFFSET $8`,
    [...scope(request),parentId??null,Boolean(parentId || view!=='mine' || q?.trim() || type),q?.trim()??'',type??null,...paginate(request.query)])};
  });
  route(app,'POST',root,{...options,accountRateLimit:30,summary:'Create a private resource in the current workspace',
    body:object({id:uuid,name:text(200),kind:choice('folder','link','file'),parentId:uuid,url:text(2048),
      template:choice(...formats),dataBase64:text(Math.ceil(limit/3)*4,0)},['name','kind'])},async(request,reply)=>{
    const b=request.body;
    let name=validName(b.name);
    if ((b.kind==='link')!==Boolean(b.url) || (b.kind!=='file' && (b.template || b.dataBase64!==undefined))) throw invalid('资料类型与内容不一致。');
    if (b.template && !name.toLowerCase().endsWith('.'+b.template)) name+='.'+b.template;
    const data=b.kind==='file'?await fileData(b,name):null;
    const url=b.kind==='link'?parseLink(b.url):null;
    const format=b.kind==='file'?(/\.([a-z\d]{1,16})$/i.exec(name)?.[1]??'other').toLowerCase():'';
    const id=b.id??randomUUID();
    const created=await db.transaction(async tx=>{
      await tx.query('SELECT id FROM workspaces WHERE id=$1 FOR NO KEY UPDATE',[request.context.workspaceId]);
      if(b.id){
        const prior=await row(tx,`SELECT name=$4 AND kind=$5 AND parent_id IS NOT DISTINCT FROM $6::uuid
          AND url IS NOT DISTINCT FROM $7::text AND data IS NOT DISTINCT FROM $8::bytea AS matches
          FROM workspace_resources WHERE workspace_id=$1 AND account_id=$2 AND id=$3`,[...scope(request),id,name,b.kind,b.parentId??null,url,data]);
        if(prior?.matches)return false;
        if(prior)throw new ApiError(409,'RESOURCE_CHANGED','相同请求标识对应的资料内容已改变。');
      }
      if (b.parentId && !await row(tx,`SELECT id FROM workspace_resources WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND kind='folder' FOR SHARE`,[...scope(request),b.parentId])) throw notFound('Folder');
      await reserveStorage(tx,request.context.workspaceId,data?.length??0,true);
      await tx.query(`INSERT INTO workspace_resources(id,workspace_id,account_id,parent_id,name,kind,format,url,data)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,...scope(request),b.parentId??null,name,b.kind,format,url,data]);
      return true;
    });
    reply.code(created?201:200); return {id};
  });
  route(app,'GET',root+'/:id',{...options,params,summary:'Read resource metadata'},request=>lookup(db,request));
  route(app,'GET',root+'/:id/content',{...options,params,summary:'Download an authorized file'},async(request,reply)=>{
    const file=await row(db,`SELECT r.name,r.data FROM workspace_resources r WHERE ${accessible} AND r.id=$3 AND r.kind='file'`,[...scope(request),request.params.id]);
    if(!file)throw notFound('File');
    return reply.header('cache-control','private, no-store').header('x-content-type-options','nosniff')
      .header('content-disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/'/g,'%27'))
      .type('application/octet-stream').send(Buffer.from(file.data));
  });
  route(app,'PUT',root+'/:id/mark',{...options,params,summary:'Remember a visit or change a personal favorite',
    body:{...object({favorite:bool,opened:{const:true,type:'boolean'}},[]),minProperties:1}},async(request,reply)=>{
    await db.transaction(async tx=>{
      await lookup(tx,request,'FOR SHARE OF r');
      await tx.query(`INSERT INTO workspace_resource_marks(workspace_id,account_id,resource_id,favorite,opened_at)
        VALUES($1,$2,$3,coalesce($4,false),CASE WHEN $5 THEN now() END)
        ON CONFLICT(workspace_id,account_id,resource_id) DO UPDATE SET favorite=coalesce($4,workspace_resource_marks.favorite),
        opened_at=coalesce(excluded.opened_at,workspace_resource_marks.opened_at)`,[...scope(request),request.params.id,request.body.favorite??null,!!request.body.opened]);
    }); reply.code(204).send();
  });
  route(app,'PATCH',root+'/:id',{...options,params,summary:'Rename a resource, save text or change workspace sharing',
    body:{...object({revision:integer(1,2147483646),name:text(200),shared:bool,content:text(200000,0),dataBase64:text(Math.ceil(limit/3)*4,0)},['revision']),minProperties:2}},async(request,reply)=>{
    await db.transaction(async tx=>{
      await tx.query('SELECT id FROM workspaces WHERE id=$1 FOR NO KEY UPDATE',[request.context.workspaceId]);
      const current=await lookup(tx,request,'FOR UPDATE OF r');
      if(!current.owned)throw notFound('Resource');
      const {name,shared,content,revision}=request.body;
      if(current.revision!==revision)throw new ApiError(409,'RESOURCE_CHANGED','资料已有更新，请重新打开。');
      if(current.kind==='folder' && shared)throw invalid('请选择需要共享的文件或链接。');
      if(content!==undefined && !['md','csv','html','txt'].includes(current.format))throw invalid('此类型不支持文本编辑。');
      let bytes=content===undefined?null:Buffer.from(content);
      if(request.body.dataBase64!==undefined){
        if(current.kind!=='file' || content!==undefined)throw invalid('请选择文件版本或正文。');
        bytes=await fileData(request.body,current.name);
      }
      if(bytes && bytes.length>current.sizeBytes)await reserveStorage(tx,request.context.workspaceId,bytes.length-current.sizeBytes);
      const title=name===undefined?null:validName(name);
      if(title && current.kind==='file' && current.format!=='other' && !title.toLowerCase().endsWith('.'+current.format))throw invalid('重命名时请保留文件扩展名。');
      await tx.query(`UPDATE workspace_resources SET name=coalesce($4,name),shared=coalesce($5,shared),
        data=coalesce($6,data),revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND account_id=$2 AND id=$3`,
      [...scope(request),current.id,title,shared??null,bytes]);
    });reply.code(204).send();
  });
  route(app,'DELETE',root+'/:id',{...options,params,summary:'Remove an owned file, link or empty folder'},async(request,reply)=>{
    await db.transaction(async tx=>{
      const current=await lookup(tx,request,'FOR UPDATE OF r');
      if(!current.owned)throw notFound('Resource');
      if(current.kind==='folder' && await row(tx,'SELECT id FROM workspace_resources WHERE workspace_id=$1 AND parent_id=$2 LIMIT 1',[request.context.workspaceId,current.id]))throw new ApiError(409,'FOLDER_NOT_EMPTY','请先移除文件夹内的资料。');
      await tx.query('DELETE FROM workspace_resources WHERE workspace_id=$1 AND account_id=$2 AND id=$3',[...scope(request),current.id]);
    }); reply.code(204).send();
  });
}
