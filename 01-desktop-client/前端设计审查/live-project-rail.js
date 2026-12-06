import { action, date, h, link, notice, path } from './live-ui.js';
import { cardTitle } from './live-task-fields.js';
import { getCatalog } from './live-catalog.js';
import { taskStates } from './live-agent-tools.js';
import { bindTaskRows, taskRow } from './live-task-management.js';
import { openProjectFolder } from './live-project-folders.js';

const scopeKey=ctx=>'f-ai.project-order.'+ctx.workspace.id+'.'+ctx.account.id;
function preferences(ctx) {
  try {return JSON.parse(localStorage.getItem(scopeKey(ctx))||'{}')||{};} catch{return {};}
}
function save(ctx,changes) {
  localStorage.setItem(scopeKey(ctx),JSON.stringify({...preferences(ctx),...changes}));
}
export function projectOrder(ctx,items) {
  const {pins=[],order=[],sort='recent'}=preferences(ctx);
  const rank=id=>order.includes(id)?order.indexOf(id):Infinity;
  return [...items].sort((a,b)=>Number(pins.includes(b.id))-Number(pins.includes(a.id)) ||
    (sort==='manual'?rank(a.id)-rank(b.id):0) || Date.parse(b.updatedAt??b.createdAt)-Date.parse(a.updatedAt??a.createdAt) || a.name.localeCompare(b.name));
}

export function projectMenu(ctx,project) {
  const pins=preferences(ctx).pins??[], manage=ctx.manager&&!ctx.enterprise;
  return '<details class="record-menu" data-project-menu="'+h(project.id)+'"><summary aria-label="'+h(project.name)+'的分组操作">⋯</summary><div>'+
    action(pins.includes(project.id)?'取消置顶':'置顶','project-pin',project.id)+action('打开文件夹','project-folder',project.id)+
    link('编辑分组','projects/'+path(project.id)+'/folders')+
    (manage && !project.archivedAt ? action('移除分组','project-remove',project.id) : '')+'</div></details>';
}

export function bindProjectMenus(ctx,root) {
  const signal=ctx.signal;
  root.addEventListener('contextmenu',event=>{
    const menu=event.target.closest('[data-project-row]')?.querySelector('[data-project-menu]');
    if (!menu || event.target.closest('[data-task-row]')) return;
    event.preventDefault();menu.open=true;
  },{signal});
  root.addEventListener('click',async event=>{
    const btn=event.target.closest('button');
    if (!btn||btn.disabled) return;
    const {projectPin,projectFolder,projectRemove,projectOrder:sort,projectMove}=btn.dataset;
    if (![projectPin,projectFolder,projectRemove,sort,projectMove].some(Boolean)) return;
    btn.disabled=true;
    try {
      if (projectPin) {
        const pins=preferences(ctx).pins??[];
        save(ctx,{pins:pins.includes(projectPin)?pins.filter(p=>p!==projectPin):[projectPin,...pins]});
      } else if (sort) save(ctx,{sort});
      else if(projectMove){
        const list=[...root.querySelectorAll('[data-project-row]')].map(node=>node.dataset.projectRow);
        const index=list.indexOf(projectMove),next=index+Number(btn.dataset.delta);
        if(next<0||next>=list.length)return;
        [list[index],list[next]]=[list[next],list[index]];
        save(ctx,{order:list,sort:'manual'});
      } else if (projectFolder) {await openProjectFolder(ctx,projectFolder);return;}
      else {
        const {confirmDialog}=await import('./live-ui.js');
        if (!await confirmDialog('移除分组','归档该项目并移出进行中的分组？项目详情仍可从项目清单恢复。','归档','取消',{focusCancel:true})) return;
        await ctx.api('/v1/projects/'+path(projectRemove),{method:'PATCH',body:{state:'archived'}});
      }
      ctx.reload();
    } catch(error){if(ctx.active()&&error.name!=='AbortError')ctx.notify(error.message,'error');}
    finally{btn.disabled=false;}
  },{signal});
}

export function projectSorting(ctx) {
  const manual=preferences(ctx).sort==='manual';
  return '<details class="record-menu"><summary aria-label="分组排序">⇅</summary><div>'+
    action((manual?'':'✓ ')+'更新时间排序','project-order','recent')+action((manual?'✓ ':'')+'手动排序','project-order','manual')+'</div></details>';
}

export async function mountProjectRail(ctx,root,count) {
  const [recent,projects,catalog]=await Promise.all([ctx.api('/v1/tasks?limit=5'),ctx.all('/v1/projects'),getCatalog(ctx)]);
  if(!ctx.active())return;
  const names=new Map(catalog.flatMap(p=>p.capabilities.map(c=>[c.id,cardTitle(c)])));
  const describe=t=>({...t,name:t.title||names.get(t.capabilityId)||t.capabilityId,detail:(taskStates[t.state]??t.state)+' · '+date(t.updatedAt)});
  const tasks=recent.items.map(describe);
  count.textContent=String(tasks.length);
  const manual=preferences(ctx).sort==='manual';
  const nodes=projectOrder(ctx,projects).map((p,i)=>'<section data-project-row="'+h(p.id)+'"><div class="record-group">'+
    '<button type="button" data-expand-project="'+h(p.id)+'" aria-expanded="false">'+h(p.name)+'</button>'+
    '<a href="#chat/new/project/'+path(p.id)+'" title="新建任务" aria-label="在'+h(p.name)+'新建任务">＋</a>'+
    projectMenu(ctx,p)+'</div>'+(manual?'<div class="record-actions"><button type="button" data-project-move="'+h(p.id)+'" data-delta="-1" '+(i?'':'disabled')+'>上移</button>'+
      '<button type="button" data-project-move="'+h(p.id)+'" data-delta="1" '+(i===projects.length-1?'disabled':'')+'>下移</button></div>':'')+
    '<div data-group-tasks hidden></div></section>').join('');
  root.innerHTML='<div data-rail-recent>'+ (tasks.map(t=>taskRow(t,t.name,true)).join('')||notice('暂无任务'))+
    '<div data-record-toolbar></div></div><div class="record-group"><a href="#projects">项目分组</a>'+projectSorting(ctx)+'</div>'+nodes;
  bindTaskRows(ctx,root.querySelector('[data-rail-recent]'),tasks,projects);
  bindProjectMenus(ctx,root);
  root.querySelectorAll('[data-expand-project]').forEach(btn=>btn.onclick=async()=>{
    const group=btn.dataset.expandProject, container=btn.closest('section').querySelector('[data-group-tasks]');
    const open=btn.getAttribute('aria-expanded')!=='true';
    btn.setAttribute('aria-expanded',String(open));container.hidden=!open;
    if (!open || container.dataset.loaded==='true') return;
    btn.disabled=true;
    try {
      const page=await ctx.api('/v1/tasks?groupProjectId='+path(group)+'&limit=6');
      if(!ctx.active())return;
      const rows=page.items.slice(0,5).map(describe);
      container.innerHTML=rows.map(t=>taskRow(t,t.name,true)).join('')+(rows.length?'':notice('暂无任务'))+link('查看分组任务','tasks/project/'+path(group));
      bindTaskRows(ctx,container,rows,projects);container.dataset.loaded='true';
    } catch(error){if(ctx.active())container.textContent=error.message;}
    finally{btn.disabled=false;}
  });
}
