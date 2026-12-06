export function bindStudioNotifications(container) {
  const pending = [];
  const visible = new Map();

  function showNext() {
    while (pending.length && visible.size < 2) {
      const { message, level } = pending.shift();
      const error = level === 'error';
      const row = document.createElement('div');
      row.className = 'studio-notification';
      row.dataset.level = level;
      const text = document.createElement('p');
      text.setAttribute('role', error ? 'alert' : 'status');
      text.setAttribute('aria-live', error ? 'assertive' : 'polite');
      row.append(text);
      const dismiss = () => {
        clearTimeout(visible.get(row));
        visible.delete(row);
        row.remove();
        showNext();
      };
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', '关闭提示');
      button.textContent = '×';
      button.addEventListener('click', dismiss);
      row.append(button);
      container.append(row);
      text.textContent = message;
      const delay = level === 'success' ? 2400 : 4000;
      visible.set(row, error || Array.from(message).length > 40 ? undefined : setTimeout(dismiss, delay));
    }
  }

  return {
    notify(message, level = 'info') {
      if (!message || pending.some(item => item.message === message) ||
          [...visible.keys()].some(row => row.firstElementChild.textContent === message)) return;
      pending.push({ message, level });
      showNext();
    },
    clearErrors() {
      for (let i = pending.length - 1; i >= 0; i -= 1) {
        if (pending[i].level === 'error') pending.splice(i, 1);
      }
      for (const row of visible.keys()) {
        if (row.dataset.level !== 'error') continue;
        visible.delete(row);
        row.remove();
      }
      showNext();
    },
  };
}
