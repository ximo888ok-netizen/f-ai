import { createHash, randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { accessibleProject } from './merchant-projects.js';
import { builtinData, ecommercePackId } from './industry-pack-data.js';
import { maxDefinitionBytes, packInvalid, packKeySchema, validateCreationAssets, validatePackDefinition } from './industry-pack-schema.js';

const root = '/v1/industry-packs';
const tags = ['Industry packs'];
const idParams = object({id:uuid});
const revision = integer(1,2147483647);
const definition = {type:'object'};
const nullableId = {anyOf:[uuid,{type:'null'}]};
const fields = `p.id,p.workspace_id AS "workspaceId",p.pack_key AS "packKey",p.name,p.description,p.locale,
  p.source,p.base_pack_id AS "basePackId",p.base_revision AS "baseRevision",
  (SELECT revision FROM industry_packs WHERE id=p.base_pack_id) AS "baseCurrentRevision",
  p.revision,p.created_at AS "createdAt",p.updated_at AS "updatedAt",p.archived_at AS "archivedAt"`;
const fullFields = fields+',p.definition';
const visible = '(p.workspace_id=$1 OR p.workspace_id IS NULL)';
async function getPack(db,context,id,{archived=false,lock=''}={}) {
  const pack = await row(db,`SELECT ${fullFields} FROM industry_packs p WHERE ${visible} AND p.id=$2
    AND ($3 OR p.archived_at IS NULL) ${lock}`,[context.workspaceId,id,archived]);
  if (!pack) throw new ApiError(404,'PACK_NOT_FOUND','行业包不存在或不可访问');
  return pack;
}
async function defaults(db,context,projectId) {
  if (projectId) await accessibleProject(db,context,projectId);
  return row(db,`SELECT w.industry_pack_id AS "workspacePackId", p.industry_pack_id AS "projectPackId"
    FROM workspaces w LEFT JOIN projects p ON p.workspace_id=w.id AND p.id=$2 WHERE w.id=$1`,[context.workspaceId,projectId ?? null]);
}

export async function resolveIndustryPack(db,context,{packId,projectId,revision:pin}={}) {
  if (packId) {
    if (projectId) await accessibleProject(db,context,projectId);
    const pack = await getPack(db,context,packId,{archived:Boolean(pin)});
    if (!pin || pack.revision===pin) return pack;
    const old = await row(db,'SELECT definition FROM industry_pack_revisions WHERE pack_id=$1 AND revision=$2',[packId,pin]);
    if (!old) throw notFound('Industry pack revision');
    return {...pack,name:old.definition.name,description:old.definition.description ?? '',packKey:old.definition.packKey,
      locale:old.definition.locale ?? 'zh-CN',revision:pin,definition:old.definition};
  }
  if (pin) throw invalid('A pinned revision needs a pack ID');
  const configured = await defaults(db,context,projectId);
  for (const id of new Set([configured.projectPackId,configured.workspacePackId,ecommercePackId].filter(Boolean))) {
    try {
      const pack = await getPack(db,context,id);
      validatePackDefinition(pack.definition,builtinData().catalog);
      return pack;
    } catch (error) {
      if (!['PACK_NOT_FOUND','PACK_INVALID'].includes(error.code)) throw error;
      if (id===ecommercePackId) throw new ApiError(503,'INDUSTRY_UNAVAILABLE','内置行业包不可用');
    }
  }
}
async function checked(db,context,def) {
  validatePackDefinition(def,builtinData().catalog);
  const refs = def.templates.flatMap((t,i)=>t.referenceAssetId ? [{id:t.referenceAssetId,path:'templates['+i+'].referenceAssetId'}] : []);
  await validateCreationAssets(db,context,refs);
  return def;
}
async function insert(db,context,def,{id=randomUUID(),source='workspace',base=null}={}) {
  await checked(db,context,def);
  const inserted = await row(db,`INSERT INTO industry_packs(id,workspace_id,pack_key,name,description,locale,source,
    base_pack_id,base_revision,definition) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id`,
    [id,context.workspaceId,def.packKey,def.name,def.description ?? '',def.locale ?? 'zh-CN',source,base?.id ?? null,base?.revision ?? null,def]);
  if (!inserted) throw new ApiError(409,'PACK_CONFLICT','该行业包标识已被使用');
  await db.query('INSERT INTO industry_pack_revisions(pack_id,revision,definition) VALUES($1,1,$2)',[id,def]);
  return {...await getPack(db,context,id),warnings:[]};
}
async function editable(db,context,id) {
  const current = await getPack(db,context,id,{archived:true,lock:'FOR UPDATE OF p'});
  if (current.source==='builtin') throw new ApiError(403,'BUILTIN_READ_ONLY','请先复制内置行业包');
  return current;
}
function expectRevision(current,number) {
  if (current.revision!==number) throw new ApiError(409,'PACK_REVISION_CONFLICT','行业包版本已更新，请重新加载');
}
async function duplicate(db,context,base,body) {
  const packKey = body.packKey ?? base.packKey.slice(0,54)+'-'+randomUUID().slice(0,8);
  const name = body.name ?? [...base.name].slice(0,55).join('')+' 副本';
  return insert(db,context,{...base.definition,packKey,name},{base,id:body.id});
}
async function recordImport(db,workspace,id,name,digest,packId,errors) {
  await db.query(`INSERT INTO industry_pack_imports(workspace_id,id,pack_id,file_name,sha256,accepted,errors)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,[workspace,id,packId,name,digest,Boolean(packId),JSON.stringify(errors)]);
}
async function importPack(db,context,body) {
  if ((body.content===undefined)===(body.definition===undefined)) throw invalid('Provide JSON content or one definition');
  const raw = body.content ?? JSON.stringify(body.definition);
  const digest = createHash('sha256').update(raw).digest('hex');
  const id = randomUUID();
  const name = body.fileName ?? 'industry-pack.json';
  try {
    if (Buffer.byteLength(raw)>maxDefinitionBytes) throw packInvalid('definition','文件超过 512 KB');
    let def;
    try { def = JSON.parse(raw); } catch { throw packInvalid('definition','无法解析 JSON 文件'); }
    return await db.transaction(async tx=>{
      const pack = await insert(tx,context,def,{source:'imported'});
      await recordImport(tx,context.workspaceId,id,name,digest,pack.id,[]);
      return {...pack,importId:id,sha256:digest};
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    await recordImport(db,context.workspaceId,id,name,digest,null,error.errors ?? [{path:'packKey',message:error.message}]);
    throw error;
  }
}
async function readSelection(db,context,projectId) {
  const value = await defaults(db,context,projectId);
  const pack = await resolveIndustryPack(db,context,{projectId});
  const isLead = projectId && context.role==='member' && await row(db,`SELECT 1 FROM project_members WHERE
    workspace_id=$1 AND project_id=$2 AND account_id=$3 AND is_lead`,[context.workspaceId,projectId,context.accountId]);
  const preferred = value.projectPackId ?? value.workspacePackId;
  return {packId:projectId ? value.projectPackId : value.workspacePackId,effectivePackId:pack.id,pack,
    canEdit:context.role!=='member' || Boolean(isLead),
    warnings:preferred && preferred!==pack.id ? ['所选行业包不可用，已采用可用的默认行业包。'] : []};
}

export function registerIndustryPacks(app,db) {
  route(app,'GET',root,{tags,summary:'List available industry packs',querystring:object({...page.properties,archived:bool,format:choice('compact','full')},[])},
    async ({context,query})=>({items:await rows(db,`SELECT ${query.format==='compact' ? fields : fullFields} FROM industry_packs p WHERE ${visible}
      AND (p.archived_at IS NOT NULL)=$2 ORDER BY (workspace_id IS NULL) DESC,p.pack_key,p.id LIMIT $3 OFFSET $4`,
      [context.workspaceId,query.archived ?? false,...paginate(query)])}));
  route(app,'GET',root+'/:id',{tags,params:idParams,querystring:object({revision},[]),summary:'Read an industry pack or a pinned definition'},
    ({context,params,query})=>query.revision
      ? resolveIndustryPack(db,context,{packId:params.id,revision:query.revision})
      : getPack(db,context,params.id,{archived:true}));
  route(app,'GET',root+'/:id/revisions',{tags,params:idParams,querystring:page,summary:'Read immutable industry pack versions'},
    async ({context,params,query})=>{
      await getPack(db,context,params.id,{archived:true});
      return {items:await rows(db,'SELECT revision,definition,created_at AS "createdAt" FROM industry_pack_revisions WHERE pack_id=$1 ORDER BY revision DESC LIMIT $2 OFFSET $3',
        [params.id,...paginate(query)])};
    });
  route(app,'POST',root,{tags,manager:true,summary:'Create an industry pack',body:object({id:uuid,packKey:packKeySchema,
    name:text(60),description:text(200,0),basePackId:nullableId,definition},[])},async ({context,body},reply)=>{
    const result = await db.transaction(async tx=>{
      const base = body.basePackId ? await getPack(tx,context,body.basePackId,{lock:'FOR SHARE OF p'}) : null;
      if (!body.definition && base) return duplicate(tx,context,base,body);
      if (!body.definition) throw packInvalid('definition','缺少行业包定义');
      const def = {...body.definition};
      for (const key of ['packKey','name','description']) if (body[key]!==undefined) def[key]=body[key];
      return insert(tx,context,def,{id:body.id,base});
    });
    return reply.code(201).send(result);
  });
  route(app,'POST',root+'/:id/duplicate',{tags,manager:true,params:idParams,summary:'Copy an industry pack',
    body:object({id:uuid,packKey:packKeySchema,name:text(60)},[])},async ({context,body,params},reply)=>{
    const result = await db.transaction(async tx=>duplicate(tx,context,await getPack(tx,context,params.id,{lock:'FOR SHARE OF p'}),body ?? {}));
    return reply.code(201).send(result);
  });
  route(app,'POST',root+'/import',{tags,manager:true,summary:'Import and audit an industry pack JSON file',
    body:object({fileName:text(255),content:{type:'string'},definition},[])},async ({context,body},reply)=>
    reply.code(201).send(await importPack(db,context,body)));
  route(app,'GET',root+'/imports',{tags,manager:true,querystring:page,summary:'List workspace industry pack imports'},
    async ({context,query})=>({items:await rows(db,`SELECT id,pack_id AS "packId",file_name AS "fileName",sha256,accepted,errors,
      created_at AS "createdAt" FROM industry_pack_imports WHERE workspace_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3`,
      [context.workspaceId,...paginate(query)])}));
  route(app,'PATCH',root+'/:id',{tags,manager:true,params:idParams,summary:'Edit or archive an industry pack',
    body:object({revision,definition,archived:bool},['revision'])},({context,params,body})=>db.transaction(async tx=>{
    const pack = await editable(tx,context,params.id);
    expectRevision(pack,body.revision);
    if (!body.definition && body.archived===undefined) throw invalid('Provide a definition or archive state');
    const def = body.definition ? await checked(tx,context,body.definition) : pack.definition;
    try {
      await tx.query(`UPDATE industry_packs SET revision=revision+1,definition=$2,pack_key=$3,name=$4,description=$5,locale=$6,
        archived_at=CASE WHEN $7 THEN COALESCE(archived_at,now()) ELSE NULL END,updated_at=now() WHERE id=$1`,
        [pack.id,def,def.packKey,def.name,def.description ?? '',def.locale ?? 'zh-CN',body.archived ?? Boolean(pack.archivedAt)]);
    } catch (error) {
      if (error.code==='23505') throw new ApiError(409,'PACK_CONFLICT','该行业包标识已被使用');
      throw error;
    }
    await tx.query('INSERT INTO industry_pack_revisions(pack_id,revision,definition) VALUES($1,$2,$3)',[pack.id,pack.revision+1,def]);
    return getPack(tx,context,pack.id,{archived:true});
  }));
  route(app,'DELETE',root+'/:id',{tags,manager:true,params:idParams,summary:'Delete an unreferenced industry pack'},
    async ({context,params},reply)=>{
      try {
        await db.transaction(async tx=>{
          const pack = await editable(tx,context,params.id);
          await tx.query('DELETE FROM industry_packs WHERE id=$1',[pack.id]);
        });
      } catch (error) {
        if (error.code==='23503') throw new ApiError(409,'PACK_IN_USE','资料卡或生成记录已引用此包，可以归档');
        throw error;
      }
      return reply.code(204).send();
    });
  for (const [url,project] of [['/v1/workspace/industry',false],['/v1/projects/:id/industry',true]]) {
    const options = {tags,...(project ? {params:idParams} : {})};
    route(app,'GET',url,{...options,summary:'Read the selected and effective industry pack'},
      ({context,params})=>readSelection(db,context,params.id));
    route(app,'PUT',url,{...options,manager:!project,summary:'Set or clear an industry pack selection',body:object({packId:nullableId})},
      ({context,params,body})=>db.transaction(async tx=>{
        if (project) await accessibleProject(tx,context,params.id,true,true);
        if (project && context.role==='member' && !await row(tx,`SELECT 1 FROM project_members WHERE
          workspace_id=$1 AND project_id=$2 AND account_id=$3 AND is_lead FOR SHARE`,[context.workspaceId,params.id,context.accountId]))
          throw new ApiError(403,'FORBIDDEN','需要项目负责人或工作区管理员权限');
        if (body.packId) await getPack(tx,context,body.packId,{lock:'FOR SHARE OF p'});
        if (project) await tx.query('UPDATE projects SET industry_pack_id=$3 WHERE workspace_id=$1 AND id=$2',[context.workspaceId,params.id,body.packId]);
        else await tx.query('UPDATE workspaces SET industry_pack_id=$2 WHERE id=$1',[context.workspaceId,body.packId]);
        return readSelection(tx,context,params.id);
      }));
  }
}
