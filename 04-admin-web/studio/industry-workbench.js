import { action, confirmDialog, date, field, form, h, heading, input, item, link, list, notice, panel, path, select, uid } from './live-ui.js';
import { controls, directory, generationTabs, packOptions, packsUrl, profilesUrl, statusError, traceView, valuesFor } from './industry-forms.js';
import { editPack } from './industry-pack-editor.js';

const originName={builtin:'内置',custom:'企业自建',workspace:'企业自建',imported:'导入',import:'导入'};
const packLink=id=>link('查看行业包','industry/view/'+path(id));
const profilesLink=link('返回企业资料卡','industry/profiles');
async function profilesPage(ctx,packs,id,mode,fromImage) {
  const entries=await ctx.all(profilesUrl);
  if(!ctx.active())return;
  if(!id) {
    ctx.html(heading('企业资料卡')+generationTabs()+packs.map(p=>panel(p.name,
      link('新建资料卡','industry/profiles/new/'+path(p.id))+
      list(entries.filter(r=>r.packId===p.id),r=>item(r.title,'版本 '+r.revision+' · 必填项完整度 '+complete(r,p)+'%',link('查看与编辑','industry/profiles/'+path(r.id)))))).join(''));
    return;
  }
  const row=id==='new'?null:await ctx.api(profilesUrl+'/'+path(id));
  const pack=packs.find(p=>p.id===(row?.packId??mode));
  if(!pack)throw Error('此资料卡的行业包不可用。');
  const [assets,bases,products]=await Promise.all([pack.definition.knowledge.fields.some(f=>f.type==='image')?ctx.all('/v1/assets'):[],ctx.all('/v1/knowledge/bases?usage=creation'),
    pack.id==='97d42af0-0000-4000-8000-000000000001'?ctx.all('/v1/studio/products').catch(e=>{if(e.status===403)return [];throw e;}):[]]);
  if(!ctx.active())return;
  const specs=pack.definition.knowledge.fields, clone=mode==='copy';
  const content=(products.length?field('从商品档案预填',select('product',[['','选择已有商品'],...products.map(p=>[p.id,p.name+' · '+p.sku])]))+
    action('填入商品资料','fill-product'):'')+field('资料卡标题',input('title','required maxlength="120" value="'+h((row?.title??'')+(clone?' 副本':''))+'"'))+
    field('关联主题 ID（选填）',input('subjectId','placeholder="商品、课程或剧集的 UUID" value="'+h(row?.subjectId??'')+'"'))+
    field('授权范围',select('baseId',[['','工作区成员'],...bases.map(b=>[b.id,b.name])],row?.baseId))+
    controls(specs,row?.fields,assets.filter(a=>a.mediaType?.startsWith('image/')),'profile')+
    '<output role="alert"></output>';
  ctx.html(heading(clone?'复制资料卡':row?row.title:'新建资料卡',pack.name)+profilesLink+
    panel('资料字段',form('industry-profile',content,'保存资料卡'))+
    (row&&!clone?link('复制为新卡','industry/profiles/'+path(id)+'/copy')+
      (ctx.manager||row.createdBy===ctx.account.id?action('删除资料卡','delete-profile'):''):''));
  ctx.click('fill-product',(_,button)=>{const node=button.closest('form'),p=products.find(x=>x.id===node.elements.product.value);if(!p)return;
    node.elements.title.value=p.name;node.elements.subjectId.value=p.id;
    if(node.elements['profile.specs'])node.elements['profile.specs'].value='SKU '+p.sku;
    if(node.elements['profile.sellingPoints']&&p.description)node.elements['profile.sellingPoints'].value=p.description.trim();
  });
  ctx.submit('industry-profile',async (data,node)=>{
    const editing=row&&!clone,body={title:data.get('title').trim(),fields:valuesFor(specs,data,'profile'),baseId:data.get('baseId')||null,subjectId:data.get('subjectId').trim()||null};
    if(editing)body.revision=row.revision;else body.packId=pack.id;
    try{const saved=await ctx.api(editing?profilesUrl+'/'+path(id):profilesUrl,{method:editing?'PUT':'POST',body});
      ctx.notify?.((saved.warnings?.length?'已保存，'+saved.warnings.map(w=>w.message??w).join('、'):'资料卡已保存。'));
      if(fromImage==='image') {
        sessionStorage.setItem('fai.industry.profile:'+ctx.account.id+':'+ctx.workspace.id,saved.id??id);
        ctx.go('image-plans');
      }else ctx.go('industry/profiles');
    }catch(e){statusError(node.querySelector('output'),e);}
  });
  ctx.click('delete-profile',async()=>{if(await confirmDialog('删除资料卡',row.title,'删除')){
    await ctx.api(profilesUrl+'/'+path(id),{method:'DELETE'});ctx.go('industry/profiles');}});
}
function complete(row,pack){const required=pack.definition.knowledge.fields.filter(f=>f.required);return required.length?Math.round(100*required.filter(f=>String(row.fields?.[f.key]??'').trim()).length/required.length):100;}

