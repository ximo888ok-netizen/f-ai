import { clamp, lerp, rgba, smoothstep, traceRoundedRect } from './palette.js';
import { getDotCells, getLedSprites } from './matrix.js';

function evalStateLum(pv, nLum, gLum, dLum, delay) {
  if (pv <= 0.5) {
    return lerp(nLum, gLum, smoothstep(delay, delay + 0.56, pv * 2));
  }
  return lerp(gLum, dLum, smoothstep(delay, delay + 0.56, (pv - 0.5) * 2));
}

function drawBloomForP(ctx, pv, bx, by, bloomSize, alpha) {
  if (alpha <= 0.004) return;
  const { blackLedSprite, grayLedSprite, whiteLedSprite } = getLedSprites();
  if (pv <= 0.5) {
    const blend = pv * 2;
    if (blend < 0.98) { ctx.globalAlpha = alpha * (1 - blend); ctx.drawImage(blackLedSprite, bx, by, bloomSize, bloomSize); }
    if (blend > 0.02) { ctx.globalAlpha = alpha * blend; ctx.drawImage(grayLedSprite, bx, by, bloomSize, bloomSize); }
  } else {
    const blend = (pv - 0.5) * 2;
    if (blend < 0.98) { ctx.globalAlpha = alpha * (1 - blend); ctx.drawImage(grayLedSprite, bx, by, bloomSize, bloomSize); }
    if (blend > 0.02) { ctx.globalAlpha = alpha * blend; ctx.drawImage(whiteLedSprite, bx, by, bloomSize, bloomSize); }
  }
}

export function renderDotMatrix(isCompact, ctx, T, p, lightMix, pal, timeSec, fadeInfo, flow) {
  const gridSize = isCompact ? 9 : 17;
  const cells = getDotCells(gridSize);
  const spanRatio = isCompact ? 0.64 : 0.54;
  const span = T * spanRatio;
  const step = span / gridSize;
  const pixelSize = step * 0.73;
  const origin = (T - ((gridSize - 1) * step + pixelSize)) * 0.5;
  const sheen = flow ? flow.sheen : 0;
  const sweepAxis = flow ? flow.sweep : -99;
  const hasSweep = sheen > 0.008 && sweepAxis > -1.4;

  // Pass A: Faint unlit hardware LED matrix dots (with crystal glint when sweep passes)
  const unlitBaseA = pal.dotUnlit[3];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const x = origin + cell.col * step;
    const y = origin + cell.row * step;
    let a = unlitBaseA * cell.unlitScale;
    if (hasSweep) {
      const diag = (x + y * 0.24) / T;
      const glint = Math.max(0, 1 - Math.abs(diag - sweepAxis) / 0.30);
      a += glint * glint * sheen * 0.11 * cell.unlitScale;
    }
    ctx.fillStyle = rgba(pal.dotUnlit, a);
    ctx.fillRect(x + 0.15, y + 0.15, Math.max(0.7, pixelSize - 0.3), Math.max(0.7, pixelSize - 0.3));
  }

  // Pass B: Pre-baked bloom behind bright LEDs (continuous source-over -> zero pop!)
  const bloomSize = pixelSize * 4.4;
  const bloomOffset = (bloomSize - pixelSize) * 0.5;
  const bloomDamp = lerp(1.0, 0.52, lightMix);

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];

    let nLum = cell.nightVal;
    if (cell.nightKind === 3) nLum *= 0.80 + 0.20 * Math.sin(timeSec * 2.6 + cell.phase);
    else if (cell.nightKind === 4) nLum *= 0.64 + 0.36 * Math.sin(timeSec * 3.1 + cell.phase + 1.2);

    let gLum = cell.grayVal;
    if (cell.grayKind === 3) gLum *= 0.74 + 0.26 * Math.sin(timeSec * 2.2 - cell.col * 0.55);
    else if (cell.grayKind === 1) gLum *= 0.92 + 0.08 * Math.sin(timeSec * 2.0 + cell.row * 0.3);

    let dLum = cell.dayVal;
    if (cell.dayKind === 3) dLum *= 0.76 + 0.24 * Math.sin(timeSec * 2.8 - cell.angle * 2.0);
    else if (cell.dayKind === 2) dLum *= 0.94 + 0.06 * Math.sin(timeSec * 2.1 + cell.phase);

    let lum;
    let domP = p;
    if (fadeInfo) {
      const fromLum = evalStateLum(fadeInfo.fromP, nLum, gLum, dLum, cell.morphDelay) * fadeInfo.outAlpha;
      const toLum = evalStateLum(fadeInfo.toP, nLum, gLum, dLum, cell.morphDelay) * fadeInfo.inAlpha;
      lum = clamp(fromLum + toLum, 0, 1);
      domP = toLum >= fromLum ? fadeInfo.toP : fadeInfo.fromP;
      cell._fromLum = fromLum;
      cell._toLum = toLum;
    } else {
      lum = evalStateLum(p, nLum, gLum, dLum, cell.morphDelay);
    }

    if (hasSweep && lum > 0.05) {
      const diag = ((origin + cell.col * step) + (origin + cell.row * step) * 0.24) / T;
      const glint = Math.max(0, 1 - Math.abs(diag - sweepAxis) / 0.30);
      lum = clamp(lum + glint * glint * sheen * 0.22, 0, 1);
    }
    cell._lum = lum;
    cell._domP = domP;

    if (!isCompact && lum > 0.48) {
      const bx = origin + cell.col * step - bloomOffset;
      const by = origin + cell.row * step - bloomOffset;
      const glowIntensity = (lum - 0.42) * 0.52 * bloomDamp;
      if (fadeInfo) {
        const total = cell._fromLum + cell._toLum || 1;
        drawBloomForP(ctx, fadeInfo.fromP, bx, by, bloomSize, glowIntensity * (cell._fromLum / total));
        drawBloomForP(ctx, fadeInfo.toP, bx, by, bloomSize, glowIntensity * (cell._toLum / total));
      } else {
        drawBloomForP(ctx, p, bx, by, bloomSize, glowIntensity);
      }
    }
  }
  ctx.restore();

  // Pass C: Crisp individual rounded micro-LED squares
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const lum = cell._lum;
    if (lum < 0.012) continue;
    const x = origin + cell.col * step;
    const y = origin + cell.row * step;
    const altP = cell._domP;
    const isAlt = (altP < 0.35 && cell.nightKind === 2) || (altP >= 0.35 && altP < 0.72 && cell.grayKind === 2) || (altP >= 0.72 && cell.dayKind === 3);
    const rgb = isAlt ? pal.ledAlt : pal.ledCore;
    ctx.fillStyle = rgba(rgb, clamp(lum, 0, 1));
    if (pixelSize >= 1.5) {
      traceRoundedRect(ctx, x, y, pixelSize, pixelSize, pixelSize * 0.18);
      ctx.fill();
    } else {
      ctx.fillRect(x, y, pixelSize, pixelSize);
    }
  }
}
