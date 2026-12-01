import { clamp, lerp, lerpPalettes, rgba, samplePalette, smootherstep, smoothstep, traceRoundedRect } from './palette.js';
import { renderTrackFloor } from './track.js';
import { renderThumb } from './thumb.js';

function getPlasmaFocus(geom, p) {
  const arcDip = Math.sin(p * Math.PI);
  const { w, h, thumb } = geom;
  return {
    x: lerp(thumb * 0.44, w - thumb * 0.44, p),
    y: h * 0.50,
    arcDip
  };
}

function renderAura({ geom, auraCtx, isCompact }, lightMix, pal, breath, focus) {
  if (isCompact) return;
  const { boxW, boxH, auraW, auraH } = geom;
  const ctx = auraCtx;
  ctx.clearRect(0, 0, auraW, auraH);

  const ox = (auraW - boxW) * 0.5;
  const oy = (auraH - boxH) * 0.5;
  const fx = ox + focus.x + 1;
  const fy = oy + focus.y + 1;
  const lightDamp = lerp(1.0, 0.35, lightMix);
  const maxSafeR = Math.max(16, Math.min(fx, auraW - fx, fy, auraH - fy) - 2);

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';

  const softGrad = ctx.createRadialGradient(fx, fy, 2, fx, fy, maxSafeR);
  softGrad.addColorStop(0, rgba(pal.auraMid, 0.08 * breath * lightDamp));
  softGrad.addColorStop(0.52, rgba(pal.auraDeep, 0.03 * breath * lightDamp));
  softGrad.addColorStop(1, rgba(pal.auraDeep, 0));
  ctx.fillStyle = softGrad;
  ctx.fillRect(0, 0, auraW, auraH);
  ctx.restore();
}

function renderRim({ geom, rimCtx, isCompact }, lightMix, pal, breath, focus) {
  const { boxW, boxH, r, rimW, rimH, scale } = geom;
  const ctx = rimCtx;
  ctx.clearRect(0, 0, rimW, rimH);

  const ox = (rimW - boxW) * 0.5;
  const oy = (rimH - boxH) * 0.5;
  const fx = ox + focus.x + 1;
  const fy = oy + focus.y + 1;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  traceRoundedRect(ctx, ox + 0.5, oy + 0.5, boxW - 1, boxH - 1, r);

  // Continuous subtle base hairline border (zero flicker on backdrop-filter)
  ctx.strokeStyle = rgba(pal.rimHot, lerp(0.16, 0.56, lightMix));
  ctx.lineWidth = 1;
  ctx.stroke();

  // Single crisp specular edge glint strictly on the 1px bevel (zero wide halo bleed)
  const glintR = isCompact ? Math.max(16, boxH * 1.15) : Math.max(24, 78 * scale * breath);
  const glint = ctx.createRadialGradient(fx, fy, 1, fx, fy, glintR);
  glint.addColorStop(0, rgba([255, 255, 255], lerp(0.46, 0.58, lightMix) * breath));
  glint.addColorStop(0.55, rgba(pal.rimHot, lerp(0.24, 0.28, lightMix)));
  glint.addColorStop(1, rgba(pal.rimMid, 0));
  ctx.strokeStyle = glint;
  ctx.lineWidth = isCompact ? 1.05 : 1.3;
  ctx.stroke();

  ctx.restore();
}

const springStrength = 148;
const springDamping = 2 * Math.sqrt(springStrength);

