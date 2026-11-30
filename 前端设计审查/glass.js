/* Budgeted refraction and segmented control motion. */
const StudioGlass = (() => {
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const opticsOff = matchMedia('(forced-colors: active), (prefers-reduced-transparency: reduce)');
  const key = 'fai.studio.motion';
  let preferred;
  try { preferred = localStorage.getItem(key); } catch { /* Storage can be disabled. */ }
  let moving;
  let layoutFrame = 0;
  let segmentPage = '';
  const segmentSelector = '.slideTabs,.medium,.modes,.tabs,.deskCategories,.filters,.formats,.hubTabs';
  const selectedSelector = 'button[aria-pressed="true"],button.sel,button[aria-current="page"]';
  const surfaces = ['.topline,.titlebar', '.rail,.sidebar', 'dialog[open]', '.composerShell'];
  const definitions = document.getElementById('glassFilters');
  const supportsLens = definitions && CSS.supports('backdrop-filter', 'url("#studio-lens")');
  const svgNS = 'http://www.w3.org/2000/svg';
  const lenses = new Map();
  const activeLenses = new Map();
  const previousThumbs = new Map();
  const activeAnimations = new Set();
  const observed = new Set();
  const business = () => root.dataset.style === 'pro';
  const enableLens = () => supportsLens && !business() && !root.hasAttribute('data-desktop-lite') && !opticsOff.matches;

  function syncMotion() {
    moving = preferred == null || preferred === 'on';
    root.dataset.motion = !moving ? 'off' : (preferred == null && reduced.matches ? 'reduced' : 'on');
    root.dataset.visible = document.hidden ? 'no' : 'yes';
    document.querySelectorAll('[data-motion-toggle]').forEach(button => {
      const label = moving ? '暂停动效' : '播放动效';
      button.title = label;
      button.setAttribute('aria-label', label);
      const text = button.querySelector('span');
      if (text) text.textContent = label;
    });
    if (!moving || reduced.matches || document.hidden || business()) {
      for (const animation of activeAnimations) animation.cancel();
    }
  }

  function moveThumb(target, previous, x, scale) {
    previous?.cancel();
    if (!moving || reduced.matches || document.hidden) return;
    const animation = target.animate([
      { transform: `translateX(${x}px) scaleX(${scale})` },
      { transform: 'none' },
    ], { id: 'studio-thumb', duration: 185, easing: 'cubic-bezier(.23, 1, .32, 1)' });
    activeAnimations.add(animation);
    animation.onfinish = animation.oncancel = () => activeAnimations.delete(animation);
  }

  function bucket(value, presets) {
    return presets.reduce((best, option) => Math.abs(value - option) < Math.abs(value - best) ? option : best);
  }

  function readLens(element) {
    const width = element.offsetWidth, height = element.offsetHeight;
    if (!width || !height) return null;
    const widthBucket = Math.ceil(width / 8) * 8, heightBucket = Math.ceil(height / 8) * 8;
    const css = getComputedStyle(element);
    if (css.visibility !== 'visible') return null;
    const radius = Math.min(bucket(parseFloat(css.borderTopLeftRadius) || 0, [0, 8, 12, 16, 20]), widthBucket / 2, heightBucket / 2);
    const blur = bucket(parseFloat(css.getPropertyValue('--glass-blur')) || 20, [12, 20, 28]);
    return { element, w: widthBucket, h: heightBucket, radius, blur, id: `refraction-${widthBucket}-${heightBucket}-${radius}-${blur}` };
  }

  function firstVisibleLens(selector) {
    for (const element of document.querySelectorAll(selector)) {
      const lens = readLens(element);
      if (lens) return lens;
    }
    return null;
  }

  function primitive(tag, values) {
    const node = document.createElementNS(svgNS, tag);
    for (const [name, value] of Object.entries(values)) node.setAttribute(name, value);
    return node;
  }

  // Red and green carry edge normals. Blue keeps the bevel sharp over the frosted centre.
  function createLens({ id, w, h, radius, blur }) {
    const entry = {};
    lenses.set(id, entry);
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 280 / Math.max(w, h), Math.sqrt(20000 / (w * h)));
    const mw = canvas.width = Math.max(1, Math.round(w * scale));
    const mh = canvas.height = Math.max(1, Math.round(h * scale));
    const context = canvas.getContext('2d');
    if (!context) return entry;
    const bevel = Math.max(5, Math.min(13, radius * .7));
    const map = context.createImageData(mw, mh);
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      const dx = (x + .5) * w / mw - w / 2, dy = (y + .5) * h / mh - h / 2;
      const qx = Math.abs(dx) - w / 2 + radius, qy = Math.abs(dy) - h / 2 + radius;
      const nx = Math.max(qx, 0), ny = Math.max(qy, 0), length = Math.hypot(nx, ny);
      const depth = radius - length - Math.min(Math.max(qx, qy), 0);
      const edge = Math.max(0, 1 - Math.max(0, depth) / bevel), bend = edge * edge;
      const i = (y * mw + x) * 4;
      map.data[i] = 128 - 118 * Math.sign(dx) * (length ? nx / length : Number(qx > qy)) * bend;
      map.data[i + 1] = 128 - 118 * Math.sign(dy) * (length ? ny / length : Number(qy >= qx)) * bend;
      map.data[i + 2] = 255 * bend * (3 - 2 * edge);
      map.data[i + 3] = 255;
    }
    context.putImageData(map, 0, 0);
    canvas.toBlob(blob => {
      if (!blob || lenses.get(id) !== entry || !enableLens()) return;
      const url = entry.url = URL.createObjectURL(blob);
      const filter = entry.filter = primitive('filter', {
        id, filterUnits: 'objectBoundingBox', primitiveUnits: 'objectBoundingBox', x: 0, y: 0, width: 1, height: 1,
        'color-interpolation-filters': 'sRGB',
      });
      filter.append(
        primitive('feImage', { href: url, preserveAspectRatio: 'none', width: 1, height: 1, result: 'normal' }),
        primitive('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: `${blur / w} ${blur / h}`, edgeMode: 'duplicate', result: 'frost' }),
        primitive('feDisplacementMap', { in: 'SourceGraphic', in2: 'normal', scale: 24 / Math.max(w, h), xChannelSelector: 'R', yChannelSelector: 'G', result: 'bent' }),
        primitive('feColorMatrix', { in: 'normal', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0', result: 'rim' }),
        primitive('feComposite', { in: 'bent', in2: 'rim', operator: 'in', result: 'bevel' }),
        primitive('feComposite', { in: 'bevel', in2: 'frost', operator: 'over' }),
      );
      schedule();
    });
    return entry;
  }

  function releaseLens(id, entry) {
    entry.filter?.remove();
    if (entry.url) URL.revokeObjectURL(entry.url);
    lenses.delete(id);
  }

  function updateLenses(targets) {
    const elements = new Set(targets.map(item => item.element));
    const liveIds = new Set(targets.map(item => item.id));
    function clearLens(element) {
      element.style.removeProperty('--edge-filter');
      element.style.removeProperty('--liquid-optics');
      element.style.removeProperty('--studio-refraction');
      activeLenses.delete(element);
    }
    for (const element of activeLenses.keys()) if (!elements.has(element)) clearLens(element);
    for (const target of targets) {
      const { element, id } = target;
      const entry = lenses.get(id) ?? createLens(target);
      // Recently used presets stay in memory across routes, with only active filters attached.
      lenses.delete(id);
      lenses.set(id, entry);
      if (!entry.filter) {
        if (activeLenses.has(element)) clearLens(element);
        continue;
      }
      if (!entry.filter.isConnected) definitions.append(entry.filter);
      if (activeLenses.get(element) !== id) {
        const value = `url("#${id}")`;
        element.style.setProperty('--edge-filter', value);
        element.style.setProperty('--liquid-optics', value + ' saturate(var(--glass-saturation, 1.2))');
        element.style.setProperty('--studio-refraction', value + ' saturate(var(--sat, 185%))');
        activeLenses.set(element, id);
      }
    }
    for (const [id, entry] of lenses) {
      if (liveIds.has(id)) continue;
      if (!enableLens() || lenses.size > 8) releaseLens(id, entry);
      else entry.filter?.remove();
    }
  }

  function prepareSegments() {
    const groupElements = document.querySelectorAll(segmentSelector);
    const page = location.pathname + '|' + location.hash + '|' + document.body.dataset.page;
    if (segmentPage !== page) previousThumbs.clear();
    segmentPage = page;
    const groups = [];
    groupElements.forEach((group, index) => {
      const selected = group.querySelector('button.sel');
      const button = selected ?? group.querySelector(selectedSelector);
      if (!button) return;
      group.classList.add('glass-segment');
      let thumb = group.querySelector('.glass-thumb');
      if (!thumb) {
        thumb = document.createElement('i');
        thumb.className = 'glass-thumb';
        thumb.setAttribute('aria-hidden', 'true');
        group.prepend(thumb);
      }
      groups.push({ group, index, button, thumb, selected });
    });
    return groups;
  }

  function readSegment(segment) {
    const { group, index, button, thumb } = segment;
    const now = { x: button.offsetLeft, y: button.offsetTop, w: button.offsetWidth, h: button.offsetHeight, name: button.textContent };
    const old = previousThumbs.get(index);
    const changed = old && (old.x !== now.x || old.y !== now.y || old.w !== now.w || old.name !== now.name);
    const previous = changed ? thumb.getAnimations().find(animation => animation.id === 'studio-thumb') : null;
    const inFlight = previous ? thumb.getBoundingClientRect() : null;
    const animate = changed && now.w && old.name !== now.name && old.y === now.y && !group.matches(':focus-within:has(:focus-visible)');
    return { ...segment, previous, now, animate,
      dx: animate ? (inFlight ? inFlight.left - button.getBoundingClientRect().left : old.x - now.x) : 0,
      scale: animate ? (inFlight?.width ?? old.w) / now.w : 1 };
  }

  function writeSegment({ group, index, thumb, selected, previous, now, animate, dx, scale }) {
    Object.assign(thumb.style, { left: now.x + 'px', top: now.y + 'px', width: now.w + 'px', height: now.h + 'px' });
    if (selected) group.querySelectorAll('button').forEach(option => option.setAttribute('aria-pressed', String(option === selected)));
    if (animate) moveThumb(thumb, previous, dx, scale);
    else previous?.cancel();
    previousThumbs.set(index, now);
  }

  function refresh() {
    const start = performance.now();
    const segments = business() ? [] : prepareSegments().map(readSegment);
    const targets = enableLens() ? surfaces.map(firstVisibleLens).filter(Boolean) : [];
    updateLenses(targets);
    segments.forEach(writeSegment);
    const sized = new Set([...segments.map(item => item.group), ...targets.map(item => item.element)]);
    for (const element of observed) if (!sized.has(element)) { observer.unobserve(element); observed.delete(element); }
    for (const element of sized) if (!observed.has(element)) { observed.add(element); observer.observe(element); }
    performance.clearMeasures('studio:glass-refresh');
    performance.measure('studio:glass-refresh', { start, end: performance.now() });
  }

  function schedule() {
    if (layoutFrame || document.hidden || business()) return;
    layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; refresh(); });
  }

  function syncStyle() {
    if (business()) {
      cancelAnimationFrame(layoutFrame);
      layoutFrame = 0;
      updateLenses([]);
      for (const element of observed) observer.unobserve(element);
      observed.clear();
      for (const animation of activeAnimations) animation.cancel();
      document.querySelectorAll('.glass-segment').forEach(group => {
        group.querySelector('.glass-thumb')?.remove();
        group.classList.remove('glass-segment');
      });
      previousThumbs.clear();
    } else schedule();
  }

  const observer = new ResizeObserver(schedule);
  new MutationObserver(schedule).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
  new MutationObserver(records => {
    if (records.some(({ attributeName, oldValue }) => oldValue !== root.getAttribute(attributeName))) syncStyle();
  }).observe(root, { attributeOldValue: true, attributeFilter: ['data-style', 'data-desktop-lite'] });
  window.addEventListener('resize', schedule);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(layoutFrame);
      layoutFrame = 0;
    }
    syncMotion();
    schedule();
  });
  opticsOff.addEventListener('change', schedule);
  reduced.addEventListener('change', () => {
    preferred = null;
    try { localStorage.removeItem(key); } catch {}
    syncMotion();
  });
  window.applyStudioMotion = setting => {
    preferred = setting === 'on' || setting === 'off' ? setting : null;
    syncMotion();
  };
  document.addEventListener('click', event => {
    if (!event.target.closest('[data-motion-toggle]')) return;
    preferred = moving ? 'off' : 'on';
    try { localStorage.setItem(key, preferred); } catch {}
    syncMotion();
    document.dispatchEvent(new CustomEvent('studio-motion', { detail: preferred }));
  });
  document.addEventListener('DOMContentLoaded', syncMotion, { once: true });
  syncMotion();
  schedule();
  return { schedule };
})();
