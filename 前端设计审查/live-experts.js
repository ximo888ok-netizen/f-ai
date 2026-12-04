import { confirmDialog, action, form, heading, item, link, list, notice, panel, path } from './live-ui.js';

import { libraryFields, libraryDefinition } from './library-forms.js';
import { availableGuidance, guidanceStatus } from './library-collections.js';
import { libraryDirectory } from './library-directory.js';

const root='/v1/library';
const kinds={expert:'专家',team:'专家团'};
const base='library/experts';
export async function experts(ctx) {
  const [,id,arg]=ctx.args;
  if (!id || id === 'search') return libraryDirectory(ctx, 'experts', arg ? decodeURIComponent(arg) : '');
  const entries=await ctx.all(root);
  const fresh=id==='new';
  const entry=fresh?{kind:arg,name:'',description:'',instructions:'',relatedIds:[]}:entries.find(e=>e.id===id);
  if(!entry || !Object.hasOwn(kinds,entry.kind) || (fresh && !ctx.manager))throw new Error('当前工作区无法访问该定义。');
  const related=entries.filter(e=>e.kind===(entry.kind==='team'?'expert':'skill'));
  const updatable=ctx.manager&&!entry.builtin;
  const usable=availableGuidance(entries).some(other=>other.id===entry.id);
  ctx.html(heading(fresh?'新建'+kinds[entry.kind]:entry.name)+link('返回专家库',base)+
    (!fresh?panel('工作要求',notice('版本 '+entry.revision+' · '+(entry.builtin?'内置':'工作区自建'))+notice(entry.instructions)+
      list(related.filter(e=>entry.relatedIds.includes(e.id)),e=>item(e.name,kinds[e.kind]??'技能',link('查看详情',e.kind==='skill'?'skills/'+path(e.id):base+'/'+path(e.id))),'无关联条目。')+
      (usable?link('在助理中调用','chat/new/'+entry.kind+'/'+entry.id)+link('带入模型对话','models/expert/'+entry.id):notice(guidanceStatus(entry,false)))+
      (ctx.manager?action(entry.enabled?'停用':'启用','expert-state'):'') ):'')+
    (updatable?panel('定义',form('expert-edit',libraryFields(entry,related),'保存')+(!fresh?action('删除自定义定义','expert-delete'):'')):''));
  if(updatable)ctx.submit('expert-edit',async data=>{
    const body=libraryDefinition(data);
    const saved=await ctx.api(fresh?root:root+'/'+path(id),{method:fresh?'POST':'PUT',body:fresh?{kind:entry.kind,...body}:{...body,revision:entry.revision}});
    ctx.go(base+'/'+saved.id);
  });
  if(!fresh && ctx.manager)ctx.click('expert-state',async()=>{await ctx.api(root+'/'+path(id)+'/state',{method:'PUT',body:{enabled:!entry.enabled}});ctx.reload();});
  if(!fresh && updatable)ctx.click('expert-delete',async()=>{if(await confirmDialog('确认操作', '删除这个自定义定义？')){await ctx.api(root+'/'+path(id),{method:'DELETE'});ctx.go(base);}});
}
