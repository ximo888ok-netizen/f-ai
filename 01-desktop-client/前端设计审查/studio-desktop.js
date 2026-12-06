export const desktopTestLogin = location.hostname === '127.0.0.1' && location.port === '18261' &&
  new URLSearchParams(location.search).get('desktopTrial') === '1';
export const desktopBridge = desktopTestLogin ? window.chrome?.webview : undefined;
if (desktopBridge) {
  const controls = document.querySelector('[data-window-controls]');
  if (controls) {
    document.documentElement.dataset.nativeWindow = 'true';
    controls.hidden = false;
    controls.addEventListener('click', event => {
      const button = event.target.closest('[data-window-command]');
      if (button) desktopBridge.postMessage(button.dataset.windowCommand);
    });
  }
}

export async function announceDesktopReady(rendered) {
  if (!desktopBridge) return;
  await rendered;
  requestAnimationFrame(() => requestAnimationFrame(() => desktopBridge.postMessage('view-ready')));
}
