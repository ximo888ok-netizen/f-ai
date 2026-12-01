const draftPrefix = 'fai.draft.';
const privateName = /pass|secret|token|api.?key|captcha|credential|verification|phone.?code|email.?code/i;
const textInputTypes = new Set(['text', 'search', 'email', 'tel', 'url', 'number', 'date', 'datetime-local', 'time']);

function editable(root) {
  const counts = new Map();
  const result = [];
  for (const field of root.querySelectorAll('textarea,input,select')) {
    const form = field.form;
    if (field.disabled || field.readOnly || form?.dataset.authMode !== undefined ||
        privateName.test([field.name, field.id, field.autocomplete].join(' '))) continue;
    if (field.tagName === 'INPUT' && !textInputTypes.has(field.type) && !['checkbox', 'radio'].includes(field.type)) continue;
    const name = field.name || field.id || (field.closest('.agent-composer') ? 'prompt' : '');
    if (!name) continue;
    const base = JSON.stringify([form?.dataset.form ?? form?.id ?? '', name, field.type, field.type === 'radio' ? field.value : '']);
    const index = counts.get(base) ?? 0;
    counts.set(base, index + 1);
    result.push([base + index, field]);
  }
  return result;
}

function valueOf(field) {
  if (field.type === 'checkbox' || field.type === 'radio') return field.checked;
  if (field.multiple) return [...field.selectedOptions].map(option => option.value);
  return field.value;
}

function initialValue(field) {
  if (field.type === 'checkbox' || field.type === 'radio') return field.defaultChecked;
  if (field.tagName !== 'SELECT') return field.defaultValue;
  const defaults = [...field.options].filter(option => option.defaultSelected).map(option => option.value);
  return field.multiple ? defaults : defaults.at(-1) ?? field.options[0]?.value ?? '';
}

export function bindSessionDrafts(root) {
  const inFlight = new WeakMap();
  const layouts = new WeakMap();
  const memory = new Map();
  const attempted = new Set();
  const edited = new WeakSet();
  const transientChecks = new Set();
  const recordEdit = event => { if (event.isTrusted) edited.add(event.target); };
  root.addEventListener('input', recordEdit);
  root.addEventListener('change', recordEdit);
  const keyFor = (account, route) => draftPrefix + account + '.' + route;
  const lists = () => [...root.querySelectorAll('[data-session-draft-list]')].filter(list => layouts.has(list));

  function changedLists() {
    return lists().filter(list => {
      const { initial } = layouts.get(list);
      return initial.length !== list.children.length || initial.some((child, index) => child !== list.children[index]);
    });
  }

  function snapshotFor(account, route) {
    const key = keyFor(account, route);
    if (memory.has(key)) return memory.get(key);
    try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
  }

  function remove(key) {
    memory.delete(key);
    attempted.delete(key);
    try { sessionStorage.removeItem(key); } catch { /* The in-memory draft is still cleared. */ }
  }

  return {
    preserveInput(field, value) {
      if (value === undefined) inFlight.delete(field);
      else inFlight.set(field, value);
    },
    trackDraftList(list, reset) {
      layouts.set(list, { initial: [...list.children], reset });
    },
    trackTransientDraft(check, signal) {
      if (signal.aborted) return;
      transientChecks.add(check);
      signal.addEventListener('abort', () => transientChecks.delete(check), { once: true });
    },
    hasUnsavedChanges() {
      return [...transientChecks].some(check => check()) || changedLists().length > 0 ||
        editable(root).some(([, field]) => inFlight.has(field) ||
          (edited.has(field) && field.type !== 'search' && !/(^|-)(filter|search)(-|$)/.test(field.form?.dataset.form ?? '') &&
            JSON.stringify(valueOf(field)) !== JSON.stringify(initialValue(field))));
    },
    capture(account, workspace, route) {
      if (!account || !workspace) return;
      const changed = changedLists();
      const fields = Object.fromEntries(editable(root).flatMap(([key, field]) => {
        const value = valueOf(field);
        const pending = inFlight.get(field);
        if (pending !== undefined && value === '') return [[key, pending]];
        const dirty = changed.some(list => list.contains(field)) || JSON.stringify(value) !== JSON.stringify(initialValue(field));
        return dirty ? [[key, value]] : [];
      }));
      if (!Object.keys(fields).length && !changed.length) return;
      const structures = Object.fromEntries(changed.map(list => [list.dataset.sessionDraftList, list.children.length]));
      const key = keyFor(account, route);
      const snapshot = { account, workspace, route, fields, structures };
      memory.set(key, snapshot);
      attempted.delete(key);
      try { sessionStorage.setItem(key, JSON.stringify(snapshot)); } catch { /* Keep the active draft in memory. */ }
    },
    workspaceFor(account, route) {
      const snapshot = snapshotFor(account, route);
      return snapshot?.account === account && snapshot?.route === route ? snapshot.workspace : undefined;
    },
    restore(account, workspace, route) {
      const key = keyFor(account, route);
      if (!workspace || attempted.has(key) || this.workspaceFor(account, route) !== workspace) return false;
      const snapshot = snapshotFor(account, route);
      if (!snapshot?.fields) return false;
      const known = new Map(lists().map(list => [list.dataset.sessionDraftList, list]));
      const layoutsRestored = Object.entries(snapshot.structures ?? {}).map(([name, count]) => layouts.get(known.get(name))?.reset(count));
      let restored = 0;
      for (const [key, field] of editable(root)) {
        if (!Object.hasOwn(snapshot.fields, key)) continue;
        const value = snapshot.fields[key];
        if (typeof value === 'boolean') field.checked = value;
        else if (field.multiple) {
          if (!Array.isArray(value) || value.some(saved => ![...field.options].some(option => option.value === saved))) continue;
          for (const option of field.options) option.selected = value.includes(option.value);
        } else if (field.tagName !== 'SELECT' || [...field.options].some(option => option.value === value)) field.value = value;
        else continue;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        restored += 1;
      }
      if (restored === Object.keys(snapshot.fields).length && layoutsRestored.every(Boolean)) {
        remove(key);
        return 'complete';
      }
      attempted.add(key);
      return 'partial';
    },
    clear(account) {
      const prefix = draftPrefix + account + '.';
      const keys = new Set(memory.keys());
      try { for (let index = 0; index < sessionStorage.length; index += 1) keys.add(sessionStorage.key(index)); } catch {}
      for (const key of keys) if (key?.startsWith(prefix)) remove(key);
    },
  };
}
