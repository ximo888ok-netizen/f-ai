import { clamp, lerp, rgba, traceRoundedRect } from './palette.js';
import { getFrostGrain } from './matrix.js';
import { renderDotMatrix } from './leds.js';

export function renderThumb({ geom, thumbCtx, isCompact, hover }, cachedGlassAlpha, p, lightMix, pal, breath, timeSec, fadeInfo, flow) {
  const { thumb: T, thumbR: R, scale } = geom;
  const ctx = thumbCtx;
  ctx.clearRect(0, 0, T, T);

  const litX = lerp(T * 0.12, T * 0.88, p);
  const litY = T * 0.50;
  const sideX = lerp(0, T, p);
  const sheen = flow ? flow.sheen : 0;
  const flowPh = flow ? flow.phase : timeSec * 0.7;

  const aTop = clamp(cachedGlassAlpha * 0.72 + 0.42, 0.52, 0.94);
  const aMid = clamp(cachedGlassAlpha * 0.72 + 0.46, 0.56, 0.96);
  const aBot = clamp(cachedGlassAlpha * 0.72 + 0.50, 0.60, 0.98);

  ctx.save();
  traceRoundedRect(ctx, 0, 0, T, T, R);
  ctx.clip();

  // Layer 1: Translucent frosted-glass base body
  const baseGrad = ctx.createLinearGradient(lerp(0, T, p), 0, lerp(T, 0, p), T);
  baseGrad.addColorStop(0, rgba(pal.glassTop, aTop));
  baseGrad.addColorStop(0.50, rgba(pal.glassMid, aMid));
  baseGrad.addColorStop(1, rgba(pal.glassBot, aBot));
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, T, T);

  // Layer 2: Symmetrical deep frosted subsurface scattering
  const deepScatter = ctx.createRadialGradient(litX, litY, 2, litX, litY, T * 0.88);
  deepScatter.addColorStop(0, rgba(pal.glassHot, lerp(0.56, 0.46, lightMix) * breath));
  deepScatter.addColorStop(0.35, rgba(pal.glassScatter, lerp(0.36, 0.26, lightMix) * breath));
  deepScatter.addColorStop(0.70, rgba(pal.glassScatter, 0.11 * breath));
  deepScatter.addColorStop(1, rgba(pal.glassScatter, 0));
  ctx.fillStyle = deepScatter;
  ctx.fillRect(0, 0, T, T);

  // Layer 2.5: Internal liquid-light dual fluid pools + dedicated silky diagonal sweep
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const fluidAmp = lerp(0.30, 0.22, lightMix) + sheen * lerp(0.52, 0.36, lightMix);

  const fx1 = T * (0.50 + 0.30 * Math.cos(flowPh));
  const fy1 = T * (0.50 + 0.26 * Math.sin(flowPh * 1.15));
  const fGrad1 = ctx.createRadialGradient(fx1, fy1, 1, fx1, fy1, T * 0.66);
  fGrad1.addColorStop(0, rgba(pal.rimHot, 0.40 * fluidAmp));
  fGrad1.addColorStop(0.42, rgba(pal.rimMid, 0.18 * fluidAmp));
  fGrad1.addColorStop(1, rgba(pal.glassScatter, 0));
  ctx.fillStyle = fGrad1;
  ctx.fillRect(0, 0, T, T);

  const fx2 = T * (0.50 - 0.28 * Math.sin(flowPh * 0.82));
  const fy2 = T * (0.50 + 0.24 * Math.cos(flowPh * 0.90));
  const fGrad2 = ctx.createRadialGradient(fx2, fy2, 1, fx2, fy2, T * 0.56);
  fGrad2.addColorStop(0, rgba(pal.glassHot, 0.32 * fluidAmp));
  fGrad2.addColorStop(0.50, rgba(pal.auraMid, 0.14 * fluidAmp));
  fGrad2.addColorStop(1, rgba(pal.glassScatter, 0));
  ctx.fillStyle = fGrad2;
  ctx.fillRect(0, 0, T, T);

  // Single-pass silky diagonal liquid-light refraction wave during transitions / drags
  if (flow && flow.sweep > -1.4 && sheen > 0.008) {
    const sweepCenter = flow.sweep * T;
    const bandHalf = T * 0.52;
    const sx0 = sweepCenter - bandHalf;
    const sy0 = -T * 0.18;
    const sx1 = sweepCenter + bandHalf;
    const sy1 = T * 1.18;
    const sa = sheen * lerp(0.68, 0.52, lightMix);
    const sweepGrad = ctx.createLinearGradient(sx0, sy0, sx1, sy1);
    sweepGrad.addColorStop(0, rgba(pal.glassScatter, 0));
    sweepGrad.addColorStop(0.24, rgba(pal.glassScatter, 0.16 * sa));
    sweepGrad.addColorStop(0.44, rgba(pal.rimMid, 0.38 * sa));
    sweepGrad.addColorStop(0.50, rgba([255, 255, 255], 0.78 * sa));
    sweepGrad.addColorStop(0.56, rgba(pal.rimMid, 0.36 * sa));
    sweepGrad.addColorStop(0.76, rgba(pal.glassScatter, 0.14 * sa));
    sweepGrad.addColorStop(1, rgba(pal.glassScatter, 0));
    ctx.fillStyle = sweepGrad;
    ctx.fillRect(0, 0, T, T);
  }
  ctx.restore();

  // Layer 3: Soft milky caustic edge sheen + balanced subtle top/bottom glass reflection
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const hotCaustic = ctx.createRadialGradient(sideX, T * 0.50, 1, sideX, T * 0.50, T * 0.58);
  hotCaustic.addColorStop(0, rgba(pal.glassHot, lerp(0.48, 0.38, lightMix) * breath));
  hotCaustic.addColorStop(0.45, rgba(pal.glassScatter, 0.18 * breath));
  hotCaustic.addColorStop(1, rgba(pal.glassScatter, 0));
  ctx.fillStyle = hotCaustic;
  ctx.fillRect(0, 0, T, T);

  const topSheen = ctx.createLinearGradient(0, 0, 0, T * 0.36);
  topSheen.addColorStop(0, `rgba(255, 255, 255, ${lerp(0.11, 0.24, lightMix).toFixed(4)})`);
  topSheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = topSheen;
  ctx.fillRect(0, 0, T, T * 0.38);
  ctx.restore();

  // Layer 4: Inner glass slab caustic bevel (continuous, zero blend pop)
  ctx.save();
  const inset = Math.max(1.2, 2.2 * scale);
  traceRoundedRect(ctx, inset, inset, T - inset * 2, T - inset * 2, Math.max(2, R - inset));
  const innerBevelGrad = ctx.createRadialGradient(litX, litY, 2, litX, litY, T * 0.78);
  innerBevelGrad.addColorStop(0, rgba(pal.glassHot, lerp(0.50, 0.58, lightMix) * breath));
  innerBevelGrad.addColorStop(0.55, rgba(pal.glassScatter, 0.20 * breath));
  innerBevelGrad.addColorStop(1, rgba(pal.glassScatter, 0));
  ctx.strokeStyle = innerBevelGrad;
  ctx.lineWidth = Math.max(1.4, 4.2 * scale);
  ctx.stroke();
  ctx.restore();

  // Layer 5: Static procedural bead-blasted frost grain texture
  ctx.save();
  ctx.globalAlpha = 0.045;
  ctx.globalCompositeOperation = 'overlay';
  ctx.drawImage(getFrostGrain(), 0, 0, T, T);
  ctx.restore();

  // Layer 6: Pointer-tracking hover specular sheen
  if (hover.alpha > 0.005) {
    const sp = ctx.createRadialGradient(hover.x, hover.y, 1, hover.x, hover.y, T * 0.54);
    sp.addColorStop(0, `rgba(255, 255, 255, ${(0.18 * hover.alpha).toFixed(4)})`);
    sp.addColorStop(0.5, `rgba(255, 255, 255, ${(0.04 * hover.alpha).toFixed(4)})`);
    sp.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sp;
    ctx.fillRect(0, 0, T, T);
  }

  // Layer 7: HiDPI Dot-Matrix LED Display (crossfade + liquid shimmer coupling)
  renderDotMatrix(isCompact, ctx, T, p, lightMix, pal, timeSec, fadeInfo, flow);

  // Layer 8: Ultra-fine hairline glass rim bevel + traveling liquid rim flow
  traceRoundedRect(ctx, 0.65, 0.65, T - 1.3, T - 1.3, Math.max(2, R - 0.65));
  const baseRimGrad = ctx.createLinearGradient(0, 0, T, T);
  baseRimGrad.addColorStop(0, `rgba(255, 255, 255, ${pal.rimBaseTop.toFixed(3)})`);
  baseRimGrad.addColorStop(0.5, `rgba(255, 255, 255, ${pal.rimBaseMid.toFixed(3)})`);
  baseRimGrad.addColorStop(1, `rgba(255, 255, 255, ${pal.rimBaseBot.toFixed(3)})`);
  ctx.strokeStyle = baseRimGrad;
  ctx.lineWidth = isCompact ? 1.0 : 1.15;
  ctx.stroke();

  const litRimGrad = ctx.createRadialGradient(litX, litY, 2, litX, litY, T * 0.80);
  litRimGrad.addColorStop(0, rgba([255, 255, 255], 0.92));
  litRimGrad.addColorStop(0.46, rgba(pal.glassRim, 0.66));
  litRimGrad.addColorStop(0.82, rgba(pal.glassScatter, 0.20));
  litRimGrad.addColorStop(1, rgba(pal.glassScatter, 0));
  ctx.strokeStyle = litRimGrad;
  ctx.lineWidth = isCompact ? 1.2 : 1.55;
  ctx.stroke();

  // Traveling liquid-light highlight orbiting smoothly along the inner edge
  const rimOrbX = T * 0.5 + Math.cos(flowPh * 1.4) * (T * 0.48);
  const rimOrbY = T * 0.5 + Math.sin(flowPh * 1.4) * (T * 0.48);
  const rimFlowAlpha = 0.24 + 0.72 * sheen;
  const flowRimGrad = ctx.createRadialGradient(rimOrbX, rimOrbY, 1, rimOrbX, rimOrbY, T * 0.58);
  flowRimGrad.addColorStop(0, rgba([255, 255, 255], rimFlowAlpha));
  flowRimGrad.addColorStop(0.45, rgba(pal.rimMid, rimFlowAlpha * 0.52));
  flowRimGrad.addColorStop(1, rgba(pal.rimOuter, 0));
  ctx.strokeStyle = flowRimGrad;
  ctx.lineWidth = isCompact ? 1.35 : 1.9;
  ctx.stroke();

  ctx.restore();
}
