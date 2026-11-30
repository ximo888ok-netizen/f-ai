import { action, confirmDialog, field, form, h, input, item, list, notice, panel, path, select } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { toast } from './live.js';

const protocolLabels = {
  'chat-completions': 'OpenAI 兼容对话 (chat-completions)',
  responses: 'OpenAI Responses 对话',
  'anthropic-messages': 'Anthropic Claude 对话',
  'gemini-content': 'Google Gemini 对话',
  'cohere-chat': 'Cohere 对话',
  'ollama-chat': '本地 Ollama 对话',
  'openai-images': 'OpenAI / 兼容生图',
  'gemini-image': 'Google Gemini 生图',
  'qwen-image': '阿里百炼 千问图像 3.0',
  'seedream-image': '火山方舟 豆包 Seedream 生图',
  'minimax-h3-image': 'MiniMax H3 生图',
  'ark-video': '火山方舟 豆包 Seedance 视频',
  'wan3-video': '阿里百炼 通义万相 3.0 视频',
  'wan-video': '通义万相 文生视频',
  'wan-frames': '通义万相 首尾帧视频',
  'minimax-h3-video': 'MiniMax H3 视频',
  'minimax-video': 'MiniMax 视频',
  'kling-video': '可灵 Kling 视频',
  'runway-video': 'Runway 视频',
  'openai-embeddings': 'OpenAI 向量嵌入',
  'cohere-rerank': 'Cohere 检索重排',
  'openai-transcription': 'OpenAI 语音转写',
  'openai-speech': 'OpenAI 语音合成',
  'exa-search': 'Exa 联网检索',
};

const kindLabels = {
  text: '文本对话',
  image: '图片生成',
  video: '视频生成',
  search: '联网检索',
  embedding: '向量嵌入',
  rerank: '检索重排',
  transcription: '语音转写',
  speech: '语音合成',
};

const streamingProtocols = new Set(['chat-completions', 'responses', 'anthropic-messages']);
const textProtocols = new Set([...streamingProtocols, 'gemini-content', 'cohere-chat', 'ollama-chat']);
const defaultContextChars = 24000;
const defaultKinds = [
  ['text','默认文字模型','model.chat'], ['image','默认图片模型','image.main-image'], ['video','默认视频模型','video.compose'],
];

function defaultFields(models, defaults) {
  return defaultKinds.map(([kind, label, capability]) => {
    const options = models.filter(model => model.kind === kind && model.capabilities.includes(capability))
      .map(model => [model.id, model.model + ' · ' + (protocolLabels[model.protocol] ?? model.protocol)]);
    if (defaults[kind] && !options.some(([id]) => id === defaults[kind])) {
      options.unshift([defaults[kind], '原默认模型已停用，请改选']);
    }
    return field(label, select(kind, [['','自动选择可用模型'], ...options], defaults[kind] ?? ''));
  }).join('');
}

function readinessSummary(readiness) {
  const slots = [
    ['文本对话', readiness.text],
    ['图片生成', readiness.image],
    ['视频生成', readiness.video],
    ['联网检索', readiness.webSearch],
  ];
  return '<dl class="live-facts">' + slots.map(([label, ready]) =>
    '<dt>' + h(label) + '</dt><dd>' + h(ready ? '已就绪' : '未配置') + '</dd>'
  ).join('') + '</dl>';
}

function renderSavedList(items) {
  return list(items, entry => {
    const meta = [
      kindLabels[entry.kind] ?? entry.kind,
      entry.model,
      entry.baseUrl,
      entry.hasKey ? '密钥 ' + entry.keyHint : '免密钥',
      entry.enabled ? '已启用' : '已停用',
    ].join(' · ');
    return item(
      entry.id + '（' + (protocolLabels[entry.protocol] ?? entry.protocol) + '）',
      meta,
      '<div class="live-row">' +
        action('测试连通', 'model-test', entry.id) +
        (!entry.id.startsWith('auto-') && entry.kind !== 'search' ? action('获取模型', 'model-discover-saved', entry.id) : '') +
        action('编辑', 'model-edit', entry.id) +
        action('删除', 'model-delete', entry.id) +
      '</div><output class="live-muted" role="status" data-model-test-out="' + h(entry.id) + '"></output>'
    );
  }, '尚未在设置中添加自定义模型。选择下方预设并填写 API Key，保存后立即生效。');
}

function renderBuiltinList(builtin) {
  if (!builtin.length) return '';
  return '<h3>环境变量内置模型（只读）</h3>' + list(builtin, entry =>
    item(entry.id, (kindLabels[entry.kind] ?? entry.kind) + ' · ' + entry.model + ' · ' + (protocolLabels[entry.protocol] ?? entry.protocol))
  );
}

