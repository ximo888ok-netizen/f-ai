import { clamp, lerp, PRESETS } from './palette.js';
import { ensureAudio, playGlassClick } from './audio.js';

export function bindMaterialInteraction({ track, thumbBody, geom, state, hover }, {
  getActiveIndex, applyPreset, animate, requestPaint, signal,
}) {
  track.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    ensureAudio();
    state.isDragging = true;
    state.fadeActive = false;
    state.dragMoved = false;
    state.pointerId = e.pointerId;
    state.startX = e.clientX;
    state.lastX = e.clientX;
    state.lastTime = performance.now();
    state.startP = clamp(state.p, 0, 1);
    state.vel = 0;
    state.flickVel = 0;
    hover.targetAlpha = hover.targetRx = hover.targetRy = hover.rx = hover.ry = 0;
    try { track.setPointerCapture(e.pointerId); } catch {}
    requestPaint();
  }, { signal });

  track.addEventListener('pointermove', e => {
    if (state.isDragging && e.pointerId === state.pointerId) {
      const dx = e.clientX - state.startX;
      if (Math.abs(dx) > 4) state.dragMoved = true;
      if (state.dragMoved) {
        const rawP = state.startP + dx / geom.travel;
        if (rawP < 0) state.p = Math.max(-0.035, rawP * 0.10);
        else if (rawP > 1) state.p = Math.min(1.035, 1 + (rawP - 1) * 0.10);
        else state.p = rawP;

        const now = performance.now();
        const dt = Math.max(now - state.lastTime, 4) / 1000;
        const instVel = ((e.clientX - state.lastX) / geom.travel) / dt;
        state.flickVel = lerp(state.flickVel, instVel, 0.42);
        state.lastX = e.clientX;
        state.lastTime = now;
        requestPaint();
      }
      return;
    }
    if (e.pointerType === 'mouse' && !state.isDragging && animate()) {
      const rect = thumbBody.getBoundingClientRect();
      const over = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
      if (over) {
        const nx = (e.clientX - rect.left) / rect.width;
        const ny = (e.clientY - rect.top) / rect.height;
        hover.x = nx * geom.thumb;
        hover.y = ny * geom.thumb;
        hover.targetAlpha = 1;
        hover.targetRy = (nx - 0.5) * 6.0;
        hover.targetRx = (0.5 - ny) * 6.0;
      } else {
        hover.targetAlpha = hover.targetRx = hover.targetRy = 0;
      }
      requestPaint();
    }
  }, { signal });

  function endDrag(e) {
    if (!state.isDragging || e.pointerId !== state.pointerId) return;
    state.isDragging = false;
    state.pointerId = null;
    try { if (track.hasPointerCapture(e.pointerId)) track.releasePointerCapture(e.pointerId); } catch {}
    if (!state.dragMoved) {
      const rect = track.getBoundingClientRect();
      const rel = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const idx = rel < 0.34 ? 0 : rel < 0.67 ? 1 : 2;
      applyPreset(idx, true);
    } else {
      const projected = clamp(state.p + state.flickVel * 0.085, 0, 1);
      const idx = projected < 0.25 ? 0 : projected < 0.75 ? 1 : 2;
      state.vel = clamp(state.flickVel * 0.32, -5, 5);
      const prevIdx = getActiveIndex();
      applyPreset(idx, true);
      if (prevIdx === idx && Math.abs(state.p - PRESETS[idx].p) > 0.16) playGlassClick(idx);
    }
    requestPaint();
  }

  function cancelDrag(e) {
    if (!state.isDragging || e.pointerId !== state.pointerId) return;
    state.isDragging = false;
    state.pointerId = null;
    state.vel = 0;
    requestPaint();
  }

  track.addEventListener('pointerup', endDrag, { signal });
  track.addEventListener('pointercancel', cancelDrag, { signal });
  track.addEventListener('lostpointercapture', cancelDrag, { signal });
  track.addEventListener('pointerleave', () => {
    if (!state.isDragging && hover.targetAlpha) {
      hover.targetAlpha = hover.targetRx = hover.targetRy = 0;
      requestPaint();
    }
  }, { signal });

  track.addEventListener('keydown', event => {
    const curr = getActiveIndex();
    const index = {
      ArrowRight: Math.min(2, curr + 1), ArrowDown: Math.min(2, curr + 1),
      ArrowLeft: Math.max(0, curr - 1), ArrowUp: Math.max(0, curr - 1),
      Home: 0, End: 2, ' ': (curr + 1) % 3, Enter: (curr + 1) % 3,
    }[event.key];
    if (!Number.isInteger(index)) return;
    event.preventDefault();
    applyPreset(index, true);
  }, { signal });

  track.addEventListener('click', event => {
    const slot = event.target.closest('[data-dm-material]');
    if (slot) applyPreset(Number(slot.dataset.idx), true);
  }, { signal });
}
