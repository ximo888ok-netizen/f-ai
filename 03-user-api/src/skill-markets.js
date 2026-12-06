import { zipSync, strToU8 } from 'fflate';
import { row, rows } from './db.js';
import { ApiError, array, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { readSkillPackage } from './skill-package.js';
import { syncSourceSkills } from './workspace-library.js';
import { auditWorkspaceResource } from './merchant-audit.js';

const root='/v1/skill-markets';
const tags=['Skill markets'];
const kinds=choice('folder','zip');
const revision=integer(1,2147483646);
const params=object({id:uuid});
const record={id:uuid,name:text(100),kind:kinds,revision,count:integer(1,16),updatedAt:{type:'string',format:'date-time'}};
const declaration=object({name:text(100),description:text(500,0),instructions:text(2000)});
const fields='id,name,kind,revision,jsonb_array_length(definitions) AS count,updated_at AS "updatedAt"';
const scope='workspace_id=$1 AND id=$2';
const conflict=message=>new ApiError(409,'SKILL_MARKET_CONFLICT',message);
const args=request=>[request.context.workspaceId,request.params.id];

function definitions({kind,files}) {
  if (kind==='zip' && files.length!==1) throw invalid('每个来源请选择一个 ZIP。');
  if (files.reduce((size,file)=>size+file.length,0)>349568) throw invalid('单个来源最多 256 KiB。');
  const entries=files.flatMap(dataBase64=>readSkillPackage({format:kind==='zip'?'zip':'markdown',dataBase64}));
  if (new Set(entries.map(e=>e.name.toLowerCase())).size!==entries.length) throw invalid('同一来源的技能名称必须唯一。');
  return entries.map(({name,description,instructions})=>({name,description,instructions}));
}

function packageFor(entries) {
  const archive={};
  entries.forEach((skill,index)=>{
    const markdown=['---','name: '+JSON.stringify(skill.name),'description: '+JSON.stringify(skill.description),
      '---',skill.instructions,''].join('\n');
    archive['skill-'+(index+1)+'/SKILL.md']=strToU8(markdown);
  });
  return {format:'zip',dataBase64:Buffer.from(zipSync(archive)).toString('base64')};
}

export function registerSkillMarkets(app,db) {
  route(app,'GET',root,{tags,summary:'List saved skill package sources in the current workspace',querystring:page,
    response:{200:object({items:array(object(record),100)})}},
  async request=>({items:await rows(db,`SELECT ${fields} FROM workspace_skill_markets WHERE workspace_id=$1
    ORDER BY updated_at DESC,id LIMIT $2 OFFSET $3`,[request.context.workspaceId,...paginate(request.query)])}));

  route(app,'GET',root+'/:id',{tags,params,summary:'Preview declarations saved in a package source',
    response:{200:object({...record,items:array(declaration,16,1)})}},async request=>{
    const source=await row(db,`SELECT ${fields},definitions AS items FROM workspace_skill_markets WHERE ${scope}`,args(request));
    if (!source) throw notFound('Skill source');
    return source;
  });

  route(app,'PUT',root+'/:id',{tags,params,manager:true,accountRateLimit:20,summary:'Save or refresh a local package source',
    body:object({revision:integer(0,2147483646),name:text(100),kind:kinds,files:array(text(349528),16,1)}),
    response:{200:object(record),201:object(record)}},async(request,reply)=>{
    const {revision:expected,kind}=request.body,name=request.body.name.trim();
    if (!name) throw invalid('请输入市场源名称。');
    const entries=definitions(request.body), params=args(request), encoded=JSON.stringify(entries);
    return db.transaction(async tx=>{
      await row(tx,'SELECT id FROM workspaces WHERE id=$1 FOR UPDATE',[request.context.workspaceId]);
      const existing=await row(tx,`SELECT ${fields},definitions=$3::jsonb AS same FROM workspace_skill_markets
        WHERE ${scope} FOR UPDATE`,[...params,encoded]);
      if (existing && existing.name===name && existing.kind===kind && existing.same &&
          (expected===existing.revision || expected+1===existing.revision)) return existing;
      if ((existing?.revision??0)!==expected) throw conflict('来源已更新或已移除，请重新读取。');
      if (await row(tx,'SELECT id FROM workspace_skill_markets WHERE workspace_id=$1 AND id<>$2 AND lower(name)=lower($3)',[...params,name])) {
        throw conflict('当前工作区已有同名来源。');
      }
      if (!existing && (await row(tx,'SELECT count(*)::int AS count FROM workspace_skill_markets WHERE workspace_id=$1',[params[0]])).count>=32) {
        throw conflict('每个工作区最多保存 32 个技能来源。');
      }
      const saved=await row(tx,`INSERT INTO workspace_skill_markets(workspace_id,id,name,kind,definitions)
        VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(workspace_id,id)
        DO UPDATE SET name=excluded.name,kind=excluded.kind,definitions=excluded.definitions,
          revision=workspace_skill_markets.revision+1,updated_at=now() RETURNING ${fields}`,[...params,name,kind,encoded]);
      await auditWorkspaceResource(tx,request,existing?'skill-market.refreshed':'skill-market.added',saved.id,{count:saved.count,revision:saved.revision});
      await syncSourceSkills(tx,request,saved.id,entries);
      if (!existing) reply.code(201);
      return saved;
    });
  });

  route(app,'POST',root+'/:id/package',{tags,params,manager:true,accountRateLimit:30,
    summary:'Prepare selected skill declarations for the workspace library import',
    body:object({revision,indices:{...array(integer(0,15),16,1),uniqueItems:true}}),
    response:{200:object({format:choice('zip'),dataBase64:text(349528)})}},async request=>{
    const source=await row(db,`SELECT definitions,revision FROM workspace_skill_markets WHERE ${scope}`,args(request));
    if (!source) throw notFound('Skill source');
    if (source.revision!==request.body.revision) throw conflict('来源已更新，请重新预览后选择。');
    const selected=request.body.indices.map(i=>source.definitions[i]);
    if (selected.some(skill=>!skill)) throw invalid('选择了不存在的技能。');
    return packageFor(selected);
  });

  route(app,'DELETE',root+'/:id',{tags,params,manager:true,summary:'Remove a saved skill package source',
    querystring:object({revision}),response:{204:{type:'null'}}},async(request,reply)=>{
    await db.transaction(async tx=>{
      await row(tx,'SELECT id FROM workspaces WHERE id=$1 FOR UPDATE',[request.context.workspaceId]);
      const existing=await row(tx,`SELECT revision FROM workspace_skill_markets WHERE ${scope} FOR UPDATE`,args(request));
      if (!existing) throw notFound('Skill source');
      if (existing.revision!==request.query.revision) throw conflict('来源已更新，请重新确认移除。');
      await tx.query(`DELETE FROM workspace_skill_markets WHERE ${scope}`,args(request));
      await auditWorkspaceResource(tx,request,'skill-market.removed',request.params.id,{revision:existing.revision});
    });
    return reply.code(204).send();
  });
}
