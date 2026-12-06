import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { builtinEntries } from './library-defaults.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { maxChatMessages } from './catalog.js';
import { chatText } from './model-chat.js';
import { readSkillPackage } from './skill-package.js';

const root = '/v1/library';
const tags = ['Expert and skill library'];
const kinds = ['skill','expert','team'];
const idParams = object({ id: uuid });
const revision = integer(1, 2147483646);
const relatedIds = { ...array(uuid, 6), uniqueItems: true };
const skillActions = ['copy-review','sku-review','model-chat'];
const definition = { name: text(100), description: text(500,0), instructions: text(2000), relatedIds };
const skillAction = { anyOf:[choice(...skillActions),{type:'null'}] };
const record = object({ ...definition, skillAction, id: uuid, kind: choice(...kinds), builtin: bool, enabled: bool, createdBy:{anyOf:[uuid,{type:'null'}]},
  revision, updatedAt: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] } });
const columns = 'id, kind, name, description, instructions, related_ids AS "relatedIds", skill_action AS "skillAction", enabled, revision, updated_at AS "updatedAt", false AS builtin, created_by AS "createdBy"';
const limit = 200;
const conflict = message => new ApiError(409, 'LIBRARY_CONFLICT', message);

async function libraryEntries(db, workspace) {
  const custom = await rows(db, 'SELECT ' + columns + ' FROM workspace_library_entries WHERE workspace_id=$1 ORDER BY updated_at DESC,id', [workspace]);
  const states = await rows(db, 'SELECT entry_id, enabled FROM workspace_library_builtin_state WHERE workspace_id=$1', [workspace]);
  const enabled = new Map(states.map(state => [state.entry_id, state.enabled]));
  return [...builtinEntries.map(entry => ({
    skillAction:null, ...entry, builtin: true, enabled: enabled.get(entry.id) ?? true, revision: 1, updatedAt: null, createdBy:null,
  })), ...custom];
}

function findEntry(entries, id) {
  const entry = entries.find(record => record.id === id.toLowerCase());
  if (!entry) throw notFound('Library entry');
  return entry;
}

export async function executableSkill(db,workspace,id,revision) {
  const entry=findEntry(await libraryEntries(db,workspace),id);
  if (entry.kind!=='skill') throw new ApiError(422,'SKILL_REQUIRED','Select a skill');
  if (!entry.enabled) throw new ApiError(409,'LIBRARY_DISABLED','The selected skill is disabled');
  if (entry.revision!==revision) throw conflict('The skill changed; reload it before executing');
  return entry;
}

function validateDefinition(kind, body, entries, current) {
  const action=body.skillAction===undefined?current?.skillAction ?? null:body.skillAction;
  if (kind!=='skill' && action!==null) throw invalid('Execution actions are only supported for skills');
  const name = body.name.trim();
  const instructions = body.instructions.trim();
  if (!name || !instructions) throw invalid('Name and instructions cannot be blank');
  const relations = body.relatedIds.map(value => value.toLowerCase());
  if (new Set(relations).size !== relations.length) throw invalid('Related entries must be unique');
  if (kind === 'skill' && relations.length) throw invalid('Skills cannot reference other entries');
  if (kind === 'team' && !relations.length) throw invalid('An expert team must include at least one expert');
  for (const value of relations) {
    const related = findEntry(entries, value);
    if (related.kind !== (kind === 'team' ? 'expert' : 'skill')) throw invalid('Invalid related entry type');
  }
  if (entries.some(entry => entry.id !== current?.id && entry.kind === kind && entry.name.toLowerCase() === name.toLowerCase())) {
    throw conflict('An entry of this type already has that name');
  }
  return [name, body.description.trim(), instructions, relations, action];
}

async function updateLibrary(db, workspace, action) {
  return db.transaction(async tx => {
    await row(tx, 'SELECT id FROM workspaces WHERE id=$1 FOR UPDATE', [workspace]);
    return action(tx, await libraryEntries(tx, workspace));
  });
}

export async function guidedMessages(db, workspace, ids, messages) {
  const entries = await libraryEntries(db, workspace);
  const guidance = new Map();
  function select(id) {
    if (guidance.has(id.toLowerCase())) return;
    const entry = findEntry(entries, id);
    if (!entry.enabled) throw new ApiError(409, 'LIBRARY_DISABLED', 'A selected expert or skill is disabled');
    guidance.set(entry.id, entry);
    for (const related of entry.relatedIds) select(related);
  }
  for (const id of ids) select(id);
  const instructions = [...guidance.values()].map(entry => entry.name + ':\n' + entry.instructions).join('\n\n');
  const [first, ...rest] = messages;
  const hasSystem = first.role === 'system';
  const content = instructions + (hasSystem ? '\n\n' + chatText(first.content) : '');
  if (Array.from(content).length > 8000 || (!hasSystem && messages.length === maxChatMessages)) {
    throw invalid('Combined guidance and chat messages exceed the conversation limit');
  }
  return [{ role: 'system', content }, ...(hasSystem ? rest : messages)];
}

