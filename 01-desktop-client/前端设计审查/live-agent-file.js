import { checkAgentFile, checkAgentText } from './agent-file-policy.js';

const maxBytes=200*1024;
const formats=/\.(txt|md|csv|pdf|docx|xlsx)$/i;
function encode(bytes) {
  let binary='';
  for(let offset=0;offset<bytes.length;offset+=8192) {
    binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
  }
  return btoa(binary);
}

function readText(bytes) {
  const utf16=bytes[0]===0xff && bytes[1]===0xfe?'utf-16le':
    bytes[0]===0xfe && bytes[1]===0xff?'utf-16be':'utf-8';
  try {return new TextDecoder(utf16,{fatal:true}).decode(bytes);}
  catch {throw new Error('请选择 UTF-8 文件，或带字节顺序标记的 UTF-16 文件。');}
}

export async function readAgentFile(ctx,file) {
  checkAgentFile(ctx.chatPreferences,file.name);
  if (!formats.test(file.name) || file.size===0 || file.size>maxBytes) {
    throw new Error('请选择 200 KB 以内的 TXT、Markdown、CSV、PDF、DOCX 或 XLSX。');
  }
  const bytes=new Uint8Array(await file.arrayBuffer());
  const parsed=/\.(txt|md|csv)$/i.test(file.name)?{text:readText(bytes)}:
    await ctx.api('/v1/agent/extract',{method:'POST',body:{name:file.name,dataBase64:encode(bytes)}});
  const content=parsed.text.trim();
  checkAgentText(ctx.chatPreferences,content);
  if(!content || content.includes('\0'))throw new Error('文件里没有可以引用的文本。');
  const points=Array.from(content);
  return {kind:'text',id:crypto.randomUUID(),name:file.name,content:points.slice(0,32000).join(''),
    excerpted:Boolean(parsed.truncated||points.length>32000)};
}
