import { getCatalog } from './live-catalog.js';
import { cardTitle } from './live-task-fields.js';
import { action, confirmDialog, date, field, h, heading, input, link, notice, path, select } from './live-ui.js';
import { scheduleEditor } from './live-schedule-editor.js';

const sourceNames = {all:'全部来源',local:'本地',project:'项目',cloud:'云端'};
const stateNames = {all:'全部状态',pending:'待派发',paused:'已暂停',submitted:'已派发',cancelled:'已取消',failed:'派发失败'};
const stateOf = s => s.state==='pending' && s.paused ? 'paused' : s.state;
const frequencies = {daily:'每天',weekly:'每周'};
function frequency(r) {
  if (!r) return '单次';
  return frequencies[r.kind] ?? (r.minutes%60===0?'每 '+r.minutes/60+' 小时':'每 '+r.minutes+' 分钟');
}

export async function schedules(ctx) {
  const [view,id] = ctx.args;
  if (view==='edit') {
    const entry=await ctx.api('/v1/schedules/'+path(id));
    return scheduleEditor(ctx,entry,entry.request.projectId);
  }
  const projectId=id && id!=='all' ? id:null;
  if (view==='new') return scheduleEditor(ctx,null,projectId);
  const [records,projects,catalog] = await Promise.all([ctx.all('/v1/schedules'),ctx.all('/v1/projects?state=all'),getCatalog(ctx)]);
  if (!ctx.active()) return;
  const names = new Map(catalog.flatMap(plugin=>plugin.capabilities.map(c=>[c.id,cardTitle(c)])));
  const projectNames = new Map(projects.map(p=>[p.id,p.name]));
  const group = view==='project' ? projectId : null;
  if (group && !projectNames.has(group)) throw new Error('项目不存在或当前账号无权访问。');
  const entries = records.filter(r=>!group || r.request.projectId===group);
  const label = r=>r.title || names.get(r.request.capabilityId) || r.request.capabilityId;
  const sourceCounts=()=>Object.fromEntries(Object.keys(sourceNames).map(key=>[key,entries.filter(r=>key==='all'||r.source===key).length]));
  const counts=sourceCounts();
  const create='schedules/new'+(group?'/'+path(group):'');
  ctx.html(heading('定时任务',group ? projectNames.get(group) : '')+
    '<section class="card live-panel record-page" data-schedule-pane><div class="record-actions">'+link('创建定时任务',create)+
    (group?link('返回项目','projects/'+path(group))+link('全部计划','schedules'):'')+action('批量管理','schedule-manage')+action('刷新','schedule-refresh')+'</div>'+
    '<div class="record-filters">'+field('搜索计划',input('scheduleQuery','type="search" maxlength="160" placeholder="名称、能力或项目"'))+
    field('运行状态',select('scheduleState',Object.entries(stateNames)))+
    field('来源',select('scheduleSource',Object.entries(sourceNames).map(([k,v])=>[k,v+'（'+counts[k]+'）'])))+
    '</div><div data-schedule-results></div><div data-schedule-batch></div></section>');
  const pane=document.querySelector('[data-schedule-pane]');
  let batch=false, shown=[];
  const selected=new Set();
  function display() {
    const query=pane.querySelector('[name=scheduleQuery]').value.trim().toLowerCase();
    const state=pane.querySelector('[name=scheduleState]').value, origin=pane.querySelector('[name=scheduleSource]').value;
    shown=entries.filter(e=>(state==='all'||stateOf(e)===state)&&(origin==='all'||e.source===origin)&&
      [label(e),e.request.capabilityId,projectNames.get(e.request.projectId)].join(' ').toLowerCase().includes(query));
    pane.querySelector('[data-schedule-manage]').textContent=batch?'退出批量管理':'批量管理';
    pane.querySelector('[data-schedule-results]').innerHTML=shown.length ? shown.map(e=>{
      const id=h(e.id), source=projectNames.get(e.request.projectId) ?? sourceNames[e.source];
      const check=batch?'<input type="checkbox" data-schedule-select="'+id+'" aria-label="选择 '+h(label(e))+'" '+(selected.has(e.id)?'checked':'')+'>':'';
      return '<article class="record-line">'+check+'<div><strong>'+h(label(e))+'</strong>'+
        notice([frequency(e.recurrence),date(e.runAt),source].join(' · '))+(e.errorCode?notice(e.errorCode):'')+
        '</div><span class="tag">'+h(stateNames[stateOf(e)])+'</span><div class="record-actions">'+
        (e.state==='pending'?link('编辑','schedules/edit/'+path(e.id))+action(e.paused?'恢复':'暂停','toggle-schedule',e.id)+action('取消计划','cancel-schedule',e.id):'')+
        (e.taskId||e.lastTaskId?link('查看任务','tasks/'+path(e.taskId||e.lastTaskId)):'')+'</div></article>';
    }).join('') : notice('没有匹配的定时任务。');
    const bar=pane.querySelector('[data-schedule-batch]');
    bar.innerHTML=!batch?'':'<div class="record-actions"><label><input type="checkbox" data-schedule-all '+(shown.length&&shown.every(e=>selected.has(e.id))?'checked':'')+'> 全选当前结果</label>'+
      '<span aria-live="polite">已选中 '+selected.size+' 项</span><button type="button" data-schedule-remove '+(selected.size?'':'disabled')+'>删除</button></div>';
    ctx.click('toggle-schedule',async id=>{
      const item=records.find(r=>r.id===id);
      await ctx.api('/v1/schedules/'+path(id)+'/pause',{method:'POST',body:{paused:!item.paused,revision:item.revision}});
      ctx.reload();
    });
    ctx.click('cancel-schedule',async id=>{await ctx.api('/v1/schedules/'+path(id)+'/cancel',{method:'POST'});ctx.reload();});
    ctx.click('schedule-remove',async()=>{
      if (!await confirmDialog('删除定时任务','删除选中的 '+selected.size+' 项计划，并停止今后的派发？','删除','取消',{focusCancel:true})) return;
      await ctx.api('/v1/schedules/delete',{method:'POST',body:{ids:[...selected]}});
      ctx.reload();
    });
  }
  pane.addEventListener('change',e=>{
    if (e.target.matches('[data-schedule-all]')) {
      if (e.target.checked && new Set([...selected,...shown.map(r=>r.id)]).size>100) {e.target.checked=false;ctx.notify('每次最多选择 100 项。','error');return;}
      for (const r of shown) if (e.target.checked) selected.add(r.id);else selected.delete(r.id);
    } else if (e.target.matches('[data-schedule-select]')) {
      if(e.target.checked && selected.size===100){e.target.checked=false;ctx.notify('每次最多选择 100 项。','error');return;}
      if (e.target.checked) selected.add(e.target.dataset.scheduleSelect);else selected.delete(e.target.dataset.scheduleSelect);
    }
    display();
  });
  pane.querySelector('[name=scheduleQuery]').addEventListener('input',display);
  ctx.click('schedule-manage',()=>{batch=!batch;selected.clear();display();});
  ctx.click('schedule-refresh',()=>ctx.reload());
  display();
  function snapshot(items) {return items.map(r=>r.id+':'+r.revision).join(',');}
  async function poll() {
    try {
      const next=await ctx.all('/v1/schedules');
      if (!ctx.active())return;
      if (snapshot(next)!==snapshot(records)) {
        records.splice(0,records.length,...next);
        entries.splice(0,entries.length,...next.filter(r=>!group||r.request.projectId===group));
        const updated=sourceCounts(),visibleIds=new Set(entries.map(r=>r.id));
        for (const id of selected) if (!visibleIds.has(id)) selected.delete(id);
        for (const option of pane.querySelector('[name=scheduleSource]').options) {
          option.textContent=sourceNames[option.value]+'（'+updated[option.value]+'）';
        }
        display();
      }
    } catch(error){if(ctx.active())ctx.notify(error.message,'error');}
    if(ctx.active()&&entries.some(r=>r.state==='pending'&&!r.paused)) timer=setTimeout(poll,5000);
  }
  let timer;
  if (entries.some(r=>r.state==='pending'&&!r.paused)) timer=setTimeout(poll,5000);
  ctx.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
}
