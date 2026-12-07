// Display a one-time installer link only in desktop shells predating the updater.
if (window.__faiDesktop === true && !/\bFAIStudio\/\d+\./.test(navigator.userAgent)
    && !window.__FAI_CONFIG__?.desktopTrial && !document.getElementById('legacy-desktop-upgrade')) {
  const upgrade = document.createElement('a');
  upgrade.id = 'legacy-desktop-upgrade';
  upgrade.href = '/api/download/windows';
  upgrade.target = '_blank';
  upgrade.rel = 'noopener';
  upgrade.textContent = '更新客户端';
  upgrade.title = '下载新版安装包。首次覆盖安装后，后续更新可以在软件内完成。';
  Object.assign(upgrade.style, {
    position: 'fixed', right: '20px', top: '48px', zIndex: '2147483000',
    background: 'Canvas', color: 'CanvasText', border: '1px solid ButtonBorder',
    borderRadius: '8px', padding: '5px 12px', font: '14px/1.5 system-ui',
    textDecoration: 'none', WebkitAppRegion: 'no-drag'
  });
  document.body.appendChild(upgrade);
}
