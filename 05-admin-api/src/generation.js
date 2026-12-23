import { randomUUID } from 'node:crypto';
import { retrieve, currentDocument } from './knowledge-retrieval.js';
import { documentVisible } from './knowledge-access-policy.js';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, notFound, object, route, text, uuid } from './http.js';
import { resolveIndustryPack } from './industry-packs.js';
import { readKnowledgeProfile, listKnowledgeProfiles, checkCreationBase } from './knowledge-profiles.js';
import { assetIdPattern, validateCreationAssets } from './industry-pack-schema.js';
import { composePrompt, labelsFor } from './prompt-composer.js';

export const generationFields = {
  packId:uuid, profileId:uuid, projectId:uuid, subjectId:uuid, baseId:uuid, consent:bool,
  slots:{type:'object',maxProperties:12,additionalProperties:text(4000,0)},
  assetSlots:{type:'object',maxProperties:6,additionalProperties:{...array(uuid,12),uniqueItems:true}},
};
export const marketIndustry = object({...generationFields,packRevision:integer(1,2147483647),templateId:text(100),subjectId:uuid},
  ['packId','packRevision','templateId','subjectId']);
const missing = (code,message) => new ApiError(422,code,message);
const tags = ['Generation knowledge'];
const params = object({id:uuid});

function assetGroups(pack, input, sample) {
  const specs = pack.definition.slots.assets ?? [];
  const assigned = input.assetSlots != null;
  const frames = ['video-storyboard','template-market'].includes(input.surface);
  const ids = (input.assetIds ?? []).map(id=>id.toLowerCase());
  const values = input.assetSlots ?? {};
  for (const key of Object.keys(values)) {
    if (!specs.some(s=>s.key===key)) throw missing('SLOT_UNKNOWN','Unknown reference slot: ' + key);
  }
  const selected=new Set(Object.values(values).flat().map(id=>id.toLowerCase()));
  const framesWithoutRole=ids.filter(id=>!selected.has(id));
  const groups = specs.map((s,i)=>{
    const minimum=s.required ? Math.max(1,s.min ?? 0) : s.min ?? 0;
    let group=(values[s.key] ?? []).map(id=>id.toLowerCase());
    if (!group.length && input.surface==='video-storyboard') group=framesWithoutRole.splice(0,minimum);
    else if (!assigned && i===0) group=ids;
    if (!sample && (group.length < minimum ||
      ((assigned || !frames) && group.length > (s.max ?? 6)))) throw missing('ASSET_SLOT_INVALID','Check reference count for ' + s.label);
    return {role:s.role ?? s.key,label:s.label,ids:group};
  });
  const assignedIds = groups.flatMap(g=>g.ids);
  if (new Set(assignedIds).size !== assignedIds.length || new Set(ids).size !== ids.length) {
    throw missing('ASSET_SLOT_INVALID','Each reference must be distinct');
  }
  const extra = ids.filter(id=>!assignedIds.includes(id));
  if (assigned && !frames && extra.length) throw missing('ASSET_SLOT_INVALID','Assign every image to a declared reference slot');
  if (extra.length) groups.push({role:'reference',label:labelsFor(pack).references,ids:extra});
  return groups;
}

