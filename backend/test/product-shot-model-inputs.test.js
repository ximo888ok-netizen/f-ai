import test from 'node:test';
import assert from 'node:assert/strict';
import { shotTaskInputs } from '../../前端设计审查/live-product-shot-models.js';

const product = { brief: { ratio: '1:1' }, prompts: { negative: '保持商标形状' } };
const shot = { assetId: 'image-id', visual: '自然光拍摄商品正面', vo: '查看包装侧面', motion: '推近', dur: 3 };

test('shot video uses the actual reference, provider duration options and editable prompts', () => {
  const model = { id: 'frame-model', videoOptions: { frame: { durations: [5, 10], ratios: ['1:1'] } } };
  const input = shotTaskInputs('video', model, shot, product);
  assert.equal(input.modelId, model.id);
  assert.equal(input.capabilityId, 'video.from-image');
  assert.deepEqual(input.parameters.assetIds, [shot.assetId]);
  assert.equal(input.parameters.ratio, '1:1');
  assert.equal(input.parameters.options.durationSeconds, 5);
  const master = shotTaskInputs('video', {id:'multi',videoOptions:{frame:{ratios:['1:1','9:16']}}}, shot, product);
  assert.equal(master.parameters.ratio,'9:16');
  for (const text of [shot.visual, shot.motion, product.prompts.negative]) assert.ok(input.parameters.prompt.includes(text));
  const adaptive = shotTaskInputs('video', { id: 'adaptive' }, shot, product);
  assert.equal(adaptive.parameters.ratio, undefined);
  assert.equal(adaptive.parameters.options, undefined);
  assert.throws(() => shotTaskInputs('video', model, { ...shot, assetId: '' }, product));
});

test('shot speech sends the edited narration and voice to the selected speech model', () => {
  const model = { id: 'voice-model' };
  assert.deepEqual(shotTaskInputs('audio', model, shot, product, ' standard '), {
    capabilityId: 'model.speech', mode: 'workflow', modelId: model.id,
    parameters: { input: shot.vo, voice: 'standard' },
  });
  assert.throws(() => shotTaskInputs('audio', model, { ...shot, vo: '' }, product, 'standard'));
});