export async function industryWorkbench(ctx) {
  const [view,id,mode,back]=ctx.args;
  if(view==='trace'){const trace=await ctx.api('/v1/generation/traces/'+path(id));ctx.html(heading('生成依据')+generationTabs()+panel('已保存的提示词',traceView(trace)));return;}
  const project=view==='project'?id:null;
  const {packs,effective,offline,selection,warnings}=await directory(ctx,project,true);
  if(!ctx.active())return;
  if(view==='profiles'&&!offline)return profilesPage(ctx,packs,id,mode,back);
  if(view==='edit'&&!offline)return editPack(ctx,packs,id);
  if (offline && ['profiles','edit'].includes(view)) {
    const title = view === 'profiles' ? '企业资料卡' : '编辑行业包';
    ctx.html(heading(title) + generationTabs() + panel('需要行业同步服务',
      notice(warnings.join(' ')) + action('重新连接','retry-industry') + link('查看本机模板','desk/templates')));
    ctx.click('retry-industry',() => ctx.reload());
    return;
  }
  const selected=packs.find(p=>p.id===id);
  if(view==='view'){
    if(!selected)throw Error('行业包不可用。');
    const d=selected.definition;
    ctx.html(heading(selected.name,d.description)+generationTabs()+panel('行业规则',
      notice('v'+selected.revision+' · '+(originName[selected.source]??selected.source)+' · '+d.locale)+
      item('生成指导',d.prompt.system)+item('填写项',d.slots.texts.map(f=>f.label).join('、'))+
      item('照片角色',(d.photoRoles??[]).map(f=>f.label).join('、'))+
      item('企业知识',d.knowledge.fields.map(f=>f.label).join('、'))+
      item('生成约束',(d.prompt.constraints??[]).join('；'))+
      item('分镜模板',(d.video?.templates??[]).map(t=>t.name).join('、')))+
      (ctx.manager&&!offline?panel('维护行业包',form('duplicate-pack',field('副本标识',input('packKey','required pattern="[a-z0-9][a-z0-9-]{0,63}" value="'+h(selected.packKey.slice(0,50)+'-copy')+'"'))+
        field('副本名称',input('name','required maxlength="60" value="'+h(selected.name+' 副本')+'"')),'复制后编辑')+
        (selected.source==='builtin'?'':link('编辑定义','industry/edit/'+path(id))+action('归档行业包','archive-pack'))):''));
    ctx.submit('duplicate-pack',async data=>{const r=await ctx.api(packsUrl+'/'+path(id)+'/duplicate',{method:'POST',body:{packKey:data.get('packKey'),name:data.get('name')}});ctx.go('industry/edit/'+path(r.id));});
    ctx.click('archive-pack',async()=>{if(await confirmDialog('归档行业包','归档后将从新建内容的选择列表中移除。','归档')){
      await ctx.api(packsUrl+'/'+path(id),{method:'PATCH',body:{revision:selected.revision,archived:true}});ctx.go('industry');}});
    return;
  }
  const current=packs.find(p=>p.id===effective);
  let setting='';
  if((ctx.manager||selection?.canEdit)&&!offline){
    const explicit=project?selection.packId:effective;
    setting=form('industry-default',field(project?'项目使用的行业':'工作区默认行业',select('packId',project?[['','跟随工作区'],...packOptions(packs)]:packOptions(packs),explicit??''))+
      notice('此设置应用于之后新建的内容。'),'保存行业设置');
  } else setting=offline ? notice(warnings.join(' '))+link('查看本机模板','desk/templates') : notice('当前行业 · '+(current?.name??'未选择'));
  ctx.html(heading(project?'项目行业设置':'行业工作台')+generationTabs()+panel(project?'项目覆盖':'工作区默认',setting)+
    panel('可用行业包',action('刷新行业包','refresh-packs')+'<div class="industry-pack-grid">'+list(packs,pack => {
      const meta = [originName[pack.source] ?? pack.source,'v'+pack.revision, pack.definition.knowledge.fields.length+' 个资料字段'];
      if (pack.baseCurrentRevision > pack.baseRevision) meta.push('内置包已有更新');
      return '<article class="industry-pack"' + (pack.id===effective ? ' data-current' : '') + '><div><h3>' + h(pack.name) + '</h3>' +
        (pack.id===effective ? '<span>当前使用</span>' : '') + '</div>' + notice(pack.description || pack.definition.description || pack.definition.slots.texts.map(field => field.label).slice(0,4).join('、')) +
        '<small>'+h(meta.join(' · '))+'</small>' + packLink(pack.id) + '</article>';
    })+'</div>')+
    (ctx.manager&&!offline?panel('自建与导入',link('新建行业包','industry/edit')+form('industry-import',
      field('行业包 JSON 文件',input('file','type="file" accept=".json,application/json" required'))+'<output role="alert"></output>','校验并导入')):''));
  ctx.click('refresh-packs',()=>ctx.reload());
  ctx.submit('industry-default',async data=>{await ctx.api(project?'/v1/projects/'+path(project)+'/industry':'/v1/workspace/industry',{method:'PUT',body:{packId:data.get('packId')||null}});ctx.notify?.('行业设置已保存。');ctx.reload();});
  ctx.submit('industry-import',async (data,node)=>{
    try{const file=data.get('file');if (!file.size||file.size>524288)throw Error('请选择 1 字节到 512 KB 的 JSON 文件。');
      const r=await ctx.api(packsUrl+'/import',{method:'POST',body:{fileName:file.name,content:await file.text()}});
      ctx.go('industry/view/'+path(r.id));
    }catch(e){statusError(node.querySelector('output'),e);}
  });
}
