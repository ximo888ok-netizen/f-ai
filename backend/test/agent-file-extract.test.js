import assert from 'node:assert/strict';
import test from 'node:test';
import { extractAgentFile } from '../src/agent-file-extract.js';
import { readAgentFile } from '../../前端设计审查/live-agent-file.js';

function officeZip(files) {
  const blocks=[],records=[];
  let index=0;
  for(const [name,xml] of Object.entries(files)) {
    const label=Buffer.from(name),data=Buffer.from(xml);
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);
    local.writeUInt16LE(label.length,26);
    const central=Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);
    central.writeUInt16LE(label.length,28);central.writeUInt32LE(index,42);
    records.push(central,label);blocks.push(local,label,data);
    index+=local.length+label.length+data.length;
  }
  const central=Buffer.concat(records);
  const footer=Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50);footer.writeUInt16LE(records.length/2,8);footer.writeUInt16LE(records.length/2,10);
  footer.writeUInt32LE(central.length,12);footer.writeUInt32LE(index,16);
  return Buffer.concat([...blocks,central,footer]);
}

test('sparse inventory cells retain SKU, price and stock columns',async()=>{
  const source='<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>SKU</t></is></c><c r="C1" t="inlineStr"><is><t>库存</t></is></c></row>'+
    '<row><c r="A2" t="inlineStr"><is><t>SKU7</t></is></c><c r="C2"><v>18</v></c></row><row><c r="C3"><v>9</v></c></row></sheetData></worksheet>';
  const result=await read('stock.xlsx',officeZip({'xl/worksheets/sheet1.xml':source}));
  assert.deepEqual(result.text.split('\n').slice(1),['SKU\t\t库存','SKU7\t\t18','\t\t9']);
});

function textPdf() {
  const page='BT /F1 16 Tf 72 710 Td (Synthetic catalog) Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length '+page.length+' >>\nstream\n'+page+'\nendstream','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf='%PDF-1.5\n';
  const offsets=[];
  for(const [i,object] of objects.entries()){offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
  const cross=pdf.length;
  pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(pos=>String(pos).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+cross+'\n%%EOF';
  return Buffer.from(pdf);
}
const read=(name,bytes)=>extractAgentFile({name,dataBase64:bytes.toString('base64')});

test('PDF parser, Word paragraphs and XLSX values extract offline text',async ()=>{
  assert.match((await read('catalog.pdf',textPdf())).text,/Synthetic catalog/);
  const word=officeZip({'word/document.xml':'<w:document><w:body><w:p><w:t>合成资料 &amp; 测试</w:t></w:p></w:body></w:document>'});
  assert.equal((await read('catalog.docx',word)).text,'合成资料 & 测试');
  const xlsx=officeZip({
    'xl/sharedStrings.xml':'<sst><si><t>名称</t></si></sst>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>16</v></c></row></sheetData></worksheet>',
  });
  assert.match((await read('catalog.xlsx',xlsx)).text,/名称\t16/);
  const wordBomb=officeZip({'word/document.xml':'<!DOCTYPE document [<!ENTITY q SYSTEM "file:///a">]><document><t>&q;</t></document>'});
  await assert.rejects(read('invalid.docx',wordBomb),/文件读取失败/);
  await assert.rejects(read('invalid.pdf',Buffer.alloc(201*1024)),/200 KB/);
});

test('local CSV preserves UTF-8 and UTF-16 BOM encoding and rejects invalid bytes',async ()=>{
  const ctx={api(){throw new Error('Local text must not call the server');}};
  const csv=new File(['商品,规格\n合成袋,蓝色'],'listing.csv');
  assert.equal((await readAgentFile(ctx,csv)).content,'商品,规格\n合成袋,蓝色');
  const utf16=new File([Buffer.concat([Buffer.from([255,254]),Buffer.from('标题\n数据','utf16le')])],'sheet.csv');
  assert.equal((await readAgentFile(ctx,utf16)).content,'标题\n数据');
  await assert.rejects(readAgentFile(ctx,new File([Buffer.from([0xff])],'bad.csv')),/UTF-8/);
});
