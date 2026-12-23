import { inflateRawSync } from 'node:zlib';
import sax from 'sax';

const maxXml=4*1024*1024;
const maxEntries=1800;

function zipDirectory(data,xmlBudget=maxXml) {
  let footer=-1;
  for (let index=data.length-22;index>=Math.max(0,data.length-65557);index--) {
    if (data.readUInt32LE(index)===0x06054b50 && index+22+data.readUInt16LE(index+20)===data.length) {
      footer=index;break;
    }
  }
  if (footer<0 || data.readUInt16LE(footer+4) || data.readUInt16LE(footer+6)) throw new Error('invalid archive');
  const entries=data.readUInt16LE(footer+10);
  const size=data.readUInt32LE(footer+12);
  let cursor=data.readUInt32LE(footer+16);
  if (entries>maxEntries || cursor+size!==footer) throw new Error('invalid archive directory');
  const files=new Map();
  for(let index=0;index<entries;index++) {
    if (cursor+46>footer || data.readUInt32LE(cursor)!==0x02014b50) throw new Error('invalid archive entry');
    const flags=data.readUInt16LE(cursor+8),method=data.readUInt16LE(cursor+10);
    const packed=data.readUInt32LE(cursor+20),unpacked=data.readUInt32LE(cursor+24);
    const length=data.readUInt16LE(cursor+28),extra=data.readUInt16LE(cursor+30),comment=data.readUInt16LE(cursor+32);
    const start=data.readUInt32LE(cursor+42);
    const next=cursor+46+length+extra+comment;
    if(next>footer || start+30>footer) throw new Error('invalid archive offset');
    const name=data.toString('utf8',cursor+46,cursor+46+length);
    if(files.has(name))throw new Error('duplicate archive entry');
    files.set(name,{flags,method,packed,unpacked,start});
    cursor=next;
  }
  if(cursor!==footer)throw new Error('invalid archive directory length');
  let remaining=xmlBudget;
  return {names:[...files.keys()],get(name){
    const file=files.get(name);
    if(!file)return null;
    const {flags,method,packed,unpacked,start}=file;
    if ((flags&1) || ![0,8].includes(method) || unpacked>remaining || data.readUInt32LE(start)!==0x04034b50) {
      throw new Error('unsupported archive entry');
    }
    const offset=start+30+data.readUInt16LE(start+26)+data.readUInt16LE(start+28);
    if (offset+packed>footer || (method===0 && packed!==unpacked)) throw new Error('invalid archive contents');
    const part=data.subarray(offset,offset+packed);
    const output=method===8?inflateRawSync(part,{maxOutputLength:Math.max(1,unpacked)}):part;
    if(output.length!==unpacked)throw new Error('incorrect archive length');
    remaining-=unpacked;
    return new TextDecoder('utf-8',{fatal:true}).decode(output);
  }};
}

function xml(source,{enter=()=>{},leave=()=>{},text=()=>{}}) {
  const parser=sax.parser(true,{xmlns:false});
  parser.ondoctype=()=>{throw new Error('XML definitions are unsupported');};
  parser.onopentag=node=>enter(node.name.split(':').at(-1),node.attributes);
  parser.onclosetag=name=>leave(name.split(':').at(-1));
  parser.ontext=parser.oncdata=text;
  parser.write(source).close();
}

function wordText(source,onParagraph) {
  const segments=[];
  let capture=false,start=0,paragraph=0,level=0;
  xml(source,{
    enter(name,attrs){
      if(name==='t')capture=true;
      else if(name==='pStyle')level=Number(/^(?:heading|标题)\s*([1-9])$/iu.exec(attrs['w:val']??'')?.[1]??0);
      else if(name==='tab')segments.push('\t');
      else if(name==='br')segments.push('\n');
    },
    leave(name){
      if(name==='t')capture=false;
      else if(name==='p'){
        if(onParagraph)onParagraph(segments.slice(start).join(''),++paragraph,level);
        segments.push('\n');
        start=segments.length;
        level=0;
      }
    },
    text(chunk){if(capture)segments.push(chunk);},
  });
  return {text:segments.join(''),truncated:false};
}

function sharedStrings(source) {
  const strings=[];
  if(!source)return strings;
  let text='',capture=false;
  xml(source,{
    enter(name){if(name==='si')text='';else if(name==='t')capture=true;},
    leave(name){if(name==='si')strings.push(text);else if(name==='t')capture=false;},
    text(chunk){if(capture)text+=chunk;},
  });
  return strings;
}

