import { availableGuidance } from './library-collections.js';
import { getCatalog } from './live-catalog.js';
import { restoreInputs } from './live-task-edit.js';
import { recordDialog } from './live-task-management.js';
import { cardTitle, parametersFrom, schemaFields } from './live-task-fields.js';
import { action, confirmDialog, field, h, heading, input, link, modelLabel, notice, panel, path, retryKey, select } from './live-ui.js';

const prefix = '/v1/schedules';
const toLocal = value => {
  const d = new Date(value);
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
};
export const scopeRoute = id => id ? 'schedules/project/'+path(id) : 'schedules';
const modes = [['once','单次'],['cycle','周期'],['interval','按间隔']];
const templates = [
  {id:'digest',name:'工作日报',text:'请整理今天已提供的工作记录，按已完成、待处理和风险分组。'},
  {id:'agenda',name:'每周工作计划',text:'请根据以下目标列出本周优先事项、负责人和截止时间。'},
];

function timing(record) {
  const r = record?.recurrence;
  return '<div class="schedule-field-pair">'+field('执行频率',select('frequency',modes,r?.kind==='interval'?'interval':r?'cycle':'once'))+
    field('运行状态',select('paused',[['false','已开启'],['true','已暂停']],String(record?.paused ?? false)))+'</div>'+
    '<div data-cycle>'+field('周期',select('period',[['daily','每天'],['weekly','每周']],r?.kind))+
      notice('周期时区 · '+(r?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone))+'</div>'+
    '<div data-interval>'+field('间隔',input('amount','type="number" min="1" max="525600" step="1" value="'+
      (r?.minutes ? r.minutes%60===0 ? r.minutes/60 : r.minutes : 1)+'"'))+
      field('单位',select('unit',[['60','小时'],['1','分钟'],['1440','天']],r?.minutes%60 ? '1':'60'))+'</div>'+
    field('下次运行时间',input('runAt','type="datetime-local" required value="'+toLocal(record?.runAt ?? Date.now()+3600000)+'"'))+
    field('有效期截止（可选）',input('validUntil','type="datetime-local" value="'+(record?.validUntil ? toLocal(record.validUntil) : '')+'"'));
}

