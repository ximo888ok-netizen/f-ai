import { chooseProjectFolders, projectFolders, saveProjectFolders, supportsProjectFolders } from './live-project-folders.js';
import { describeError } from './studio-errors.js';
import { studioIcon } from './studio-icons.js';

const textLimit = 1024 * 1024;
const imageLimit = 20 * textLimit;
const imageType = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;
const imageName = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;
const textName = /(?:^|\.)(txt|md|markdown|csv|tsv|log|jsonc?|jsonl|ya?ml|xml|html?|svg|css|s[ac]ss|[cm]?js|[cm]?ts|[jt]sx|vue|svelte|py|rb|go|rs|java|kt|c|cpp|h|cs|ps1|sh|bat|sql|toml|ini|editorconfig|gitignore|gitattributes|dockerfile|makefile)$/i;

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action, className = 'smallbtn') {
  const node = element('button', label, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function projectCommand(ctx, thread, action, signal) {
  const bridge = window.chrome?.webview;
  const id = crypto.randomUUID();
  const scope = [ctx.workspace.id, ctx.account.id, thread.projectId ? 'project' : 'chat', thread.projectId || thread.id].join('/');
  return new Promise((resolve, reject) => {
    function finish(callback, value) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      bridge.removeEventListener('message', receive);
      callback(value);
    }
    const abort = () => finish(reject, new DOMException('操作已取消。', 'AbortError'));
    const receive = ({ data }) => {
      if (data?.panelProjectRequest !== id) return;
      if (data.error) finish(reject, new Error(data.error));
      else finish(resolve, data.result);
    };
    const timer = setTimeout(() => finish(reject, new Error('桌面端没有响应。')), action === 'status' ? 45000 : 300000);
    signal.addEventListener('abort', abort, { once: true });
    bridge.addEventListener('message', receive);
    if (signal.aborted) { abort(); return; }
    try { bridge.postMessage(`panel-project:${id}|${action}|${scope}`); }
    catch (error) { finish(reject, error); }
  });
}

async function mountFiles({ root, toolbar, body, status, run, signal }, ctx, thread) {
  if (!supportsProjectFolders()) {
    status.textContent = '请使用支持本地文件夹访问的浏览器，或在 Windows 桌面端打开。';
    return;
  }
  const grantId = thread.projectId || 'chat-folder:' + thread.id;
  let handles = [];
  let previewVersion = 0;
  let previewUrl;
  const clearUrl = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
  };
  signal.addEventListener('abort', clearUrl, { once: true });
  const preview = element('section', '', 'agent-panel-project-preview');
  preview.hidden = true;
  preview.setAttribute('aria-label', '文件预览');
  root.append(preview);

  function closePreview() {
    previewVersion++;
    clearUrl();
    preview.hidden = true;
    preview.replaceChildren();
  }

  async function showFile(entry, trigger) {
    closePreview();
    const version = previewVersion;
    const header = element('header', '', 'agent-panel-project-actions');
    header.append(element('strong', entry.name), button('关闭预览', () => { closePreview(); trigger.focus(); }));
    const loading = element('p', '正在读取文件…', 'agent-panel-project-note');
    preview.append(header, loading);
    preview.hidden = false;
    const current = () => !signal.aborted && version === previewVersion;
    try {
      const file = await entry.getFile();
      if (!current()) return;
      if (imageType.test(file.type) || (!file.type && imageName.test(file.name))) {
        if (file.size > imageLimit) { loading.textContent = '超过 20 MB，无法预览。'; return; }
        const image = element('img');
        image.alt = file.name;
        image.onerror = () => {
          if (current()) image.replaceWith(element('p', '无法读取这张图片。', 'agent-panel-project-note'));
        };
        previewUrl = URL.createObjectURL(file);
        image.src = previewUrl;
        loading.replaceWith(image);
      } else if (file.type.startsWith('text/') || textName.test(file.name) || !file.name.includes('.')) {
        if (file.size > textLimit) { loading.textContent = '超过 1 MB，无法预览。'; return; }
        const text = await file.text();
        if (!current()) return;
        if (text.includes('\0')) { loading.textContent = '尚不支持此文件格式的预览。'; return; }
        loading.replaceWith(element('pre', text));
      } else loading.textContent = '尚不支持此文件格式的预览。';
    } catch (error) {
      if (current()) loading.textContent = describeError(error);
    }
  }

  function fileTree(directory) {
    const branch = element('details', '', 'agent-panel-project-branch');
    const summary = element('summary');
    summary.innerHTML = studioIcon('chevron') + studioIcon('data');
    summary.append(element('span', directory.name));
    const children = element('div', '', 'agent-panel-project-children');
    branch.append(summary, children);
    let loaded = false, pending = false;
    branch.addEventListener('toggle', async () => {
      if (!branch.open || loaded || pending || signal.aborted) return;
      pending = true;
      children.textContent = '正在读取…';
      try {
        if (await directory.queryPermission({ mode: 'read' }) !== 'granted') {
          children.replaceChildren(button('允许读取文件夹', async () => {
            try {
              if (await directory.requestPermission({ mode: 'read' }) !== 'granted') return;
              branch.dispatchEvent(new Event('toggle'));
            } catch (error) { if (!signal.aborted) status.textContent = describeError(error); }
          }));
          return;
        }
        const entries = [];
        for await (const entry of directory.values()) {
          if (signal.aborted) return;
          if (entry.name !== '.git') entries.push(entry);
          if (entries.length >= 500) break;
        }
        entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name));
        children.replaceChildren(...entries.map(entry => {
          if (entry.kind === 'directory') return fileTree(entry);
          const item = button('', () => showFile(entry, item), 'agent-panel-project-file');
          item.innerHTML = studioIcon('document');
          item.append(element('span', entry.name));
          return item;
        }));
        if (!entries.length) children.textContent = '文件夹为空。';
        if (entries.length === 500) children.append(element('p', '已显示首批 500 项。', 'agent-panel-project-note'));
        loaded = true;
      } catch (error) { children.textContent = describeError(error); }
      finally { pending = false; }
    });
    return branch;
  }

  function render() {
    if (signal.aborted) return;
    body.replaceChildren(...handles.map(fileTree));
    status.textContent = handles.length ? '' : '选择一个本机文件夹，在此查看目录和文件预览。';
    if (handles.length === 1) body.firstElementChild.open = true;
    refresh.disabled = !handles.length;
  }
  const add = button('添加文件夹', () => run(add, async () => {
    const next = await chooseProjectFolders(handles);
    if (signal.aborted || next === handles) return;
    await saveProjectFolders(ctx, grantId, next);
    handles = next;
    render();
  }));
  const refresh = button('刷新', () => { closePreview(); render(); });
  add.disabled = refresh.disabled = true;
  toolbar.append(add, refresh);
  await run(add, async () => {
    status.textContent = '正在读取已关联的文件夹…';
    handles = await projectFolders(ctx, grantId);
    render();
  });
}

