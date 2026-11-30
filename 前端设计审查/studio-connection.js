const labels = { online: '已连接', offline: '已断开', retrying: '重连中' };
const backoff = [500, 1000, 2000];

export function bindStudioConnection(element, probe, recovered, changed = () => {}) {
  let current;
  let retryDelay;
  let state;

  function show(next, error) {
    if (next === state) return;
    state = next;
    element.textContent = labels[next];
    element.dataset.connected = next === 'online' ? 'yes' : 'no';
    element.dataset.connectionState = next;
    changed(next, error);
  }

  const stop = error => {
    current?.abort();
    current = undefined;
    clearTimeout(retryDelay);
    show('offline', error);
  };

  async function check() {
    if (current) return;
    if (!navigator.onLine) { stop(); return; }
    const controller = new AbortController();
    current = controller;
    show('retrying');
    let failure;
    for (const timeout of [0, ...backoff]) {
      if (timeout) {
        await new Promise(resolve => {
          retryDelay = setTimeout(resolve, timeout);
          controller.signal.addEventListener('abort', () => resolve(), { once: true });
        });
      }
      if (controller.signal.aborted) return;
      try {
        await probe(AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]));
      } catch (error) {
        failure = error;
        continue;
      }
      if (controller.signal.aborted) return;
      failure = undefined;
      if (await recovered() === false) continue;
      if (controller.signal.aborted) return;
      current = undefined;
      show('online');
      return;
    }
    if (!controller.signal.aborted) stop(failure);
  }

  window.addEventListener('offline', () => stop());
  window.addEventListener('online', () => { void check(); });
  return {
    check,
    lost() { if (navigator.onLine) void check(); else stop(); },
    online() { show('online'); },
    get state() { return state; },
  };
}