export async function scheduleEditor(ctx, record, projectId) {
  const [plugins,projects] = await Promise.all([getCatalog(ctx),ctx.all('/v1/projects')]);
  const choices = plugins.filter(p=>p.enabled && (p.id!=='operations'||ctx.manager)).flatMap(p=>p.capabilities)
    .filter(c=>c.schedulable && c.available || c.id===record?.request.capabilityId);
  const template = templates.find(t=>t.id===ctx.args[3]);
  const initial = record?.request.capabilityId ?? (template ? 'model.chat' : ctx.args[2]);
  const capability = choices.find(c=>c.id===initial) ?? (record ? null : choices.find(c=>c.id==='model.chat') ?? choices[0]);
  const back = scopeRoute(projectId);
  if (!capability) {
    ctx.html(heading('定时任务')+notice('当前工作区没有可用于此计划的能力。')+link('返回计划列表',back));
    return;
  }
  const chat = capability.id==='model.chat';
  const [assets,models,guidance,shops] = await Promise.all([
    ctx.all('/v1/assets'),ctx.api('/v1/models?capabilityId='+path(capability.id)),
    chat ? ctx.all('/v1/library?enabled=true') : [], capability.pluginId==='operations' ? ctx.api('/v1/shops').then(r=>r.items.filter(shop=>shop.capabilities.includes(capability.id))) : [],
  ]);
  if (!ctx.active()) return;
  const project = projects.find(p=>p.id===projectId);
  if (projectId && !project && !record) throw new Error('项目已归档或当前账号无权访问。');
  const source = record?.request;
  const title = record?.title ?? (template ? template.name : '');
  const options = choices.map(c=>[c.id,cardTitle(c)]);
  const dataFields = schemaFields(capability.parameters,'params.',{assets,shops,capability,guidance:availableGuidance(guidance)});
  const help = chat && !record ? '<div class="live-row">'+action('从历史对话带入提问','schedule-conversation')+templates.map(t=>action(t.name,'schedule-template',t.id)).join('')+'</div>' : '';
  const modeList = capability.modes.map(m=>[m,m==='chat'?'对话':'工作流']);
  const projectOptions = [['','未分组'],...projects.map(p=>[p.id,p.name])];
  if (source?.projectId && !projectOptions.some(([id])=>id===source.projectId)) projectOptions.push([source.projectId,'原项目（不可用）']);
  const modelOptions = [['','自动选择'],...models.items.map(m=>[m.id,modelLabel(m)])];
  if (source?.modelId && !modelOptions.some(([id])=>id===source.modelId)) modelOptions.push([source.modelId,source.modelId+'（不可用）']);
  const config = field('计划名称',input('title','required maxlength="160" value="'+h(title)+'"')) +
    '<div class="schedule-field-pair">'+field('任务能力',select('capabilityId',options,capability.id,record?'disabled':''))+
    field('项目',select('projectId',projectOptions,source?.projectId ?? projectId))+'</div>'+dataFields+help+
    '<div class="schedule-field-pair">'+field('执行方式',select('mode',modeList,source?.mode ?? (chat?'chat':'workflow')))+
    field('模型',select('modelId',modelOptions,source?.modelId))+'</div>';
  const foot='<footer class="schedule-editor-foot">'+(record?action('删除','schedule-delete')+action('运行一次','schedule-run'):'')+
    link('取消',back)+'<button class="primary" type="submit">'+(record?'保存':'创建定时任务')+'</button></footer>';
  ctx.html('<section class="schedule-editor">'+heading(record?'编辑定时任务':'新建定时任务',project?.name ?? '')+
    '<form class="live-form" data-form="schedule-config"><div class="schedule-editor-fields">'+
    panel('任务内容',config)+panel('运行计划',timing(record))+'</div>'+foot+'</form></section>');
  const node=document.querySelector('[data-form=schedule-config]');
  restoreInputs(node,source ? {source} : null);
  const fillTemplate=t=>{
    node.elements.title.value=t.name;
    node.elements['conversation.user'].value=t.text;
  };
  if (template && chat && !record) fillTemplate(template);
  ctx.click('schedule-conversation',async()=>{
    const threads=await ctx.all('/v1/agent/conversations');
    if (!ctx.active()) return;
    if (!threads.length) {ctx.notify('当前账号还没有保存的对话。');return;}
    const picked=await recordDialog(ctx,'从对话创建',field('对话',select('thread',threads.map(t=>[t.id,t.title||'未命名对话']))),'下一步');
    if (!picked) return;
    const thread=await ctx.api('/v1/agent/conversations/'+path(picked.get('thread')));
    if (!ctx.active())return;
    const questions=thread.items.filter(m=>m.role==='user' && typeof m.content.text==='string' && m.content.text.trim());
    if (!questions.length) {ctx.notify('这段对话最近没有可带入的文字提问。');return;}
    const answer=await recordDialog(ctx,'选择提问',field('最近提问',select('question',questions.reverse().map(m=>[String(m.sequence),m.content.text.slice(0,120)]))),'带入计划');
    if (!answer)return;
    const message=questions.find(m=>String(m.sequence)===answer.get('question'));
    node.elements['conversation.user'].value=message.content.text.slice(0,8000);
    if (!node.elements.title.value)node.elements.title.value=(thread.conversation.title||message.content.text).slice(0,160);
    if (projects.some(p=>p.id===thread.conversation.projectId)) node.elements.projectId.value=thread.conversation.projectId;
  });
  ctx.click('schedule-template',id=>fillTemplate(templates.find(t=>t.id===id)));
  function sync() {
    const frequency=node.elements.frequency.value;
    node.querySelector('[data-cycle]').hidden=frequency!=='cycle';
    node.querySelector('[data-interval]').hidden=frequency!=='interval';
    node.elements.amount.disabled=frequency!=='interval';
    node.elements.amount.required=frequency==='interval';
  }
  sync();
  node.elements.frequency.addEventListener('change',sync);
  node.elements.capabilityId.addEventListener('change',()=>ctx.go('schedules/new/'+(node.elements.projectId.value || 'all')+'/'+path(node.elements.capabilityId.value)));
  const key=retryKey(), runKey=retryKey();
  function payload(data) {
    const parameters=parametersFrom(capability.parameters,'params.',data,shops);
    if (chat && source?.parameters.messages?.length) {
      const previous=structuredClone(source.parameters.messages);
      const last = previous.findLast(m=>m.role==='user');
      if (last) {
        if (Array.isArray(last.content)) {
          const part=last.content.find(p=>p.type==='text');
          if (part) part.text=data.get('conversation.user'); else last.content.push({type:'text',text:data.get('conversation.user')});
        } else last.content=data.get('conversation.user');
      }
      const system=previous.find(m=>m.role==='system'), systemText=data.get('conversation.system');
      if (system && systemText) system.content=systemText;
      if (system && !systemText) previous.splice(previous.indexOf(system),1);
      if (!system && systemText) previous.unshift({role:'system',content:systemText});
      parameters.messages=previous;
    }
    if (source?.parameters.stream) parameters.stream=true;
    return {capabilityId:capability.id,mode:data.get('mode'),parameters,
      ...(data.get('projectId')?{projectId:data.get('projectId')}:{}),...(data.get('modelId')?{modelId:data.get('modelId')}:{})};
  }
  if (chat && Array.isArray(source?.parameters.messages?.findLast(m=>m.role==='user')?.content)) {
    node.elements['conversation.user'].value=source.parameters.messages.findLast(m=>m.role==='user').content.find(p=>p.type==='text')?.text ?? '';
  }
  ctx.submit('schedule-config',async data=>{
    const body={...payload(data),title:data.get('title').trim(),paused:data.get('paused')==='true',
      runAt:record && toLocal(record.runAt)===data.get('runAt') ? record.runAt : new Date(data.get('runAt')).toISOString()};
    if (!body.title) throw new Error('请输入计划名称。');
    if (data.get('validUntil')) body.validUntil=record?.validUntil && toLocal(record.validUntil)===data.get('validUntil')
      ? record.validUntil : new Date(data.get('validUntil')).toISOString();
    if (data.get('frequency')==='interval') body.recurrence={kind:'interval',minutes:Number(data.get('amount'))*Number(data.get('unit'))};
    if (data.get('frequency')==='cycle') body.recurrence={kind:data.get('period'),timezone:record?.recurrence?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone};
    if (Date.parse(body.runAt)<=Date.now()) throw new Error('下次运行时间须晚于当前时间。');
    if (body.validUntil && Date.parse(body.validUntil)<Date.parse(body.runAt)) throw new Error('有效期须覆盖下次运行时间。');
    if (record) body.revision=record.revision; else body.idempotencyKey=key(body);
    await ctx.api(prefix+(record?'/'+path(record.id):''),{method:record?'PATCH':'POST',body});
    ctx.notify(record?'计划已保存':'计划已创建');
    ctx.go(scopeRoute(body.projectId));
  });
  ctx.click('schedule-delete',async()=>{
    if (!await confirmDialog('删除定时任务','删除此计划并停止今后的派发？','删除','取消',{focusCancel:true})) return;
    await ctx.api(prefix+'/delete',{method:'POST',body:{ids:[record.id]}});
    ctx.go(back);
  });
  ctx.click('schedule-run',async()=>{
    if (!await confirmDialog('立即运行一次','按已保存的计划提交任务，积分按任务实际执行结算。','运行一次')) return;
    const data=await ctx.api('/v1/tasks',{method:'POST',body:{...source,idempotencyKey:runKey(source)}});
    ctx.go('tasks/'+path(data.id));
  });
}
