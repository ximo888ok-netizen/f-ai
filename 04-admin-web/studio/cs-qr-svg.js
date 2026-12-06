// Compact ISO 18004 QR Code (Byte mode, ECC-L, versions 1-10) -> crisp inline <svg>.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const CAP = [0, 17, 32, 53, 78, 106, 134, 154, 192, 230, 271];
const ECC = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const BLK = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
const ALIGN = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const TOT_CW = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346];

function rsGen(deg) {
  let g = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= gfMul(g[j], EXP[i]);
    }
    g = next;
  }
  return g;
}

function rsRem(data, deg) {
  const gen = rsGen(deg);
  const res = new Uint8Array(data.length + deg);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const f = res[i];
    if (!f) continue;
    for (let j = 1; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], f);
  }
  return res.slice(data.length);
}

function encodeBits(bytes, ver) {
  const dataCap = TOT_CW[ver] - ECC[ver] * BLK[ver];
  const bits = [];
  const push = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  push(4, 4);
  push(bytes.length, ver < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, dataCap * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const cw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    cw.push(v);
  }
  for (let p = 0; cw.length < dataCap; p++) cw.push(p % 2 ? 0x11 : 0xec);
  const nb = BLK[ver];
  const ec = ECC[ver];
  const shortLen = Math.floor(dataCap / nb);
  const extraAt = nb - (dataCap % nb);
  const blocks = [];
  const eccs = [];
  for (let b = 0, pos = 0; b < nb; b++) {
    const len = shortLen + (b >= extraAt ? 1 : 0);
    const slice = cw.slice(pos, pos + len);
    pos += len;
    blocks.push(slice);
    eccs.push(rsRem(slice, ec));
  }
  const out = [];
  for (let i = 0; i < shortLen + 1; i++) for (const blk of blocks) if (i < blk.length) out.push(blk[i]);
  for (let i = 0; i < ec; i++) for (const e of eccs) out.push(e[i]);
  return out;
}

function makeMatrix(ver, cw) {
  const n = ver * 4 + 17;
  const mod = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
  const fn = Array.from({ length: n }, () => new Uint8Array(n));
  const set = (r, c, v) => { if (r >= 0 && r < n && c >= 0 && c < n) { mod[r][c] = v ? 1 : 0; fn[r][c] = 1; } };
  const finder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const on = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      set(r0 + dr, c0 + dc, on);
    }
  };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  const pts = ALIGN[ver];
  for (const r of pts) for (const c of pts) {
    if (fn[r][c]) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
  for (let i = 8; i < n - 8; i++) {
    if (!fn[6][i]) set(6, i, i % 2 === 0);
    if (!fn[i][6]) set(i, 6, i % 2 === 0);
  }
  set(4 * ver + 9, 8, 1);
  for (let i = 0; i < 9; i++) {
    if (!fn[8][i]) fn[8][i] = 1;
    if (!fn[i][8]) fn[i][8] = 1;
    if (i < 8) { fn[8][n - 1 - i] = 1; if (i < 7) fn[n - 1 - i][8] = 1; }
  }
  let idx = 0;
  for (let c = n - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    const up = ((c + 1) & 2) === 0;
    for (let k = 0; k < n; k++) {
      const r = up ? n - 1 - k : k;
      for (const cc of [c, c - 1]) {
        if (fn[r][cc]) continue;
        const bit = (cw[idx >> 3] >> (7 - (idx & 7))) & 1;
        mod[r][cc] = bit ^ ((r + cc) % 2 === 0 ? 1 : 0);
        idx++;
      }
    }
  }
  // ECC Level L (01) + Mask 0 (000) format bits = 0x77c4.
  const fmt = 0x77c4;
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> i) & 1;
    if (i < 6) mod[8][i] = bit;
    else if (i < 8) mod[8][i + 1] = bit;
    else mod[8][n - 15 + i] = bit;
    if (i < 8) mod[n - 1 - i][8] = bit;
    else if (i === 8) mod[7][8] = bit;
    else mod[14 - i][8] = bit;
  }
  return mod;
}

export function qrSvg(text, size = 216) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let ver = 1;
  while (ver < CAP.length && CAP[ver] < bytes.length) ver++;
  if (ver >= CAP.length) return '';
  const mod = makeMatrix(ver, encodeBits(bytes, ver));
  const n = mod.length;
  const rects = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (mod[r][c] === 1) rects.push(`<rect x="${c + 2}" y="${r + 2}" width="1" height="1"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="拼多多登录二维码"><rect width="${n + 4}" height="${n + 4}" fill="#fff"/><g fill="#111">${rects.join('')}</g></svg>`;
}
