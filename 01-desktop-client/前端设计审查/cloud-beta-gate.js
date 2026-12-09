(() => {
  const ROUTE_HINTS = {
    image: '#desk/image',
    video: '#desk/video',
    copywriting: '#desk/copywriting',
    'customer-service': '#desk/customer-service',
    operations: '#desk/operations',
    'enterprise-kb': '#resources',
    harness: '#capabilities',
  };

  const HASH_TO_PLUGIN = [
    ['#desk/copywriting', 'copywriting'],
    ['#create/copywriting', 'copywriting'],
    ['#copy-review', 'copywriting'],
    ['#copy-drafts', 'copywriting'],
    ['#desk/customer-service', 'customer-service'],
    ['#customer', 'customer-service'],
    ['#desk/operations', 'operations'],
    ['#create/operations', 'operations'],
    ['#commerce', 'operations'],
    ['#drafts', 'operations'],
    ['#shops', 'operations'],
    ['#feishu', 'operations'],
    ['#products', 'operations'],
    ['#roi', 'operations'],
    ['#skills', 'harness'],
    ['#schedules', 'harness'],
  ];

  let lastCatalog = null;

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function showLockedDialog(plugin) {
    document.querySelector('.cloud-lock-modal-backdrop')?.remove();
    const wrap = document.createElement('div');
    wrap.className = 'cloud-lock-modal-backdrop';
    wrap.innerHTML = `
      <div class="cloud-lock-modal" role="dialog" aria-modal="true">
        <h3>🔒 ${escapeHtml(plugin.name)}（云端付费插件 · 未解锁）</h3>
        <p>${escapeHtml(plugin.description || '该能力模块已接入 F/AI 云端插件生态，需在云端开通后启用。')}</p>
        <p style="font-size:12px;color:#6f756d;">当前定价策略：<strong>${escapeHtml(plugin.priceLabel || '付费解锁')}</strong><br>个人内测账号默认免费开通「图片生成」与「视频生成」；如需开通此插件，请联系管理员在云端总控台一键为您解锁。</p>
        <div class="cloud-lock-modal-actions">
          <button type="button" data-close>我知道了</button>
          <button type="button" class="primary" data-sync>立即刷新云端权限</button>
        </div>
      </div>`;
    wrap.addEventListener('click', e => {
      if (e.target === wrap || e.target.closest('[data-close]')) wrap.remove();
      if (e.target.closest('[data-sync]')) {
        wrap.remove();
        syncCloudPlugins();
      }
    });
    document.body.appendChild(wrap);
  }

  function renderDock(data) {
    const sidebar = document.getElementById('sidebarMainMode');
    if (!sidebar) return;
    let dock = document.getElementById('cloudPluginDock');
    if (!data) {
      dock?.remove();
      return;
    }
    if (!dock) {
      dock = document.createElement('div');
      dock.id = 'cloudPluginDock';
      dock.className = 'cloud-plugin-dock';
      sidebar.appendChild(dock);
    }
    const plugins = Array.isArray(data?.plugins) ? data.plugins : [];
    dock.innerHTML = `
      <div class="cloud-plugin-dock-head">
        <span>☁ 云端插件生态</span>
      </div>
      <div class="cloud-plugin-list">
        ${plugins.map(p => `
          <button type="button" class="cloud-plugin-chip ${p.unlocked ? 'is-unlocked' : 'is-locked'}" data-cloud-plugin="${escapeHtml(p.id)}" title="${escapeHtml(p.description || p.name)}">
            <span>${p.unlocked ? '●' : '🔒'} ${escapeHtml(p.name)}</span>
            <span class="cloud-plugin-badge ${p.unlocked ? 'open' : 'locked'}">${p.unlocked ? '已开通' : escapeHtml(p.priceLabel || '付费解锁')}</span>
          </button>`).join('')}
      </div>
      ${data?.isSuperAdmin ? '<a class="cloud-admin-pill" href="/admin" target="_blank" rel="noopener">⚙ 超级管理员总控台 (10086)</a>' : ''}
    `;

    dock.querySelectorAll('[data-cloud-plugin]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-cloud-plugin');
        const plugin = plugins.find(item => item.id === id);
        if (!plugin) return;
        if (!plugin.unlocked) {
          showLockedDialog(plugin);
          return;
        }
        const hash = ROUTE_HINTS[id];
        if (hash) location.hash = hash;
      });
    });

    applyNavGuards(data);
  }

  function applyNavGuards(data) {
    if (!data) return;
    const lockedIds = new Set((data.plugins || []).filter(p => !p.unlocked).map(p => p.id));
    document.querySelectorAll('a[href]:not([data-merchant-entry])').forEach(a => {
      const href = a.getAttribute('href') || '';
      if (href === '#desk/customer-service/shops') return;
      if (!data.isSuperAdmin && (href.includes('/merchant') || href.includes('/platform') || href === '/admin' || href === '#admin' || href === '#manager' || href === '#team' || href === '#settings/diagnostics' || href === '#settings/security' || href === '#settings/models' || href === '#models')) {
        a.hidden = true;
        return;
      }
      let matchedPid = null;
      for (const [prefix, pid] of HASH_TO_PLUGIN) {
        if (href === prefix || href.startsWith(prefix + '/')) {
          matchedPid = pid;
          break;
        }
      }
      if (!matchedPid) return;
      if (lockedIds.has(matchedPid)) {
        a.classList.add('cloud-nav-locked');
        if (!a.dataset.cloudLockBound) {
          a.dataset.cloudLockBound = '1';
          a.addEventListener('click', ev => {
            const cur = (lastCatalog?.plugins || []).find(p => p.id === matchedPid);
            if (cur && !cur.unlocked) {
              ev.preventDefault();
              ev.stopPropagation();
              showLockedDialog(cur);
            }
          }, true);
        }
      } else {
        a.classList.remove('cloud-nav-locked');
      }
    });
  }

  let syncVersion = 0;
  function updateCatalog(data) {
    lastCatalog = data;
    window.__FAI_CLOUD_CATALOG__ = data;
    renderDock(data);
  }

  async function syncCloudPlugins() {
    const version = ++syncVersion;
    try {
      const meResp = await fetch('/v1/auth/me', {
        credentials: 'same-origin',
        headers: { 'x-fai-studio-session': 'cookie' },
      });
      if (version !== syncVersion) return;
      if (!meResp.ok) {
        updateCatalog(null);
        return;
      }
      const me = await meResp.json();
      if (version !== syncVersion) return;
      if (!me?.account?.id) { updateCatalog(null); return; }
      if (lastCatalog && lastCatalog.account?.id !== me.account.id) updateCatalog(null);
      const resp = await fetch('/v1/plugins/catalog', {
        credentials: 'same-origin',
        headers: {
          'x-fai-studio-session': 'cookie',
          'x-fai-studio-account': me.account.id,
        },
      });
      if (version !== syncVersion) return;
      if (!resp.ok) throw new Error('Catalog unavailable');
      const data = await resp.json();
      if (version === syncVersion) updateCatalog(data?.account?.id === me.account.id ? data : null);
    } catch {
      if (version === syncVersion) updateCatalog(lastCatalog ? { ...lastCatalog, wallet: null } : null);
    }
  }

  window.addEventListener('fai:identity-changed', () => {
    ++syncVersion;
    updateCatalog(null);
    setTimeout(syncCloudPlugins, 150);
  });
  window.addEventListener('hashchange', () => {
    if (lastCatalog) setTimeout(() => applyNavGuards(lastCatalog), 250);
  });
  setTimeout(syncCloudPlugins, 600);
  setInterval(syncCloudPlugins, 15000);
})();
