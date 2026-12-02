import { preferenceLabels, workbenchLabels } from './studio-nav-labels.js';
import { action, confirmDialog, date, field, form, grid, h, heading, input, item, link, list, notice, panel, retryKey, select, textarea } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { bindModelSettings, modelSettingsPanel } from './live-model-settings.js';

const label = value => ({ ok:'正常', degraded:'需检查', unavailable:'不可用' }[value] ?? value);
function metrics(d) {
  const values = [['数据库',label(d.database)],['文件系统',label(d.filesystem)],['运行时',d.runtime ?? d.nodeVersion],
    ['本地存储', d.storage],['运行时长', d.uptimeSeconds == null ? null : d.uptimeSeconds + ' 秒'],
    ['常驻内存', d.memoryBytes == null ? null : (Number(d.memoryBytes)/1048576).toFixed(1)+' MiB'],
    ['累计 CPU 时间', d.cpuMilliseconds == null ? null : d.cpuMilliseconds+' 毫秒']];
  return '<dl class="live-facts">'+values.filter(([,v])=>v!=null).map(([k,v])=>'<dt>'+h(k)+'</dt><dd>'+h(v)+'</dd>').join('')+'</dl>';
}

function feedbackHistory(records) {
  return list(records, f => item(f.category === 'issue' ? '使用问题' : '功能建议',
    date(f.createdAt) + ' · ' + (f.sharedWithMerchant ? '已发给商家' : '仅本人可见'), notice(f.message) +
    (f.merchantReply ? '<p><strong>商家回复</strong> · '+h(date(f.repliedAt))+'</p>'+notice(f.merchantReply) : '')), '暂无反馈。');
}

function feedbackContent(records, enterprise) {
  return form('feedback', field('类别', select('category', [['issue','使用问题'],['suggestion','功能建议']])) +
    field('内容', textarea('message','required maxlength="4000"')) +
    (enterprise ? field('发给商家，允许本企业管理员查看和回复', input('share','type="checkbox"')) : ''), '提交反馈') +
    '<output data-feedback-status role="status"></output><h3>最近提交</h3><div data-feedback-history>' + feedbackHistory(records) + '</div>';
}

function bindFeedback(ctx, records) {
  let key = retryKey();
  ctx.submit('feedback', async (data, node) => {
    const status = document.querySelector('[data-feedback-status]');
    const values = { category: data.get('category'), message: data.get('message').trim() };
    if (ctx.enterprise && data.has('share')) values.sharedWithMerchant = true;
    if (!values.message) {
      status.textContent = '请填写反馈内容。';
      node.elements.message.focus();
      return;
    }
    status.textContent = '正在提交…';
    try {
      const saved = await ctx.api('/v1/feedback', { method:'POST', body:{ ...values, id:key(values) } });
      if (!ctx.active()) return;
      records = [saved, ...records.filter(record => record.id !== saved.id)].slice(0,10);
      document.querySelector('[data-feedback-history]').innerHTML = feedbackHistory(records);
      if (node.elements.message.value.trim() === values.message && node.elements.category.value === values.category &&
          Boolean(node.elements.share?.checked) === Boolean(values.sharedWithMerchant)) node.reset();
      key = retryKey();
      status.textContent = '反馈已提交。';
    } catch (error) {
      if (ctx.active()) status.textContent = describeError(error);
    }
  });
}

