import { h } from './live-ui.js';

export function safeAgentRoute(value) {
  if (typeof value!=='string' || value.length>300) return null;
  const route=value.startsWith('#')?value.slice(1):value;
  if (!/^[a-z0-9][a-z0-9_.-]*(?:\/(?:[a-z0-9_.~-]|%[\da-f]{2})+)*$/i.test(route)) return null;
  try {
    if (route.split('/').some(segment=>/^(?:\.{1,2})$|[<>"'\u0000-\u001f\\/:]/u.test(decodeURIComponent(segment)))) return null;
  } catch {return null;}
  return route;
}

function inline(value) {
  let result='', offset=0;
  for (const token of value.matchAll(/\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^()\n]*)\)/g)) {
    result+=h(value.slice(offset,token.index));
    if (token[1]) result+='<code>'+h(token[1])+'</code>';
    else if (token[2]) result+='<strong>'+h(token[2])+'</strong>';
    else {
      const route=token[4].startsWith('#') && safeAgentRoute(token[4]);
      result+=route?'<a href="#'+h(route)+'">'+h(token[3])+'</a>':h(token[0]);
    }
    offset=token.index+token[0].length;
  }
  return result+h(value.slice(offset));
}

const tableCells=line=>line.trim().replace(/^\||\|$/g,'').split('|').map(value=>value.trim());
const tableRule=line=>line?.includes('|') && tableCells(line).every(cell=>/^:?-{3,}:?$/.test(cell));
const listMark=/^\s*(?:([-*+])|(\d+)\.)\s+(.+)$/;

export function renderAgentMarkdown(value) {
  const lines=String(value ?? '').replace(/\r\n?/g,'\n').split('\n');
  const result=[];
  let list=null, code=null;
  function closeList() {if(list)result.push('</'+list+'>');list=null;}
  for (let i=0;i<lines.length;i++) {
    const line=lines[i];
    if (/^\s*\x60{3}/.test(line)) {
      closeList();
      if (code) {result.push('<pre><code>'+h(code.join('\n'))+'</code></pre>');code=null;}
      else code=[];
      continue;
    }
    if (code) {code.push(line);continue;}
    const item=listMark.exec(line);
    if (item) {
      const next=item[2]?'ol':'ul';
      if (list!==next) {closeList();list=next;result.push('<'+next+'>');}
      result.push('<li>'+inline(item[3])+'</li>');
      continue;
    }
    closeList();
    if (!line.trim()) continue;
    const heading=/^\s*(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const size=Math.min(6,heading[1].length+2);
      result.push('<h'+size+'>'+inline(heading[2])+'</h'+size+'>');
    } else if (line.includes('|') && tableRule(lines[i+1])) {
      const headers=tableCells(line);
      result.push('<div class="agent-table"><table><thead><tr>'+headers.map(cell=>'<th scope="col">'+inline(cell)+'</th>').join('')+'</tr></thead><tbody>');
      i++;
      while(lines[i+1]?.includes('|') && tableCells(lines[i+1]).length===headers.length) {
        const cells=tableCells(lines[++i]);
        result.push('<tr>'+cells.map(cell=>'<td>'+inline(cell)+'</td>').join('')+'</tr>');
      }
      result.push('</tbody></table></div>');
    } else result.push('<p>'+inline(line)+'</p>');
  }
  closeList();
  if (code) result.push('<pre><code>'+h(code.join('\n'))+'</code></pre>');
  return result.join('');
}
