import { crc32, inflateRawSync } from 'node:zlib';
import { invalid } from './http.js';

const maxEntries=256;
const maxSkills=16;
export const maxSkillBytes=16*1024;
const endSignature=0x06054b50, centralSignature=0x02014b50, localSignature=0x04034b50;
const descriptorSignature=0x08074b50;
const unsupported=()=>invalid('ZIP 格式无效。请使用普通、未加密的单卷 ZIP（不支持 ZIP64）。');

function endOfDirectory(bytes){
  const first=Math.max(0,bytes.length-22-65535);
  for(let pos=bytes.length-22;pos>=first;pos--){
    if(bytes.readUInt32LE(pos)===endSignature && pos+22+bytes.readUInt16LE(pos+20)===bytes.length)return pos;
  }
  throw unsupported();
}

function checkExtras(bytes,pos,end){
  while(pos<end){
    if(end-pos<4)throw unsupported();
    const tag=bytes.readUInt16LE(pos), size=bytes.readUInt16LE(pos+2);
    if(tag===1 || size>end-pos-4)throw unsupported();
    pos+=4+size;
  }
}

function sameSizes(bytes,pos,entry){
  return bytes.readUInt32LE(pos)===entry.checksum && bytes.readUInt32LE(pos+4)===entry.compressed &&
    bytes.readUInt32LE(pos+8)===entry.size;
}

function localRecord(bytes,entry,directoryStart){
  const start=entry.offset;
  if(start+30>directoryStart || bytes.readUInt32LE(start)!==localSignature ||
    bytes.readUInt16LE(start+6)!==entry.flags || bytes.readUInt16LE(start+8)!==entry.method)throw unsupported();
  const nameEnd=start+30+bytes.readUInt16LE(start+26);
  const dataStart=nameEnd+bytes.readUInt16LE(start+28), dataEnd=dataStart+entry.compressed;
  if(dataEnd>directoryStart || !bytes.subarray(start+30,nameEnd).equals(entry.name))throw unsupported();
  checkExtras(bytes,nameEnd,dataStart);
  if(!(entry.flags&8)){
    if(!sameSizes(bytes,start+14,entry))throw unsupported();
    return {start,dataStart,end:dataEnd};
  }
  const localValues=[bytes.readUInt32LE(start+14),bytes.readUInt32LE(start+18),bytes.readUInt32LE(start+22)];
  const centralValues=[entry.checksum,entry.compressed,entry.size];
  if(localValues.some((value,i)=>value!==0 && value!==centralValues[i]))throw unsupported();
  if(dataEnd+12<=directoryStart && sameSizes(bytes,dataEnd,entry))return {start,dataStart,end:dataEnd+12};
  if(dataEnd+16<=directoryStart && bytes.readUInt32LE(dataEnd)===descriptorSignature && sameSizes(bytes,dataEnd+4,entry)){
    return {start,dataStart,end:dataEnd+16};
  }
  throw unsupported();
}

function readEntry(bytes,pos,end){
  if(pos+46>end || bytes.readUInt32LE(pos)!==centralSignature || bytes.readUInt16LE(pos+34)!==0)throw unsupported();
  const flags=bytes.readUInt16LE(pos+8), method=bytes.readUInt16LE(pos+10);
  // Permit UTF-8 names, data descriptors and the two standard DEFLATE level bits.
  if((flags & ~0x080e)!==0 || ![0,8].includes(method))throw unsupported();
  const nameEnd=pos+46+bytes.readUInt16LE(pos+28), extrasEnd=nameEnd+bytes.readUInt16LE(pos+30);
  const next=extrasEnd+bytes.readUInt16LE(pos+32);
  if(next>end || nameEnd===pos+46)throw unsupported();
  checkExtras(bytes,nameEnd,extrasEnd);
  const size=bytes.readUInt32LE(pos+24), compressed=bytes.readUInt32LE(pos+20);
  if(size===0xffffffff || compressed===0xffffffff || (method===0&&size!==compressed))throw unsupported();
  return {name:bytes.subarray(pos+46,nameEnd),flags,method,size,compressed,checksum:bytes.readUInt32LE(pos+16),
    offset:bytes.readUInt32LE(pos+42),next};
}

function decode(bytes,entry){
  const compressed=bytes.subarray(entry.dataStart,entry.dataStart+entry.compressed);
  let result=compressed;
  if(entry.method===8){
    let inflated;
    try {inflated=inflateRawSync(compressed,{maxOutputLength:Math.max(1,entry.size),info:true});}
    catch{throw unsupported();}
    if(inflated.engine.bytesWritten!==compressed.length)throw unsupported();
    result=inflated.buffer;
  }
  if(result.length!==entry.size || crc32(result)!==entry.checksum)throw unsupported();
  return result;
}

export function skillFiles(bytes){
  const end=endOfDirectory(bytes),count=bytes.readUInt16LE(end+10);
  const start=bytes.readUInt32LE(end+16);
  if(bytes.readUInt16LE(end+4)!==0 || bytes.readUInt16LE(end+6)!==0 ||
    bytes.readUInt16LE(end+8)!==count || start+bytes.readUInt32LE(end+12)!==end)throw unsupported();
  if(count>maxEntries)throw invalid('ZIP 目录最多包含 256 项。');
  const selected=[],ranges=[],names=new Set();
  let pos=start;
  for(let i=0;i<count;i++){
    const entry=readEntry(bytes,pos,end);
    const range=localRecord(bytes,entry,start);
    ranges.push(range);
    // The relevant path components are ASCII. Preserve legacy name bytes when UTF-8 was not flagged.
    const name=entry.name.toString(entry.flags&0x0800?'utf8':'latin1');
    if(/(^|\/)SKILL\.md$/i.test(name) && !/(^|\/)__MACOSX\//.test(name)){
      if(selected.length===maxSkills || entry.size>maxSkillBytes)throw invalid('每个 ZIP 最多含 16 项技能，单项最多 16 KiB。');
      if(names.has(name))throw invalid('压缩包内的技能文件路径重复。');
      names.add(name);
      selected.push({...entry,dataStart:range.dataStart});
    }
    pos=entry.next;
  }
  if(pos!==end)throw unsupported();
  ranges.sort((a,b)=>a.start-b.start);
  let previous=0;
  for(const range of ranges){
    if(range.start!==previous)throw unsupported();
    previous=range.end;
  }
  if(previous!==start)throw unsupported();
  if(!selected.length)throw invalid('压缩包内没有 SKILL.md。');
  return selected.map(entry=>decode(bytes,entry));
}