export async function prepareGeneration(db, context, input, {pack, revision, sample=false}={}) {
  pack ??= await resolveIndustryPack(db, context, {packId:input.packId,projectId:input.projectId,revision});
  await checkCreationBase(db,context,input.baseId);
  const profile = input.profileId ? await readKnowledgeProfile(db,context,input.profileId) : input.subjectId
    ? (await listKnowledgeProfiles(db,context,{packId:pack.id,subjectId:input.subjectId,baseId:input.baseId,limit:1}))[0] : null;
  if (profile && pack.id !== profile.packId) throw missing('PROFILE_PACK_MISMATCH','The selected profile belongs to a different industry pack');
  const assets = assetGroups(pack,input,sample);
  const profileImages=[];
  for (const field of pack.definition.knowledge.fields.filter(f=>f.type==='image')) {
    const value=profile?.fields[field.key];
    const overridden=pack.definition.slots.texts.some(s=>input.slots?.[s.key]?.trim() &&
      (s.key===field.key || s.label.toLowerCase()===field.label.toLowerCase()));
    if (!value || overridden) continue;
    if (typeof value!=='string' || !assetIdPattern.test(value)) throw missing('PROFILE_PACK_MISMATCH','Update the profile reference in '+field.label);
    const id=value.toLowerCase();
    profileImages.push({id,path:'fields.'+field.key});
    if (!assets.some(group=>group.ids.includes(id))) assets.push({role:field.key,label:field.label,ids:[id]});
  }
  await validateCreationAssets(db,context,profileImages);
  const ids = assets.flatMap(g=>g.ids);
  if (ids.length) {
    const visible = await rows(db,`SELECT id FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=ANY($3::uuid[])
      AND NOT rights_restricted AND (consent_expires_at IS NULL OR consent_expires_at > now())
      AND media_type IN ('image/jpeg','image/png') ORDER BY id FOR SHARE`,[context.workspaceId,context.accountId,ids]);
    if (visible.length !== ids.length) throw notFound('Reference asset');
  }
  const slots = input.slots ?? {};
  const query = [...pack.definition.slots.texts.map(slot=>slots[slot.key]),profile?.title,input.requirements].filter(Boolean).join(' ').slice(0,500);
  if(input.subjectId && profile?.subjectId && input.subjectId.toLowerCase()!==profile.subjectId)
    throw missing('PROFILE_SUBJECT_MISMATCH','资料卡的关联商品与当前商品不一致，请重新选择。');
  if(input.baseId && profile?.baseId && input.baseId.toLowerCase()!==profile.baseId)
    throw missing('PROFILE_BASE_MISMATCH','资料卡已绑定其他知识库，请重新选择资料范围。');
  const baseId=input.baseId??profile?.baseId;
  const subjectId=input.subjectId??profile?.subjectId;
  const {items,terms,conflict}=await retrieve(db,context,{mode:'creation',query,subjectId,baseIds:baseId?[baseId]:null,limit:pack.definition.knowledge.docSnippetLimit??3});
  if(conflict)throw missing('KNOWLEDGE_CONFLICT','引用资料存在冲突，请先核实知识库中的规则。');
  const documents=items.map(({snippet,...doc})=>({...doc,content:snippet,query,terms}));
  return {pack,profile,assets,slots,documents,sample,profileAssetIds:profileImages.map(ref=>ref.id),
    consent:input.consent===true,surface:input.surface ?? 'product-image'};
}

