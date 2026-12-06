import { describeError } from './studio-errors.js';
import { date, h } from './live-ui.js';
import { desktopInboxWatcher } from './live-desktop-notifications.js';

const TYPE_LABELS = {
  'task.succeeded': '任务已完成',
  'task.failed': '任务执行失败',
  'task.cancelled': '任务已取消',
  'member.joined': '已加入企业工作区',
  'member.role-changed': '工作区角色已变更',
  'member.state-changed': '成员状态已变更',
  'rights.created': '新增权利通知案件',
  'rights.submitted': '权利申诉已提交',
  'rights.resolved': '权利通知已处理',
};

const dayText = iso => {
  const value = String(iso || '');
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : date(value);
};

function describeItem(msg) {
  const type = TYPE_LABELS[msg.type] || msg.type || '系统通知';
  const data = msg.data || {};
  const detail = data.summary || data.message || data.title || (data.taskId
    ? `任务编号 ${data.taskId} 已产生最新状态记录，点击右侧按钮可直接查看详情。`
    : data.noticeId
      ? `案件编号 ${data.noticeId} 有新的处理动态，点击右侧按钮可查看处理详情。`
      : `通知创建时间：${date(msg.createdAt)}，状态：${msg.readAt ? '已读' : '未读'}。`);
  const cta = data.taskId
    ? { label: '查看任务', href: '#tasks/' + encodeURIComponent(data.taskId) }
    : data.noticeId
      ? { label: '查看案件', href: '#rights/' + encodeURIComponent(data.noticeId) }
      : null;
  return { type, detail, cta };
}