async function setState(tx, request, entry, enabled) {
  const workspace=request.context.workspaceId;
  if (entry.enabled === enabled) return entry;
  let updated;
  if (entry.builtin) {
    await tx.query(`INSERT INTO workspace_library_builtin_state(workspace_id,entry_id,enabled) VALUES($1,$2,$3)
      ON CONFLICT(workspace_id,entry_id) DO UPDATE SET enabled=excluded.enabled`, [workspace,entry.id,enabled]);
    updated = { ...entry, enabled };
  } else {
    updated = await row(tx, `UPDATE workspace_library_entries SET enabled=$3,revision=revision+1,updated_at=now()
      WHERE workspace_id=$1 AND id=$2 RETURNING ${columns}`, [workspace,entry.id,enabled]);
  }
  await auditWorkspaceResource(tx, request, 'library-entry.state-changed', entry.id, {kind:entry.kind,enabled,revision:updated.revision});
  return updated;
}

async function installSkill(tx,request,skill,entries) {
  if(entries.filter(e=>!e.builtin).length>=limit)throw conflict('Workspace library is full');
  const values=validateDefinition('skill',skill,entries);
  const saved=await row(tx,`INSERT INTO workspace_library_entries(workspace_id,id,kind,name,description,instructions,related_ids,skill_action,created_by)
    VALUES($1,$2,'skill',$3,$4,$5,$6,$7,$8) RETURNING ${columns}`,[request.context.workspaceId,randomUUID(),...values,request.context.accountId]);
  entries.push(saved);
  await auditWorkspaceResource(tx,request,'library-entry.created',saved.id,{kind:'skill',revision:saved.revision});
  return saved;
}

