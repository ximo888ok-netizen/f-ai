import { renderImageTool, bindImageTool } from './live-image-studio.js';
import { taskIntake } from './live-task-intake.js';
import { bindTaskModelPicker, taskModelFields } from './task-model-picker.js';
import { editContext, restoreInputs, editSummary } from './live-task-edit.js';
import { cardTitle, schemaFields, parametersFrom } from './live-task-fields.js';
import { capabilityList, creationStart, displayStatus, getCatalog } from './live-catalog.js';
import { voiceQuestion } from './live-voice.js';
import { availableGuidance } from './library-collections.js';
import { action, date, field, form, heading, input, link, notice, panel, path, result, select, uid } from './live-ui.js';

const getManagersShops = async ctx => ctx.manager ? (await ctx.api('/v1/shops')).items : [];
const taskRoute = id => 'tasks/' + id;
const drafts = new Map();
function submissionKey(scope, payload) {
  const data = JSON.stringify(payload);
  if (drafts.get(scope)?.data !== data) drafts.set(scope, { data, key: uid() });
  return drafts.get(scope).key;
}

const conversationLinks = () => '<div class="live-row">' + link('文字对话', 'models') + link('语音问答', 'models/voice') + '</div>';

export function conversation(ctx) {
  return create(ctx, ['models', ctx.args[0] === 'voice' ? 'model.voice-turn' : 'model.chat']);
}

