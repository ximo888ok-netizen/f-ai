import { action, date, field, form, h, heading, input, link, list, notice, panel, path } from './live-ui.js';
import { chooseProjectFolders, openProjectFolder, projectFolders, saveProjectFolders, supportsProjectFolders } from './live-project-folders.js';
import { bindProjectMenus, projectMenu, projectOrder, projectSorting } from './live-project-rail.js';

const base='/v1/projects';
const nameInput=value=>field('项目名称',input('name','required maxlength="120" value="'+h(value)+'"'));
export async function projects(ctx) {
  const [id,view]=ctx.args, manage=ctx.manager&&!ctx.enterprise;
  if (!id) {
    const entries=projectOrder(ctx,await ctx.all(base+'?state=all'));
    if(!ctx.active())return;
    const rows=list(entries,p=>'<article class="record-line" data-project-row="'+h(p.id)+'"><div class="record-info"><strong>'+h(p.name)+'</strong>'+
      notice(p.archivedAt?'已归档':'进行中')+'</div><div class="record-actions">'+
      link('项目详情','projects/'+path(p.id))+(p.archivedAt?'':link('新建任务','chat/new/project/'+path(p.id)))+
      projectMenu(ctx,p)+'</div></article>','暂无项目。');
    ctx.html(heading('我的项目')+(manage?panel('新建项目',form('project',nameInput(''),'创建项目')):'')+
      '<section class="card live-panel record-page" data-project-pane><div class="record-actions"><h2>项目清单</h2>'+
      projectSorting(ctx)+'</div>'+rows+'</section>');
    bindProjectMenus(ctx,document.querySelector('[data-project-pane]'));
    ctx.submit('project',async data=>{
      const p=await ctx.api(base,{method:'POST',body:{name:data.get('name')}});
      ctx.go('projects/'+path(p.id));
    });
    return;
  }
  const endpoint=base+'/'+path(id);
  const [project,handles]=await Promise.all([ctx.api(endpoint),projectFolders(ctx,id)]);
  if (!ctx.active()) return;
  let staged=[...handles],foldersChanged=false;
  const editing=view==='folders';
  const canPick=supportsProjectFolders();
  const editable=manage||canPick;
  const links=link('分组任务','tasks/project/'+path(id))+link('定时任务','schedules/project/'+path(id))+
    (project.archivedAt?'':link('新建任务','chat/new/project/'+path(id))+link('新建定时任务','schedules/new/'+path(id)));
  const folderPanel='<div data-folder-list></div>'+(canPick?action('添加文件夹','add-project-folder'):notice('当前浏览器未开放本地文件夹选择。'));
  const settings=(manage?nameInput(project.name):'')+(editing?folderPanel:'');
  ctx.html(heading(project.name,project.archivedAt?'已归档 · '+date(project.archivedAt):'创建于 '+date(project.createdAt))+
    '<div class="record-actions">'+links+'</div>'+
    (editing?panel('编辑分组',(editable?form('rename',settings,'保存')+link('取消','projects/'+path(id)):folderPanel)):
      (manage?panel('项目设置',form('rename',nameInput(project.name),'保存名称')+
        action(project.archivedAt?'恢复项目':'归档项目','project-state')):'')+
      panel('本机文件夹',notice(handles.length?handles.map(handle=>handle.name).join('、'):'尚未关联文件夹。')+
        (handles.length?action('打开文件夹','open-project-folder'):'')+link('编辑分组','projects/'+path(id)+'/folders')))+
    link('返回项目清单','projects'));
  const renderFolders=()=>{
    const container=document.querySelector('[data-folder-list]');
    if (!container)return;
    container.innerHTML=staged.length?staged.map((dir,i)=>'<div class="record-actions"><span>'+h(dir.name)+'</span>'+
      action('移除','unlink-folder',String(i))+'</div>').join(''):notice('尚未关联文件夹。');
    ctx.click('unlink-folder',index=>{staged.splice(Number(index),1);foldersChanged=true;renderFolders();});
  };
  renderFolders();
  ctx.click('open-project-folder',()=>openProjectFolder(ctx,id));
  ctx.click('add-project-folder',async()=>{
    const next=await chooseProjectFolders(staged);
    if(next!==staged){staged=next;foldersChanged=true;renderFolders();}
  });
  ctx.submit('rename',async data=>{
    const renamed=manage && data.get('name')!==project.name;
    if (renamed) await ctx.api(endpoint,{method:'PATCH',body:{name:data.get('name')}});
    if (foldersChanged) {
      try {await saveProjectFolders(ctx,id,staged);}
      catch(error){throw new Error((renamed?'项目名称已保存。':'')+'本机文件夹未能保存。'+error.message);}
    }
    ctx.go('projects/'+path(id));
  });
  ctx.click('project-state',async()=>{
    await ctx.api(endpoint,{method:'PATCH',body:{state:project.archivedAt?'active':'archived'}});
    ctx.reload();
  });
}
