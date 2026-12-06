import { rgba } from './palette.js';

let grain;

export function getFrostGrain() {
  if (grain) return grain;
  const frostGrainCanvas = document.createElement('canvas');
  frostGrainCanvas.width = 256;
  frostGrainCanvas.height = 256;
  const gCtx = frostGrainCanvas.getContext('2d');
  const img = gCtx.createImageData(256, 256);
  const data = img.data;
  let seed = 133742;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = (seed >>> 24) & 255;
    data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
  }
  gCtx.putImageData(img, 0, 0);

  grain = frostGrainCanvas;
  return grain;
}

function createLedGlowSprite(rgb, coreRgb = [255, 255, 255], boost = 1) {
  const c = document.createElement('canvas');
  c.width = 24; c.height = 24;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(12, 12, 0.5, 12, 12, 11.5);
  grad.addColorStop(0, rgba(coreRgb, 0.82 * boost));
  grad.addColorStop(0.28, rgba(rgb, 0.45 * boost));
  grad.addColorStop(0.65, rgba(rgb, 0.12 * boost));
  grad.addColorStop(1, rgba(rgb, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 24, 24);
  return c;
}

let sprites;

export function getLedSprites() {
  return sprites ??= {
    blackLedSprite: createLedGlowSprite([176, 212, 255], [255, 255, 255], 1.0),
    grayLedSprite: createLedGlowSprite([216, 226, 240], [255, 255, 255], 0.88),
    whiteLedSprite: createLedGlowSprite([47, 79, 111], [30, 50, 74], 0.34),
  };
}

function buildDotMatrix(gridSize) {
  const cells = [];
  const mid = (gridSize - 1) * 0.5;
  const sc = mid / 8.0;
  const moonCx = 6.2 * sc, moonCy = 9.0 * sc, moonR = 5.5 * sc;
  const shadowCx = 9.05 * sc, shadowCy = 6.85 * sc, shadowR = 4.45 * sc;

  for (let row = 0; row < gridSize; row++) {
    for (let col = 0; col < gridSize; col++) {
      // 1) Black / Night: Crescent moon + checkerboard shadow + stars
      let nightVal = 0, nightKind = 0;
      const dm = Math.hypot(col - moonCx, row - moonCy);
      const ds = Math.hypot(col - shadowCx, row - shadowCy);
      if (dm <= moonR) {
        if (ds > shadowR) {
          nightVal = 1.0; nightKind = 1;
        } else {
          nightVal = ((col + row) % 2 === 0) ? 0.22 : 0.04;
          nightKind = 2;
        }
      }
      if (gridSize === 17) {
        if (col === 10 && row === 2) { nightVal = 0.94; nightKind = 3; }
        if (col === 14 && row === 3) { nightVal = 0.92; nightKind = 3; }
        else if ((col === 14 && (row === 2 || row === 4)) || (row === 3 && (col === 13 || col === 15))) {
          nightVal = 0.46; nightKind = 4;
        }
        if (col === 14 && row === 7) { nightVal = 0.88; nightKind = 3; }
      } else {
        if ((col === 6 && row === 1) || (col === 7 && row === 3)) {
          nightVal = 0.94; nightKind = 3;
        }
      }

      // 2) Gray / Mist: Sculpted half-eclipse ring + drifting mist horizon
      let grayVal = 0, grayKind = 0;
      const dRing = Math.hypot(col - mid, row - mid);
      if (dRing >= 3.1 * sc && dRing <= 5.25 * sc) {
        grayVal = col <= mid ? 0.96 : (((col + row) % 2 === 0) ? 0.56 : 0.22);
        grayKind = col <= mid ? 1 : 2;
      } else if (dRing < 3.1 * sc) {
        grayVal = ((col + row) % 2 === 0) ? 0.16 : 0.03;
        grayKind = 2;
      }
      const mistRow = Math.round(13.2 * sc);
      if (row === mistRow && col >= Math.round(4 * sc) && col <= Math.round(12 * sc)) {
        grayVal = Math.max(grayVal, 0.50);
        grayKind = 3;
      }

      // 3) White / Day: Radiant sun + 8 pulsing directional pixel rays
      let dayVal = 0, dayKind = 0;
      const dSun = Math.hypot(col - mid, row - mid);
      if (dSun <= 2.35 * sc) {
        dayVal = 1.0; dayKind = 1;
      } else if (dSun <= 3.45 * sc) {
        dayVal = 0.93; dayKind = 2;
      } else {
        const dx = Math.abs(col - mid), dy = Math.abs(row - mid);
        if (gridSize === 17) {
          if ((dx === 0 && dy >= 5 && dy <= 7) || (dy === 0 && dx >= 5 && dx <= 7)) {
            const dist = Math.max(dx, dy);
            dayVal = dist === 5 ? 0.95 : dist === 6 ? 0.78 : 0.56;
            dayKind = 3;
          } else if (dx === dy && dx >= 4 && dx <= 5) {
            dayVal = dx === 4 ? 0.88 : 0.62;
            dayKind = 3;
          }
        } else {
          if ((dx === 0 && dy >= 3 && dy <= 4) || (dy === 0 && dx >= 3 && dx <= 4) || (dx === dy && dx === 3)) {
            dayVal = 0.90; dayKind = 3;
          }
        }
      }

      const distFromCenter = Math.hypot(col - mid, row - mid) / Math.max(1, sc);
      const unlitScale = distFromCenter <= 8.2 ? 1.0 : 0.38;
      const hash = ((col * 29 + row * 19) % 13) / 13;
      const morphDelay = (distFromCenter / 11.4) * 0.26 + hash * 0.08;
      const angle = Math.atan2(row - mid, col - mid);

      cells.push({
        col, row,
        nightVal, nightKind,
        grayVal, grayKind,
        dayVal, dayKind,
        unlitScale,
        morphDelay,
        angle,
        phase: col * 1.65 + row * 2.15,
        _lum: 0,
        _domP: 0,
        _fromLum: 0,
        _toLum: 0
      });
    }
  }
  return cells;
}

const matrices = new Map();
export function getDotCells(size) {
  if (!matrices.has(size)) matrices.set(size, buildDotMatrix(size));
  return matrices.get(size);
}
