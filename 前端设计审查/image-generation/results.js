import { assetPreview } from '../live-asset-preview.js';
import { deliverImageJob, imageTaskPending, newImageJob, readImageJob, submitImageJob } from './jobs.js';
import { describeError } from '../studio-errors.js';
import { h, link, path } from '../live-ui.js';

const states = { queued: '排队中', running: '生成中', cancelled: '已取消' };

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

  async function showImage(job, task) {
    const output = await deliverImageJob(ctx, job, task);
    if (!ctx.active()) return;
    if (output.assetId) {
      job.delivered = !output.resizeError;
      job.view.status.textContent = output.resizeError ? '原图已生成，尺寸校准未完成。' + describeError(output.resizeError)
        : '已生成 · ' + output.width + ' × ' + output.height;
      showActions(job, output.assetId);
      void assetPreview(ctx, job.view.image)(output.assetId, job.recipe.label);
    } else if (output.url) {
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
    for (const job of batch.jobs.filter(entry => imageTaskPending(entry.task?.state))) {
      if (!ctx.active() || current !== batch || batch.submitting) return;
      try {
        job.task = await readImageJob(ctx, job.task.id);
        if (!ctx.active() || current !== batch) return;
        job.view.status.textContent = states[job.task.state] ?? (job.task.state === 'failed'
          ? '生成失败' + (job.task.errorCode ? ' · ' + describeError({ code: job.task.errorCode, message: job.task.errorCode }) : '')
          : '正在准备成品…');
        if (job.task.state === 'succeeded') await showImage(job, job.task);
      } catch (error) {
        if (ctx.active()) job.view.status.textContent = '暂时无法读取进度。' + describeError(error);
      }
    }
    if (!ctx.active() || current !== batch || batch.submitting) return;
    if (batch.jobs.some(entry => imageTaskPending(entry.task?.state))) {
      schedule(batch, 1800);
    } else onSettled({
      completed: batch.jobs.filter(job => job.delivered).length,
      total: batch.jobs.length,
      unconfirmed: batch.jobs.some(job => !job.task),
    });
  }

  return async (recipes, assetIds) => {
    const signature = JSON.stringify([recipes, assetIds]);
    const retry = current?.signature === signature && current.jobs.some(job => !job.task);
    if (!retry) {
      clear();
      container.replaceChildren();
      current = { signature, jobs: recipes.map(newImageJob) };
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
        job.view.status.textContent = states[job.task.state] ?? (job.task.state === 'failed' ? '生成失败' : '正在准备成品…');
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
