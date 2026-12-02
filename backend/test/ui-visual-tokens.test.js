import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { studioPublicFiles } from '../src/studio.js';

const root = new URL('../../前端设计审查/', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
const sheet = 'studio-design-tokens.css';
const roles = (
  'surface-canvas surface-rail surface-card surface-float surface-sunken surface-preview surface-hover surface-selected ' +
  'ink-1 ink-2 ink-3 ink-muted line-1 line-2 line-soft brand brand-hover brand-soft on-brand action-strong action-hover on-action-strong ' +
  'warm warm-ink warm-soft ai ai-ink ai-soft ok ok-soft warn warn-soft danger danger-soft info info-soft ' +
  'cat-image cat-video cat-product cat-copy cat-task cat-knowledge cat-data elev-1 elev-2 elev-3 r-control r-card r-dialog r-composer'
).split(' ');

function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
}
function assertContrast(a, b, minimum, label) {
  const lo = Math.min(luminance(a),luminance(b)), hi = Math.max(luminance(a),luminance(b));
  assert.ok((hi+.05)/(lo+.05) >= minimum,label+' ('+a+' on '+b+')');
}

// The sheet is deliberately flat: shared declarations, material overrides, then business-style overrides.
function palette(css, style, material) {
  const result = new Map();
  for (const [,selector,block] of css.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const matches = [...selector.matchAll(/data-material="(\w+)"/g)].map(match=>match[1]);
    if (matches.length && !matches.includes(material)) continue;
    if (selector.includes('[data-style="pro"]') && !selector.includes('[data-style="glass"]') && style !== 'pro') continue;
    for (const [,name,value] of block.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) result.set(name,value.trim());
  }
  return function value(name, seen=new Set()) {
    assert.ok(!seen.has(name),'cyclic token '+name);
    const raw = result.get(name);
    assert.ok(raw,'missing token '+name);
    const ref = /^var\(--([\w-]+)\)$/.exec(raw);
    return ref ? value(ref[1],seen.add(name)) : raw;
  };
}

const combos = [
  ['glass','white','#EDEFF2','#FFFFFF','#18202B','#1F5F8A','#1F5F8A'],
  ['glass','gray','#272C33','#343B44','#F3F6FA','#8CB8DC','#8CB8DC'],
  ['glass','dark','#0E1116','#1A1F27','#F2F5F9','#6FA8D6','#6FA8D6'],
  ['pro','white','#F3F3F4','#FFFFFF','#17191D','#1F63D6','#17191D'],
  ['pro','gray','#26272A','#313236','#F3F3F3','#6AA8FF','#F3F3F3'],
  ['pro','dark','#121212','#1C1C1C','#F5F5F5','#4D9FFF','#F5F5F5'],
];
for (const [style,material,canvas,card,ink,brand,action] of combos) {
  test(style+'/'+material+' visual tokens and contrast',async()=>{
    const token=palette(await read(sheet),style,material);
    for (const role of roles) token(role);
    assert.deepEqual(['surface-canvas','surface-card','ink-1','brand','action-strong'].map(role=>token(role)),[canvas,card,ink,brand,action]);
    for (const role of ['ink-1','ink-2','ink-3']) for (const surface of ['surface-card','surface-rail','surface-canvas']) {
      assertContrast(token(role),token(surface),4.5,role+' on '+surface);
    }
    assertContrast(token('on-action-strong'),action,4.5,'button text');
    assertContrast(brand,card,3,'focus ring');
  });
}
test('the token source is served on all Studio entry points',async()=>{
  assert.ok(studioPublicFiles.includes(sheet));
  for(const entry of ['ai.html','商家管理后台.html','platform.html']) assert.ok((await read(entry)).includes('/studio/'+sheet),entry);
});
test('the material switch does not consume the new component design tokens',async()=>{
  for(const file of ['dot-matrix-switch.css','dot-matrix-switch.js']) assert.doesNotMatch(await read(file),/var\(--(?:warm\b|brand\b|action-strong|surface-|cat-)/);
});
