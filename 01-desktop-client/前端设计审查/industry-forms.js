import { h, field, input, select, textarea, link, notice } from './live-ui.js';

export const packsUrl = '/v1/industry-packs';
export const profilesUrl = '/v1/knowledge/profiles';
export const packOptions = packs => packs.map(p => [p.id, p.name + ' · v' + p.revision]);
export function generationTabs() {
  const route = location.hash.slice(1);
  const tabs = [['行业包','industry'],['企业资料卡','industry/profiles'],['图片方案','image-plans'],['视频分镜','media/storyboards']];
  const selected = tabs.slice(1).find(([,path]) => route === path || route.startsWith(path + '/')) ?? tabs[0];
  return '<nav class="live-row industry-tabs" aria-label="行业创作">' + tabs.map(([name,path]) =>
    '<a href="#' + path + '"' + (path === selected[1] ? ' aria-current="page"' : '') + '>' + name + '</a>').join('') + '</nav>';
}

export async function directory(ctx, projectId, refresh=false) {
  if (globalThis.__FAI_CONFIG__?.desktopCloud) {
    const local = await ctx.api('/v1/template-market/industry-packs'+(refresh?'?refresh=true':''));
    const selection = !local.offline && projectId ? await ctx.api('/v1/projects/'+encodeURIComponent(projectId)+'/industry') : null;
    return {packs:local.items, effective:selection?.effectivePackId ?? local.defaultPackId ?? local.items[0]?.id,
      offline:local.offline === true, warnings:local.warnings ?? [],selection};
  }
  const [packs,setting] = await Promise.all([ctx.all(packsUrl), ctx.api(projectId ? '/v1/projects/'+encodeURIComponent(projectId)+'/industry' : '/v1/workspace/industry')]);
  return {packs,effective:setting.effectivePackId,offline:false,selection:setting,warnings:[]};
}

export function controls(specs, values={}, assets=[], prefix='slot') {
  return specs.map(s => {
    const name=prefix+'.'+s.key, value=values[s.key] ?? s.defaultValue ?? '';
    const required=s.required?' required':'', max=Number(s.maxLength ?? (s.type==='list'?0:s.max) ?? 0);
    const attrs=required+(max?' maxlength="'+max+'"':'')+' placeholder="'+h(s.placeholder ?? s.promptHint ?? '')+'"';
    let control;
    if (s.type==='image') control=select(name,[['','选择工作区图片'],...assets.map(a=>[a.id,a.name])],value,required);
    else if (s.type==='select') control=select(name,[['','请选择'],...(s.options ?? []).map(o=>typeof o==='string'?[o,o]:[o.value,o.label])],value,required);
    else if (s.type==='color') control=input(name,attrs+' pattern="#[0-9a-fA-F]{6}" value="'+h(value)+'"');
    else if (s.type==='list') control=textarea(name,required+' rows="3" placeholder="每行一条，按显示顺序填写"',Array.isArray(value)?value.join('\n'):value);
    else if (s.type==='textarea') control=textarea(name,attrs,value);
    else control=input(name,attrs+' value="'+h(value)+'"');
    return field(s.label+(s.required?' *':''),control);
  }).join('');
}

export function valuesFor(specs, data, prefix='slot') {
  const values={};
  for (const spec of specs) {
    const raw=String(data.get(prefix+'.'+spec.key) ?? '').trim();
    if(raw) values[spec.key]=spec.type==='list'?raw.split(/\r?\n/).map(v=>v.trim()).filter(Boolean):raw;
  }
  return values;
}
export function statusError(node, err) {
  const errors=err?.data?.errors ?? err?.body?.errors ?? err?.errors ?? [];
  node.textContent=[err.message,...errors.map(e=>e.path+' · '+e.message)].join('\n');
}

export function traceView(value) {
  const t=value.trace ?? value;
  const used=t.used ?? [...(t.fields ?? []),...(t.documents ?? [])];
  const source=x=>x.documentId?(x.name||'引用文档')+' · 片段 '+(x.ordinal+1):({profile:'企业资料卡',slot:'本次填写',default:'行业默认'}[x.source] ?? x.source ?? '');
  return '<pre class="live-result">'+h(value.prompt ?? t.prompt)+'</pre>'+notice('行业版本 '+(t.packRevision??'—')+' · 资料卡版本 '+(t.profileRevision??'—')+' · '+(value.length??value.prompt?.length??0)+' 字符')+
    '<details><summary>使用的资料与裁剪记录</summary><ul>'+used.map(x=>'<li>'+h([source(x),x.label??x.key,x.excerpt??(Array.isArray(x.value)?x.value.join('、'):x.value)].filter(Boolean).join(' · '))+(x.baseId&&x.documentId?link('查看原文','resources/'+encodeURIComponent(x.baseId)+'/'+encodeURIComponent(x.documentId)):'')+'</li>').join('')+
    (t.dropped??[]).map(x=>'<li>'+h('已略去 · '+(x.key??x.documentId??x.source??'内容')+' · '+x.reason)+'</li>').join('')+'</ul></details>';
}
