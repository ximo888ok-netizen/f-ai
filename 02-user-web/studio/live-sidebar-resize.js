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

export function bindWidthDrag(resizer, {getWidth, apply, commit, setDragging, reset, direction = 1, signal}) {
  const options = {signal};
  let pointer = null;
  let startX, startWidth;

  resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointer !== null) return;
    event.preventDefault();
    pointer = event.pointerId;
    startX = event.clientX;
    startWidth = getWidth();
    resizer.focus({preventScroll:true});
    resizer.setPointerCapture(pointer);
    resizer.classList.add('is-dragging');
    setDragging(true);
  }, options);
  resizer.addEventListener('pointermove', event => {
    if (event.pointerId === pointer) apply(startWidth + (event.clientX - startX) * direction);
  }, options);

  function stop(event) {
    if (pointer === null || (event && event.pointerId !== pointer)) return;
    const id = pointer;
    pointer = null;
    if (resizer.hasPointerCapture(id)) resizer.releasePointerCapture(id);
    resizer.classList.remove('is-dragging');
    setDragging(false);
    commit();
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) resizer.addEventListener(name, stop, options);
  signal?.addEventListener('abort', () => stop(), {once:true});
  resizer.addEventListener('dblclick', reset, options);
  resizer.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const offset = event.key === 'ArrowLeft' ? -12 : 12;
    apply(getWidth() + offset * direction);
    commit();
  }, options);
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
    bindWidthDrag(resizer, {
      getWidth: () => sidebar.getBoundingClientRect().width || width,
      apply,
      commit: () => saveWidth(width),
      setDragging: active => document.body.toggleAttribute('data-resizing-sidebar', active),
      reset() {
        apply(DEFAULT_WIDTH);
        saveWidth(DEFAULT_WIDTH);
      },
    });
  }

  return visible => {
    if (resizer) resizer.hidden = !visible;
  };
}
