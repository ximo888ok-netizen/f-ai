import { assetPreview } from '../live-asset-preview.js';
import { newImageJob, submitImageJob } from './jobs.js';
import { describeError } from '../studio-errors.js';
import { h, link, path, select } from '../live-ui.js';

const pending = new Set(['queued', 'running']);
const states = { queued: '排队中', running: '生成中', cancelled: '已取消' };
const taskUrl = id => '/v1/tasks/' + path(id);
const comparableImage = type => ['image/png', 'image/jpeg'].includes(type);
const needsVerification = task => task?.errorCode === 'PROVIDER_OUTCOME_UNKNOWN';

function taskStatus(task) {
  if (task.state !== 'failed') return states[task.state] ?? '正在准备成品…';
  const reason = task.errorCode ? ' · ' + describeError({ code: task.errorCode }) : '';
  return (needsVerification(task) ? '待核实' : '生成失败') + reason;
}

async function readableSources(ctx, ids) {
  const reads = await Promise.allSettled(ids.map(id => ctx.api('/v1/assets/' + path(id))));
  return reads.flatMap((read, index) => read.status === 'fulfilled' && read.value.id === ids[index] &&
    comparableImage(read.value.mediaType) ? [read.value] : []);
}

function compareImages(ctx, sources, resultId) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ui-dialog';
  dialog.setAttribute('aria-label', '原图与成品对照');
  const selector = sources.length > 1 ? '<label>选择原图' +
    select('source', sources.map(source => [source.id, source.name]), sources[0].id) + '</label>' : '';
  dialog.innerHTML = '<header class="ui-dialog-header"><h2>原图与成品对照</h2>' +
    '<button class="ui-icon-button" type="button" aria-label="关闭">×</button></header>' +
    '<div class="ui-dialog-body">' + selector + '<div class="quick-fields">' +
    '<section><h3>原图</h3><div class="quick-result-image"></div></section>' +
    '<section><h3>生成成品</h3><div class="quick-result-image"></div></section></div></div>';
  const lifetime = new AbortController();
  const view = {...ctx, signal:lifetime.signal};
  const [original, result] = [...dialog.querySelectorAll('.quick-result-image')].map(node => assetPreview(view, node));
  const close = () => dialog.close();
  ctx.signal.addEventListener('abort', close, {once:true});
  dialog.addEventListener('close', () => {
    lifetime.abort();
    ctx.signal.removeEventListener('abort', close);
    dialog.remove();
  }, {once:true});
  dialog.querySelector('button').addEventListener('click', close);
  dialog.querySelector('select')?.addEventListener('change', event => {
    const source = sources[event.target.selectedIndex];
    void original(source.id, source.name);
  });
  document.body.append(dialog);
  dialog.showModal();
  void original(sources[0].id, sources[0].name);
  void result(resultId, '生成成品');
}

