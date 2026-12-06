import { settings } from './live-settings.js';
import { describeError } from './studio-errors.js';
import { action, heading, h, notice } from './live-ui.js';

export function bindSettingsModal(onError) {
  let dialog = null;
  let body = null;
  let currentCtx = null;
  let modalController = null;
  let currentParts = ['general'];

  function ensureDialog() {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.id = 'wbSettingsDialog';
    dialog.className = 'wb-settings-modal';
    dialog.setAttribute('aria-label', '设置');
    dialog.innerHTML =
      '<button type="button" class="wb-settings-close" data-close-settings-modal aria-label="关闭设置">&times;</button>' +
      '<div class="wb-settings-body" data-wb-settings-body></div>';
    document.body.append(dialog);
    body = dialog.querySelector('[data-wb-settings-body]');

    dialog.querySelector('[data-close-settings-modal]').addEventListener('click', close);
    dialog.addEventListener('click', event => {
      if (event.target === dialog) {
        close();
        return;
      }
      const link = event.target.closest('a[href^="#"]');
      if (link && body.contains(link)) {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const hash = link.getAttribute('href').slice(1);
        event.preventDefault();
        if (hash === 'settings' || hash.startsWith('settings/')) {
          const rest = hash.slice('settings'.length).replace(/^\/+/, '');
          void renderParts(rest ? rest.split('/') : ['general']);
        } else {
          close();
          if (currentCtx?.go) currentCtx.go(hash);
          else location.hash = '#' + hash;
        }
        return;
      }
      if (event.target.closest('[data-find-navigation]')) {
        close();
        requestAnimationFrame(() => document.querySelector('.titlebar [data-find-navigation]')?.click());
      }
    });
    dialog.addEventListener('close', () => {
      modalController?.abort();
      modalController = null;
    });
  }

  function buildModalContext(parts) {
    modalController?.abort();
    modalController = new AbortController();
    const signal = modalController.signal;
    const active = () => !signal.aborted && Boolean(dialog?.open) && Boolean(currentCtx);
    const parent = currentCtx;
    const modalCtx = {
      ...parent,
      args: parts,
      section: '',
      signal,
      active,
      html(markup) {
        if (!active()) return;
        body.innerHTML = markup;
        const placeholder = body.querySelector('[data-settings-search]');
        if (placeholder) placeholder.setAttribute('placeholder', '搜索设置项');
      },
      reload() {
        if (active()) void renderParts(currentParts);
      },
      go(to) {
        const clean = String(to || '').replace(/^#/, '');
        if (clean === 'settings' || clean.startsWith('settings/')) {
          const rest = clean.slice('settings'.length).replace(/^\/+/, '');
          void renderParts(rest ? rest.split('/') : ['general']);
          return;
        }
        close();
        parent.go?.(clean);
      },
      on(selector, event, handler) {
        body.querySelectorAll(selector).forEach(node => node.addEventListener(event, async evt => {
          evt.preventDefault();
          if (node.dataset.pending || !active()) return;
          node.dataset.pending = 'true';
          node.setAttribute('aria-busy', 'true');
          const controls = node.matches('form')
            ? node.querySelectorAll('button[type=submit],button:not([type])')
            : node.matches('button') ? [node] : [];
          const disabled = [...controls].filter(c => !c.disabled);
          disabled.forEach(c => { c.disabled = true; });
          try {
            await handler(node, evt);
          } catch (error) {
            if (active() && error?.name !== 'AbortError') {
              if (parent.notify) parent.notify(describeError(error), 'error');
              else onError?.(error);
            }
          } finally {
            delete node.dataset.pending;
            node.removeAttribute('aria-busy');
            disabled.forEach(c => { c.disabled = false; });
          }
        }, { signal }));
      },
    };
    modalCtx.submit = (name, fn) => modalCtx.on('[data-form="' + name + '"]', 'submit', (node, event) => fn(new FormData(node), node, event));
    modalCtx.click = (name, fn) => modalCtx.on('[data-' + name + ']', 'click', node => fn(node.getAttribute('data-' + name), node));
    return modalCtx;
  }

  async function renderParts(parts) {
    if (!currentCtx?.account) return;
    currentParts = parts?.length ? parts : ['general'];
    const ctx = buildModalContext(currentParts);
    body.innerHTML = '<div class="wb-settings-loading">' + notice('正在读取设置…') + '</div>';
    try {
      await settings(ctx);
    } catch (error) {
      if (error?.name === 'AbortError' || !ctx.active()) return;
      body.innerHTML = '<div class="wb-settings-loading">' + heading('设置') +
        '<p class="live-error" role="alert">' + h(describeError(error)) + '</p>' +
        action('重试', 'wb-settings-retry') + '</div>';
      ctx.click('wb-settings-retry', () => void renderParts(currentParts));
    }
  }

  function open(section = 'general', sub = '') {
    if (!currentCtx?.account) return;
    ensureDialog();
    if (!dialog.open) dialog.showModal();
    const parts = sub ? [section || 'general', sub] : [section || 'general'];
    void renderParts(parts);
  }

  function close() {
    if (dialog?.open) dialog.close();
  }

  function update(ctx) {
    currentCtx = ctx?.account ? ctx : null;
    if (!currentCtx && dialog?.open) close();
  }

  return { open, close, update };
}
