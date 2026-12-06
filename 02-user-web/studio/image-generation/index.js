import { quickUploadField, bindQuickFiles } from './files.js';
import { bindQuickResults } from './results.js';
import { bindImagePlanner } from './agent.js';
import { advancedPromptField, bindPromptFavorites } from './prompt-favorites.js';
import { advancedRecipes, imageStyles, imageTypes, languages, platforms, quickChoices, quickPrompt, quickRecipes, regions, sizePresets } from './options.js';
import { describeError } from '../studio-errors.js';
import { field, generationModeTabs, h, modelLabel, path, select } from '../live-ui.js';
import { onModelAdded } from '../workspace-updates.js';
import { mediaSkillButton, openMediaSkillCall } from '../media-skill-call.js';
import { productionGuide } from '../production-guide.js';

const options = values => values.map(value => [value, value]);
const group = (label, contents) => '<fieldset><legend>' + h(label) + '</legend>' + contents + '</fieldset>';
const qualityLabels = ['日常', '标准', '精修'];

function quickTargets() {
  return group('目标平台', quickChoices('platform', platforms)) +
    '<div class="quick-fields">' + field('目标国家', select('region', options(regions), regions[0])) +
    field('文案语言', select('language', options(languages), languages[0])) + '</div>';
}

function quickStyles(agent) {
  const prompt = '<details class="live-fold"><summary>预览完整提示词</summary><textarea data-quick-prompt aria-label="完整提示词" readonly rows="7"></textarea></details>';
  return (agent ? '' : '<p class="live-muted" data-quick-suite hidden>套图包含营销图、白底图、场景图、细节图和买家秀各 1 张。</p>') +
    '<div data-quick-type>' + group('主图类型', quickChoices('imageType', imageTypes)) + '</div>' +
    group('是否包含价格', quickChoices('price', [['no', '不包含'], ['yes', '包含']])) +
    group('主图风格', quickChoices('style', imageStyles) +
      '<div data-quick-style hidden>' + field('自定义风格', '<input name="customStyle" maxlength="80">') + '</div>') +
    (agent ? '' : prompt);
}

export function imageGenerationTabs(mode) {
  return generationModeTabs('图片生成模式', [
    ['quick', 'desk/image', '快速模式'], ['advanced', 'desk/image/advanced', '高级模式'],
    ['agent', 'desk/image/agent', 'Agent 生图'],
  ], mode);
}

