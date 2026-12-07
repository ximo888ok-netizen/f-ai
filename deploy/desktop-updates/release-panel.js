// The installer, its digest, and the update feed follow the same release pointer.
(async () => {
  const button = document.getElementById('copySha');
  const label = document.getElementById('shaShort');
  if (!button || !label) return;
  let digest = '';
  try {
    const response = await fetch('/desktop-updates/latest.json', {cache: 'no-store'});
    if (!response.ok) throw new Error('release');
    const release = await response.json();
    digest = release.sha256;
    if (!/^[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(release.bytes) || release.bytes < 1048576) throw new Error('metadata');
    for (const el of document.querySelectorAll('[data-desktop-size]')) {
      el.textContent = ' ' + (release.bytes / 1048576).toFixed(1) + ' MB ';
    }
  } catch {
    try {
      const response = await fetch('/api/download/sha256', {cache:'no-store'});
      if (!response.ok) throw new Error('checksum');
      digest = (await response.text()).trim().split(/\s+/)[0];
    } catch { digest = ''; }
  }
  if (/^[0-9a-f]{64}$/.test(digest)) {
    label.textContent = digest.slice(0,8) + '…' + digest.slice(-8);
    button.dataset.sha = digest;
    button.disabled = false;
  } else {
    label.textContent = '请下载 SHA-256 校验文件';
  }
})();
