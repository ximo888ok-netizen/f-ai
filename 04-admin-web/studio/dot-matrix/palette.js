// Palette interpolation and drawing primitives shared across the glass switch.
export const PRESETS = [
  { key: 'black', label: '黑', name: '黑曜玻璃', theme: 'glass', scheme: 'dark', p: 0 },
  { key: 'gray',  label: '灰', name: '雾灰玻璃', theme: 'noir',  scheme: 'dark', p: 0.5 },
  { key: 'white', label: '白', name: '银白玻璃', theme: 'glass', scheme: 'light', p: 1 }
];

// Unified monochrome optical palettes matching workbench 黑曜 / 雾灰 / 柔光银白
const PAL_BLACK = {
  trackTop:     [10, 14, 21, 0.76],
  trackBot:     [18, 23, 33, 0.80],
  auraDeep:     [72, 114, 178],
  auraMid:      [148, 192, 246],
  rimOuter:     [110, 158, 224],
  rimMid:       [188, 218, 255],
  rimHot:       [242, 248, 255],
  glassTop:     [52, 60, 74],
  glassMid:     [30, 36, 46],
  glassBot:     [16, 20, 28],
  glassScatter: [132, 174, 232],
  glassHot:     [234, 244, 255],
  glassRim:     [218, 234, 255],
  ledCore:      [255, 255, 255],
  ledAlt:       [216, 228, 248],
  rimBaseTop:   0.32,
  rimBaseMid:   0.15,
  rimBaseBot:   0.10,
  dotUnlit:     [255, 255, 255, 0.040]
};

const PAL_GRAY = {
  trackTop:     [46, 52, 62, 0.68],
  trackBot:     [64, 72, 84, 0.74],
  auraDeep:     [112, 128, 148],
  auraMid:      [190, 202, 218],
  rimOuter:     [156, 170, 188],
  rimMid:       [218, 226, 238],
  rimHot:       [248, 251, 255],
  glassTop:     [114, 123, 136],
  glassMid:     [80, 88, 100],
  glassBot:     [56, 63, 73],
  glassScatter: [186, 198, 214],
  glassHot:     [242, 246, 252],
  glassRim:     [232, 238, 246],
  ledCore:      [252, 254, 255],
  ledAlt:       [214, 222, 234],
  rimBaseTop:   0.38,
  rimBaseMid:   0.19,
  rimBaseBot:   0.12,
  dotUnlit:     [255, 255, 255, 0.048]
};

const PAL_WHITE = {
  trackTop:     [178, 189, 203, 0.60],
  trackBot:     [206, 216, 228, 0.66],
  auraDeep:     [68, 98, 132],
  auraMid:      [172, 194, 218],
  rimOuter:     [96, 126, 160],
  rimMid:       [204, 218, 236],
  rimHot:       [255, 255, 255],
  glassTop:     [242, 246, 251],
  glassMid:     [222, 230, 240],
  glassBot:     [198, 209, 222],
  glassScatter: [152, 174, 200],
  glassHot:     [255, 255, 255],
  glassRim:     [255, 255, 255],
  ledCore:      [24, 38, 54],
  ledAlt:       [58, 86, 116],
  rimBaseTop:   0.82,
  rimBaseMid:   0.48,
  rimBaseBot:   0.28,
  dotUnlit:     [15, 23, 34, 0.058]
};

export const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
// Quintic C2-continuous easing (zero velocity AND zero acceleration jump at both ends)
export const smootherstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

export function lerpPalettes(A, B, t) {
  const mixRGB = k => [
    Math.round(lerp(A[k][0], B[k][0], t)),
    Math.round(lerp(A[k][1], B[k][1], t)),
    Math.round(lerp(A[k][2], B[k][2], t))
  ];
  const mixRGBA = k => [
    Math.round(lerp(A[k][0], B[k][0], t)),
    Math.round(lerp(A[k][1], B[k][1], t)),
    Math.round(lerp(A[k][2], B[k][2], t)),
    lerp(A[k][3], B[k][3], t)
  ];
  return {
    trackTop:     mixRGBA('trackTop'),
    trackBot:     mixRGBA('trackBot'),
    auraDeep:     mixRGB('auraDeep'),
    auraMid:      mixRGB('auraMid'),
    rimOuter:     mixRGB('rimOuter'),
    rimMid:       mixRGB('rimMid'),
    rimHot:       mixRGB('rimHot'),
    glassTop:     mixRGB('glassTop'),
    glassMid:     mixRGB('glassMid'),
    glassBot:     mixRGB('glassBot'),
    glassScatter: mixRGB('glassScatter'),
    glassHot:     mixRGB('glassHot'),
    glassRim:     mixRGB('glassRim'),
    ledCore:      mixRGB('ledCore'),
    ledAlt:       mixRGB('ledAlt'),
    rimBaseTop:   lerp(A.rimBaseTop, B.rimBaseTop, t),
    rimBaseMid:   lerp(A.rimBaseMid, B.rimBaseMid, t),
    rimBaseBot:   lerp(A.rimBaseBot, B.rimBaseBot, t),
    dotUnlit:     mixRGBA('dotUnlit')
  };
}

export function samplePalette(p) {
  const [A, B, t] = p <= 0.5
    ? [PAL_BLACK, PAL_GRAY, clamp(p * 2, 0, 1)]
    : [PAL_GRAY, PAL_WHITE, clamp((p - 0.5) * 2, 0, 1)];
  return lerpPalettes(A, B, t);
}

export function rgba(rgb, alpha) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp(alpha, 0, 1).toFixed(4)})`;
}

export function traceRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}
