import { action, button, confirmDialog, field, h, heading, input, link, notice, panel, select } from './live-ui.js';
import { describeError } from './studio-errors.js';

const endpoint = '/v1/harness/plugins';

function pluginCard(entry) {
  const status = entry.missing ? '程序包缺失' : !entry.bundle ? '依赖包' : entry.enabled ? '下次启动加载' : '已停用';
  return '<article class="card live-panel harness-package"><h3>' + h(entry.name) + '</h3>' +
    notice([entry.version, status].filter(Boolean).join(' · ')) + (entry.description ? '<p>' + h(entry.description) + '</p>' : '') +
    '<div class="live-row">' + (entry.bundle ? action(entry.enabled ? '停用' : '启用', 'harness-state', entry.name) : '') +
    action('卸载', 'harness-remove', entry.name) + '</div></article>';
}

function installForm() {
  return '<form class="live-form" data-form="harness-install">' +
    field('插件来源', input('source', 'required maxlength="1024" placeholder="npm 包名、GitHub 地址或本机绝对目录"')) +
    field('安装源', select('sourceRegistry', [['','默认安装源'], ['https://registry.npmmirror.com','中国大陆镜像'], ['custom','自定义 HTTPS 地址']], '')) +
    '<div data-harness-registry hidden>' + field('自定义安装源', input('registry', 'type="url" maxlength="400" placeholder="https://registry.example.com"')) + '</div>' +
    button('安装插件', 'type="submit"') + '</form>';
}

export async function harnessPlugins(ctx) {
  const state = await ctx.api(endpoint);
  if (!ctx.active()) return;
  const intro = heading('Harness 插件') + '<div class="live-row">' + link('返回插件市场', 'capabilities/catalog') + '</div>';
  if (!state.available) {
    ctx.html(intro + panel('桌面扩展', notice('在配置了 Harness 的本地桌面个人工作区中可安装和管理扩展。')));
    return;
  }
  let entries = state.items;
  let pending = false;
  ctx.html('<section class="harness-directory">' + intro +
    panel('安装插件', installForm()) + '<p role="status" data-harness-status></p>' +
    '<section><div class="catalog-toolbar"><h2>已安装插件</h2><input type="search" aria-label="搜索已安装插件" placeholder="搜索包名或简介"></div>' +
    '<p role="alert" class="live-error" data-harness-error hidden></p><div class="live-grid" data-harness-items></div></section></section>');
  const root = document.querySelector('.harness-directory');
  const search = root.querySelector('[type=search]'), list = root.querySelector('[data-harness-items]');
  const status = root.querySelector('[data-harness-status]'), error = root.querySelector('[data-harness-error]');
  const picker = root.querySelector('[name=sourceRegistry]');
  const custom = root.querySelector('[data-harness-registry]'), registryInput = custom.querySelector('input');
  picker.addEventListener('change', () => {
    custom.hidden = picker.value !== 'custom';
    registryInput.required = !custom.hidden;
  });
  function update() {
    const query = search.value.trim().toLocaleLowerCase();
    const matches = entries.filter(entry => (entry.name + ' ' + entry.description).toLocaleLowerCase().includes(query));
    list.innerHTML = matches.length ? matches.map(pluginCard).join('') : notice(entries.length ? '没有符合条件的插件。' : '尚未安装插件。');
  }
  async function mutate(suffix, body, progress, completed, success) {
    if (pending) return;
    pending = true;
    status.textContent = progress;
    error.hidden = true;
    try {
      const response = await ctx.api(endpoint + suffix, { method: 'POST', body });
      if (!ctx.active()) return;
      entries = response.items;
      update();
      status.textContent = completed;
      success?.();
    } catch (cause) {
      if (!ctx.active()) return;
      status.textContent = '';
      error.textContent = describeError(cause);
      error.hidden = false;
    } finally { pending = false; }
  }
  ctx.submit('harness-install', async (data, form) => {
    const source = data.get('source').trim();
    if (!source) return;
    const registry = picker.value === 'custom' ? registryInput.value.trim() : picker.value;
    if (!await confirmDialog('安装 Harness 插件', '来源为 ' + source + '。插件将在本地 Harness 运行时中执行。', '确认安装') || !ctx.active()) return;
    await mutate('', { source, ...(registry && { registry }) }, '正在安装插件…', '已读取安装结果。', () => {
      form.reset();
      custom.hidden = true;
      registryInput.required = false;
      form.elements.source.focus();
    });
  });
  list.addEventListener('click', async event => {
    if (pending || !ctx.active()) return;
    const control = event.target.closest('button');
    if (!control) return;
    const name = control.dataset.harnessState ?? control.dataset.harnessRemove;
    const entry = entries.find(plugin => plugin.name === name);
    if (!entry) return;
    if (control.hasAttribute('data-harness-remove') &&
        (!await confirmDialog('卸载 Harness 插件', '从当前配置移除 ' + name + '。', '卸载') || !ctx.active())) return;
    control.disabled = true;
    try {
      if (control.hasAttribute('data-harness-remove')) await mutate('/remove', { name }, '正在卸载…', '已卸载 ' + name + '。', () => search.focus());
      else await mutate('/state', { name, enabled: !entry.enabled }, '正在更新配置…', '配置已保存，将在下次启动 Harness 时生效。', () => search.focus());
    } finally { control.disabled = false; }
  });
  search.addEventListener('input', update);
  update();
}