export function modelSettingsPanel() {
  return '<div data-local-model-panel hidden>' + panel(
    '模型与 API 接入（保存即热生效）',
    '<div data-model-settings-host role="region" aria-label="模型与 API 接入">' + notice('正在读取当前工作区模型配置…') + '</div>'
  ) + '</div>';
}

export async function bindModelSettings(ctx, initialDefaults = {}) {
  const host = document.querySelector('[data-model-settings-host]');
  if (!host || !ctx.manager) return;
  let discoveryMessage = '';
  let discovering = false;
  let defaults = initialDefaults;

  async function paint(editing = null) {
    let data, directory;
    try {
      [data, directory] = await Promise.all([ctx.api('/v1/settings/model-configs'), ctx.api('/v1/models')]);
    } catch (error) {
      if (ctx.active()) host.innerHTML = notice('无法读取模型配置：' + describeError(error));
      return;
    }
    if (!ctx.active()) return;

    host.closest('[data-local-model-panel]').hidden = false;
    const presets = data.presets ?? [];
    const current = editing ?? {
      id: '',
      protocol: 'chat-completions',
      model: '',
      baseUrl: '',
      streamText: true,
      toolCalls: true,
      enabled: true,
      hasKey: false,
      keyHint: '',
    };

    const manual = data.items.filter(item => !item.id.startsWith('auto-'));
    const discovered = data.items.filter(item => item.id.startsWith('auto-'));
    host.innerHTML =
      readinessSummary(data.readiness) +
      '<h3>默认生成模型</h3>' +
      form('model-defaults', defaultFields(directory.items, defaults), '保存默认模型') +
      '<output class="live-muted" role="status" data-model-default-status></output>' +
      '<h3>自动获取模型</h3>' +
      form('discover-models',
        field('供应商 API 地址', input('baseUrl', 'type="url" required maxlength="500" placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"')) +
        field('API Key', input('apiKey', 'type="password" maxlength="512" autocomplete="new-password"')) +
        field('接口协议', select('protocol', [
          ['chat-completions', '自动识别 / OpenAI 兼容'], ['ollama-chat', '本机 Ollama'],
        ])), '获取并启用模型') +
      '<output class="live-muted" role="status" data-discovery-status>' + h(discoveryMessage) + '</output>' +
      '<h3>已配置接口</h3>' +
      renderSavedList(manual) +
      (discovered.length ? '<details class="live-fold"><summary>自动获取的模型（' + discovered.length + '）</summary>' +
        renderSavedList(discovered) + '</details>' : '') +
      renderBuiltinList(data.builtin ?? []) +
      '<h3>' + (editing ? '编辑配置：' + h(editing.id) : '新增或更新模型 / 检索 API') + '</h3>' +
      field('快速套用预设模板', select('preset', [
        ['', '选择常见厂商预设（自动填充地址与协议）'],
        ...presets.map(p => [p.id, p.label]),
      ])) +
      form('runtime-model',
        field('配置别名（字母数字与短横线）', input('id', 'required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,63}" placeholder="例如 deepseek-chat / image-main" value="' + h(current.id) + '"' + (editing ? ' readonly' : ''))) +
        field('接口协议', select('protocol', Object.entries(protocolLabels), current.protocol)) +
        field('API 地址（Base URL）', input('baseUrl', 'type="url" required maxlength="500" placeholder="https://api.deepseek.com/v1" value="' + h(current.baseUrl) + '"')) +
        field('模型名称（联网检索填 exa）', input('model', 'required maxlength="256" placeholder="deepseek-chat / gpt-image-1 / doubao-seedance-2-5-260628" value="' + h(current.model) + '"')) +
        field(current.hasKey ? 'API Key（留空则保留原密钥 ' + current.keyHint + '）' : 'API Key（加密保存，仅本机 Ollama 可留空）',
          input('apiKey', 'type="password" autocomplete="off" maxlength="512" placeholder="' + (current.hasKey ? '留空保持不变，输入新值则覆盖' : 'sk-...') + '"')) +
        field('启用流式回复（仅文本对话协议支持）', input('streamText', 'type="checkbox" ' + (current.streamText ? 'checked' : ''))) +
        field('支持工具调用', input('toolCalls', 'type="checkbox" ' + (current.toolCalls ? 'checked' : ''))) +
        field('支持读取图片', input('vision', 'type="checkbox" ' + (current.vision ? 'checked' : ''))) +
        field('对话引用资料字数上限', input('contextChars', 'type="number" min="4000" max="48000" step="1" value="' +
          h(current.contextChars ?? defaultContextChars) + '"')) +
        field('思考模式', select('reasoning', [
          ['off', '关闭'], ['native', '使用模型原生参数'], ['chat-completions-flag', '自定义开关字段'],
        ], current.reasoning ?? 'off')) +
        field('思考开关字段', input('reasoningFlag', 'maxlength="48" pattern="[a-z][a-z0-9_]{0,47}" placeholder="enable_thinking" value="' + h(current.reasoningFlag ?? '') + '"')) +
        field('立即启用', input('enabled', 'type="checkbox" ' + (current.enabled !== false ? 'checked' : ''))),
        editing ? '保存修改并热生效' : '保存并热生效'
      ) +
      (editing ? '<div class="live-row">' + action('取消编辑', 'model-cancel-edit') + '</div>' : '') +
      '<output class="live-muted" role="status" data-model-form-status></output>';

    const formEl = host.querySelector('[data-form="runtime-model"]');
    const presetSelect = host.querySelector('select[name="preset"]');
    const statusEl = host.querySelector('[data-model-form-status]');
    const defaultForm = host.querySelector('[data-form="model-defaults"]');
    const defaultStatus = host.querySelector('[data-model-default-status]');
    defaultForm.addEventListener('submit', async event => {
      event.preventDefault();
      const button = defaultForm.querySelector('button');
      if (button.disabled) return;
      button.disabled = true;
      defaultStatus.textContent = '正在保存默认模型…';
      try {
        const body = Object.fromEntries([...new FormData(defaultForm)].map(([kind, id]) => [kind, id || null]));
        const saved = await ctx.api('/v1/settings/model-defaults', { method: 'PUT', body });
        defaults = saved.defaults;
        if (ctx.active()) defaultStatus.textContent = '已保存。新任务和重新打开工作台时均会使用该设置。';
      } catch (error) {
        if (ctx.active()) defaultStatus.textContent = describeError(error);
      } finally {
        button.disabled = false;
      }
    });
    const discoveryForm = host.querySelector('[data-form="discover-models"]');
    const discoveryStatus = host.querySelector('[data-discovery-status]');
    async function discover(body, button) {
      if (discovering) return;
      discovering = true;
      button.disabled = true;
      discoveryStatus.textContent = '正在获取供应商的模型列表…';
      try {
        const result = await ctx.api('/v1/settings/model-configs/discover', { method: 'POST', body });
        const kinds = [['文字', result.byKind.text], ['图片', result.byKind.image], ['视频', result.byKind.video]];
        discoveryMessage = kinds.map(([label, count]) => label + (count ? ' ' + count + ' 个' : '未发现可接入模型')).join(' · ') +
          (result.retired ? '。已停用 ' + result.retired + ' 个不再列出的自动配置。' : '。') +
          (result.unsupported ? '有 ' + result.unsupported + ' 个条目的接口协议尚未识别。' : '');
        if (ctx.active()) {
          toast(discoveryMessage);
          await paint();
        }
      } catch (error) {
        if (ctx.active()) discoveryStatus.textContent = describeError(error);
      } finally {
        discovering = false;
        button.disabled = false;
      }
    }
    discoveryForm.addEventListener('submit', event => {
      event.preventDefault();
      const body = Object.fromEntries(new FormData(discoveryForm));
      void discover(body, discoveryForm.querySelector('button'));
    });
    host.querySelectorAll('[data-model-discover-saved]').forEach(button => {
      button.addEventListener('click', () => { void discover({ sourceId: button.dataset.modelDiscoverSaved }, button); });
    });

    if (presetSelect) {
      presetSelect.addEventListener('change', () => {
        const chosen = presets.find(p => p.id === presetSelect.value);
        if (!chosen) return;
        if (!editing) formEl.elements.id.value = chosen.id;
        formEl.elements.protocol.value = chosen.protocol;
        formEl.elements.baseUrl.value = chosen.baseUrl;
        formEl.elements.model.value = chosen.model;
        formEl.elements.streamText.checked = Boolean(chosen.streamText);
        formEl.elements.toolCalls.checked = chosen.toolCalls ?? streamingProtocols.has(chosen.protocol);
        formEl.elements.vision.checked = Boolean(chosen.vision);
        formEl.elements.contextChars.value = chosen.contextChars ?? defaultContextChars;
        formEl.elements.reasoning.value = chosen.reasoning ?? 'off';
        formEl.elements.reasoningFlag.value = chosen.reasoningFlag ?? '';
        formEl.elements.enabled.checked = true;
        syncChatOptions();
        formEl.elements.apiKey.focus();
      });
    }

    const syncChatOptions = () => {
      const { protocol, streamText, toolCalls, vision, reasoning, reasoningFlag, contextChars } = formEl.elements;
      const compatible = streamingProtocols.has(protocol.value);
      for (const checkbox of [streamText, toolCalls, vision]) {
        checkbox.disabled = !compatible;
        if (!compatible) checkbox.checked = false;
      }
      reasoning.disabled = !compatible;
      contextChars.disabled = !textProtocols.has(protocol.value);
      contextChars.required = !contextChars.disabled;
      contextChars.closest('label').hidden = contextChars.disabled;
      const customOption = reasoning.querySelector('[value="chat-completions-flag"]');
      customOption.disabled = protocol.value !== 'chat-completions';
      if (!compatible || (customOption.disabled && reasoning.value === customOption.value)) reasoning.value = 'off';
      reasoningFlag.disabled = reasoning.value !== 'chat-completions-flag';
      reasoningFlag.required = !reasoningFlag.disabled;
    };
    formEl.elements.protocol.addEventListener('change', () => {
      const compatible = streamingProtocols.has(formEl.elements.protocol.value);
      formEl.elements.toolCalls.checked = compatible;
      formEl.elements.vision.checked = false;
      formEl.elements.reasoning.value = 'off';
      syncChatOptions();
    });
    formEl.elements.reasoning.addEventListener('change', syncChatOptions);
    syncChatOptions();

    host.querySelector('[data-model-cancel-edit]')?.addEventListener('click', () => { void paint(null); });

    formEl.addEventListener('submit', async event => {
      event.preventDefault();
      const fd = new FormData(formEl);
      const id = String(fd.get('id') ?? '').trim();
      const body = {
        protocol: String(fd.get('protocol') ?? ''),
        baseUrl: String(fd.get('baseUrl') ?? '').trim(),
        model: String(fd.get('model') ?? '').trim(),
        streamText: formEl.elements.streamText.checked && !formEl.elements.streamText.disabled,
        toolCalls: formEl.elements.toolCalls.checked,
        vision: formEl.elements.vision.checked,
        reasoning: formEl.elements.reasoning.value,
        enabled: formEl.elements.enabled.checked,
      };
      if (!formEl.elements.reasoningFlag.disabled) body.reasoningFlag = String(fd.get('reasoningFlag') ?? '').trim();
      if (!formEl.elements.contextChars.disabled) body.contextChars = formEl.elements.contextChars.valueAsNumber;
      const rawKey = String(fd.get('apiKey') ?? '').trim();
      if (rawKey) body.apiKey = rawKey;
      statusEl.textContent = '正在加密保存并热加载…';
      try {
        await ctx.api('/v1/settings/model-configs/' + path(id), { method: 'PUT', body });
        if (!ctx.active()) return;
        toast('模型配置已保存并立即生效');
        await paint(null);
      } catch (error) {
        if (ctx.active()) statusEl.textContent = describeError(error);
      }
    });

    host.querySelectorAll('[data-model-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = data.items.find(x => x.id === btn.dataset.modelEdit);
        if (target) void paint(target);
      });
    });

    host.querySelectorAll('[data-model-delete]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.modelDelete;
        if (!await confirmDialog('删除模型配置', '删除「' + id + '」后将立即停用该接口，是否继续？')) return;
        try {
          await ctx.api('/v1/settings/model-configs/' + path(id), { method: 'DELETE' });
          if (!ctx.active()) return;
          toast('已删除模型配置 ' + id);
          await paint(null);
        } catch (error) {
          if (ctx.active()) toast(describeError(error));
        }
      });
    });

    host.querySelectorAll('[data-model-test]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.modelTest;
        const out = host.querySelector('[data-model-test-out="' + CSS.escape(id) + '"]');
        btn.disabled = true;
        if (out) out.textContent = '正在测试连通性…';
        try {
          const res = await ctx.api('/v1/settings/model-configs/' + path(id) + '/test', { method: 'POST' });
          if (!ctx.active()) return;
          if (out) out.textContent = (res.ok ? '✓ ' : '✗ ') + res.message;
        } catch (error) {
          if (ctx.active() && out) out.textContent = '✗ ' + describeError(error);
        } finally {
          if (ctx.active()) btn.disabled = false;
        }
      });
    });
  }

  await paint(null);
}
