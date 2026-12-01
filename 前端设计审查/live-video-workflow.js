import { h, link, modelLabel, path } from './live-ui.js';
import { onModelAdded } from './workspace-updates.js';
import { describeError } from './studio-errors.js';

export const frameVideoCapabilityId = 'video.from-image';
export const videoTaskPending = task => ['queued', 'running'].includes(task?.state);
export const videoTaskNeedsVerification = task => task?.errorCode === 'PROVIDER_OUTCOME_UNKNOWN';
export const videoTaskLink = (task, label) => link(label, 'tasks/' + path(task.id));

export async function loadFrameVideo(ctx, plugin, tasks) {
  const [directory, assets] = await Promise.all([ctx.api('/v1/models?capabilityId=' + frameVideoCapabilityId), ctx.all('/v1/assets')]);
  const capability = plugin?.capabilities.find(entry => entry.id === frameVideoCapabilityId);
  const recentIds = new Set(tasks.filter(task => task.capabilityId.startsWith('image.') && task.state === 'succeeded')
    .map(task => task.result?.assetId).filter(Boolean));
  return { capability, available: plugin?.enabled && capability?.available, assets, models: directory.items, recentIds };
}

export function updateVideoProgress(root, phase) {
  for (const [index, step] of [...root.querySelectorAll('.video-quick-progress li')].entries()) {
    if (index === phase) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
    step.toggleAttribute('data-done', index < phase);
  }
}

export function bindFrameModelAdditions(ctx, select, apply, locked) {
  onModelAdded(ctx, (items, catalog) => {
    const models = items.filter(m => m.capabilities.includes(frameVideoCapabilityId));
    const plugin = catalog.items.find(p => p.id === 'video');
    const capability = plugin?.capabilities.find(c => c.id === frameVideoCapabilityId);
    const available = plugin?.enabled && capability?.available;
    const previous = select.value;
    select.replaceChildren(...(models.length ? models.map(m => new Option(modelLabel(m),m.id))
      : [new Option(available ? '工作区网关' : '未配置可用模型','')]));
    select.disabled = !models.length;
    if (models.some(m => m.id === previous)) select.value = previous;
    apply({models, capability, available, planner:catalog.models.capabilities.find(c => c.id === 'model.chat')});
  }, locked);
}

function externalVideoUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function bindVideoResult(ctx, result) {
  let objectUrl;
  function clear() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = undefined;
    result.replaceChildren();
    result.hidden = true;
  }
  ctx.signal.addEventListener('abort', clear, { once: true });

  async function show(task) {
    if (!ctx.active()) return;
    clear();
    const label = videoTaskPending(task) ? '正在生成视频' : task.state === 'succeeded' ? '成片' :
      videoTaskNeedsVerification(task) ? '视频结果待核实' : '视频未完成';
    result.innerHTML = '<h4>' + label + '</h4><p role="status"></p>' + videoTaskLink(task, '查看视频任务与下载');
    result.hidden = false;
    const status = result.querySelector('[role="status"]');
    if (task.state !== 'succeeded') {
      if (task.errorCode) status.textContent = describeError({ code: task.errorCode, message: task.errorCode });
      return;
    }
    let source = externalVideoUrl(task.result?.url);
    if (task.result?.assetId && task.result.mediaType === 'video/mp4') {
      try {
        const response = await ctx.api('/v1/assets/' + path(task.result.assetId) + '/content', { raw: true });
        const blob = await response.blob();
        if (!ctx.active()) return;
        source = objectUrl = URL.createObjectURL(blob);
      } catch { /* The task link stays available if inline preview cannot load. */ }
    }
    if (source) result.insertAdjacentHTML('beforeend', '<video controls preload="metadata" aria-label="视频成片" src="' + h(source) + '"></video>');
    else status.textContent = '暂时无法在此预览，可打开任务查看结果。';
  }
  return { clear, show };
}
