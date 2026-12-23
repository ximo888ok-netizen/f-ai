import { parentPort, workerData } from 'node:worker_threads';
import { readOffice } from './agent-office-reader.js';
import { readImage, readPdf, transcribeWav } from './knowledge-ingest-media.js';

export class ImportProblem extends Error {
  constructor(code) {
    super(code);
    this.code=code;
  }
}

function decode(bytes) {
  const encoding=bytes[0]===255 && bytes[1]===254 ? 'utf-16le' :
    bytes[0]===254 && bytes[1]===255 ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding,{fatal:true}).decode(bytes).replace(/\r\n?/g,'\n');
}

// Parse physical lines, not split(','). Quoted descriptions often contain line breaks.
function delimited(input,delimiter,onRow) {
  let row=[],field='',quoted=false,closed=false,line=1,start=1;
  for(let i=0;i<=input.length;i++){
    const char=i<input.length?input[i]:'\n';
    if(quoted){
      if(char==='"'){
        if(input[i+1]==='"'){field+='"';i++;}
        else {quoted=false;closed=true;}
      }else{
        if(char==='\n')line++;
        field+=char;
      }
    }else if(char===delimiter || char==='\n'){
      if(row.length>=128)throw new ImportProblem('TABLE_LIMIT');
      row.push(field);
      field='';closed=false;
      if(char==='\n'){
        if(row.some(cell=>cell.trim()))onRow('CSV',row,start);
        row=[];
        start=++line;
      }
    }else if(closed || char==='"' && field!==''){
      throw new ImportProblem('INVALID_TABLE');
    }else if(char==='"')quoted=true;
    else field+=char;
    if(field.length>8192)throw new ImportProblem('TABLE_LIMIT');
  }
  if(quoted)throw new ImportProblem('INVALID_TABLE');
}

function tableReader(add) {
  const headers=new Map();
  return (sheet,values,row)=>{
    if(sheet.length>128 || values.length>128)throw new ImportProblem('TABLE_LIMIT');
    const cells=Array.from(values,cell=>String(cell??'').trim());
    let header=headers.get(sheet);
    if(!header){
      const names=new Set();
      header=cells.map((key,n)=>{
        const label=key||'列'+(n+1);
        if(label.length>100 || names.has(label) || ['__proto__','constructor','prototype'].includes(label))throw new ImportProblem('INVALID_TABLE');
        names.add(label);
        return label;
      });
      headers.set(sheet,header);
      return;
    }
    if(cells.length>header.length && cells.slice(header.length).some(Boolean))throw new ImportProblem('INVALID_TABLE');
    const fields=header.map((key,i)=>[key,cells[i]??'']);
    if(fields.some(([,value])=>value.length>2048))throw new ImportProblem('TABLE_LIMIT');
    const text=fields.filter(([,value])=>value).map(([key,value])=>key+'：'+value).join('；');
    if(text.length>8192 || JSON.stringify(fields).length>16384)throw new ImportProblem('TABLE_LIMIT');
    if(text)add(text,{sheet,row,cells:Object.fromEntries(fields)});
  };
}

function parseSubtitles(input,add) {
  function time(value){
    const units=value.replace(',','.').split(':').map(Number);
    if(units.slice(-2).some(x=>x>=60))throw new ImportProblem('INVALID_TIMELINE');
    return Math.round(units.reduce((sum,n)=>sum*60+n,0)*1000);
  }
  let prior=0;
  for(const block of input.trim().split(/\n\s*\n/)){
    if(/^(?:WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(block))continue;
    const match=block.match(/^(?:[^\n]*\n)?((?:\d{1,3}:)?\d\d:\d\d[.,]\d{3})\s*-->\s*((?:\d{1,3}:)?\d\d:\d\d[.,]\d{3})[^\n]*\n([\s\S]+)$/);
    if(!match)throw new ImportProblem('INVALID_TIMELINE');
    const startMs=time(match[1]),endMs=time(match[2]);
    if(startMs<prior||endMs<=startMs)throw new ImportProblem('INVALID_TIMELINE');
    prior=startMs;
    add(match[3].replace(/<[^>\n]{1,64}>/g,''),{startMs,endMs});
  }
}

export async function parseFile(name,bytes) {
  const extension=name.slice(name.lastIndexOf('.')+1).toLowerCase();
  const segments=[];
  let size=0,metadataSize=0;
  const add=(raw,source={})=>{
    const text=raw.trim();
    if(!text)return;
    size+=text.length+1;
    metadataSize+=JSON.stringify(source).length+name.length;
    if(size>1_000_000||segments.length>=20000||metadataSize>6_000_000)throw new ImportProblem('TEXT_LIMIT');
    if(text.includes('\0')||JSON.stringify(source).includes('\\u0000'))throw new ImportProblem('INVALID_CONTENT');
    segments.push({text,source:{...source,file:name}});
  };
  const onRow=tableReader(add);
  const titles=[];
  const onParagraph=(text,paragraph,level)=>{
    if(level){titles.length=level-1;titles.push(text.trim().slice(0,100));}
    const heading=titles.filter(Boolean).join(' / ');
    add(text,{paragraph,...(heading?{heading}:{})});
  };
  if(extension==='docx'||extension==='xlsx'){
    const result=readOffice(bytes,extension,{onRow,onParagraph});
    if(result.truncated)throw new ImportProblem('TABLE_LIMIT');
  }else if(extension==='pdf')await readPdf(bytes,add);
  else if(['png','jpeg','jpg'].includes(extension))await readImage(name,bytes,add);
  else if(extension==='wav')await transcribeWav(bytes,add);
  else if(['txt','md','markdown','csv','tsv','srt','vtt'].includes(extension)){
    const source=decode(bytes);
    if(source.length>2_000_000)throw new ImportProblem('TEXT_LIMIT');
    if(extension==='csv'||extension==='tsv')delimited(source,extension==='csv'?',':'\t',onRow);
    else if(extension==='srt'||extension==='vtt')parseSubtitles(source,add);
    else if(extension==='txt')add(source,{line:1});
    else {
      let lines=[],start=1;
      const flush=()=>{add(lines.join('\n'),{line:start,heading:titles.filter(Boolean).join(' / ')});lines=[];};
      let line=0;
      for(const part of source.split('\n')){
        line++;
        const match=/^(#{1,6})\s+(.+)/.exec(part);
        if(match){
          flush();
          start=line;
          titles.length=match[1].length-1;
          titles.push(match[2].trim().slice(0,100));
        }
        lines.push(part);
      }
      flush();
    }
  }else throw new ImportProblem('UNSUPPORTED');
  if(!segments.length)throw new ImportProblem('EMPTY');
  return {segments,content:segments.map(s=>s.text).join('\n')};
}

if(parentPort && workerData?.knowledgeIngest){
  try{
    const result=await parseFile(workerData.name,Buffer.from(workerData.bytes.buffer,workerData.bytes.byteOffset,workerData.bytes.byteLength));
    parentPort.postMessage({result});
  }catch(error){
    // Library errors may include source text. Only surface stable status codes.
    parentPort.postMessage({error:error.code??'INVALID_CONTENT'});
  }
}
