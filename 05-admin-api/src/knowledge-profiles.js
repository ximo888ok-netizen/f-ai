import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { resolveIndustryPack } from './industry-packs.js';
import { assetIdPattern, validateCreationAssets } from './industry-pack-schema.js';

const root = '/v1/knowledge/profiles';
const tags = ['Knowledge profiles'];
const idParams = object({id:uuid});
const nullableId = {anyOf:[uuid,{type:'null'}]};
const shape = {packId:uuid,subjectId:nullableId,baseId:nullableId,title:text(120),fields:{type:'object',maxProperties:20}};
const columns = `p.id,p.pack_id AS "packId",p.pack_revision AS "packRevision",p.subject_id AS "subjectId",
  p.base_id AS "baseId",p.created_by AS "createdBy",p.title,p.fields,p.revision,p.created_at AS "createdAt",p.updated_at AS "updatedAt"`;
const authorized = `p.workspace_id=$1 AND (p.base_id IS NULL OR EXISTS (
  SELECT 1 FROM knowledge_bases b WHERE b.workspace_id=p.workspace_id AND b.id=p.base_id AND b.purpose IN ('creation','general')
    AND ($3::boolean OR EXISTS (SELECT 1 FROM knowledge_grants g WHERE g.workspace_id=b.workspace_id AND g.base_id=b.id AND g.account_id=$2))))`;