export async function settings(ctx) {
  if (ctx.args[0] === 'agent-history') {
    const root='/v1/agent/conversations';
    const conversations=await ctx.all(root);
    if(!ctx.active())return;
    const choose=field('选择对话',select('conversation',conversations.map(c=>[c.id,(c.title || '未命名对话')+' · '+date(c.updatedAt)])));
    ctx.html(heading('账号对话记录')+link('返回设置','settings')+panel('本工作区已同步的对话',conversations.length
      ? form('remove-agent-history',choose,'删除所选对话') : notice('本工作区暂无已同步的对话。')));
    ctx.submit('remove-agent-history',async data=>{
      const current=conversations.find(c=>c.id===data.get('conversation'));
      if(!current || !await confirmDialog('删除所选对话','将从本工作区账号历史中删除「'+(current.title || '未命名对话')+'」及其中的消息。','删除对话'))return;
      await ctx.api(root+'/'+encodeURIComponent(current.id),{method:'DELETE'});
      const key='fai.agent.conversation:'+ctx.account.id+':'+ctx.workspace.id;
      try{
        sessionStorage.removeItem(key+':input:'+current.id);
        if(sessionStorage.getItem(key)===current.id)sessionStorage.removeItem(key);
      }catch{}
      if(ctx.active())ctx.reload();
    });
    return;
  }
  if (ctx.args[0] === 'feedback') {
    const {items} = await ctx.api('/v1/feedback?limit=10');
    if (!ctx.active()) return;
    ctx.html(heading('意见反馈') + '<section class="card live-panel">' + feedbackContent(items,ctx.enterprise) + '</section>');
    bindFeedback(ctx, items);
    return;
  }
  const [{preferences, runtimeModelSettings}, feedback] = await Promise.all([ctx.api('/v1/settings'),ctx.api('/v1/feedback?limit=10')]);
  if (!ctx.active()) return;
  const showModels = ctx.manager && runtimeModelSettings;
  ctx.html(heading(workbenchLabels.settings)+'<div class="live-row">'+link(workbenchLabels.account,'account')+link('个人记忆','resources/memory/personal')+action('查找功能（Ctrl / ⌘ + K）','find-navigation')+'</div>'+
    grid(panel('工作区偏好',form('settings',Object.entries(preferenceLabels).map(([key,name])=>field(name,
      input(key,'type="checkbox" '+((preferences[key]??(key!=='syncAgentConversations'))?'checked':'')))).join(''))+link('管理账号对话记录','settings/agent-history')),
      window.studioStyleOptions ? panel('外观', window.studioStyleOptions()) : '') +
    '<details class="card live-panel live-fold" data-advanced-settings' +
    (['models', 'diagnostics'].includes(ctx.args[0]) ? ' open' : '') + '><summary>高级设置</summary>' +
    panel('服务诊断', action('检查服务和数据库','check') + '<div id="checks" aria-live="polite"></div>') +
    (showModels ? modelSettingsPanel() : '') + '</details>' +
    '<details class="card live-panel live-fold"><summary>意见反馈</summary>'+
    feedbackContent(feedback.items,ctx.enterprise)+'</details>');
  const [section, preference] = ctx.args;
  if (section === 'appearance') document.querySelector('[data-studio-style][aria-pressed="true"]')?.focus();
  if (section === 'diagnostics') document.querySelector('[data-check]')?.focus();
  if (section === 'preferences' && Object.hasOwn(preferenceLabels, preference)) {
    document.querySelector('[data-form=settings]')?.elements.namedItem(preference)?.focus();
  }
  if (showModels) {
    void bindModelSettings(ctx, preferences.defaultModels).then(() => {
      if (!ctx.active() || section !== 'models') return;
      const models = document.querySelector('[data-model-settings-host]');
      models.tabIndex = -1;
      models.focus();
    });
  }
  ctx.submit('settings',async data=>{
    const values=Object.fromEntries(Object.keys(preferenceLabels).map(k=>[k,data.has(k)]));
    if (!values.rememberConversations) values.syncAgentConversations=false;
    await ctx.api('/v1/settings',{method:'PATCH',body:values});
    if (!values.rememberConversations) {
      const key='fai.agent.home.v1:'+ctx.account.id+':'+ctx.workspace.id;
      try {
        sessionStorage.removeItem(key);sessionStorage.removeItem(key+':history');
        const prefix='fai.agent.conversation:'+ctx.account.id+':'+ctx.workspace.id;
        for(const entry of Object.keys(sessionStorage))if(entry===prefix || entry.startsWith(prefix+':'))sessionStorage.removeItem(entry);
      } catch {}
    }
    ctx.reload();
  });
  bindFeedback(ctx, feedback.items);
  ctx.click('check',async()=>{
    const requests=[['运行状态','/health'],['数据库与迁移','/ready']];
    if(ctx.manager)requests.push(['资源诊断','/v1/diagnostics'],['工作区数据库','/v1/workspace/database']);
    const area=document.querySelector('#checks');area.textContent='正在检查…';
    const results=await Promise.allSettled(requests.map(([,url])=>ctx.api(url,url.startsWith('/v1/')?{}:{auth:false})));
    if(ctx.active())area.innerHTML=results.map((r,i)=>r.status==='rejected'?item(requests[i][0],describeError(r.reason)):
      i===2?metrics(r.value):i===3?item('工作区数据库',({shared:'共享实例',dedicated:'独立实例',local:'本机数据库'}[r.value.mode]??r.value.mode)+' · '+({ready:'就绪',preparing:'准备中',unavailable:'不可用'}[r.value.state]??r.value.state)):item(requests[i][0],label(r.value.status))).join('');
  });
}
