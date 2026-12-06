const STORAGE_KEY = 'fai.studio.sidebarWidth.v1';
const DEFAULT_WIDTH = 256;
const MIN_WIDTH = 220;
const MAX_WIDTH = 400;

const clampWidth = px => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(px)));

function readStoredWidth() {
  try {
    const raw = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(raw) && raw >= MIN_WIDTH ? clampWidth(raw) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function saveWidth(px) {
  try {
    localStorage.setItem(STORAGE_KEY, String(clampWidth(px)));
  } catch {
    /* Ignore private storage failures */
  }
}

export function bindSidebarResize(sidebar, resizer) {
  let width = readStoredWidth();
  const apply = px => {
    width = clampWidth(px);
    document.documentElement.style.setProperty('--sidebar-width', width + 'px');
    resizer?.setAttribute('aria-valuenow', String(width));
  };
  apply(width);

  if (sidebar && resizer) {
    resizer.setAttribute('aria-valuemin', String(MIN_WIDTH));
    resizer.setAttribute('aria-valuemax', String(MAX_WIDTH));
    let dragging = false;
    let startX = 0;
    let startWidth = width;

    resizer.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      startX = event.clientX;
      startWidth = sidebar.getBoundingClientRect().width || width;
      document.body.dataset.resizingSidebar = 'true';
      resizer.classList.add('is-dragging');
      resizer.setPointerCapture(event.pointerId);
    });

    resizer.addEventListener('pointermove', event => {
      if (!dragging) return;
      apply(startWidth + (event.clientX - startX));
    });

    const endDrag = event => {
      if (!dragging) return;
      dragging = false;
      delete document.body.dataset.resizingSidebar;
      resizer.classList.remove('is-dragging');
      if (resizer.hasPointerCapture?.(event.pointerId)) {
        resizer.releasePointerCapture(event.pointerId);
      }
      saveWidth(width);
    };
    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);

    resizer.addEventListener('dblclick', () => {
      apply(DEFAULT_WIDTH);
      saveWidth(DEFAULT_WIDTH);
    });

    resizer.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        apply(width - 12);
        saveWidth(width);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        apply(width + 12);
        saveWidth(width);
      }
    });
  }

  return visible => {
    if (resizer) resizer.hidden = !visible;
  };
}