const principal = context => [context.workspaceId,context.accountId,context.role!=='member'];
function fieldError(path,message,code='PROFILE_INVALID') {
  const error = new ApiError(422,code,message);
  error.errors = [{path,message}];
  return error;
}
const controlChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
export function validateProfileFields(definitions,input) {
  const fields = Object.create(null);
  const warnings = [];
  for (const key of Object.keys(input)) {
    if (!definitions.some(field=>field.key===key)) throw fieldError('fields.'+key,'该行业包没有此字段','PROFILE_FIELD_UNKNOWN');
  }
  for (const field of definitions) {
    const {key,type} = field;
    const value = Object.hasOwn(input,key) ? input[key] : undefined;
    const path = 'fields.'+key;
    if (value===undefined || value===null || (typeof value==='string' && !value.trim()) || (type==='list' && Array.isArray(value) && !value.length)) {
      if (field.required) throw fieldError(path,'请填写必填字段','PROFILE_FIELD_REQUIRED');
      continue;
    }
    function normalized(item,itemPath) {
      if (typeof item!=='string' || !item.trim() || controlChars.test(item) || (type!=='textarea' && /[\r\n\t]/.test(item)))
        throw fieldError(itemPath,'字段必须是有效文本');
      const points = [...item.trim()];
      const max = field.maxLength ?? 4000;
      if (points.length>max) warnings.push({path:itemPath,message:'内容已截断至 '+max+' 个字符'});
      return points.slice(0,max).join('');
    }
    if (type==='list') {
      if (!Array.isArray(value)) throw fieldError(path,'请提供文本列表');
      if (value.length>field.max) warnings.push({path,message:'仅保存前 '+field.max+' 项'});
      fields[key] = value.slice(0,field.max).map((v,i)=>normalized(v,path+'['+i+']'));
      continue;
    }
    if (type==='color' && (typeof value!=='string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value))) throw fieldError(path,'颜色须为十六进制色值');
    if (type==='select' && !field.options.includes(value)) throw fieldError(path,'此选项不存在');
    if (type==='image' && (typeof value!=='string' || !assetIdPattern.test(value))) throw fieldError(path,'请选择有效的素材');
    if (['color','select','image'].includes(type)) {
      if ([...value].length>(field.maxLength ?? 4000)) throw fieldError(path,'所选值超出字段长度');
      fields[key] = value;
    } else {
      fields[key] = normalized(value,path);
    }
  }
  return {fields,warnings};
}

export async function readKnowledgeProfile(db,context,id,lock=false) {
  const profile = await row(db,`SELECT ${columns} FROM kb_profiles p WHERE ${authorized} AND p.id=$4`+(lock?' FOR UPDATE OF p':''),
    [...principal(context),id]);
  if (!profile) throw notFound('Knowledge profile');
  return profile;
}
export function listKnowledgeProfiles(db,context,query={}) {
  return rows(db,`SELECT ${columns} FROM kb_profiles p WHERE ${authorized} AND ($4::uuid IS NULL OR p.pack_id=$4)
    AND ($5::uuid IS NULL OR p.subject_id=$5) AND ($6::uuid IS NULL OR p.base_id=$6)
    ORDER BY p.updated_at DESC,p.id LIMIT $7 OFFSET $8`,[...principal(context),query.packId ?? null,query.subjectId ?? null,query.baseId ?? null,...paginate(query)]);
}
export async function checkCreationBase(db,context,id) {
  if (!id) return;
  const base = await row(db,`SELECT b.id FROM knowledge_bases b WHERE b.workspace_id=$1 AND b.id=$4 AND b.purpose IN ('creation','general')
    AND ($3::boolean OR EXISTS (SELECT 1 FROM knowledge_grants g WHERE g.workspace_id=b.workspace_id AND g.base_id=b.id AND g.account_id=$2)) FOR SHARE OF b`,
    [...principal(context),id]);
  if (!base) throw notFound('Creation knowledge base');
}
async function editable(db,context,id) {
  const profile = await readKnowledgeProfile(db,context,id,true);
  if (context.role==='member' && profile.createdBy!==context.accountId) throw new ApiError(403,'FORBIDDEN','仅创建者或管理员可编辑资料卡');
  return profile;
}
async function properties(db,context,body,previous) {
  const packId = body.packId ?? previous.packId;
  const pack = await resolveIndustryPack(db,context,{packId});
  const title = (body.title ?? previous.title).trim();
  if (!title) throw invalid('请填写资料卡名称');
  const baseId = body.baseId===undefined ? previous?.baseId ?? null : body.baseId;
  await checkCreationBase(db,context,baseId);
  const {fields,warnings} = validateProfileFields(pack.definition.knowledge.fields,body.fields ?? previous.fields);
  const refs = pack.definition.knowledge.fields.filter(f=>f.type==='image' && fields[f.key]).map(f=>({id:fields[f.key],path:'fields.'+f.key}));
  await validateCreationAssets(db,context,refs);
  return {values:[pack.id,pack.revision,body.subjectId===undefined ? previous?.subjectId ?? null : body.subjectId,baseId,title,JSON.stringify(fields)],warnings};
}
export function registerKnowledgeProfiles(app,db) {
  route(app,'GET',root,{tags,summary:'List visible industry knowledge profiles',
    querystring:object({...page.properties,packId:uuid,subjectId:uuid,baseId:uuid},[])},
    async ({context,query})=>({items:await listKnowledgeProfiles(db,context,query)}));
  route(app,'GET',root+'/:id',{tags,params:idParams,summary:'Read a visible knowledge profile'},
    ({context,params})=>readKnowledgeProfile(db,context,params.id));
  route(app,'POST',root,{tags,summary:'Create a structured knowledge profile',body:object(shape,['packId','title','fields'])},
    async ({context,body},reply)=>{
      const result = await db.transaction(async tx=>{
        const id = randomUUID();
        const {values,warnings} = await properties(tx,context,body);
        await tx.query(`INSERT INTO kb_profiles(workspace_id,id,created_by,pack_id,pack_revision,subject_id,base_id,title,fields)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[context.workspaceId,id,context.accountId,...values]);
        return {...await readKnowledgeProfile(tx,context,id),warnings};
      });
      return reply.code(201).send(result);
    });
  route(app,'PUT',root+'/:id',{tags,params:idParams,summary:'Update a structured knowledge profile',
    body:object({...shape,revision:integer(1,2147483647)},['revision'])},({context,params,body})=>db.transaction(async tx=>{
    const profile = await editable(tx,context,params.id);
    if (profile.revision!==body.revision) throw new ApiError(409,'PROFILE_REVISION_CONFLICT','资料卡版本已更新，请重新加载');
    const {values,warnings} = await properties(tx,context,body,profile);
    await tx.query(`UPDATE kb_profiles SET pack_id=$3,pack_revision=$4,subject_id=$5,base_id=$6,title=$7,fields=$8::jsonb,
      revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND id=$2`,[context.workspaceId,profile.id,...values]);
    return {...await readKnowledgeProfile(tx,context,profile.id),warnings};
  }));
  route(app,'DELETE',root+'/:id',{tags,params:idParams,summary:'Delete a knowledge profile'},async ({context,params},reply)=>{
    await db.transaction(async tx=>{
      await editable(tx,context,params.id);
      await tx.query('DELETE FROM kb_profiles WHERE workspace_id=$1 AND id=$2',[context.workspaceId,params.id]);
    });
    return reply.code(204).send();
  });
}