function addArtifacts(root, thread) {
  const images = new Map();
  for (const message of thread.messages ?? []) {
    if (message.role === 'user') continue;
    for (const picture of message.content?.pictures ?? []) if (picture.id) images.set(picture.id, picture);
    for (const card of message.content?.cards ?? []) {
      for (const job of card.jobs ?? []) if (job.picture?.id) images.set(job.picture.id, job.picture);
    }
  }
  const artifacts = element('section', '', 'agent-panel-project-artifacts');
  artifacts.append(element('h3', '会话产物'));
  if (!images.size) artifacts.append(element('p', '当前会话暂无产物。', 'agent-panel-project-note'));
  for (const image of images.values()) {
    const link = element('a', image.name || '查看图像', 'agent-panel-project-file');
    link.href = '#assets/' + encodeURIComponent(image.id);
    artifacts.append(link);
  }
  root.append(artifacts);
}

async function mountChanges({ root, toolbar, body, status, run, signal }, ctx, thread) {
  addArtifacts(root, thread);
  if (window.__faiProjectPanel !== true || !window.chrome?.webview) {
    status.textContent = '请在 Windows 桌面端查看本机 Git 变更。';
    return;
  }
  async function read(action) {
    status.textContent = '正在读取 Git 变更…';
    const data = await projectCommand(ctx, thread, action, signal);
    if (signal.aborted) return;
    if (data?.cancelled) { status.textContent = '已取消选择。'; return; }
    body.replaceChildren();
    if (!data?.directory) { status.textContent = '选择本机 Git 仓库，查看工作区和暂存区的变更。'; return; }
    const entries = data.status.split('\0').filter(Boolean);
    status.textContent = data.directory + ' · ' + (entries.length ? entries.length + ' 项 Git 变更' : '工作区干净');
    if (data.truncated) status.textContent = data.directory + ' · 部分变更超出预览范围';
    for (const entry of entries) {
      const row = element('div', '', 'agent-panel-project-change');
      row.append(element('code', entry.slice(0, 2)), element('span', entry.slice(3)));
      body.append(row);
    }
    for (const [label, diff] of [['未暂存差异', data.unstaged], ['暂存区差异', data.staged]]) {
      if (!diff) continue;
      const details = element('details', '', 'agent-panel-project-patch');
      details.append(element('summary', label), element('pre', diff));
      body.append(details);
    }
  }
  const pick = button('选择仓库', () => run(pick, () => read('pickGit')));
  const refresh = button('刷新', () => run(refresh, () => read('status')));
  toolbar.append(pick, refresh);
  await run(refresh, () => read('status'));
}

export function mountPanelProject(container, ctx, kind, thread, signal = ctx.signal) {
  const root = element('div', '', 'agent-panel-project');
  const toolbar = element('div', '', 'agent-panel-project-actions');
  const status = element('p', '', 'agent-panel-project-note');
  status.setAttribute('role', 'status');
  const body = element('div', '', 'agent-panel-project-body');
  root.append(toolbar, status, body);
  container.replaceChildren(root);
  let pending = false;
  async function run(control, work) {
    if (pending || signal.aborted) return;
    pending = control.disabled = true;
    try { await work(); }
    catch (error) { if (!signal.aborted && error.name !== 'AbortError') status.textContent = describeError(error); }
    finally { pending = control.disabled = false; }
  }
  const ui = { root, toolbar, body, status, run, signal };
  if (kind === 'files') return mountFiles(ui, ctx, thread);
  if (kind === 'changes') return mountChanges(ui, ctx, thread);
}
