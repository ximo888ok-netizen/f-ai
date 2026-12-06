import { clamp, lerp, rgba, smoothstep, traceRoundedRect } from './palette.js';

function drawMeteorCone(ctx, xTail, xHead, cy, halfH) {
  const ctrlX = lerp(xTail, xHead, 0.58);
  ctx.beginPath();
  ctx.moveTo(xTail, cy);
  ctx.quadraticCurveTo(ctrlX, cy - halfH * 0.30, xHead, cy - halfH);
  ctx.lineTo(xHead, cy + halfH);
  ctx.quadraticCurveTo(ctrlX, cy + halfH * 0.30, xTail, cy);
  ctx.closePath();
}

export function renderTrackFloor({ geom, floorCtx, isCompact }, embers, p, trailP, lightMix, pal, breath, focus, timeSec) {
  const { w, h, thumb, travel, scale } = geom;
  const ctx = floorCtx;
  ctx.clearRect(0, 0, w, h);

  // 1. Smoothly crossfaded frosted track background
  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, rgba(pal.trackTop, pal.trackTop[3]));
  bgGrad.addColorStop(1, rgba(pal.trackBot, pal.trackBot[3]));
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // 2. Symmetrical soft ambient spill around the thumb
  const spillA = lerp(0.18, 0.13, lightMix) * breath;
  const spillGrad = ctx.createRadialGradient(focus.x, focus.y, 2, focus.x, focus.y, Math.max(24, 120 * scale));
  spillGrad.addColorStop(0, rgba(pal.auraMid, spillA));
  spillGrad.addColorStop(0.50, rgba(pal.auraDeep, spillA * 0.28));
  spillGrad.addColorStop(1, rgba(pal.auraDeep, 0));
  ctx.fillStyle = spillGrad;
  ctx.fillRect(0, 0, w, h);

  // 3. Shooting-star / meteor tapered light trail inside the track channel
  const cy = h * 0.5;
  const spanP = Math.abs(p - trailP);
  if (spanP > 0.002) {
    const wakeAlpha = smoothstep(0.002, 0.085, spanP) * lerp(1.0, 0.78, lightMix);
    const headCenter = p * travel + thumb * 0.5;
    const tailCenter = trailP * travel + thumb * 0.5;
    const dir = headCenter >= tailCenter ? 1 : -1;
    // Anchor meteor head just behind the thumb center, tapering to a needle tip at xTail
    const xHead = clamp(headCenter - dir * thumb * 0.10, 0, w);
    const xTail = clamp(tailCenter - dir * thumb * 0.42, 0, w);
    const wakeLen = Math.abs(xHead - xTail);

    if (wakeLen > 2) {
      ctx.save();

      // 3a. Outer meteor coma (wide tapered translucent aura cone)
      drawMeteorCone(ctx, xTail, xHead, cy, h * 0.40);
      const comaGrad = ctx.createLinearGradient(xTail, cy, xHead, cy);
      comaGrad.addColorStop(0, rgba(pal.glassScatter, 0));
      comaGrad.addColorStop(0.35, rgba(pal.glassScatter, 0.14 * wakeAlpha));
      comaGrad.addColorStop(0.75, rgba(pal.rimMid, 0.30 * wakeAlpha));
      comaGrad.addColorStop(1, rgba(pal.rimHot, 0.40 * wakeAlpha));
      ctx.fillStyle = comaGrad;
      ctx.fill();

      // 3b. Mid meteor plasma plume (sleeker, brighter tapered comet body)
      drawMeteorCone(ctx, lerp(xTail, xHead, 0.10), xHead, cy, h * 0.20);
      const plumeGrad = ctx.createLinearGradient(lerp(xTail, xHead, 0.10), cy, xHead, cy);
      plumeGrad.addColorStop(0, rgba(pal.rimMid, 0));
      plumeGrad.addColorStop(0.42, rgba(pal.rimMid, 0.28 * wakeAlpha));
      plumeGrad.addColorStop(0.80, rgba(pal.rimHot, 0.56 * wakeAlpha));
      plumeGrad.addColorStop(1, rgba([255, 255, 255], 0.68 * wakeAlpha));
      ctx.fillStyle = plumeGrad;
      ctx.fill();

      // 3c. Incandescent meteor spine core (razor needle converging to the tail tip)
      drawMeteorCone(ctx, lerp(xTail, xHead, 0.18), xHead, cy, Math.max(1.1, h * 0.055));
      const spineGrad = ctx.createLinearGradient(lerp(xTail, xHead, 0.18), cy, xHead, cy);
      spineGrad.addColorStop(0, rgba(pal.rimHot, 0));
      spineGrad.addColorStop(0.45, rgba(pal.rimHot, 0.48 * wakeAlpha));
      spineGrad.addColorStop(0.85, rgba([255, 255, 255], 0.88 * wakeAlpha));
      spineGrad.addColorStop(1, rgba([255, 255, 255], 0.96 * wakeAlpha));
      ctx.fillStyle = spineGrad;
      ctx.fill();

      // 3d. Twin delicate curved side slipstream filaments converging toward the meteor tip
      const filGrad = ctx.createLinearGradient(xTail, cy, xHead, cy);
      filGrad.addColorStop(0, rgba(pal.rimMid, 0));
      filGrad.addColorStop(0.45, rgba(pal.rimMid, 0.26 * wakeAlpha));
      filGrad.addColorStop(0.88, rgba(pal.rimHot, 0.52 * wakeAlpha));
      filGrad.addColorStop(1, rgba([255, 255, 255], 0.60 * wakeAlpha));
      ctx.strokeStyle = filGrad;
      ctx.lineWidth = isCompact ? 0.8 : 1.15;
      const ctrlX = lerp(xTail, xHead, 0.56);
      const sideY = h * 0.25;
      ctx.beginPath();
      ctx.moveTo(xTail, cy);
      ctx.quadraticCurveTo(ctrlX, cy - sideY * 0.34, xHead, cy - sideY);
      ctx.moveTo(xTail, cy);
      ctx.quadraticCurveTo(ctrlX, cy + sideY * 0.34, xHead, cy + sideY);
      ctx.stroke();

      // 3e. Restrained inner top & bottom channel wall refraction echo
      const wallGrad = ctx.createLinearGradient(xTail, 0, xHead, 0);
      wallGrad.addColorStop(0, rgba(pal.rimMid, 0));
      wallGrad.addColorStop(0.55, rgba(pal.rimMid, 0.20 * wakeAlpha));
      wallGrad.addColorStop(1, rgba(pal.rimHot, 0.48 * wakeAlpha));
      ctx.strokeStyle = wallGrad;
      ctx.lineWidth = isCompact ? 0.9 : 1.25;
      ctx.beginPath();
      ctx.moveTo(xTail, 0.8);
      ctx.lineTo(xHead, 0.8);
      ctx.moveTo(xTail, h - 0.8);
      ctx.lineTo(xHead, h - 0.8);
      ctx.stroke();

      ctx.restore();
    }
  }

  // 4. Micro-pixel stardust embers shed behind the meteor (unified with dot-matrix LED DNA, continuous tint!)
  const emberRgb = [
    Math.round(lerp(pal.rimHot[0], pal.ledAlt[0], lightMix)),
    Math.round(lerp(pal.rimHot[1], pal.ledAlt[1], lightMix)),
    Math.round(lerp(pal.rimHot[2], pal.ledAlt[2], lightMix))
  ];
  const emberCoreRgb = [
    Math.round(lerp(255, pal.ledCore[0], lightMix)),
    Math.round(lerp(255, pal.ledCore[1], lightMix)),
    Math.round(lerp(255, pal.ledCore[2], lightMix))
  ];
  for (let i = 0; i < embers.length; i++) {
    const e = embers[i];
    if (e.life <= 0) continue;
    const norm = e.life / e.maxLife; // 1 -> 0
    const fade = norm * norm; // silky quadratic fade-out
    const twinkle = 0.72 + 0.28 * Math.sin(timeSec * 14 + e.phase);
    const alpha = fade * twinkle * e.bright * lerp(0.92, 0.62, lightMix);
    if (alpha < 0.015) continue;

    // Soft micro-halo on hero mode
    if (!isCompact && e.size > 1.5) {
      const hr = e.size * 2.6;
      const hg = ctx.createRadialGradient(e.x, e.y, 0.2, e.x, e.y, hr);
      hg.addColorStop(0, rgba(emberRgb, alpha * 0.48));
      hg.addColorStop(1, rgba(emberRgb, 0));
      ctx.fillStyle = hg;
      ctx.fillRect(e.x - hr, e.y - hr, hr * 2, hr * 2);
    }

    // Crisp rounded micro-pixel square
    const s = e.size * (0.55 + 0.45 * norm);
    const hs = s * 0.5;
    ctx.fillStyle = rgba(emberCoreRgb, alpha);
    if (s >= 1.4) {
      traceRoundedRect(ctx, e.x - hs, e.y - hs, s, s, s * 0.24);
      ctx.fill();
    } else {
      ctx.fillRect(e.x - hs, e.y - hs, s, s);
    }
  }

  // 5. Subtle symmetrical top & bottom recessed inner channel vignette
  const edgeH = Math.max(2, h * 0.08);
  const shadeA = lerp(0.24, 0.10, lightMix);
  const topShadow = ctx.createLinearGradient(0, 0, 0, edgeH);
  topShadow.addColorStop(0, `rgba(0,0,0,${shadeA.toFixed(4)})`);
  topShadow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topShadow;
  ctx.fillRect(0, 0, w, edgeH);

  const botShadow = ctx.createLinearGradient(0, h, 0, h - edgeH);
  botShadow.addColorStop(0, `rgba(0,0,0,${shadeA.toFixed(4)})`);
  botShadow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = botShadow;
  ctx.fillRect(0, h - edgeH, w, edgeH);
}
