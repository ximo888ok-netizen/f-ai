import { preferenceLabels } from './studio-nav-labels.js';
import { action, confirmDialog, date, field, form, heading, link, modelLabel, notice, panel, select } from './live-ui.js';
import { bindModelSettings, defaultFields, modelSettingsPanel } from './live-model-settings.js?v=20261208';
import { bindDirectory, settingsFrame } from './live-settings-directory.js';
import { settingsSection } from './live-settings-sections.js';
import { appearance, bindAppearance, bindDiagnostic, bindPreferenceForms, bindProfile, conversationForm, diagnosticPanel,
  personalizationForm, preferencesForm, profile } from './live-settings-tools.js';
import { bindShortcuts, shortcutPanel } from './live-settings-shortcuts.js';
import { bindFeedback, feedbackFields, feedbackHistory } from './live-settings-feedback.js';
import { describeError } from './studio-errors.js';

function bindInlineFeedback(ctx) {
  const details=document.querySelector('[data-general-feedback]');
  const body=details.querySelector('div');
  let loading=false;
  details.addEventListener('toggle',async()=>{
    if(!details.open||loading||body.querySelector('form'))return;
    loading=true;body.textContent='正在读取反馈…';
    try {
      const {items}=await ctx.api('/v1/feedback?limit=10');
      if(!ctx.active())return;
      body.innerHTML=feedbackFields(ctx.enterprise)+'<h3>最近提交</h3><div data-feedback-history>'+feedbackHistory(items)+'</div>';
      bindFeedback(ctx,items);
    }catch(error){if(ctx.active())body.textContent=describeError(error);}
    finally{loading=false;}
  });
}

async function feedbackPage(ctx,direct){
  const {items}=await ctx.api('/v1/feedback?limit=10');
  const fields=feedbackFields(ctx.enterprise);
  const dialog='<dialog class="ui-dialog settings-feedback-dialog" aria-labelledby="feedback-dialog-title"><header class="ui-dialog-header">'+
    '<h2 id="feedback-dialog-title">填写反馈</h2><button class="ui-icon-button" type="button" data-close-feedback aria-label="关闭反馈">×</button></header>'+
    '<div class="ui-dialog-body">'+fields+'</div></dialog>';
  return {html:panel('意见反馈',direct?fields:action('填写反馈','open-feedback')+dialog)+panel('最近提交','<div data-feedback-history>'+feedbackHistory(items)+'</div>'),
    bind(){
      bindFeedback(ctx,items);
      const modal=document.querySelector('.settings-feedback-dialog');
      if(!modal)return;
      ctx.click('open-feedback',()=>modal.showModal());
      ctx.click('close-feedback',()=>modal.close());
      ctx.signal.addEventListener('abort',()=>{if(modal.open)modal.close();},{once:true});
    }};
}

