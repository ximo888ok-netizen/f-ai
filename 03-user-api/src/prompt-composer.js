import { rankedSentences } from './knowledge-retrieval.js';
import { createHash } from 'node:crypto';
import { ApiError } from './http.js';

const points = value => Array.from(value);
const size = value => points(value).length;
const present = value => value != null && (Array.isArray(value) ? value.length > 0 : String(value).trim() !== '');
const failure = (code, message) => new ApiError(422, code, message);
const english = pack => !/^zh(?:-|$)/i.test(pack.definition.locale ?? pack.locale ?? 'zh-CN');
const words = {
  zh: {references:'参考素材', documents:'补充资料', constraints:'约束', negative:'避免', requirements:'创作要求',
    design:'整体设计', title:'图片标题', direction:'本图方向', template:'分镜模板', shot:'镜头方向', caption:'字幕', separator:'：', join:'、'},
  en: {references:'Reference images', documents:'Supporting material', constraints:'Constraints', negative:'Avoid', requirements:'Requirements',
    design:'Art direction', title:'Image title', direction:'Image direction', template:'Storyboard template', shot:'Shot direction', caption:'Caption', separator:': ', join:', '},
};
export const labelsFor = pack => words[english(pack) ? 'en' : 'zh'];

export function composePrompt({pack, profile, slots = {}, assets = [], documents = [], instructions = {}, consent = false,
  legacyProductName = false, sample = false, surface = 'product-image'}) {
  const def = pack.definition;
  const labels = labelsFor(pack);
  const spec = def.prompt;
  const banned = def.compliance?.bannedWords ?? [];
  const dropped = [];
  const facts = [], explicit = [], references = [], snippets = [], constraints = [];
  const slotDefs = def.slots.texts;
  const known = new Set(slotDefs.map(s => s.key));
  const sections = [[{line:spec.system}], facts, explicit, references, snippets, constraints];
  const line = (label, value) => label + labels.separator + (Array.isArray(value) ? value.join(labels.join) : value);
  function check(value) {
    const normalized = value.normalize('NFKC').toLowerCase();
    const match = banned.find(word => normalized.includes(word.normalize('NFKC').toLowerCase()));
    if (match) throw failure('PROMPT_BANNED_WORD', 'Industry pack prohibits this term: ' + match);
  }
  for (const key of Object.keys(slots)) {
    if (!known.has(key)) throw failure('SLOT_UNKNOWN', 'Unknown text slot: ' + key);
  }
  const fields = new Map();
  const aliases = new Map();
  function remember(key, label, value, source) {
    const field = {key, label, value, source};
    fields.set(key, field);
    aliases.set(label.toLowerCase(), key);
    return {field, line:line(label, value)};
  }
  for (const slot of slotDefs) {
    if (!Object.hasOwn(slots, slot.key) || !present(slots[slot.key])) continue;
    const value = slots[slot.key];
    if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) ||
      size(value.trim()) > (legacyProductName && slot.key==='title' ? 200 : slot.max ?? 500) ||
      (slot.type === 'select' && slot.options && !slot.options.includes(value.trim()))) {
      throw failure('SLOT_INVALID', 'Invalid value for ' + slot.label);
    }
    explicit.push(remember(slot.key, slot.label, value.trim(), 'slot'));
  }
  // Fields with explicit prompt guidance lead, with declaration order as the stable tie-breaker.
  const orderedFields = [...def.knowledge.fields].sort((a,b)=>Number(!!b.promptHint)-Number(!!a.promptHint));
  for (const field of orderedFields) {
    if (!Object.hasOwn(profile?.fields ?? {}, field.key) || !present(profile.fields[field.key])) continue;
    if (fields.has(field.key) || aliases.has(field.label.toLowerCase())) {
      dropped.push({key:field.key,source:'profile',reason:'overridden'});
      continue;
    }
    const entry=remember(field.key, field.label, profile.fields[field.key], 'profile');
    entry.type=field.type;
    if (field.type==='image') entry.line=line(field.label,english(pack)?'supplied visual reference':'已提供参考图');
    if (field.promptHint) {
      entry.field.promptHint=field.promptHint;
      entry.line+=' ('+field.promptHint+')';
    }
    facts.push(entry);
  }
  for (const [key,label] of Object.entries(labels)) {
    if (Object.hasOwn(instructions,key) && present(instructions[key])) explicit.push({line:line(label,instructions[key]), instruction:{key,value:instructions[key]}});
  }
  for (const group of assets) {
    if (group.ids.length) references.push({line:line(group.label, String(group.ids.length)), asset:{role:group.role,label:group.label,assetIds:group.ids}});
  }
  if (def.compliance?.requireConsent && assets.some(group => group.ids.length) && !consent && !sample) {
    throw failure('CONSENT_REQUIRED', 'Confirm authorization for the supplied references');
  }
  // Free-text facts with a named slot/field must yield to the structured value.
  const named = [...slotDefs, ...def.knowledge.fields].map(field=>{
    const aliases=[field.key,field.label].map(alias=>{
      const token=RegExp.escape(alias);
      return /^[\w -]+$/u.test(alias) ? '(?<![a-z0-9_])'+token+'(?![a-z0-9_])' : token;
    }).join('|');
    return {...field,mention:new RegExp(aliases,'iu'),assignment:new RegExp('(?:'+aliases+')(?:\\s*[:：=]\\s*|\\s+(?:is|are)\\s+|\\s*[为是]\\s*)\\S','iu')};
  });
  const docValues = new Map();
  for (const doc of documents.slice(0, def.knowledge.docSnippetLimit ?? 3)) {
    const ref = {baseId:doc.baseId,documentId:doc.documentId,ordinal:doc.ordinal,...(doc.name?{name:doc.name,revision:doc.revision}:{})};
    const sentences = [];
    let truncated = false;
    for (const sentence of rankedSentences(doc.content,doc.query,doc.terms)) {
      const normalized = sentence.toLowerCase();
      const mentioned = named.filter(f => f.mention.test(normalized));
      const conflict = mentioned.find(f => fields.has(f.key) || aliases.has(f.label.toLowerCase()) || docValues.has(f.key));
      if (conflict) {
        dropped.push({...ref,key:conflict.key,source:'document',reason:'overridden'});
        continue;
      }
      const start = sentences.length ? size(sentences.join(' ')) + 1 : 0;
      const excerpt = points(sentence).slice(0, 100-start).join('');
      if (start >= 100 || !excerpt) { truncated=true; break; }
      if (size(excerpt)<size(sentence)) truncated=true;
      sentences.push(excerpt);
      for (const f of mentioned) {
        if (f.assignment.test(excerpt)) docValues.set(f.key, ref);
      }
    }
    const excerpt = sentences.join(' ');
    if (truncated) dropped.push({...ref,source:'document',reason:'excerptBudget'});
    if (excerpt) snippets.push({line:line(labels.documents,excerpt),doc:{...ref,excerpt,score:doc.score,
      sha256:createHash('sha256').update(doc.content).digest('hex')}});
  }
  for (const slot of slotDefs) {
    if (fields.has(slot.key) || aliases.has(slot.label.toLowerCase()) || docValues.has(slot.key)) continue;
    const value = slot.defaultValue || (sample ? slot.placeholder || slot.label : null);
    if (present(value)) explicit.push(remember(slot.key,slot.label,value,'default'));
    else if (slot.required) throw failure('SLOT_REQUIRED', 'Supply ' + slot.label);
  }
  if (spec.constraints?.length) constraints.push({line:line(labels.constraints,spec.constraints.join(' '))});
  if (spec.negative) constraints.push({line:line(labels.negative,spec.negative)});
  const lengthOf = list => size(list.map(entry => entry.line).join('\n'));
  if (lengthOf(explicit.filter(e=>e.field))>500 || lengthOf(references)>200 ||
      size((spec.constraints ?? []).join(' '))>200) {
    throw failure('PROMPT_TOO_LONG','Text slots, reference descriptions or constraints exceed their section budget');
  }
  function trim(list, limit, reason) {
    while (list.length && lengthOf(list) > limit) discard(list, reason);
  }
  function keepLeadingText(entry,available,reason) {
    if (entry?.type!=='textarea' || typeof entry.field.value!=='string') return;
    const {field}=entry;
    const hint=field.promptHint ? ' ('+field.promptHint+')' : '';
    const room=available-size(line(field.label,'')+hint)-1;
    if (room<20 || size(entry.line)<=available) return;
    const shortened=points(field.value).slice(0,room).join('').trimEnd()+'…';
    dropped.push({source:'profile',key:field.key,reason,originalLength:size(field.value),retainedChars:size(shortened)-1});
    field.value=shortened;
    entry.line=line(field.label,shortened)+hint;
  }
  function discard(list, reason) {
    const entry = list.pop();
    dropped.push(entry.doc ? {documentId:entry.doc.documentId,ordinal:entry.doc.ordinal,source:'document',reason}
      : {key:entry.field.key,source:entry.field.source,reason});
  }
  trim(snippets, 300, 'documentBudget');
  while (facts.length>1 && lengthOf(facts)>800) discard(facts,'profileBudget');
  keepLeadingText(facts[0],800,'profileBudget');
  trim(facts,800,'profileBudget');
  const maxChars = spec.maxChars ?? 2000;
  function fit() {
    while (lengthOf(sections.flat())>maxChars && snippets.length) discard(snippets,'maxChars');
    while (lengthOf(sections.flat())>maxChars && facts.length>1) discard(facts,'maxChars');
    if (facts.length && lengthOf(sections.flat())>maxChars) {
      keepLeadingText(facts[0],maxChars-(lengthOf(sections.flat())-lengthOf(facts)),'maxChars');
      if (lengthOf(sections.flat())>maxChars) discard(facts,'maxChars');
    }
  }
  fit();
  function hasSlot(slot) {
    const ref=docValues.get(slot.key);
    const usedFact=[...facts,...explicit].some(entry=>entry.field &&
      (entry.field.key===slot.key || entry.field.label.toLowerCase()===slot.label.toLowerCase()));
    return usedFact || (ref && snippets.some(e=>e.doc.documentId===ref.documentId && e.doc.ordinal===ref.ordinal));
  }
  // Only new default entries are added to explicit input, so fitting always terminates.
  let fallback;
  while ((fallback=slotDefs.find(s=>present(s.defaultValue) && !hasSlot(s)))) {
    explicit.push(remember(fallback.key,fallback.label,fallback.defaultValue,'default'));
    fit();
  }
  for (const slot of slotDefs) {
    if (slot.required && !hasSlot(slot)) throw failure('PROMPT_TOO_LONG','No room for the required fact: '+slot.label);
    if (present(slot.defaultValue) && !explicit.some(e=>e.field?.key===slot.key && e.field.source==='default')) {
      dropped.push({key:slot.key,source:'default',reason:'overridden'});
    }
  }
  const retained = sections.flat();
  const prompt = retained.map(entry => entry.line).join('\n');
  if (size(prompt) > maxChars) throw failure('PROMPT_TOO_LONG', 'Shorten the input or increase the industry pack prompt budget (' + maxChars + ')');
  check(prompt);
  return {prompt,length:size(prompt),trace:{surface,promptLength:size(prompt),packId:pack.id,packRevision:pack.revision,profileId:profile?.id ?? null,
    profileRevision:profile?.revision ?? null,fields:retained.flatMap(e=>e.field ? [e.field] : []),
    documents:snippets.map(e=>e.doc),assets:references.map(e=>e.asset),instructions:explicit.flatMap(e=>e.instruction ? [e.instruction] : []),dropped}};
}