export function bindSidebarInbox(onError) {
  const trigger = document.querySelector('#sidebarInboxBtn');
  const badge = trigger?.querySelector('[data-inbox-badge]');
  let dialog = null;
  let body = null;
  let readAllBtn = null;
  let currentCtx = null;
  let items = [];
  let unreadCount = 0;
  const syncDesktop=desktopInboxWatcher(describeItem,setBadge);

  function setBadge(count) {
    unreadCount = Math.max(0, Number(count) || 0);
    if (!badge) return;
    badge.hidden = unreadCount === 0;
    badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    if (readAllBtn) readAllBtn.hidden = unreadCount === 0;
  }

  function renderRows() {
    if (!body) return;
    if (!items.length) {
      body.innerHTML = '<div class="wb-inbox-empty">暂无消息通知</div>';
      return;
    }
    body.innerHTML = items.map(msg => {
      const info = describeItem(msg);
      const isLong = info.detail.length > 42;
      const actionHtml = info.cta
        ? `<a class="wb-inbox-cta" href="${h(info.cta.href)}" data-inbox-nav>${h(info.cta.label)}</a>`
        : !msg.readAt
          ? `<button type="button" class="wb-inbox-cta" data-mark-read="${h(msg.id)}">标为已读</button>`
          : '<span class="wb-inbox-read-tag">已读</span>';
      return `<article class="wb-inbox-entry${msg.readAt ? ' is-read' : ''}" data-inbox-id="${h(msg.id)}">` +
        `<time class="wb-inbox-date">${h(dayText(msg.createdAt))}</time>` +
        `<div class="wb-inbox-row">` +
          `<span class="wb-inbox-orb" aria-hidden="true"><svg viewBox="0 0 120 120" fill="none"><use href="#studio-orb-mark"/></svg>${msg.readAt ? '' : '<i></i>'}</span>` +
          `<div class="wb-inbox-copy">` +
            `<h3>${h(info.type)}</h3>` +
            `<p class="wb-inbox-desc${isLong ? ' is-clamped' : ''}">${h(info.detail)}` +
              (isLong ? `<button type="button" class="wb-inbox-expand" data-toggle-desc>展开</button>` : '') +
            `</p>` +
          `</div>` +
          `<div class="wb-inbox-action">${actionHtml}</div>` +
        `</div>` +
      `</article>`;
    }).join('');
  }

  async function refreshBadge() {
    const ctx = currentCtx;
    if (!ctx?.account) return;
    try {
      const summary = await ctx.api('/v1/notifications?limit=1');
      if (ctx === currentCtx) setBadge(summary?.unread ?? 0);
    } catch {
      /* Ignore transient badge polling errors */
    }
  }

  async function loadNotifications() {
    if (!currentCtx?.account || !body) return;
    body.innerHTML = '<div class="wb-inbox-empty">正在读取消息…</div>';
    try {
      const ctx = currentCtx;
      const [summary, list] = await Promise.all([
        ctx.api('/v1/notifications?limit=1'),
        ctx.all('/v1/notifications'),
      ]);
      if (ctx !== currentCtx) return;
      items = Array.isArray(list) ? list : [];
      setBadge(summary?.unread ?? items.filter(m => !m.readAt).length);
      renderRows();
    } catch (error) {
      if (body) body.innerHTML = `<div class="wb-inbox-empty">${h(describeError(error))}</div>`;
    }
  }

  function ensureDialog() {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.id = 'wbInboxDialog';
    dialog.className = 'wb-inbox-modal';
    dialog.setAttribute('aria-labelledby', 'wb-inbox-title');
    dialog.innerHTML =
      '<header class="wb-inbox-head">' +
        '<button type="button" class="wb-inbox-readall" data-inbox-read-all hidden>全部已读</button>' +
        '<h2 id="wb-inbox-title">消息中心</h2>' +
        '<button type="button" class="wb-inbox-close" data-close-inbox aria-label="关闭消息中心">&times;</button>' +
      '</header>' +
      '<div class="wb-inbox-body" data-wb-inbox-body></div>';
    document.body.append(dialog);
    body = dialog.querySelector('[data-wb-inbox-body]');
    readAllBtn = dialog.querySelector('[data-inbox-read-all]');

    dialog.querySelector('[data-close-inbox]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', async event => {
      if (event.target === dialog) { dialog.close(); return; }
      const navLink = event.target.closest('[data-inbox-nav]');
      if (navLink) { dialog.close(); return; }
      const toggleBtn = event.target.closest('[data-toggle-desc]');
      if (toggleBtn) {
        const desc = toggleBtn.closest('.wb-inbox-desc');
        const expanded = desc.classList.toggle('is-expanded');
        desc.classList.toggle('is-clamped', !expanded);
        toggleBtn.textContent = expanded ? '收起' : '展开';
        return;
      }
      const markOne = event.target.closest('[data-mark-read]');
      if (markOne && currentCtx?.account) {
        const id = markOne.dataset.markRead;
        markOne.disabled = true;
        try {
          await currentCtx.api('/v1/notifications/' + encodeURIComponent(id) + '/read', { method: 'POST', body: {} });
          const target = items.find(m => m.id === id);
          if (target) target.readAt = new Date().toISOString();
          setBadge(Math.max(0, unreadCount - 1));
          renderRows();
        } catch (err) {
          markOne.disabled = false;
          onError?.(err);
        }
      }
    });
    readAllBtn.addEventListener('click', async () => {
      if (!currentCtx?.account) return;
      readAllBtn.disabled = true;
      try {
        await currentCtx.api('/v1/notifications/read-all', { method: 'POST', body: {} });
        const now = new Date().toISOString();
        items = items.map(m => m.readAt ? m : { ...m, readAt: now });
        setBadge(0);
        renderRows();
      } catch (err) {
        onError?.(err);
      } finally {
        readAllBtn.disabled = false;
      }
    });
  }

  if (trigger) {
    trigger.addEventListener('click', () => {
      if (!currentCtx?.account) return;
      ensureDialog();
      if (!dialog.open) dialog.showModal();
      void loadNotifications();
    });
  }

  return ctx => {
    currentCtx = ctx?.account ? ctx : null;
    syncDesktop(currentCtx);
    if (trigger) trigger.hidden = !currentCtx;
    if (!currentCtx) {
      setBadge(0);
      if (dialog?.open) dialog.close();
      return;
    }
    void refreshBadge();
  };
}