async function storageUsage(ctx) {
  const node=document.querySelector('[data-settings-storage]');
  if(!node)return;
  try {
    const info=await navigator.storage?.estimate();
    if(ctx.active())node.textContent=typeof info?.usage==='number'?(info.usage/1048576).toFixed(2)+' MiB':'当前设备未提供站点存储用量。';
  }catch{if(ctx.active())node.textContent='当前设备未提供站点存储用量。';}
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
        const channelKey=key+(current.channel==='assistant'?':assistant':'');
        sessionStorage.removeItem(channelKey+':input:'+current.id);
        sessionStorage.removeItem(channelKey+':progress:'+current.id);
        if(sessionStorage.getItem(channelKey)===current.id)sessionStorage.removeItem(channelKey);
      }catch{}
      if(ctx.active())ctx.reload();
    });
    return;
  }
  const [route,sub]=ctx.args;
  const key=({preferences:'general',diagnostics:'security',feedback:'help'}[route]??route)||'general';
  const {preferences:p,runtimeModelSettings}=await ctx.api('/v1/settings');
  if(!ctx.active())return;
  let view;
  switch(key){
    case 'general':
      view={html:preferencesForm(p)+appearance()+panel('当前工作区',notice(ctx.workspace.name)+
        '<p>本设备站点存储用量 · <output data-settings-storage>正在读取…</output></p>')+
        '<details class="card live-panel live-fold" data-advanced-settings><summary>高级设置</summary>'+
        diagnosticPanel()+(ctx.isSuperAdmin?link('模型偏好','settings/models'):'')+'</details>'+
        '<details class="card live-panel live-fold" data-general-feedback><summary>意见反馈</summary><div></div></details>'+
        action('查找功能（Ctrl / ⌘ + K）','find-navigation'),
        bind(){bindPreferenceForms(ctx);bindDiagnostic(ctx);bindAppearance(ctx,p);bindInlineFeedback(ctx);void storageUsage(ctx);
          if(route==='preferences'&&Object.hasOwn(preferenceLabels,sub))document.querySelector('[data-form=settings]')?.elements.namedItem(sub)?.focus();
        }};
      break;
    case 'profile':view={html:profile(ctx),bind:()=>bindProfile(ctx)};break;
    case 'appearance':view={html:appearance(),bind(){bindAppearance(ctx,p);document.querySelector('#main [data-studio-style][aria-pressed="true"]')?.focus();}};break;
    case 'shortcuts':view={html:panel('快捷键',shortcutPanel()),bind:()=>bindShortcuts(ctx)};break;
    case 'personalization':view={html:personalizationForm(p),bind:()=>bindPreferenceForms(ctx)};break;
    case 'conversation':view={html:conversationForm(p),bind:()=>bindPreferenceForms(ctx)};break;
    case 'models':{
      if(!ctx.isSuperAdmin){
        view={html:panel('云端智能引擎已自动就绪',
          notice('当前所有文本、图片与视频模型均由 F/AI 云端统一调度，并启用主备自动兜底与透明积分计费。您无需进行任何模型或 API 配置，登录即可直接使用。')+
          '<div class="live-row" style="margin-top:12px">'+link('返回工作台开始创作','chat')+link('查看套餐与积分','settings/credits')+'</div>')};
        break;
      }
      const catalog=await ctx.api('/v1/models');
      const models=catalog.items.filter(m=>m.kind==='text'&&m.capabilities.includes('model.chat'));
      const options=[['','跟随当前对话模型'],...models.map(m=>[m.id,modelLabel(m)])];
      if(p.auxiliaryModelId&&!models.some(m=>m.id===p.auxiliaryModelId))options.push([p.auxiliaryModelId,'已停用的模型，请重新选择']);
      const custom=ctx.isSuperAdmin&&ctx.manager&&runtimeModelSettings;
      view={html:panel('默认生成模型',form('model-defaults',defaultFields(catalog.items,p.defaultModels??{}),'保存默认模型'))+
        panel('辅助任务模型',form('auxiliary-model',field('提示词增强模型',select('model',options,p.auxiliaryModelId??'')),'保存增强模型'))+
        (custom?modelSettingsPanel():ctx.isSuperAdmin?panel('云端模型与计分总控',
          notice('多厂商 API 套餐、独立开关、白标改名、按模型扣分与策略 A 主备兜底均在云端总控台统一配置。')+'<a class="smallbtn" href="/admin" target="_blank">打开云端总控台</a>'):''),
        bind(){
          ctx.submit('model-defaults',async data=>{
            const body=Object.fromEntries([...data].map(([kind,id])=>[kind,id||null]));
            await ctx.api('/v1/settings/model-defaults',{method:'PUT',body});
            ctx.notify('默认模型已保存。');
          });
          ctx.submit('auxiliary-model',async data=>{
            const id=data.get('model');
            if(id&&!models.some(m=>m.id===id))throw Error('请选择可用的增强模型。');
            await ctx.api('/v1/settings',{method:'PATCH',body:{auxiliaryModelId:id}});ctx.notify('增强模型已保存。');
          });
          if(custom)return bindModelSettings(ctx);
        }};
      break;
    }
    case 'help':view=await feedbackPage(ctx,route==='feedback');break;
    default:view=await settingsSection(ctx,key,sub,p);
  }
  if(!ctx.active())return;
  if(!view){ctx.html(panel('无法找到设置项',link('返回通用设置','settings/general')));return;}
  ctx.html(settingsFrame(key,view.html,{isSuperAdmin:Boolean(ctx.isSuperAdmin)}));
  bindDirectory();
  await view.bind?.();
  if(ctx.active()&&route==='diagnostics')document.querySelector('[data-check]')?.focus();
}