// Called while the source import holds the workspace lock. Only declarations supplied by the manager
// making this request are eligible. An independently edited entry retains its user's changes.
export async function syncSourceSkills(tx,request,source,definitions) {
  const {workspaceId:workspace,accountId}=request.context;
  const p=(await row(tx,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2',[workspace,accountId]))?.preferences;
  if(!p?.autoInstallSkills && !p?.autoUpdateSkills)return;
  const entries=await libraryEntries(tx,workspace);
  const bindings=await rows(tx,'SELECT entry_id,installed_revision FROM workspace_skill_source_installs WHERE workspace_id=$1 AND source_id=$2',[workspace,source]);
  for(const skill of definitions) {
    const entry=entries.find(e=>e.kind==='skill' && e.name.toLowerCase()===skill.name.toLowerCase());
    if(!entry && p.autoInstallSkills) {
      const saved=await installSkill(tx,request,{...skill,relatedIds:[],skillAction:'model-chat'},entries);
      await tx.query('INSERT INTO workspace_skill_source_installs VALUES ($1,$2,$3,$4)',[workspace,source,saved.id,saved.revision]);
    } else if(entry && p.autoUpdateSkills && bindings.some(b=>b.entry_id===entry.id && b.installed_revision===entry.revision) &&
      (entry.instructions!==skill.instructions || entry.description!==skill.description)) {
      await tx.query('UPDATE workspace_library_entries SET description=$3,instructions=$4,revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND id=$2',
        [workspace,entry.id,skill.description,skill.instructions]);
      await tx.query('UPDATE workspace_skill_source_installs SET installed_revision=$3 WHERE workspace_id=$1 AND entry_id=$2',[workspace,entry.id,entry.revision+1]);
      await auditWorkspaceResource(tx,request,'library-entry.updated',entry.id,{kind:'skill',revision:entry.revision+1});
    }
  }
}

export function registerWorkspaceLibrary(app, db) {
  const packageOptions={tags,manager:true,accountRateLimit:20,body:object({format:choice('markdown','zip'),dataBase64:text(349528)})};
  route(app,'POST',root+'/import/preview',{...packageOptions,summary:'Inspect skill definitions before importing'},request=>({
    items:readSkillPackage(request.body).map(({name,description})=>({name,description})),
  }));
  route(app,'POST',root+'/import',{...packageOptions,summary:'Atomically install declarative skills'},async(request,reply)=>{
    const definitions=readSkillPackage(request.body);
    const items=await updateLibrary(db,request.context.workspaceId,async(tx,entries)=>{
      if(entries.length+definitions.length>limit+builtinEntries.length)throw conflict('Workspace library is full');
      const created=[];
      for(const skill of definitions)created.push(await installSkill(tx,request,skill,entries));
      return created;
    });
    reply.code(201);return {items};
  });
  route(app,'PUT',root+'/skills/batch',{tags,manager:true,summary:'Enable, disable or uninstall selected workspace skills',
    body:object({ids:{...array(uuid,200,1),uniqueItems:true},operation:choice('enable','disable','remove')})},async(request,reply)=>{
    const workspace=request.context.workspaceId;
    await updateLibrary(db,workspace,async(tx,entries)=>{
      const selected=request.body.ids.map(id=>findEntry(entries,id));
      for(const entry of selected){
        if(entry.kind!=='skill')throw invalid('只能批量管理技能。');
        if(request.body.operation==='remove'){
          if(entry.builtin || entries.some(e=>e.relatedIds.includes(entry.id)))throw conflict('内置技能或仍被专家引用的技能无法卸载。');
          await tx.query('DELETE FROM workspace_library_entries WHERE workspace_id=$1 AND id=$2',[workspace,entry.id]);
          await auditWorkspaceResource(tx,request,'library-entry.deleted',entry.id,{kind:'skill',revision:entry.revision});
        }else await setState(tx,request,entry,request.body.operation==='enable');
      }
    });
    reply.code(204).send();
  });
  route(app, 'GET', root, { tags, summary: 'Search experts, teams and skills in the current workspace',
    querystring: object({ ...page.properties, kind: choice(...kinds), q: text(100), enabled: bool }, []),
    response: { 200: object({ items: array(record,100) }) } }, async request => {
    const { kind, q, enabled } = request.query;
    const [take, skip] = paginate(request.query);
    const query = q?.trim().toLowerCase();
    const entries = await libraryEntries(db, request.context.workspaceId);
    return { items: entries.filter(entry => (!kind || kind === entry.kind) && (enabled === undefined || enabled === entry.enabled) &&
      (!query || (entry.name + ' ' + entry.description).toLowerCase().includes(query))).slice(skip,skip+take) };
  });

  route(app, 'GET', root + '/:id', { tags, summary: 'Read a workspace library entry', params: idParams,
    response: {200: record} }, async request => findEntry(await libraryEntries(db, request.context.workspaceId), request.params.id));

  route(app, 'POST', root, { tags, manager: true, summary: 'Create a workspace expert, team or skill',
    body: object({ kind:choice(...kinds),...definition,skillAction },['kind',...Object.keys(definition)]),
    response: {201: record} }, async (request, reply) => {
    const workspace = request.context.workspaceId;
    const { kind } = request.body;
    const entry = await updateLibrary(db, workspace, async (tx, entries) => {
      if (entries.length >= limit + builtinEntries.length) throw conflict('Workspace library is full');
      const values = validateDefinition(kind, request.body, entries);
      const created = await row(tx, `INSERT INTO workspace_library_entries(workspace_id,id,kind,name,description,instructions,related_ids,skill_action,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${columns}`, [workspace,randomUUID(),kind,...values,request.context.accountId]);
      await auditWorkspaceResource(tx, request, 'library-entry.created', created.id, {kind,revision:created.revision});
      return created;
    });
    reply.code(201);
    return entry;
  });

  route(app, 'PUT', root + '/:id', { tags, manager: true, summary: 'Edit a custom workspace library entry',
    params: idParams, body: object({...definition,revision,skillAction},[...Object.keys(definition),'revision']),
    response: {200: record} }, request => {
    const workspace = request.context.workspaceId;
    return updateLibrary(db, workspace, async (tx, entries) => {
      const entry = findEntry(entries, request.params.id);
      if (entry.builtin) throw conflict('Built-in entries can be enabled or disabled');
      if (entry.revision !== request.body.revision) throw conflict('The library entry changed; reload before editing');
      const values = validateDefinition(entry.kind, request.body, entries, entry);
      const updated = await row(tx, `UPDATE workspace_library_entries SET name=$3,description=$4,instructions=$5,related_ids=$6,skill_action=$7,
        revision=revision+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING ${columns}`, [workspace,entry.id,...values]);
      await auditWorkspaceResource(tx, request, 'library-entry.updated', updated.id, {kind:entry.kind,revision:updated.revision});
      return updated;
    });
  });

  route(app, 'PUT', root + '/:id/state', { tags, manager: true, summary: 'Enable or disable a library entry',
    params: idParams, body: object({ enabled: bool }), response: {200: record} }, request => {
    const workspace = request.context.workspaceId;
    return updateLibrary(db, workspace, async (tx, entries) => {
      const entry = findEntry(entries, request.params.id);
      return setState(tx,request,entry,request.body.enabled);
    });
  });

  route(app, 'DELETE', root + '/:id', { tags, manager: true, summary: 'Delete an unreferenced custom library entry',
    params: idParams, response: {204: {type:'null'}} }, async (request, reply) => {
    const workspace = request.context.workspaceId;
    await updateLibrary(db, workspace, async (tx, entries) => {
      const entry = findEntry(entries, request.params.id);
      if (entry.builtin || entries.some(record => record.relatedIds.includes(entry.id))) {
        throw conflict('The entry is built in or still referenced by another entry');
      }
      await tx.query('DELETE FROM workspace_library_entries WHERE workspace_id=$1 AND id=$2', [workspace,entry.id]);
      await auditWorkspaceResource(tx, request, 'library-entry.deleted', entry.id, {kind:entry.kind,revision:entry.revision});
    });
    reply.code(204).send();
  });
}
