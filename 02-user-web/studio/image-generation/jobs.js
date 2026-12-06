import { path, uid } from '../live-ui.js';
import { submitStudioTask } from '../live-api.js';
import { mainImageCapabilityId } from './options.js';

export const imageTaskPending = state => state === 'queued' || state === 'running';

export function newImageJob(recipe) {
  return { recipe, requestId: uid(), resizeId: uid() };
}

export function submitImageJob(ctx, job, assetIds, mode = 'workflow') {
  const { recipe, requestId } = job;
  return submitStudioTask(ctx, {
    capabilityId: mainImageCapabilityId, mode, idempotencyKey: requestId,
    parameters: { ...recipe.parameters, ...(assetIds.length ? { assetIds } : {}) },
    ...(recipe.modelId ? { modelId: recipe.modelId } : {}),
    ...(recipe.imageQuality ? { imageQuality: recipe.imageQuality } : {}),
  });
}

export function readImageJob(ctx, id) {
  return ctx.api('/v1/tasks/' + path(id));
}

export async function deliverImageJob(ctx, job, task) {
  let output = task.result;
  if (!output?.assetId && output?.type==='image' && output.url) {
    try {output=await ctx.api('/v1/tasks/'+path(task.id)+'/image-asset',{method:'POST'});}
    catch(error){return {url:output.url,archiveError:error};}
  }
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
      return { assetId: final.assetId, width, height };
    } catch (error) {
      return { assetId: output.assetId, resizeError: error };
    }
  }
  if (output?.type === 'image' && typeof output.url === 'string' && output.url.startsWith('https://')) {
    return { url: output.url };
  }
  return {};
}
