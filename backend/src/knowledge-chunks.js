import { invalid } from './http.js';

// Offsets are Unicode code points within a source segment. Never mix spreadsheet
// rows, OCR pages or timed captions, even when two consecutive segments are short.
export function chunkDocument(content, segments) {
  const parts = segments?.length ? segments : [{text:content}];
  const chunks = [];
  for (const [segment,part] of parts.entries()) {
    const points = Array.from(part.text);
    let start = 0;
    while (start < points.length) {
      let end = Math.min(start+1000,points.length);
      let next = end;
      if (end < points.length) {
        const tail = points.slice(start+600,end).join('');
        const heading = [...tail.matchAll(/\n(?=#{1,6}\s|第[一二三四五六七八九十\d]+[章节])/gu)].at(-1);
        const paragraph = tail.lastIndexOf('\n\n');
        const stop = Math.max(...['\n','。','！','？','. '].map(sep=>tail.lastIndexOf(sep)));
        const boundary = heading?.index ?? (paragraph>=0 ? paragraph : stop);
        if (boundary>=0) end = start+600+Array.from(tail.slice(0,boundary+1)).length;
        next = heading ? end : end-100;
      }
      const text = points.slice(start,end).join('');
      if (text.trim()) chunks.push({content:text,source:{...part.source,segment,start,end}});
      if (chunks.length>5000) throw invalid('单份文档最多 5000 个片段，请拆分导入。');
      start = next;
    }
  }
  if (!chunks.length) throw invalid('未提取到可索引的内容。');
  return chunks;
}

export async function indexDocument(db,id,content,segments) {
  const chunks = chunkDocument(content,segments);
  await db.query('INSERT INTO document_chunks(document_id,ordinal,content,source) '+
    'SELECT $1,(n-1)::integer,entry->>\'content\',entry->\'source\' FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS c(entry,n)',
    [id,JSON.stringify(chunks)]);
}