export function imageGenerationForm(wallet, capability, mode, planning, models) {
  const advanced = mode === 'advanced';
  const agent = mode === 'agent';
  const modes = imageGenerationTabs(mode);
  const custom = '<div class="quick-fields" data-quick-custom hidden>' +
    field('宽度', '<input type="number" name="width" min="32" max="1600" step="1" value="1024">') +
    field('高度', '<input type="number" name="height" min="32" max="1600" step="1" value="1024">') + '</div>';
  const quality = '<input type="range" name="quality" aria-label="画质要求" min="0" max="2" step="1" value="0"' +
    (advanced ? ' disabled' : '') + '>' +
    '<div class="quick-scale" aria-hidden="true"><span>日常</span><span>标准</span><span>精修</span></div>' +
    '<p class="live-muted"><output data-quick-quality></output></p>';
  const quantities = [['1', '1 张'], ['2', '2 张'], ['3', '3 张'], ['4', '4 张']];
  if (mode === 'quick') quantities.push(['suite', '套图']);
  const status = !capability?.available ? '当前工作区未配置可用的商品主图生成服务。'
    : agent && !planning?.available ? '当前工作区未配置可用的 Agent 策划模型。'
      : '';
  const notes = '<label>提示词<textarea name="notes" required maxlength="1200" rows="4" ' +
    'placeholder="例如：一只深蓝色帆布托特包，放在浅木桌上，窗边自然光"></textarea></label>';
  const references = '<details class="live-fold" data-image-references><summary>参考图（可选）</summary>' +
    quickUploadField('products') + (advanced || agent ? '' :
      '<label class="quick-check"><input type="checkbox" name="useReference">添加单独的风格参考图</label>' +
      '<div data-quick-reference hidden>' + quickUploadField('reference') + '</div>') + '</details>';
  const modelOptions = models.length ? models.map(m => [m.id, modelLabel(m)])
    : [['', capability?.available ? '工作区网关' : '暂无可用模型']];

  return '<div class="quick-image-layout"><form class="card quick-image-form" data-image-mode="' + h(mode) +
    '" aria-label="' + (agent ? 'Agent 生图' : advanced ? '高级模式' : '快速生成主图') + '">' +
    '<div class="quick-image-config">' + group('生成模式', modes) +
    '<div class="live-row image-skill-actions">' + mediaSkillButton('image') + '<a data-skill-receipt hidden>查看技能任务</a></div>' +
    (advanced ? advancedPromptField() : notes) + productionGuide('image',mode) + references + (advanced ? '' : quickTargets()) +
    group('图片尺寸', quickChoices('size', sizePresets) + custom) +
    group('生图质量', quality) + group('生成数量', quickChoices('quantity', quantities)) + (advanced ? '' : quickStyles(agent)) + '</div>' +
    '<footer class="quick-image-footer"><div class="quick-model-row"><a href="#account" class="smallbtn" data-quick-wallet>可用 ' +
    h(wallet.available) + ' 积分</a>' + field('生图模型', select('modelId', modelOptions, undefined,
      models.length && capability?.available ? '' : 'disabled')) + '</div>' +
    '<div class="quick-submit-summary"><span class="live-muted" data-quick-cost></span>' +
    '<p class="live-muted" data-quick-status role="status">' + h(status) + '</p></div>' +
    '<button class="primary" type="submit" disabled>' + (agent ? '开始逐张策划' : advanced ? '按提示词生成' : '生成主图') + '</button></footer></form>' +
    '<section class="card quick-image-stage" aria-label="图片生成结果"><div class="quick-image-empty">' +
    '<img data-quick-source alt="已选参考图" hidden><h3>成品预览</h3><p class="live-muted">' +
    (agent ? '在这里确认每张图的策划，再生成成品。' : '提交后可在这里查看生成进度和成品。') + '</p></div>' +
    (agent ? '<div class="quick-agent-plan" hidden></div>' : '') +
    '<div class="quick-image-results"></div></section></div>';
}