function workbookNames(archive) {
  const locations=new Map(), sheets=new Map();
  const relationships=archive.get('xl/_rels/workbook.xml.rels');
  if (relationships) xml(relationships,{enter(name,{Id,Target,TargetMode}){
    if (name!=='Relationship' || TargetMode==='External') return;
    const pathname=Target?.startsWith('/')?Target.slice(1):'xl/'+Target;
    if (/^xl\/worksheets\/sheet\d{1,5}\.xml$/.test(pathname)) locations.set(Id,pathname);
  }});
  const workbook=archive.get('xl/workbook.xml');
  if(workbook)xml(workbook,{enter(name,attributes){
    const location=locations.get(attributes['r:id']);
    if(name==='sheet' && location && attributes.name)sheets.set(location,attributes.name);
  }});
  return sheets;
}

function sheetText(source,strings,onRow) {
  const lines=[];
  let value='',kind='',capture=false,cells=[],size=0,rowNumber=0,previousRow=0,formula=false,explicitRow=false;
  xml(source,{
    enter(name,attrs){
      if(name==='row'){
        cells=[];
        previousRow=rowNumber;
        explicitRow=attrs.r!==undefined;
        rowNumber=Number(attrs.r??rowNumber+1);
        if(onRow && (!Number.isSafeInteger(rowNumber)||rowNumber<=previousRow||rowNumber>1048576))throw new Error('invalid row');
      }
      if(name==='c'){
        const coordinate=/^([A-Z]{1,3})([1-9]\d*)$/.exec(attrs.r ?? '');
        const column=coordinate?.[1];
        if(column){
          if(onRow){
            const actual=Number(coordinate[2]);
            if(actual<=previousRow||actual>1048576||((explicitRow||cells.length)&&actual!==rowNumber))throw new Error('invalid row coordinate');
            rowNumber=actual;
          }
          let position=0;
          for(const letter of column)position=position*26+letter.charCodeAt(0)-64;
          if(position>16384 || position<=cells.length)throw new Error('invalid cell position');
          cells.length=position-1;
        }
        kind=attrs.t ?? '';value='';formula=false;
      }
      if(name==='f')formula=true;
      if(name==='v' || (name==='t' && kind==='inlineStr'))capture=true;
    },
    leave(name){
      if(name==='v' || name==='t')capture=false;
      if(name==='c'){
        // Do not treat a potentially stale formula cache as an authoritative price.
        cells.push(formula && onRow ? '[公式]' : kind==='s'?strings[Number(value)] ?? '':value);
      }
      if(name==='row' && onRow && cells.some(Boolean)){
        onRow(cells,rowNumber);
      }else if(name==='row' && size<64000 && cells.some(Boolean)){
        const line=cells.join('\t');
        size+=line.length+1;
        if(size<=64000)lines.push(line);
        else if(size-line.length-1<64000)lines.push(line.slice(0,64000-(size-line.length-1)));
      }
    },
    text(chunk){if(capture)value+=chunk;},
  });
  return lines.join('\n');
}

export function readOffice(data,extension,{onRow,onParagraph}={}) {
  // Background imports run in a bounded worker and receive complete rows/paragraphs.
  // The interactive attachment reader retains its original, lower XML budget.
  const archive=zipDirectory(data,onRow||onParagraph?20*1024*1024:maxXml);
  if(extension==='docx'){
    const document=archive.get('word/document.xml');
    if(!document)throw new Error('missing Word document');
    return wordText(document,onParagraph);
  }
  const titles=workbookNames(archive);
  let sheets=[...titles.keys()];
  if(!sheets.length)sheets=archive.names.filter(name=>/^xl\/worksheets\/sheet\d{1,5}\.xml$/.test(name))
    .sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
  if(!sheets.length)throw new Error('missing worksheets');
  const strings=sharedStrings(archive.get('xl/sharedStrings.xml'));
  const selected=sheets.slice(0,onRow?40:12);
  return {text:selected.map((sheet,index)=>{
    const contents=archive.get(sheet);
    if(!contents)throw new Error('missing worksheet');
    const label=titles.get(sheet)??String(index+1);
    return '工作表 '+label+'\n'+sheetText(contents,strings,onRow?(cells,row)=>onRow(label,cells,row):undefined);
  }).join('\n\n'),truncated:selected.length<sheets.length};
}
