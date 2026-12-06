import { action, field, h, notice } from './live-ui.js';
import { paging } from './merchant-ui.js';

const pageSize = 50;

function lookupError(error) {
  if (error.status === 403) return '当前账号没有读取成员名单的权限。';
  if (error.status === 503) return '成员服务暂不可用，请稍后重新读取。';
  return '读取成员名单失败：' + error.message;
}

export function mountMerchantMemberPicker({ root, ctx, selectedMembers = [], maxSelected = 100, role, findGranted }) {
  const lifetime = new AbortController();
  const selected = new Map(selectedMembers.map(value => {
    const member = typeof value === 'string' ? { id: value } : value;
    return [member.id, member];
  }));
  let candidates = [], offset = 0, hasMore = false;
  let pageRequest, selectedRequest, searchTimer;
  const current = () => !lifetime.signal.aborted && !ctx.signal.aborted;
  root.innerHTML = '<section aria-label="已选成员"><strong data-count></strong><div class="merchant-list" data-selected></div></section>' +
    field('搜索成员', '<input type="search" maxlength="100" placeholder="姓名或邮箱" autocomplete="off">') +
    '<p class="live-muted" role="status" data-message></p><div class="merchant-list" data-candidates></div>' +
    '<div data-paging></div>' + action('重新读取', 'refresh-members');
  const node = selector => root.querySelector(selector);
  const search = node('input[type=search]');
  const message = node('[data-message]');
  const candidateList = node('[data-candidates]');
  const selectionList = node('[data-selected]');
  const memberName = member => member.displayName ? [member.displayName, member.email].filter(Boolean).join(' · ') : member.id;

  function issue(member) {
    if (!member.state) return '正在核对';
    if (member.state === 'missing') return '当前不可见，需刷新';
    if (member.state === 'unverified') return '未能核对，需刷新';
    if (member.state === 'suspended') return '已停用';
    if (member.granted) return '已授权';
    if (member.state !== 'active' || (role && role !== member.role)) return '不符合授权条件';
    return '';
  }

  function renderSelection() {
    node('[data-count]').textContent = '已选成员（' + selected.size + '/' + maxSelected + '）';
    selectionList.innerHTML = [...selected.values()].map(member => {
      const name = memberName(member);
      const state = issue(member);
      return '<div class="merchant-actions"><span>' + h(name) + (state ? ' · ' + h(state) : '') +
        '</span><button type="button" class="plain" data-remove-member="' + h(member.id) + '" aria-label="移除 ' +
        h(name) + '">移除</button></div>';
    }).join('') || notice('尚未选择成员。');
  }

  function renderCandidates() {
    candidateList.innerHTML = candidates.map(member => {
      const granted = member.granted;
      return '<label><input type="checkbox" name="memberId" value="' + h(member.id) + '"' +
        (selected.has(member.id) ? ' checked' : '') + (granted ? ' disabled' : '') + '> ' +
        h(memberName(member)) + (granted ? ' · 已授权' : '') + '</label>';
    }).join('') || notice('没有匹配的成员。');
    node('[data-paging]').innerHTML = paging({ offset, limit: pageSize, hasMore, items: candidates }, 'member-page');
  }

  async function readSelected() {
    selectedRequest?.abort();
    if (!selected.size) return;
    const request = selectedRequest = new AbortController();
    const query = new URLSearchParams({ limit: selected.size });
    const ids = [...selected.keys()];
    for (const id of ids) {
      query.append('ids', id);
      selected.set(id, { ...selected.get(id), state: null });
    }
    renderSelection();
    try {
      const { items } = await ctx.api('/v1/members?' + query, { signal: request.signal });
      if (!current() || request.signal.aborted) return;
      const granted = findGranted && items.length ? await findGranted(items, request.signal) : null;
      if (!current() || request.signal.aborted) return;
      const byId = new Map(items.map(member => [member.id, { ...member, granted: granted?.has(member.id) }]));
      for (const id of ids) if (selected.has(id)) selected.set(id, byId.get(id) ?? { id, state: 'missing' });
    } catch (error) {
      if (!current() || request.signal.aborted) return;
      for (const id of ids) if (selected.has(id)) selected.set(id, { ...selected.get(id), state: 'unverified' });
      node('[data-selected-error]').textContent = lookupError(error);
    }
    renderSelection();
  }

  async function readPage(nextOffset = 0, delay = 0) {
    clearTimeout(searchTimer);
    pageRequest?.abort();
    const request = pageRequest = new AbortController();
    const query = new URLSearchParams({ limit: pageSize + 1, offset: nextOffset, state: 'active' });
    if (role) query.set('role', role);
    if (search.value.trim()) query.set('q', search.value.trim());
    message.textContent = '正在读取候选成员…';
    candidates = [];
    candidateList.replaceChildren();
    node('[data-paging]').replaceChildren();
    const fetchPage = async () => {
      try {
        const { items } = await ctx.api('/v1/members?' + query, { signal: request.signal });
        if (!current() || request.signal.aborted) return;
        const page = items.slice(0, pageSize);
        const granted = findGranted && page.length ? await findGranted(page, request.signal) : null;
        if (!current() || request.signal.aborted) return;
        offset = nextOffset;
        hasMore = items.length > pageSize;
        candidates = page.map(member => ({ ...member, granted: granted?.has(member.id) }));
        message.textContent = '';
        renderCandidates();
      } catch (error) {
        if (current() && !request.signal.aborted) message.textContent = lookupError(error);
      }
    };
    if (delay) searchTimer = setTimeout(fetchPage, delay);
    else await fetchPage();
  }

  function refresh() {
    node('[data-selected-error]').textContent = '';
    void readSelected();
    void readPage(offset);
  }

  function destroy() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    clearTimeout(searchTimer);
    pageRequest?.abort();
    selectedRequest?.abort();
    ctx.signal.removeEventListener('abort', destroy);
    selected.clear();
    root.replaceChildren();
  }

  const events = { signal: lifetime.signal };
  search.addEventListener('input', () => void readPage(0, 180), events);
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void readPage();
  }, events);
  root.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-refresh-members')) refresh();
    if (button.hasAttribute('data-member-page')) void readPage(Number(button.dataset.memberPage));
    if (button.hasAttribute('data-remove-member')) {
      const id = button.dataset.removeMember;
      selected.delete(id);
      renderSelection();
      const control = candidateList.querySelector('input[value="' + CSS.escape(id) + '"]');
      if (control) control.checked = false;
      (selectionList.querySelector('button') ?? search).focus();
    }
  }, events);
  candidateList.addEventListener('change', event => {
    const control = event.target;
    const member = candidates.find(entry => entry.id === control.value);
    if (!member || member.granted) return;
    message.textContent = '';
    if (!control.checked) selected.delete(member.id);
    else {
      if (maxSelected === 1) {
        selected.clear();
        for (const other of candidateList.querySelectorAll('input:checked')) other.checked = other === control;
      }
      if (selected.size >= maxSelected) {
        control.checked = false;
        message.textContent = '最多可选择 ' + maxSelected + ' 位成员。';
        return;
      }
      selected.set(member.id, member);
    }
    renderSelection();
  }, events);
  selectionList.insertAdjacentHTML('afterend', '<p class="live-muted" role="status" data-selected-error></p>');
  renderSelection();
  if (ctx.signal.aborted) destroy();
  else {
    ctx.signal.addEventListener('abort', destroy, { once: true });
    refresh();
  }
  return { destroy, getSelectedIds() {
    if (!current()) throw new Error('成员选择已关闭，请重新打开。');
    if ([...selected.values()].some(member => issue(member))) throw new Error('名单中有未核对、已停用或不可用的成员，请重新读取或移除。');
    return [...selected.keys()];
  } };
}
