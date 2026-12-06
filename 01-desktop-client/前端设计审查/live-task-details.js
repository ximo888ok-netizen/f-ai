import { bindTextDelivery, textDelivery } from './live-text-delivery.js';
import { bindJournal, journalPanel } from './live-task-edit.js';
import { cardTitle } from './live-task-fields.js';
import { getCatalog } from './live-catalog.js';
import { downloadAsset } from './live-files.js';
import { taskFolder } from './live-project-folders.js';
import { replyStreamPanel, watchReplyStream } from './live-task-stream.js';
import { mountTaskTrace } from './live-task-trace.js';
import { action, date, h, heading, item, link, list, notice, panel, path, result, uid } from './live-ui.js';
import { pending, states, watch } from './live-task-records.js';

const taskPath = id => '/v1/tasks/' + path(id);
const taskRoute = id => 'tasks/' + id;
const retryKeys = new Map();

function mediaTag(url, type) {
  if (type === 'image') return '<img class="live-media" alt="生成结果" src="' + h(url) + '">';
  if (type === 'video' || type === 'audio') return '<' + type + ' class="live-media" controls src="' + h(url) + '"></' + type + '>';
  return '';
}

function httpsUrl(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}

export async function taskDetails(ctx, id) {
  const [task, plugins] = await Promise.all([ctx.api(taskPath(id)), getCatalog(ctx)]);
  try{ctx.taskOutputFolder=await taskFolder(ctx,Date.parse(task.createdAt));}
  catch{if(ctx.active())ctx.notify('无法读取本机任务目录，导出时将使用浏览器默认位置。','error');}
  if (!ctx.active()) return;
  const capability = plugins.flatMap(plugin => plugin.capabilities).find(entry => entry.id === task.capabilityId);
  const output = task.result;
  const outputFiles = Array.isArray(output?.files) ? output.files : [];
  const voice = task.capabilityId === 'model.voice-turn';
  const showStream = task.streamed && pending(task);
  const externalUrl = httpsUrl(output?.url);
  const extension = { 'image/png': '.png', 'image/jpeg': '.jpg', 'audio/mpeg': '.mp3', 'video/mp4': '.mp4' }[output?.mediaType] ?? '';
  let outputPanel = '';
  if (output) {
    if (voice) outputPanel += '<h3>录音转写</h3>' + result(output.transcript) + '<h3>模型回答</h3>' + result(output.answer);
    if (['image','video'].includes(output.type)) outputPanel += notice('AI 生成');
    if (output.assetId) {
      outputPanel += action('下载结果', 'asset-download', output.assetId) + link('在素材库查看', 'assets/' + path(output.assetId)) + '<div id="media-result"></div>';
      if (['image/png','image/jpeg'].includes(output.mediaType)) {
        outputPanel += action('下载带标识图片','delivery-download',output.assetId) +
          link('用作新草稿主图', 'drafts/new/image/' + path(output.assetId)) +
          link('作为首帧制作视频', 'desk/video/quick/asset/' + path(output.assetId));
      } else if (output.mediaType==='video/mp4') {
        const {available}=await ctx.api('/v1/video-export/status');
        if (available) outputPanel += action('下载带标识视频','delivery-download',output.assetId) +
          link('调整画幅或导出音轨','media/video/'+output.assetId);
        else outputPanel += notice('当前部署未启用视频标识导出。');
      }
      if (outputFiles.length > 1) {
        outputPanel += '<h3>成品文件</h3>' + list(outputFiles, file => item(file.name, file.mediaType,
          link('查看素材', 'assets/' + path(file.assetId)) + action('下载成品', 'task-file-download', file.assetId)));
      }
      if (outputFiles.length && output.text) outputPanel += '<h3>制作说明</h3>' + result(output.text);
    }
    else if (externalUrl) outputPanel += mediaTag(externalUrl, output.type) + '<a class="smallbtn" href="' + h(externalUrl) +
      '" target="_blank" rel="noopener noreferrer">打开生成结果</a>';
    else if (output.text !== undefined) {
      outputPanel += result(output.text);
      if (task.pluginId === 'copywriting' && typeof output.text === 'string' && output.text.trim()) {
        outputPanel += link('保存为文案草稿', 'copy-drafts/new/' + path(task.id));
      }
      if(typeof output.text==='string'&&output.text)outputPanel+=textDelivery(output.text,capability?cardTitle(capability):task.capabilityId,ctx.manager?await ctx.all('/v1/knowledge/bases'):[]);
      if (typeof output.text === 'string' && output.text.length && output.text.length <= 8000) {
        outputPanel += link('用作新草稿描述', 'drafts/new/text/' + path(task.id));
      }
    }
    else outputPanel += result(output);
  }
  const awaitingVerification = task.state === 'failed' && task.errorCode === 'PROVIDER_OUTCOME_UNKNOWN';
  const controls = awaitingVerification
    ? notice('服务商尚未确认原请求的结果。请先通过服务商记录或支持渠道核对，避免重复生成和计费。') +
      action('重新读取原任务', 'refresh-task')
    : (task.state === 'queued' && task.attempts === 0 ? action('取消任务', 'cancel-task') : '') +
    (task.imagePlan ? (task.imagePlan.canRetry ? action('重试此图', 'regenerate-task') : '') :
      (!pending(task) && capability && !capability.requiresConfirmation && capability.available ? action('重新生成', 'regenerate-task') : ''));
  const parent=task.parentId?link('查看原任务',taskRoute(task.parentId)):'';
  const revise=!awaitingVerification&&!task.imagePlan&&!pending(task)&&capability&&!voice?link('修改参数再提交','create/'+capability.pluginId+'/'+capability.id+'/revise/'+path(id)):'';
  const follow=task.capabilityId==='model.chat'&&task.state==='succeeded'&&output?.text?link('继续这段对话','models/follow/'+path(id)):'';
  if (!ctx.active()) return;
  ctx.html(heading(task.title || (capability ? cardTitle(capability) : task.capabilityId), task.id) +
    panel('执行状态', '<div id="execution-state">' + item(awaitingVerification ? '待核实' : states[task.state], date(task.updatedAt) + ' · ' +
      (awaitingVerification ? '工作台已释放 ' : '') + task.cost + ' 积分' + (task.featureVersion ? ' · 功能版本 ' + task.featureVersion : '') + (task.errorCode ? ' · ' + task.errorCode : ''), controls+revise+follow+parent+(task.imagePlan ? link('查看整组方案', 'image-plans/' + path(task.imagePlan.planId)) : '')) + '</div>' +
      '<div data-task-trace>' + notice('正在读取执行轨迹…') + '</div>'+journalPanel()) +
    (showStream ? replyStreamPanel() : '') + (outputPanel ? panel('实际结果', outputPanel) : '') +
    '<div class="live-row">' + (voice ? link('继续语音问答', 'models/voice') : task.capabilityId === 'model.chat' ? link('返回文字对话', 'models') : '') +
    link('返回任务记录', 'tasks') + '</div>');
  bindTextDelivery(ctx, id);
  bindJournal(ctx,taskPath(id));
  const refreshTrace = mountTaskTrace(ctx, document.querySelector('[data-task-trace]'), taskPath(id));
  const traceVersion = record => [record.state, record.attempts, record.updatedAt].join(':');
  let lastTrace = traceVersion(task);
  function syncTrace(record) {
    const version = traceVersion(record);
    if (version !== lastTrace) { lastTrace = version; void refreshTrace(); }
  }
  ctx.click('refresh-task', () => ctx.reload());
  ctx.click('cancel-task', async () => { await ctx.api(taskPath(id) + '/cancel', { method: 'POST' }); ctx.reload(); });
  ctx.click('regenerate-task', async () => {
    const stableKey = retryKeys.get(id) ?? uid();
    retryKeys.set(id, stableKey);
    const child = await ctx.api(taskPath(id) + '/regenerate', { method: 'POST', body: { idempotencyKey: stableKey } });
    retryKeys.delete(id);
    ctx.go(taskRoute(child.id));
  });
  ctx.click('asset-download', asset => downloadAsset(ctx, asset, task.id + extension));
  ctx.click('delivery-download',asset=>downloadAsset(ctx,asset,'delivery-'+task.id+extension,'delivery'));
  ctx.click('task-file-download', asset => {
    const file = outputFiles.find(entry => entry.assetId === asset);
    if (file) return downloadAsset(ctx, asset, file.name);
  });
  if (output?.assetId && ['image','audio','video'].includes(output.type)) {
    try {
      const response = await ctx.api('/v1/assets/' + path(output.assetId) + '/content', { raw: true });
      const blob = await response.blob();
      if (ctx.active()) {
        const url = URL.createObjectURL(blob);
        ctx.signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
        document.querySelector('#media-result').innerHTML = mediaTag(url, output.type);
      }
    } catch (error) { if (ctx.active()) ctx.notify(error.message, 'error'); }
  }
  if (showStream) watchReplyStream(ctx, taskPath(id), data => {
    document.querySelector('#execution-state strong').textContent = states[data.state];
    syncTrace(data);
    const cancel = document.querySelector('[data-cancel-task]');
    if (cancel && (data.state !== 'queued' || data.attempts > 0)) cancel.hidden = true;
  });
  else if (pending(task)) watch(ctx, taskPath(id), item => item.state + item.attempts, task.state + task.attempts, syncTrace);
}