export function bindImageGeneration(ctx, capability, wallet, planning, models) {
  const form = document.querySelector('.quick-image-form');
  const stage = document.querySelector('.quick-image-stage');
  const status = form.querySelector('[data-quick-status]');
  const cost = form.querySelector('[data-quick-cost]');
  const button = form.querySelector('[type="submit"]');
  const advanced = form.dataset.imageMode === 'advanced';
  const agent = form.dataset.imageMode === 'agent';
  const planBox = stage.querySelector('.quick-agent-plan');
  const empty = stage.querySelector('.quick-image-empty');
  const results = stage.querySelector('.quick-image-results');
  const planner = agent ? bindImagePlanner(ctx, planBox) : null;
  const quality = form.elements.quality;
  const modelSelect = form.elements.modelId;
  const preferenceKey = 'fai.image.model.v1:' + ctx.account.id + ':' + ctx.workspace.id;
  const configured = models.find(model => model.preferred);
  if (configured) modelSelect.value = configured.id;
  else try {
    const saved = localStorage.getItem(preferenceKey);
    if (models.some(model => model.id === saved)) modelSelect.value = saved;
    else if (saved) {
      localStorage.removeItem(preferenceKey);
      if (capability?.available) status.textContent = '上次所选模型已不可用，当前使用' + modelSelect.selectedOptions[0].text + '。';
    }
  } catch { /* The current selection still works if local storage is unavailable. */ }
  modelSelect.addEventListener('change', () => {
    try { localStorage.setItem(preferenceKey, modelSelect.value); } catch { /* Keep this form usable without storage. */ }
  });
  let available = wallet.available;
  let remaining = null;
  let resultsCurrent = false;
  const selectedModel = () => models.find(m => m.id === modelSelect.value);
  let busy = false;
  let loadingSource = false;
  onModelAdded(ctx, (items, catalog) => {
    const prior = modelSelect.value;
    capability = catalog.items.find(p => p.id === 'image')?.capabilities.find(c => c.id === 'image.main-image');
    planning = catalog.models.capabilities.find(c => c.id === 'model.chat');
    models = items.filter(m => m.capabilities.includes('image.main-image'));
    const choices = models.length ? models.map(m => new Option(modelLabel(m),m.id))
      : [new Option(capability?.available ? '工作区网关' : '暂无可用模型','')];
    modelSelect.replaceChildren(...choices);
    if (models.some(m => m.id === prior)) modelSelect.value = prior;
    if (modelSelect.value !== prior) edited(); else sync();
    if (capability?.available && (!agent || planning?.available) && status.textContent.startsWith('当前工作区未配置')) status.textContent = '';
  }, () => busy);
  const files = bindQuickFiles(ctx, form, () => {
    const preview = stage.querySelector('[data-quick-source]');
    const url = files.firstPreview();
    preview.hidden = !url;
    if (url) preview.src = url;
    else preview.removeAttribute('src');
    if (capability?.available && (!agent || planning?.available)) status.textContent = '';
    edited();
  }, error => { status.textContent = error; }, () => {
    form.querySelector('[data-image-references]').open = true;
  });

  const hasProduct = () => files.count('products') > 0;
  const usesStyleReference = () => form.elements.useReference?.checked === true && files.count('reference') > 0;
  const skillButton = form.querySelector('[data-image-skill-call]');
  skillButton.onclick = () => {
    const useStyle = usesStyleReference();
    const refs = files.selected(useStyle);
    void openMediaSkillCall(ctx, skillButton, 'image', {
      initial:{prompt:(advanced ? form.elements.prompt : form.elements.notes).value,
        assetIds:refs.filter(ref => ref.id).map(ref => ref.id), channel:form.elements.platform?.value},
      importCount:refs.some(ref => !ref.id) ? refs.length : 0,
      async importReferences() {
        const ids = await files.upload(useStyle);
        return Promise.all(ids.map(id => ctx.api('/v1/assets/' + path(id))));
      },
      onSubmitted(task) {
        const receipt = form.querySelector('[data-skill-receipt]');
        receipt.href = '#tasks/' + path(task.id);
        receipt.hidden = false;
        return updateWallet();
      },
    });
  };

  async function updateWallet() {
    try {
      const wallet = await ctx.api('/v1/credits/wallet');
      if (ctx.active()) {
        available = wallet.available;
        form.querySelector('[data-quick-wallet]').textContent = '可用 ' + available + ' 积分';
        sync();
      }
    } catch { /* The account page remains available if this balance read fails. */ }
  }

  const submit = bindQuickResults(ctx, results, ({ completed, total, unconfirmed, needsVerification }) => {
    if (!agent || resultsCurrent) {
      status.textContent = '已完成 ' + completed + ' / ' + total + ' 张目标尺寸成品。' + (unconfirmed
        ? '参数保持不变时，可再次点击生成以重试尚未核对到回执的任务。' :
          needsVerification ? '服务商未确认结果，请通过成品区的任务入口核查。' : completed < total ? '其余结果见成品预览。' : '');
    }
    void updateWallet();
  });

  function sync() {
    skillButton.disabled = busy || loadingSource;
    modelSelect.disabled = busy || !capability?.available || !models.length;
    const values = Object.fromEntries(new FormData(form));
    const show = (name, visible) => { form.querySelector('[data-quick-' + name + ']').hidden = !visible; };
    const custom = values.size === 'custom';
    const suite = values.quantity === 'suite';
    show('custom', custom);
    form.elements.width.required = form.elements.height.required = custom;
    form.elements.width.disabled = form.elements.height.disabled = !custom;
    let qualityLabel = qualityLabels[Number(quality.value)] + ' · 画质要求随提示词提交';
    if (advanced) {
      const model = selectedModel();
      quality.disabled = !model?.imageQuality;
      qualityLabel = model?.imageQuality ? qualityLabels[Number(quality.value)] + ' · 由 ' + model.id + ' 执行'
        : '使用模型默认画质';
      form.querySelector('[data-advanced-length]').textContent = form.elements.prompt.value.length;
    } else {
      const customStyle = values.style === '自定义';
      show('style', customStyle);
      show('type', !suite);
      form.elements.customStyle.required = customStyle;
      if (!agent) {
        show('reference', form.elements.useReference.checked);
        show('suite', suite);
        form.querySelector('[data-quick-prompt]').value =
          quickPrompt(values, usesStyleReference(), suite ? imageTypes[0] : values.imageType, hasProduct());
      }
    }
    form.querySelector('[data-quick-quality]').textContent = qualityLabel;
    const count = suite ? imageTypes.length : Number(values.quantity);
    const generationCost = (remaining ?? count) * (capability?.cost ?? 0);
    const planCost = agent && !planner.hasTask() ? (planning?.cost ?? 0) : 0;
    const resuming = agent && planner.hasAttempt() && !planner.recipes();
    const insufficient = agent && !resuming && capability?.available && planning?.available && available < generationCost + planCost;
    cost.textContent = capability ? (planCost ? '策划 ' + planCost + ' + 出图 ' + generationCost + ' · 共 ' + (planCost + generationCost) + ' 积分'
      : (remaining ?? count) + ' 张 · ' + generationCost + ' 积分') : '';
    if (agent) button.textContent = insufficient ? '积分不足' : planner.recipes() ? '确认方案并生成' :
      resuming ? '继续查看策划' : '开始逐张策划';
    button.disabled = busy || loadingSource || !capability?.available || (agent && (!planning?.available || insufficient)) ||
      !(advanced ? form.elements.prompt : form.elements.notes).value.trim();
  }

  function edited() {
    if (agent && !busy) {
      if (planner.hasAttempt()) status.textContent = '设置已更新，请重新策划。';
      planner.reset();
      remaining = null;
      empty.hidden = results.childElementCount > 0;
    }
    sync();
  }

  form.addEventListener('input', edited);
  form.addEventListener('change', edited);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    const useReference = usesStyleReference();
    const values = Object.fromEntries(new FormData(form));
    if (advanced) values.prompt = form.elements.prompt.value;
    busy = true;
    files.setLocked(true);
    form.querySelector('.quick-image-config').inert = true;
    sync();
    try {
      if (agent && !planner.recipes()) {
        resultsCurrent = false;
        empty.hidden = true;
        status.textContent = 'Agent 正在逐张策划…';
        await planner.prepare(values, selectedModel(), hasProduct());
        if (ctx.active()) status.textContent = '请查看右侧方案，确认后生成。';
        return;
      }
      const recipes = agent ? planner.recipes() : advanced ? advancedRecipes(values, selectedModel()) : quickRecipes(values, useReference, hasProduct());
      const count = files.count('products') + (useReference ? files.count('reference') : 0);
      if (/^qwen-image-3\.0(?:-pro)?$/i.test(selectedModel()?.model ?? '') && count > 3) {
        throw new Error('所选千问图像模型一次最多接收 3 张参考图。');
      }
      let assetIds;
      try {
        if (count) status.textContent = '正在保存参考图…';
        assetIds = await files.upload(useReference);
      } catch (error) {
        if (ctx.active()) status.textContent = '参考图保存失败。' + describeError(error);
        return;
      }
      if (!ctx.active()) return;
      status.textContent = '正在提交生成任务…';
      empty.hidden = true;
      resultsCurrent = true;
      const accepted = await submit(recipes, assetIds);
      if (!ctx.active()) return;
      if (agent) {
        remaining = accepted === recipes.length ? null : recipes.length - accepted;
        if (remaining === null) planner.complete();
      }
      status.textContent = accepted === recipes.length ? (count ? '参考图已保存。' : '') + '已提交 ' + accepted + ' 张，等待生成。'
        : '已确认 ' + accepted + ' / ' + recipes.length + ' 张。参数保持不变时，可再次点击生成以重试未确认的任务。';
    } catch (error) {
      if (ctx.active()) status.textContent = describeError(error);
    } finally {
      if (ctx.active()) {
        busy = false;
        files.setLocked(false);
        form.querySelector('.quick-image-config').inert = false;
        if (agent) empty.hidden = !planBox.hidden || results.childElementCount > 0;
        sync();
        void updateWallet();
      }
    }
  });
  if (advanced) {
    bindPromptFavorites(ctx, form);
    const sourceId = ctx.args[2];
    if (sourceId) {
      form.querySelector('[data-image-references]').open = true;
      loadingSource = true;
      status.textContent = '正在载入要编辑的图片…';
      void files.useAsset(sourceId).then(() => {
        if (!ctx.active()) return;
        status.textContent = '已载入成品，请输入要修改的内容。';
        form.elements.prompt.focus();
      }).catch(error => {
        if (ctx.active()) status.textContent = '无法载入要编辑的图片。' + describeError(error);
      }).finally(() => {
        loadingSource = false;
        if (ctx.active()) sync();
      });
    }
  }
  sync();
}
