import { parseDocument } from 'yaml';
import { invalid } from './http.js';
import { maxSkillBytes, skillFiles } from './skill-zip.js';

const maxArchive = 256 * 1024;
const utf8 = new TextDecoder('utf-8',{fatal:true});

function readSkill(bytes) {
  if(bytes.length>maxSkillBytes) throw invalid('单个 SKILL.md 不能超过 16 KiB。');
  let markdown;
  try {markdown=utf8.decode(bytes).replaceAll('\r\n','\n');}
  catch {throw invalid('SKILL.md 需要使用 UTF-8 编码。');}
  const match=/^---\n([\s\S]+?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(markdown);
  if(!match)throw invalid('SKILL.md 缺少 YAML 元数据。');
  const meta=parseDocument(match[1],{schema:'failsafe'});
  const name=meta.get('name'),description=meta.get('description'),instructions=match[2].trim();
  if(meta.errors.length || typeof name!=='string' || !name.trim() || name.length>100 ||
      typeof description!=='string' || description.length>500 || !instructions || instructions.length>2000 ||
      [name,description,instructions].some(value=>value.includes('\0'))) {
    throw invalid('每项技能需要名称（最多 100 字）、描述（最多 500 字）和执行说明（最多 2000 字）。');
  }
  return {name:name.trim(),description:description.trim(),instructions,relatedIds:[],skillAction:'model-chat'};
}

export function readSkillPackage(body) {
  if(typeof body.dataBase64!=='string' || body.dataBase64.length>Math.ceil(maxArchive/3)*4)throw invalid('技能包无效或超过 256 KiB。');
  const bytes=Buffer.from(body.dataBase64,'base64');
  if(!bytes.length || bytes.length>maxArchive || bytes.toString('base64')!==body.dataBase64)throw invalid('技能包无效或超过 256 KiB。');
  if(body.format==='markdown')return [readSkill(bytes)];
  return skillFiles(bytes).map(readSkill);
}