export async function saveGenerationTrace(db,context,subjectId,{prompt,trace}) {
  const id = randomUUID();
  await db.query(`INSERT INTO generation_knowledge_traces(workspace_id,account_id,id,surface,subject_id,pack_id,pack_revision,profile_id,profile_revision,prompt,used)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,[context.workspaceId,context.accountId,id,trace.surface,subjectId,
    trace.packId,trace.packRevision,trace.profileId,trace.profileRevision,prompt,JSON.stringify(trace)]);
  return id;
}

export async function readGenerationTrace(db,context,id) {
  const trace = await row(db,`SELECT id,surface,subject_id AS "subjectId",prompt,used AS trace,created_at AS "createdAt"
    FROM generation_knowledge_traces WHERE workspace_id=$1 AND account_id=$2 AND id=$3`,[context.workspaceId,context.accountId,id]);
  if (!trace) throw notFound('Generation trace');
  const refs=trace.trace?.documents??[];
  if(refs.length || trace.trace?.profileId)await ensureTraceVisible(db,context,trace.trace,refs);
  return {...trace,length:Array.from(trace.prompt).length};
}

async function ensureTraceVisible(db,context,trace,refs) {
  if(trace.profileId)await readKnowledgeProfile(db,context,trace.profileId);
  if(!refs.length)return;
  const visible=await rows(db,`SELECT d.id,d.revision FROM documents d JOIN knowledge_bases b ON b.id=d.base_id AND b.workspace_id=d.workspace_id
    WHERE d.workspace_id=$1 AND d.id=ANY($2::uuid[]) AND ${currentDocument} AND b.purpose IN ('creation','general')
    AND ${documentVisible('d','$4',true)}
    AND ($3 OR EXISTS(SELECT 1 FROM knowledge_grants g WHERE g.workspace_id=b.workspace_id AND g.base_id=b.id AND g.account_id=$4))`,
    [context.workspaceId,refs.map(r=>r.documentId),context.role!=='member',context.accountId]);
  if(refs.some(r=>!visible.some(v=>v.id===r.documentId && (r.revision??1)===v.revision)))throw notFound('Generation trace');
}

export function videoTemplate(pack,id) {
  const template = pack.definition.video?.templates?.find(t=>t.id===id);
  if (!template) throw missing('PACK_TEMPLATE_MISSING','Select a storyboard template from the current industry pack');
  return template;
}

export async function composeMarketStep(db, context, industry, parameters, projectId, capabilityId) {
  const {subjectId,...fields}=industry;
  const data = await prepareGeneration(db,context,{...fields,projectId,assetIds:parameters.assetIds,surface:'template-market'}, {revision:industry.packRevision});
  const template = data.pack.definition.templates.find(t=>t.templateId===industry.templateId);
  if (!template || template.route==='layout' || (capabilityId==='video.from-image' && template.route!=='video')) {
    throw missing('PACK_TEMPLATE_MISSING','Select a compatible AI template from the selected industry pack');
  }
  if (template.referenceAssetId) await validateCreationAssets(db,context,[{id:template.referenceAssetId,path:'template.referenceAssetId'}]);
  const result = composePrompt({...data,instructions:{direction:parameters.prompt}});
  result.trace.templateId=industry.templateId;
  const assetIds=capabilityId==='image.main-image' ? [...new Set([...(parameters.assetIds ?? []),...data.profileAssetIds])] : parameters.assetIds;
  if (assetIds?.length>12) throw missing('ASSET_SLOT_INVALID','Select at most twelve model references');
  return {prompt:result.prompt,assetIds,traceId:await saveGenerationTrace(db,context,subjectId,result)};
}

export function registerGeneration(app,db) {
  route(app,'POST','/v1/generation/preview',{tags,summary:'Preview the exact industry prompt and its sources',body:object({...generationFields,
    surface:choice('product-image','video-storyboard','template-market'),assetIds:array(uuid,12),requirements:text(4000,0),
    template:text(100),planId:uuid,position:integer(0,7)},['surface'])},request=>db.transaction(async tx=>{
    const input = request.body;
    if (input.planId) {
      if (input.surface!=='product-image') throw missing('INVALID_SURFACE','An image plan requires the product-image surface');
      const {previewPlanImage} = await import('./product-image-plans.js');
      return previewPlanImage(tx,request.context,input.planId,input.position ?? 0);
    }
    const data = await prepareGeneration(tx,request.context,input);
    const template = input.surface==='video-storyboard' && input.template ? videoTemplate(data.pack,input.template) : null;
    return composePrompt({...data,instructions:{requirements:input.requirements,template:template?.prompt}});
  }));
  route(app,'GET','/v1/industry-packs/:id/preview-prompt',{tags,params,querystring:object({profileId:uuid},[]),
    summary:'Preview an industry pack using its example slots'},request=>db.transaction(async tx=>{
    const data=await prepareGeneration(tx,request.context,{packId:request.params.id,profileId:request.query.profileId},{sample:true});
    return composePrompt(data);
  }));
  route(app,'GET','/v1/generation/traces/:id',{tags,params,summary:'Inspect your saved generation prompt and source revisions'},
    request=>readGenerationTrace(db,request.context,request.params.id));
}
