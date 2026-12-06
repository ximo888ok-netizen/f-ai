import { field, input, modelLabel, select } from './live-ui.js';
import { onModelAdded } from './workspace-updates.js';

export function taskModelFields(items, chat) {
  const streamed = chat && items.find(m => m.streamText);
  const choices = [['','服务端自动选择'], ...items.map(m => [m.id, modelLabel(m)])];
  return '<div data-task-model-picker' + (items.length ? '' : ' hidden') + '>' +
    field('模型', select('modelId', choices, streamed?.id)) + '</div>' +
    (chat ? '<label class="live-check" data-stream-choice' + (streamed ? '' : ' hidden') + '>' +
      input('stream', 'type="checkbox"' + (streamed ? ' checked' : ' disabled')) + '流式显示回复</label>' : '');
}

export function bindTaskModelPicker(ctx, form, items, pluginId, capability, readyLabel) {
  const picker = form.elements.modelId, stream = form.elements.stream;
  let available = capability.available;
  function syncStream() {
    if (!stream) return;
    const supported = items.some(m => m.id === picker.value && m.streamText);
    if (stream.disabled && supported) stream.checked = true;
    if (!supported) stream.checked = false;
    stream.disabled = !supported;
    stream.closest('label').hidden = !items.some(m => m.streamText);
  }
  const submit = form.querySelector('button[type=submit],button:not([type])');
  function syncAvailability() {
    submit.disabled = !available;
    submit.textContent = available ? readyLabel : '需要已接入的服务';
  }
  picker.addEventListener('change', syncStream);
  syncStream();
  if (!available) syncAvailability();
  onModelAdded(ctx, (directory, catalog) => {
    const plugin = [...catalog.items,catalog.models].find(p => p.id === pluginId);
    available = Boolean(plugin?.enabled && plugin.capabilities.find(c => c.id === capability.id)?.available);
    items = directory.filter(m => m.capabilities.includes(capability.id));
    const previous = picker.value;
    picker.replaceChildren(new Option('服务端自动选择',''), ...items.map(m => new Option(modelLabel(m),m.id)));
    if (items.some(m => m.id === previous)) picker.value = previous;
    picker.closest('[data-task-model-picker]').hidden = !items.length;
    syncStream();
    syncAvailability();
    const info = document.querySelector('#main .live-title > .live-muted');
    if (info && plugin) info.textContent = plugin.name + ' · ' + (available ? '可用' : '服务未配置');
  }, () => form.dataset.pending === 'true');
  return () => available;
}