export async function create(ctx, args = ctx.args) {
  const plugins = await getCatalog(ctx);
  const [pluginId, capabilityId] = args;
  const plugin = plugins.find(candidate => candidate.id === pluginId);
  const capability = plugin?.capabilities.find(candidate => candidate.id === capabilityId);
  if (!plugin) {
    ctx.html(creationStart(plugins, ctx));
    return;
  }
  const localTools={
    image:link('打开本地图片处理','media/images'),
    video:link('商品视频工作台','desk/video')+link('打开视频分镜','media/storyboards')+link('视频导出','media/video'),
    copywriting:link('平台文案校验','copy-review'),
    models:conversationLinks(),
  }[plugin.id] ?? '';
  if (!capability) {
    ctx.html(capabilityList(plugin, ctx, localTools));
    return;
  }
  const title = heading(cardTitle(capability), plugin.name + ' · ' + displayStatus(plugin, capability, ctx));
  const chat = capability.id === 'model.chat';
  if (capability.id === 'model.voice-turn') {
    return voiceQuestion(ctx, {title, links:localTools, enabled:plugin.enabled, capability});
  }
  if (capability.endpoint || !plugin.enabled || (plugin.id === 'operations' && !ctx.manager)) {
    ctx.html(title + (capability.endpoint ? link('打开客服工作台', 'customer') : notice('当前工作区无法提交此能力。')) +
      '<div class="live-row">'+localTools+link('返回创作台','create/'+plugin.id)+'</div>');
    return;
  }

  const [assets, projects, models, wallet, allShops, products, guidance] = await Promise.all([
    ctx.all('/v1/assets'), ctx.all('/v1/projects'), ctx.api('/v1/models?capabilityId=' + path(capability.id)),
    ctx.api('/v1/credits/wallet'), plugin.id === 'operations' ? getManagersShops(ctx) : [],
    capability.parameters.properties?.product ? ctx.all('/v1/studio/products') : [],
    chat ? ctx.all('/v1/library?enabled=true') : [],
  ]);
  const shops = allShops.filter(shop => shop.capabilities.includes(capability.id));
  if (plugin.id === 'operations' && !shops.length) {
    ctx.html(title + notice('当前工作区没有已绑定且获准执行此操作的店铺。') + link('查看店铺', 'shops'));
    return;
  }
  const modeNames=chat ? {chat:'对话',workflow:'工作流'} : {chat:'逐项填写',workflow:'完整表单'};
  let fields = field(chat ? '执行方式' : '填写方式', select('mode', capability.modes.map(mode => [mode,modeNames[mode]]), chat ? 'chat' : 'workflow', 'required'));
  fields += taskModelFields(models.items,chat);
  if (projects.length) fields += field('关联项目', select('projectId', [['', '未关联'], ...projects.map(project => [project.id, project.name])]));
  if (products.length) fields += field('从商品档案带入信息', select('productRecord',
    [['', '手动填写'], ...products.map(product => [product.id, product.sku + ' · ' + product.name])]));
  const usable = availableGuidance(guidance);
  const selectedGuidance = ctx.args[0] === 'expert' ? [ctx.args[1]] : [];
  if (chat && selectedGuidance.length && !usable.some(entry => entry.id === selectedGuidance[0])) {
    ctx.html(title + notice('此定义或其关联条目当前不可用，请重新选择。') + link('返回专家库', 'library/experts'));
    return;
  }
  fields += schemaFields(capability.parameters, 'params.', { assets, shops, capability, guidance:usable, selectedGuidance });
  if (!capability.requiresConfirmation) fields += field('定时运行时间（留空则立即执行）', input('runAt', 'type="datetime-local"'));
  const edit=await editContext(ctx,capability,args);
  if (!ctx.active()) return;
  if (edit?.awaitingVerification) return ctx.go(taskRoute(edit.id));
  const description = '本次任务 ' + capability.cost + ' 积分 · 当前可用 ' + wallet.available + ' 积分';
  const preflight = ['image.try-on', 'image.replace-product', 'video.try-on', 'video.replace-product'].includes(capability.id)
    ? notice('请先在素材详情保存源文件预检。工具需要授权素材时，也需登记授权凭证。') + link('打开素材库预检', 'assets') : '';
  const submitLabel = capability.requiresConfirmation ? '生成变更预览' : chat ? '发送消息' : '提交任务';
  const taskFields = preflight + form('task', fields, submitLabel);
  if (plugin.id === 'image') {
    renderImageTool(ctx, capability, description, editSummary(edit), taskFields);
  } else {
    ctx.html(title + (chat ? localTools : '') + editSummary(edit) + panel(description, taskFields) +
      '<div id="shop-confirmation"></div>' + link('返回能力列表', 'create/' + plugin.id));
  }
  const taskForm = document.querySelector('[data-form=task]');
  restoreInputs(taskForm, edit);
  if (args[2] === 'model') {
    const selected = models.items.find(model => path(model.id) === args[3]);
    if (selected) taskForm.elements.modelId.value = selected.id;
  }
  taskIntake(taskForm, capability);
  if (plugin.id === 'image') {
    const planner = plugins.find(entry => entry.id === 'models')?.capabilities.find(tool => tool.id === 'model.chat');
    bindImageTool(ctx, capability, taskForm, planner);
  }
  ctx.on('[name=productRecord]', 'change', node => {
    const product = products.find(entry => entry.id === node.value);
    if (product) document.querySelector('[name="params.product"]').value = [product.name, product.sku, product.description].join('\n').slice(0, 4000);
  });
  const modelAvailable = bindTaskModelPicker(ctx, taskForm, models.items, plugin.id, capability, submitLabel);
  const scope = ctx.workspace.id + ':' + ctx.account.id + ':' + capability.id;
  ctx.submit('task', async (data, node) => {
    if (!modelAvailable()) return;
    const parameters = parametersFrom(capability.parameters, 'params.', data, shops);
    if(edit?.follow){
      const messages=parameters.messages;
      parameters.messages=[...messages.filter(m=>m.role==='system'),...edit.history,messages.at(-1)];
    }
    if (chat && data.has('stream')) parameters.stream = true;
    const payload = { capabilityId: capability.id, mode: data.get('mode'), parameters };
    if (edit && !data.get('runAt')) payload.parentId=edit.id;
    if (data.get('modelId')) payload.modelId = data.get('modelId');
    if (data.get('projectId')) payload.projectId = data.get('projectId');
    if (data.get('runAt')) payload.runAt = new Date(data.get('runAt')).toISOString();
    if (capability.requiresConfirmation) {
      const preview = await ctx.api('/v1/shops/previews', { method: 'POST', body: { capabilityId: capability.id, parameters } });
      if (!ctx.active()) return;
      const grant = { ...payload, parameters: preview.parameters, confirmationId: preview.confirmationId };
      node.hidden = true;
      document.querySelector('#shop-confirmation').innerHTML = panel('请核对以下店铺变更',
        notice('店铺：'+(shops.find(s=>s.id===preview.parameters.shopId)?.name??preview.parameters.shopId)+' · 有效期至 ' + date(preview.expiresAt)) + result(preview.parameters) +
        form('confirm-shop', field('我已核对目标店铺及变更内容', input('confirm', 'type="checkbox" required')), '确认并提交') +
        action('修改参数', 'change-preview'));
      ctx.click('change-preview', () => {
        document.querySelector('#shop-confirmation').textContent = '';
        node.hidden = false;
      });
      ctx.submit('confirm-shop', () => enqueue(grant));
    } else await enqueue(payload);
  });

  async function enqueue(payload) {
    const endpoint = payload.runAt ? '/v1/schedules' : '/v1/tasks';
    const data = await ctx.api(endpoint, { method: 'POST', body: { ...payload, idempotencyKey: submissionKey(scope, payload) } });
    drafts.delete(scope);
    ctx.go(payload.runAt ? 'schedules' : taskRoute(data.id));
  }
}