export function bindQuickResults(ctx, container, onSettled) {
  let current, timer;
  const clear = () => window.clearTimeout(timer);
  ctx.signal.addEventListener('abort', clear, { once: true });

  function schedule(batch, delay) {
    clear();
    timer = window.setTimeout(() => void refresh(batch), delay);
  }

  function panelFor(job) {
    const panel = document.createElement('article');
    panel.className = 'quick-result';
    panel.innerHTML = '<h3>' + h(job.recipe.label) + '</h3><p role="status">等待提交</p><div class="quick-result-image"></div><div class="live-row"></div>';
    container.append(panel);
    return { status: panel.querySelector('p'), image: panel.querySelector('.quick-result-image'), links: panel.querySelector('.live-row') };
  }

  function showActions(job, id) {
    const asset = path(id);
    job.view.links.insertAdjacentHTML('beforeend', link('查看成品', 'assets/' + asset) +
      link('用这张图继续编辑', 'desk/image/advanced/' + asset) + link('分层编辑', 'psd/new/' + asset));
  }

  async function previewResult(job, id, mediaType) {
    await assetPreview(ctx, job.view.image)(id, job.recipe.label);
    if (!ctx.active() || !job.view.image.isConnected || !job.view.image.querySelector('img') || !comparableImage(mediaType)) return;
    job.view.links.insertAdjacentHTML('beforeend', link('作为首帧制作视频', 'desk/video/quick/asset/' + path(id)));
    const batch = current;
    if (!batch.assetIds.length) return;
    batch.sources ??= readableSources(ctx, batch.assetIds);
    const sources = await batch.sources;
    if (!sources.length || !ctx.active() || current !== batch) return;
    const compare = document.createElement('button');
    compare.type = 'button';
    compare.className = 'smallbtn';
    compare.textContent = '对照原图';
    compare.addEventListener('click', () => compareImages(ctx, sources, id));
    job.view.links.append(compare);
  }

  async function showImage(job, task) {
    const output = task.result;
    if (output?.assetId && /^image\//.test(output.mediaType ?? '')) {
      const { width, height } = job.recipe;
      try {
        const batch = await ctx.api('/v1/media/images/batches', { method: 'POST', body: {
          id: job.resizeId, items: [{ key: '主图', assetIds: [output.assetId], width, height, fit: 'contain', format: 'png' }],
        } });
        const final = batch.items[0];
        if (final?.state !== 'succeeded' || !final.assetId || final.width !== width || final.height !== height) {
          throw new Error('无法校准成品尺寸。');
        }
        job.delivered = true;
        job.view.status.textContent = '已生成 · ' + final.width + ' × ' + final.height;
        showActions(job, final.assetId);
        void previewResult(job, final.assetId, 'image/png');
      } catch (error) {
        if (!ctx.active()) return;
        job.view.status.textContent = '原图已生成，尺寸校准未完成。' + describeError(error);
        showActions(job, output.assetId);
        void previewResult(job, output.assetId, output.mediaType);
      }
    } else if (output?.type === 'image' && typeof output.url === 'string' && output.url.startsWith('https://')) {
      const image = new Image();
      image.alt = job.recipe.label;
      image.src = output.url;
      job.view.image.append(image);
      job.view.status.textContent = '已生成外链图，实际尺寸由模型决定。';
    } else {
      job.view.status.textContent = '任务已结束，服务未返回可预览的图片。';
    }
  }

  async function refresh(batch) {
    for (const job of batch.jobs.filter(entry => entry.task && pending.has(entry.task.state))) {
      if (!ctx.active() || current !== batch || batch.submitting) return;
      try {
        job.task = await ctx.api(taskUrl(job.task.id));
        if (!ctx.active() || current !== batch) return;
        job.view.status.textContent = taskStatus(job.task);
        if (job.task.state === 'succeeded') await showImage(job, job.task);
      } catch (error) {
        if (ctx.active()) job.view.status.textContent = '暂时无法读取进度。' + describeError(error);
      }
    }
    if (!ctx.active() || current !== batch || batch.submitting) return;
    if (batch.jobs.some(entry => entry.task && pending.has(entry.task.state))) {
      schedule(batch, 1800);
    } else onSettled({
      completed: batch.jobs.filter(job => job.delivered).length,
      total: batch.jobs.length,
      unconfirmed: batch.jobs.some(job => !job.task),
      needsVerification: batch.jobs.some(job => needsVerification(job.task)),
    });
  }

  return async (recipes, assetIds) => {
    const signature = JSON.stringify([recipes, assetIds]);
    const retry = current?.signature === signature && current.jobs.some(job => !job.task);
    if (!retry && current?.signature === signature && current.jobs.some(job => needsVerification(job.task))) {
      throw Object.assign(new Error('原任务结果待核实'), { code: 'PROVIDER_OUTCOME_UNKNOWN' });
    }
    if (!retry && current?.signature === signature && current.jobs.some(job => pending.has(job.task?.state))) {
      throw new Error('这批图片正在生成，请通过成品区的任务入口查看进度。');
    }
    if (!retry) {
      clear();
      container.replaceChildren();
      current = { signature, assetIds, jobs: recipes.map(newImageJob) };
      current.jobs.forEach(job => { job.view = panelFor(job); });
    }
    const batch = current;
    clear();
    batch.submitting = true;
    for (const job of batch.jobs.filter(entry => !entry.task)) {
      try {
        job.view.status.textContent = '正在提交…';
        job.task = await submitImageJob(ctx, job, assetIds);
        if (!ctx.active()) return null;
        job.view.links.innerHTML = link('查看任务', 'tasks/' + path(job.task.id));
        job.view.status.textContent = taskStatus(job.task);
        if (job.task.state === 'succeeded') await showImage(job, job.task);
      } catch (error) {
        if (!ctx.active()) return null;
        job.view.status.textContent = '提交未确认。' + describeError(error);
      }
    }
    batch.submitting = false;
    schedule(batch, 1000);
    return batch.jobs.filter(entry => entry.task).length;
  };
}