export function createSwitchShader(view) {
  const { geom, isCompact, state, hover, thumbMover, thumbBody, slotEls } = view;
  // Pre-allocated fixed pool of micro-pixel meteor stardust sparks (zero GC allocation per frame)
  const emberCount = isCompact ? 14 : 28;
  const embers = Array.from({ length: emberCount }, () => ({
    x: 0, y: 0, vx: 0, vy: 0, size: 1.5, life: 0, maxLife: 0.5, phase: 0, bright: 1
  }));
  let emberCursor = 0;
  let emberAccum = 0;

  function spawnMeteorEmber(x, cy, h, dir, speedScale) {
    const e = embers[emberCursor];
    emberCursor = (emberCursor + 1) % emberCount;
    const spread = (Math.random() - 0.5) * 2; // -1..1
    // Concentrate more sparks near the meteor core, fewer near the outer coma
    const yOffset = Math.sign(spread) * Math.pow(Math.abs(spread), 1.35) * (h * 0.34);
    e.x = x - dir * (Math.random() * (isCompact ? 4 : 10));
    e.y = cy + yOffset;
    e.vx = -dir * (10 + Math.random() * 24) * (isCompact ? 0.5 : 1) * (0.6 + speedScale * 0.6);
    e.vy = yOffset * (0.18 + Math.random() * 0.25);
    e.size = isCompact ? (0.9 + Math.random() * 0.8) : (1.3 + Math.random() * 1.6);
    e.maxLife = 0.36 + Math.random() * 0.34;
    e.life = e.maxLife;
    e.phase = Math.random() * Math.PI * 2;
    e.bright = 0.55 + Math.random() * 0.45;
  }

  function positionThumb(p, pro) {
    const thumbX = p * geom.travel;
    thumbMover.style.transform = `translate3d(${thumbX.toFixed(3)}px, 0, 0)`;
    const tilted = !pro && (Math.abs(hover.rx) > 0.01 || Math.abs(hover.ry) > 0.01);
    thumbBody.style.transform = tilted
      ? `perspective(640px) rotateX(${hover.rx.toFixed(3)}deg) rotateY(${hover.ry.toFixed(3)}deg)`
      : 'none';
    if (pro) return;
    const thumbCenterNorm = (thumbX + geom.thumb * 0.5) / geom.w;
    for (let i = 0; i < slotEls.length; i++) {
      const distance = Math.abs(thumbCenterNorm - (i + 0.5) / 3);
      slotEls[i].style.opacity = smoothstep(0.11, 0.24, distance).toFixed(3);
    }
  }

  function render(p, timeSec, breath, fadeInfo, flow) {
    const pal = fadeInfo
      ? lerpPalettes(samplePalette(fadeInfo.fromP), samplePalette(fadeInfo.toP), fadeInfo.u)
      : samplePalette(p);
    const matP = fadeInfo ? lerp(fadeInfo.fromP, fadeInfo.toP, fadeInfo.u) : p;
    const lightMix = smoothstep(0.42, 0.96, matP);
    const focus = getPlasmaFocus(geom, p);
    const breathFade = fadeInfo ? breath * (1 - 0.10 * Math.sin(fadeInfo.u * Math.PI)) : breath;

    renderAura(view, lightMix, pal, breathFade, focus);
    renderTrackFloor(view, embers, p, state.trailP, lightMix, pal, breathFade, focus, timeSec);
    renderThumb(view, view.alpha, p, lightMix, pal, breathFade, timeSec, fadeInfo, flow);
    renderRim(view, lightMix, pal, breathFade, focus);
  }

  function paintStatic(pro, keepHover = false) {
    const p = state.isDragging ? clamp(state.p, 0, 1) : state.target;
    Object.assign(state, { p, trailP: p, prevP: p, vel: 0, flowEnergy: 0, fadeActive: false });
    if (keepHover) Object.assign(hover, { alpha: hover.targetAlpha, rx: hover.targetRx, ry: hover.targetRy });
    else Object.assign(hover, { alpha: 0, rx: 0, ry: 0, targetAlpha: 0, targetRx: 0, targetRy: 0 });
    for (const ember of embers) ember.life = 0;
    emberAccum = 0;
    positionThumb(p, pro);
    if (!pro && view.canPaint) render(p, 0, 1, null, null);
  }

  function step(dt, timeSec, breath) {
    if (!view.canPaint) {
      paintStatic(true);
      return false;
    }
    // 1. Step critically-damped liquid spring (clamped cleanly to [0, 1] so fast flicks never over-clip border)
    if (!state.isDragging) {
      const disp = state.target - state.p;
      const accel = disp * springStrength - state.vel * springDamping;
      state.vel += accel * dt;
      state.p += state.vel * dt;
      if (state.p < 0) { state.p = 0; state.vel = 0; }
      else if (state.p > 1) { state.p = 1; state.vel = 0; }
      if (Math.abs(disp) < 0.0002 && Math.abs(state.vel) < 0.0004) {
        state.p = state.target;
        state.vel = 0;
      }
    }

    // Smooth lagging meteor tail inside the track border (~0.6s silky afterglow)
    const trailRate = 1 - Math.exp(-3.6 * dt);
    state.trailP = lerp(state.trailP, clamp(state.p, 0, 1), trailRate);
    if (Math.abs(state.p - state.trailP) < 0.0005) state.trailP = clamp(state.p, 0, 1);

    // 2. Hover specular & 3D micro-tilt
    const hoverRate = 1 - Math.exp(-12 * dt);
    hover.alpha = lerp(hover.alpha, hover.targetAlpha, hoverRate);
    if (state.isDragging) {
      hover.rx = 0; hover.ry = 0;
    } else {
      hover.rx = lerp(hover.rx, hover.targetRx, hoverRate);
      hover.ry = lerp(hover.ry, hover.targetRy, hoverRate);
    }

    const pClamped = clamp(state.p, 0, 1);
    // 5. Quintic crossfade dissolve envelope (zero velocity/acceleration jump)
    let fadeInfo = null;
    if (state.fadeActive) {
      const fadeDuration = parseFloat(document.documentElement.dataset.dmFadeDuration) || 0.52;
      state.fadeProgress = Math.min(1, state.fadeProgress + dt / fadeDuration);
      if (state.fadeProgress >= 1) {
        state.fadeActive = false;
      } else {
        const u = smootherstep(0, 1, state.fadeProgress);
        fadeInfo = {
          fromP: state.fadeFromP,
          toP: state.fadeToP,
          u,
          outAlpha: Math.pow(1 - smoothstep(0.0, 0.62, u), 1.35),
          inAlpha: Math.pow(smoothstep(0.24, 1.0, u), 1.25)
        };
      }
    }

    // 6. Cohesive liquid-light sheen + meteor stardust emission
    const dp = state.p - state.prevP;
    state.prevP = state.p;
    if (Math.abs(dp) > 0.0003) state.flowDir = dp >= 0 ? 1 : -1;

    // Emit micro-pixel meteor sparks behind the moving thumb & step existing sparks
    const absDp = Math.abs(dp);
    if (absDp > 0.0012) {
      const speedScale = Math.min(1.5, (absDp / Math.max(dt, 0.008)) * 0.45);
      emberAccum += absDp * (isCompact ? 18 : 34);
      const emitX = pClamped * geom.travel + geom.thumb * 0.5 - state.flowDir * geom.thumb * 0.34;
      while (emberAccum >= 1) {
        emberAccum -= 1;
        spawnMeteorEmber(emitX, geom.h * 0.5, geom.h, state.flowDir, speedScale);
      }
    }
    const damp = Math.exp(-3.2 * dt);
    for (let i = 0; i < emberCount; i++) {
      const e = embers[i];
      if (e.life <= 0) continue;
      e.life -= dt;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      e.vx *= damp;
      e.vy *= damp;
    }

    const dragSpeed = state.isDragging ? Math.min(1, (absDp / Math.max(dt, 0.008)) * 0.55) : 0;
    const springSpeed = Math.min(1, Math.abs(state.vel) * 0.34);
    const targetEnergy = Math.max(dragSpeed, springSpeed);
    const envRate = targetEnergy > state.flowEnergy ? 1 - Math.exp(-14 * dt) : 1 - Math.exp(-4.2 * dt);
    state.flowEnergy = lerp(state.flowEnergy, targetEnergy, envRate);
    state.flowPhase += dt * (0.55 + state.flowEnergy * 3.6 + (fadeInfo ? 2.4 * Math.sin(fadeInfo.u * Math.PI) : 0)) * state.flowDir;

    let sweep = -99;
    let sheen = state.flowEnergy;
    if (fadeInfo) {
      // Single-pass directional silk light wave gliding cleanly from -0.45 -> 1.45
      const env = Math.sin(fadeInfo.u * Math.PI);
      sheen = Math.max(sheen, env);
      sweep = state.fadeDir >= 0
        ? lerp(-0.45, 1.45, fadeInfo.u)
        : lerp(1.45, -0.45, fadeInfo.u);
    } else if (state.flowEnergy > 0.015) {
      const raw = state.flowPhase * 0.50 + pClamped * 1.4;
      sweep = ((((raw % 2.2) + 2.2) % 2.2) - 0.6);
    }
    const flow = { energy: state.flowEnergy, sheen, phase: state.flowPhase, dir: state.flowDir, sweep };
    const moving = state.isDragging || state.fadeActive || Math.abs(state.target - state.p) > 0.0002 ||
      Math.abs(state.vel) > 0.0004 || Math.abs(state.p - state.trailP) > 0.006 ||
      state.flowEnergy > 0.018 || embers.some(ember => ember.life > 0.03) ||
      Math.abs(hover.alpha - hover.targetAlpha) > 0.008 ||
      Math.abs(hover.rx - hover.targetRx) > 0.025 || Math.abs(hover.ry - hover.targetRy) > 0.025;
    if (!moving && !hover.targetAlpha) {
      paintStatic(false);
      return false;
    }
    positionThumb(pClamped, false);
    render(pClamped, timeSec, breath, fadeInfo, flow);
    return moving;
  }

  return { paintStatic, step };
}
