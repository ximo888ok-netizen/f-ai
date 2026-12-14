import { field, form, h, heading, input, link, notice, panel, select, textarea } from './live-ui.js';
import { generationTabs, packsUrl, statusError } from './industry-forms.js';

const sections=[
  ['categories','类目',[['id','标识'],['name','名称'],['sort','排序','number']]],
  ['templates','市场模板',[['templateId','参考模板','template'],['category','类目标识'],['route','用途',['layout','image-ai','video']],['order','排序','number'],['referenceAssetId','自有参考图','asset']]],
  ['slots.texts','填写项',[['key','字段标识'],['label','名称'],['type','输入方式',['text','textarea','select']],['max','字数上限','number'],['required','必填','check'],['placeholder','填写示例'],['defaultValue','默认文字'],['options','候选项','lines']]],
  ['photoRoles','照片角色',[['role','角色标识'],['label','名称']]],
  ['slots.assets','素材项',[['key','字段标识'],['label','名称'],['role','照片角色'],['min','最少张数','number'],['max','最多张数','number'],['required','必填','check']]],
  ['knowledge.fields','企业资料字段',[['key','字段标识'],['label','名称'],['type','类型',['text','textarea','list','color','select','image']],['maxLength','单项字数','number'],['max','列表长度','number'],['required','必填','check'],['promptHint','填写提示'],['options','候选项','lines']]],
  ['video.templates','分镜模板',[['id','标识'],['name','名称'],['prompt','镜头方向'],['storyboardHints','分镜时间轴（每行填写 开始秒 | 结束秒 | 镜头说明）','shots']]],
];
const lines=s=>String(s??'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
const at=(obj,key)=>key.split('.').reduce((o,k)=>o?.[k],obj);
function assign(obj,key,value){const keys=key.split('.');let part=obj;for(const k of keys.slice(0,-1))part=part[k]??={};part[keys.at(-1)]=value;}
const newPack=()=>({schemaVersion:1,name:'',packKey:'',locale:'zh-CN',categories:[{id:'poster',name:'海报',sort:1}],templates:[],slots:{texts:[{key:'title',type:'text',label:'标题',max:80,required:true}],assets:[]},photoRoles:[],knowledge:{fields:[{key:'brief',label:'主题简介',type:'textarea',maxLength:400}],docSnippetLimit:3},prompt:{system:'',constraints:[],negative:'',maxChars:2000},video:{templates:[]},compliance:{bannedWords:[],requireConsent:false}});

export async function editPack(ctx,packs,id) {
  const pack=packs.find(p=>p.id===id);
  if(id && !pack) throw Error('行业包不可用。');
  if(!ctx.manager || pack?.source==='builtin') throw Error('此行业包仅可查看。请先复制到当前工作区。');
  const definition=structuredClone(pack?.definition??newPack());
  const available=[...new Set(packs.flatMap(p=>p.definition.templates.map(t=>t.templateId)))].sort();
  const assets=(await ctx.all('/v1/assets')).filter(a=>a.mediaType?.startsWith('image/'));
  if(!ctx.active())return;
  const simple=(key,label,attrs='')=>field(label,input(key,attrs+' value="'+h(at(definition,key))+'"'));
  const many=(key,label)=>field(label,textarea(key,'rows="3"',(at(definition,key)??[]).join('\n')));
  function rowMarkup(def,values={}, index='') {
    return '<fieldset data-record data-index="'+index+'">'+def.map(([key,label,kind])=>{
      const v=values[key];
      const attrs='data-key="'+h(key)+'"';
      let control;
      if(Array.isArray(kind))control=select(key,kind.map(k=>[k,k]),v,attrs);
      else if(kind==='template')control=select(key,[['','选择参考模板'],...available.map(k=>[k,k])],v,attrs);
      else if(kind==='asset')control=select(key,[['','使用模板素材'],...assets.map(a=>[a.id,a.name])],v,attrs);
      else if(kind==='check')control=input(key,'type="checkbox" '+attrs+(v?' checked':''));
      else if(kind==='shots')control=textarea(key,attrs+' rows="3"',(v??[]).map(s=>[s.start,s.end,s.hint].join(' | ')).join('\n'));
      else if(kind==='lines')control=textarea(key,attrs+' rows="2"',Array.isArray(v)?v.join('\n'):v);
      else control=input(key,attrs+' type="'+(kind==='number'?'number':'text')+'" value="'+h(v)+'"');
      return field(label,control);
    }).join('')+'<button type="button" class="plain" data-remove>移除此项</button></fieldset>';
  }
  const groups=sections.map(([key,title,def])=>'<details data-group="'+key+'"><summary>'+h(title)+'</summary>'+
    (at(definition,key)??[]).map((v,i)=>rowMarkup(def,v,i)).join('')+'<button type="button" class="plain" data-add>添加'+h(title)+'</button></details>').join('');
  const content=simple('name','行业名称','required maxlength="60"')+simple('packKey','行业标识','required pattern="[a-z0-9][a-z0-9-]{0,63}"')+
    simple('titleKey','用作标题的字段标识','maxlength="64" placeholder="留空时使用第一个填写项"')+
    simple('locale','生成语言','required')+simple('description','说明','maxlength="200"')+groups+
    field('生成指导',textarea('system','required maxlength="300"',definition.prompt.system))+
    many('prompt.constraints','生成约束（每行一条）')+simple('prompt.negative','避免出现的内容')+simple('prompt.maxChars','提示词字数预算','type="number" min="500" max="4000"')+
    simple('knowledge.docSnippetLimit','最多检索片段','type="number" min="0" max="5"')+many('compliance.bannedWords','禁用词（每行一条）')+
    field('使用人物素材时须确认授权',input('requireConsent','type="checkbox"'+(definition.compliance?.requireConsent?' checked':'')))+'<output data-errors role="alert"></output>';
  ctx.html(heading(pack?'编辑行业包':'新建行业包')+generationTabs()+panel('行业定义',form('pack-editor',content,'校验并保存')));
  const node=document.querySelector('[data-form=pack-editor]');
  for(const [key,,def] of sections){
    const group=node.querySelector('[data-group="'+key+'"]');
    group.querySelector('[data-add]').onclick=e=>e.currentTarget.insertAdjacentHTML('beforebegin',rowMarkup(def));
    group.addEventListener('click',e=>e.target.closest('[data-remove]')?.closest('[data-record]')?.remove());
  }
  ctx.submit('pack-editor',async data=>{
    const next=structuredClone(definition);
    for(const key of ['name','packKey','locale','description','prompt.negative'])assign(next,key,data.get(key).trim());
    for(const key of ['prompt.maxChars','knowledge.docSnippetLimit'])assign(next,key,Number(data.get(key)));
    for(const key of ['prompt.constraints','compliance.bannedWords'])assign(next,key,lines(data.get(key)));
    next.prompt.system=data.get('system').trim();next.compliance.requireConsent=data.has('requireConsent');
    for(const [key,,def] of sections){
      const records=Array.from(node.querySelectorAll('[data-group="'+key+'"] [data-record]'),r=>{
        const original=r.dataset.index===''?{}:structuredClone(at(definition,key)[Number(r.dataset.index)]);
        for(const [k,,kind] of def){const c=r.querySelector('[data-key="'+k+'"]');
          if(kind==='check')original[k]=c.checked;
          else if(!c.value.trim())delete original[k];
          else if(kind==='shots')original[k]=lines(c.value).map(line=>{const [start,end,...hint]=line.split('|');return {start:Number(start),end:Number(end),hint:hint.join('|').trim()};});
          else original[k]=kind==='number'?Number(c.value):kind==='lines'?lines(c.value):c.value.trim();}
        return original;
      });
      assign(next,key,records);
    }
    const titleKey=data.get('titleKey').trim();if(titleKey)next.titleKey=titleKey;else delete next.titleKey;
    const out=node.querySelector('output'); out.textContent='';
    try {
      for(const [key,label,def] of sections){
        const rows=at(next,key),first=def[0][0];const ids=new Set();
        if(['categories','templates','slots.texts','knowledge.fields'].includes(key)&&!rows.length)throw Error(label+'至少需要一项。');
        for(const [i,row] of rows.entries()){
          if(!row[first]||ids.has(row[first]))throw Error(label+'第 '+(i+1)+' 项的标识为空或重复。');
          ids.add(row[first]);
        }
      }
      if(next.titleKey&&!next.slots.texts.some(t=>t.key===next.titleKey))throw Error('标题字段必须对应已声明的填写项。');
      for(const entry of next.templates){if(!next.categories.some(c=>c.id===entry.category))throw Error('模板 '+entry.templateId+' 的类目标识不存在。');}
      const response=await ctx.api(pack?packsUrl+'/'+id:packsUrl,{method:pack?'PATCH':'POST',body:pack?{revision:pack.revision,definition:next}:{definition:next}});
      ctx.go('industry/view/'+(response.id??id));
    } catch(e){statusError(out,e);}
  });
}
