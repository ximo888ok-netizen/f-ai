import Ajv from 'ajv';
import { ApiError, array, bool, choice, integer, object, text } from './http.js';
import { rows } from './db.js';

const key = {type:'string',pattern:'^[A-Za-z][A-Za-z0-9_-]{0,63}$'};
const templateId = {type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'};
export const packKeySchema = {type:'string',pattern:'^[a-z0-9][a-z0-9-]{0,63}$'};
const uuidPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
export const assetIdPattern = new RegExp(uuidPattern);
const options = { ...array(text(120),60,1), uniqueItems:true };
const position = integer(0,100000);
const category = object({id:key,name:text(80),sort:position},['id','name']);
const template = object({templateId,category:key,route:choice('image-ai','layout','video'),order:position,
  default:bool,referenceAssetId:{type:'string',pattern:uuidPattern}},['templateId','category','route','order']);
const slot = object({key,label:text(80),type:choice('text','textarea','select'),max:integer(1,4000),
  required:bool,placeholder:text(300,0),defaultValue:text(4000,0),options},['key','label','type']);
const asset = object({key,label:text(80),role:key,min:integer(0,6),max:integer(1,6),required:bool},['key','label','role']);
const field = object({key,label:text(80),type:choice('text','textarea','list','select','color','image'),max:integer(1,40),
  maxLength:integer(1,4000),required:bool,options,promptHint:text(200,0),placeholder:text(300,0)},['key','label','type']);
const hint = object({start:{type:'number',minimum:0,maximum:60},end:{type:'number',minimum:0,maximum:60},
  hint:text(500)},['start','end','hint']);
const videoTemplate = object({id:key,name:text(120),prompt:text(800),storyboardHints:array(hint,12,1)},['id','name','prompt']);
const schema = object({
  schemaVersion:{const:1},packKey:packKeySchema,name:text(60),description:text(200,0),locale:text(40),titleKey:key,
  categories:array(category,30,1),templates:array(template,200,1),
  slots:object({texts:array(slot,12,1),assets:array(asset,6)},['texts']),
  photoRoles:array(object({role:key,label:text(80)}),8),
  knowledge:object({fields:array(field,20,1),docSnippetLimit:integer(0,5)},['fields']),
  prompt:object({system:text(300),constraints:array(text(80),10),negative:text(300,0),maxChars:integer(500,4000)},['system']),
  video:object({templates:array(videoTemplate,20)}),
  compliance:object({bannedWords:array(text(100),200),requireConsent:bool},[]),
},['schemaVersion','packKey','name','categories','templates','slots','knowledge','prompt']);
const validate = new Ajv({allErrors:false}).compile(schema);
const pathFor = parts => parts.filter(Boolean).map((p,i) => /^\d+$/.test(p) ? '['+p+']' : (i ? '.' : '')+p).join('') || 'definition';
export const maxDefinitionBytes = 512*1024;

export function packInvalid(path,message) {
  const error = new ApiError(422,'PACK_INVALID',message);
  error.errors = [{path,message}];
  return error;
}
const unsafe = /(script|eval|function|__proto__|constructor|prototype)/i;
function checkData(value, path=[], depth=0) {
  if (depth>16) throw packInvalid(pathFor(path),'行业包结构嵌套过深');
  if (typeof value==='string') {
    if (/^\s*(?:https?:|javascript:|data:|file:|vbscript:|\/\/)/i.test(value) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))
      throw packInvalid(pathFor(path),'不支持外部地址、内嵌媒体或控制字符');
    return;
  }
  if (value && typeof value==='object') {
    for (const [name,v] of Object.entries(value)) {
      const next = [...path,name];
      if (unsafe.test(name) && !(name==='description' && depth===0)) throw packInvalid(pathFor(next),'不允许的属性名');
      if (['key','role','id','templateId','packKey','titleKey','category'].includes(name) && typeof v==='string' && unsafe.test(v))
        throw packInvalid(pathFor(next),'不允许的标识符');
      checkData(v,next,depth+1);
    }
  }
}
function unique(values, property, path) {
  const seen = new Set();
  values.forEach((entry,i) => {
    if (seen.has(entry[property])) throw packInvalid(path+'['+i+'].'+property,'标识符重复');
    seen.add(entry[property]);
  });
  return seen;
}
export function validatePackDefinition(definition, catalog) {
  checkData(definition);
  if (Buffer.byteLength(JSON.stringify(definition) ?? '')>maxDefinitionBytes) throw packInvalid('definition','行业包超过 512 KB');
  if (!validate(definition)) {
    const error = validate.errors[0];
    const path = [...error.instancePath.split('/'),error.params.additionalProperty ?? error.params.missingProperty];
    throw packInvalid(pathFor(path),error.message);
  }
  if (!definition.name.trim() || !definition.prompt.system.trim()) throw packInvalid('definition','名称和提示词不能为空');
  if (definition.locale) {
    try { Intl.getCanonicalLocales(definition.locale); } catch { throw packInvalid('locale','无效的语言标记'); }
  }
  const categories = unique(definition.categories,'id','categories');
  unique(definition.templates,'templateId','templates');
  definition.templates.forEach((entry,i) => {
    if (!catalog.has(entry.templateId)) throw packInvalid('templates['+i+'].templateId','模板不存在');
    if (catalog.get(entry.templateId)!==entry.route) throw packInvalid('templates['+i+'].route','生成路线与所选模板不匹配');
    if (!categories.has(entry.category)) throw packInvalid('templates['+i+'].category','类目不存在');
  });
  const keys = unique(definition.slots.texts,'key','slots.texts');
  if (definition.titleKey && !keys.has(definition.titleKey)) throw packInvalid('titleKey','未声明标题槽位');
  const assets = definition.slots.assets ?? [];
  unique(assets,'key','slots.assets');
  const roles = unique(definition.photoRoles ?? [],'role','photoRoles');
  assets.forEach((entry,i) => {
    if (!roles.has(entry.role)) throw packInvalid('slots.assets['+i+'].role','未声明此照片角色');
    if ((entry.min ?? 0)>(entry.max ?? 6)) throw packInvalid('slots.assets['+i+'].min','最小素材数大于最大数');
    if (keys.has(entry.key)) throw packInvalid('slots.assets['+i+'].key','素材槽位和文本槽位重名');
  });
  unique(definition.knowledge.fields,'key','knowledge.fields');
  for (const [path,entries] of [['slots.texts',definition.slots.texts],['knowledge.fields',definition.knowledge.fields]]) {
    entries.forEach((entry,i) => {
      const prefix = path+'['+i+']';
      if (entry.type==='list' && !entry.max) throw packInvalid(prefix+'.max','列表字段须声明条数上限');
      if (entry.type==='select' && !entry.options?.length) throw packInvalid(prefix+'.options','选项字段须提供候选项');
      if (entry.defaultValue && ((entry.max && [...entry.defaultValue].length>entry.max) ||
        (entry.type==='select' && !entry.options.includes(entry.defaultValue)))) throw packInvalid(prefix+'.defaultValue','默认值不符合槽位规则');
    });
  }
  const videos = definition.video?.templates ?? [];
  unique(videos,'id','video.templates');
  videos.forEach((entry,i) => {
    let end = 0;
    (entry.storyboardHints ?? []).forEach((shot,j) => {
      if (shot.start!==end || shot.end<=shot.start) throw packInvalid('video.templates['+i+'].storyboardHints['+j+']','分镜时间须连续递增');
      end = shot.end;
    });
  });
  return definition;
}

// Asset purposes predate packs and are free text. Explicit creative purposes and generated image outputs can be reused.
export async function validateCreationAssets(db,context,references) {
  if (!references.length) return;
  const ids = [...new Set(references.map(ref=>ref.id.toLowerCase()))];
  const found = await rows(db,`SELECT id FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=ANY($3::uuid[])
    AND media_type IN ('image/png','image/jpeg') AND NOT rights_restricted
    AND (consent_expires_at IS NULL OR consent_expires_at>now())
    AND (lower(trim(purpose)) IN ('creation','general','marketing','design','product preview','创作','通用','营销','设计','行业包参考图')
      OR purpose LIKE 'image.%') FOR SHARE`,[context.workspaceId,context.accountId,ids]);
  const available = new Set(found.map(a=>a.id));
  const missing = references.find(ref=>!available.has(ref.id.toLowerCase()));
  if (missing) throw packInvalid(missing.path,'素材不可访问或未授权用于创作');
}
