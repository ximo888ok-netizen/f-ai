import { PRESETS, clamp } from './palette.js';
import { soundEnabled } from './audio.js';
import { bindMaterialInteraction } from './interaction.js';
import { createSwitchShader } from './shader.js';

let nextRadioGroup = 0;
const maximumSettleMs = 1900;

export function createSwitchInstance(host, controls) {
  const { getActiveIndex, animate, proStyle, toggleSound, enqueue } = controls;
  const isCompact = host.classList.contains('head-themes') || host.classList.contains('glass-presets');
  const variantClass = isCompact ? 'dm-compact' : 'dm-hero';
  const radioGroupId = 'dm-material-' + ++nextRadioGroup;

  const wrap = document.createElement('div');
  wrap.className = `dm-switch-wrap ${variantClass}`;

  const stage = document.createElement('div');
  stage.className = 'dm-switch-stage';

  const auraCanvas = document.createElement('canvas');
  auraCanvas.className = 'dm-aura-canvas';
  auraCanvas.setAttribute('aria-hidden', 'true');

  const track = document.createElement('div');
  track.className = 'dm-track';
  track.setAttribute('role', 'radiogroup');
  track.setAttribute('aria-label', '界面材质');
  track.tabIndex = 0;

  const floorCanvas = document.createElement('canvas');
  floorCanvas.className = 'dm-floor-canvas';
  floorCanvas.setAttribute('aria-hidden', 'true');

  const slots = document.createElement('div');
  slots.className = 'dm-slots';
  slots.innerHTML = PRESETS.map((pr, idx) =>
    `<span class="dm-slot-btn" id="${radioGroupId}-${idx}" role="radio" aria-checked="false" aria-label="${pr.name}" data-dm-material="${pr.key}" data-idx="${idx}">${isCompact ? pr.label : pr.name.slice(0, 2)}</span>`
  ).join('');
  const slotEls = Array.from(slots.querySelectorAll('.dm-slot-btn'));

  const thumbMover = document.createElement('div');
  thumbMover.className = 'dm-thumb-mover';
  const thumbBody = document.createElement('div');
  thumbBody.className = 'dm-thumb-body';
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.className = 'dm-thumb-canvas';
  thumbCanvas.setAttribute('aria-hidden', 'true');
  thumbBody.append(thumbCanvas);
  thumbMover.append(thumbBody);

  const rimCanvas = document.createElement('canvas');
  rimCanvas.className = 'dm-rim-canvas';
  rimCanvas.setAttribute('aria-hidden', 'true');

  track.append(floorCanvas, slots, thumbMover);
  stage.append(auraCanvas, track, rimCanvas);
  wrap.append(stage);

  let soundBtn = null;
  let stateLabel = null;
  if (!isCompact) {
    const meta = document.createElement('div');
    meta.className = 'dm-hero-meta';
    stateLabel = document.createElement('span');
    soundBtn = document.createElement('button');
    soundBtn.type = 'button';
    soundBtn.className = 'dm-sound-btn';
    soundBtn.textContent = soundEnabled ? '触觉音效 开' : '触觉音效 关';
    soundBtn.onclick = e => {
      e.stopPropagation();
      toggleSound();
    };
    meta.append(stateLabel, soundBtn);
    wrap.append(meta);
  }

  host.replaceChildren(wrap);

  const geom = {
    w: 0, h: 0, boxW: 0, boxH: 0, r: 0, thumb: 0, thumbR: 0, travel: 1,
    auraW: 0, auraH: 0, rimW: 0, rimH: 0, scale: 1,
  };
  const initIdx = getActiveIndex();
  const state = {
    p: PRESETS[initIdx].p,
    prevP: PRESETS[initIdx].p,
    trailP: PRESETS[initIdx].p,
    target: PRESETS[initIdx].p,
    vel: 0,
    flowEnergy: 0,
    flowPhase: 0.8,
    flowDir: 1,
    fadeActive: false,
    fadeFromP: PRESETS[initIdx].p,
    fadeToP: PRESETS[initIdx].p,
    fadeProgress: 1,
    fadeDir: 1,
    isDragging: false,
    dragMoved: false,
    pointerId: null,
    startX: 0,
    startP: 0,
    lastX: 0,
    lastTime: 0,
    flickVel: 0
  };

  const hover = { x: 0, y: 0, alpha: 0, targetAlpha: 0, rx: 0, ry: 0, targetRx: 0, targetRy: 0 };
  const view = { isCompact, track, thumbMover, thumbBody, geom, state, hover, slotEls, alpha: controls.glassAlpha() };
  const shader = createSwitchShader(view);
  const abort = new AbortController();
  let canvasKey = '';
  let settleBy = 0;

  function measureAndSize(pro) {
    const w = track.clientWidth, h = track.clientHeight;
    if (!w || !h) {
      geom.w = 0;
      view.canPaint = false;
      return false;
    }
    const boxW = track.offsetWidth, boxH = track.offsetHeight;
    const r = parseFloat(getComputedStyle(stage).getPropertyValue('--dm-r')) || (isCompact ? 13 : 30);
    const thumb = h, thumbR = Math.max(2, r - 1);
    const auraW = boxW + (isCompact ? 0 : 48), auraH = boxH + (isCompact ? 0 : 40);
    const rimPad = isCompact ? 8 : 16, rimW = boxW + rimPad, rimH = boxH + rimPad;
    const dpr = window.devicePixelRatio || 1;
    const key = [w, h, boxW, boxH, r, dpr, pro].join(':');
    if (geom.w && canvasKey === key) return false;
    canvasKey = key;
    Object.assign(geom, { w, h, boxW, boxH, r, thumb, thumbR,
      travel: Math.max(1, w - thumb), auraW, auraH, rimW, rimH, scale: h / 150 });
    thumbMover.style.width = `${thumb}px`;

    view.canPaint = !pro;
    if (!pro) {
      const softDpr = Math.min(dpr, 1.5), sharpDpr = Math.min(dpr, 2);
      for (const [name, canvas, width, height, scale] of [
        ['auraCtx', auraCanvas, auraW, auraH, softDpr], ['floorCtx', floorCanvas, w, h, softDpr],
        ['thumbCtx', thumbCanvas, thumb, thumb, sharpDpr], ['rimCtx', rimCanvas, rimW, rimH, sharpDpr],
      ]) {
        const context = view[name] ??= canvas.getContext('2d', { alpha: true });
        if (!context) {
          view.canPaint = false;
          break;
        }
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        context.setTransform(scale, 0, 0, scale, 0, 0);
      }
    }
    return true;
  }

  function requestPaint() {
    if (geom.w && !document.hidden) {
      if (animate() && view.canPaint) {
        settleBy = performance.now() + maximumSettleMs;
        enqueue(instance);
      } else shader.paintStatic(proStyle() || !view.canPaint);
    }
  }

  function syncTarget(nextP) {
    if (state.target === nextP) return;
    if (animate() && document.documentElement.dataset.dmTransition !== 'morph') {
      state.fadeFromP = clamp(state.p, 0, 1);
      state.fadeToP = nextP;
      state.fadeProgress = 0;
      state.fadeActive = true;
      state.fadeDir = nextP >= state.fadeFromP ? 1 : -1;
    }
    state.target = nextP;
    syncSelection();
    requestPaint();
  }

  function syncSelection() {
    const index = state.target < 0.25 ? 0 : state.target < 0.75 ? 1 : 2;
    slotEls.forEach((slot, i) => slot.setAttribute('aria-checked', String(i === index)));
    track.setAttribute('aria-activedescendant', slotEls[index].id);
    if (stateLabel) stateLabel.textContent = '当前材质：' + PRESETS[index].name;
  }

  const ro = new ResizeObserver(() => {
    if (measureAndSize(proStyle()) && !document.hidden) shader.paintStatic(proStyle());
  });
  const instance = {
    syncTarget,
    updateSoundBtn() {
      if (soundBtn) soundBtn.textContent = soundEnabled ? '触觉音效 开' : '触觉音效 关';
    },
    syncDisplay() {
      state.isDragging = false;
      state.pointerId = null;
      view.alpha = controls.glassAlpha();
      measureAndSize(proStyle());
      if (geom.w && !document.hidden) shader.paintStatic(proStyle());
    },
    syncAlpha() {
      view.alpha = controls.glassAlpha();
      requestPaint();
    },
    step(dt, timeSec, breath) {
      if (!geom.w) return false;
      if (!state.isDragging && timeSec * 1000 >= settleBy) {
        shader.paintStatic(false, true);
        return false;
      }
      return shader.step(dt, timeSec, breath);
    },
    dispose() {
      ro.disconnect();
      abort.abort();
    },
  };
  syncSelection();
  instance.syncDisplay();
  ro.observe(stage);
  bindMaterialInteraction(view, { ...controls, requestPaint, signal: abort.signal });
  return instance;
}
