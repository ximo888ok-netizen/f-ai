import { action, confirmDialog, date, field, form, heading, link, modelLabel, notice, panel, select } from './live-ui.js';
import { bindModelSettings, modelSettingsPanel } from './live-model-settings.js';
import { bindDirectory, settingsFrame, settingsScope } from './live-settings-directory.js';
import { settingsSection } from './live-settings-sections.js';
import { appearance, bindAppearance, bindProfile, conversationForm, personalizationForm, profile } from './live-settings-tools.js';
import { actionPanel, bindImmediatePreferences } from './live-settings-controls.js';
import { bindTextEditors } from './live-settings-memory.js';
import { generalSettings } from './live-settings-general.js';
import { bindShortcuts, shortcutPanel } from './live-settings-shortcuts.js';
import { bindFeedback, feedbackFields, feedbackHistory } from './live-settings-feedback.js';
import { renderAgentMarkdown } from './live-agent-markdown.js';

async function feedbackPage(ctx,direct,p){
  const {items}=await ctx.api('/v1/feedback?limit=10');
  const fields=feedbackFields(ctx.enterprise,p);
  const dialog='<dialog class="ui-dialog settings-feedback-dialog" aria-labelledby="feedback-dialog-title"><header class="ui-dialog-header">'+
    '<h2 id="feedback-dialog-title">填写反馈</h2><button class="ui-icon-button" type="button" data-close-feedback aria-label="关闭反馈">×</button></header>'+
    '<div class="ui-dialog-body">'+fields+'</div></dialog>';
  return {html:(direct?panel('意见反馈',fields):actionPanel('意见反馈',action('填写反馈','open-feedback'),'',dialog))+
    actionPanel('帮助文档','<button type="button" class="plain" data-open-guide aria-expanded="false">查看文档</button>','','<article data-guide-content hidden></article>')+
    panel('最近提交','<div data-feedback-history>'+feedbackHistory(items)+'</div>'),
    bind(){
      bindFeedback(ctx,items);
      ctx.click('open-guide',async(_,button)=>{
        const host=settingsScope().querySelector('[data-guide-content]');
        if(!host.textContent){
          const guide=await ctx.api('/v1/help',{auth:false});
          const response=await ctx.api(guide.url,{auth:false,raw:true});
          host.innerHTML=renderAgentMarkdown(await response.text());
        }
        host.hidden=!host.hidden;
        button.textContent=host.hidden?'查看文档':'收起文档';
        button.setAttribute('aria-expanded',String(!host.hidden));
      });
      const modal=settingsScope().querySelector('.settings-feedback-dialog');
      if(!modal)return;
      ctx.click('open-feedback',()=>modal.showModal());
      ctx.click('close-feedback',()=>modal.close());
      ctx.signal.addEventListener('abort',()=>{if(modal.open)modal.close();},{once:true});
    }};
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
  const [route,sub]=ctx.args;
  const key=({preferences:'general',diagnostics:'security',feedback:'help'}[route]??route)||'general';
  const {preferences:p,runtimeModelSettings}=await ctx.api('/v1/settings');
  if(!ctx.active())return;
  let view;
  switch(key){
    case 'general':view=await generalSettings(ctx,p);break;
    case 'profile':view={html:await profile(ctx),bind:()=>bindProfile(ctx)};break;
    case 'appearance':view={html:appearance(ctx),bind:()=>bindAppearance(ctx,p)};break;
    case 'shortcuts':view={html:panel('快捷键',shortcutPanel()),bind:()=>bindShortcuts(ctx)};break;
    case 'personalization':view={html:personalizationForm(ctx,p),bind(){
      bindTextEditors(ctx);
      bindImmediatePreferences(ctx,['userNickname','assistantNickname','replyStyle','chatStarters','chatFollowups']);
    }};break;
    case 'conversation':view={html:conversationForm(p),bind:()=>bindImmediatePreferences(ctx,['chatWelcome','chatShowChanges','chatSendBehavior','chatDetail'])};break;
    case 'models':{
      const catalog=await ctx.api('/v1/models');
      const models=catalog.items.filter(m=>m.kind==='text'&&m.capabilities.includes('model.chat'));
      const options=[['','默认 · 跟随对话模型'],...models.map(m=>[m.id,modelLabel(m)])];
      if(p.auxiliaryModelId&&!models.some(m=>m.id===p.auxiliaryModelId))options.push([p.auxiliaryModelId,'已停用的模型，请重新选择']);
      const custom=ctx.manager&&runtimeModelSettings;
      view={html:(custom?'<details class="card live-panel live-fold" data-model-directory><summary>管理模型与 API 接入</summary>'+modelSettingsPanel()+'</details>':
        panel('模型与 API 接入',notice(ctx.manager?'当前部署通过服务配置管理模型。':'自定义模型需要工作区管理权限。')+link('可用模型与对话','models'))) +
        panel('辅助任务模型',notice('用于提示词增强。主对话继续使用输入框中选择的模型。')+
          field('选择模型',select('auxiliaryModelId',options,p.auxiliaryModelId??''))),
        bind(){
          bindImmediatePreferences(ctx,['auxiliaryModelId']);
          const directory=settingsScope().querySelector('[data-model-directory]');
          directory?.addEventListener('toggle',()=>{if(directory.open)void bindModelSettings(ctx,p.defaultModels,directory);},{once:true});
        }};
      break;
    }
    case 'help':view=await feedbackPage(ctx,route==='feedback',p);break;
    default:view=await settingsSection(ctx,key,sub,p);
  }
  if(!ctx.active())return;
  if(!view){ctx.html(panel('无法找到设置项',link('返回通用设置','settings/general')));return;}
  ctx.html(settingsFrame(key,view.html));
  bindDirectory();
  await view.bind?.();
  if(ctx.active()&&route==='diagnostics')settingsScope().querySelector('[data-check]')?.focus();
}
