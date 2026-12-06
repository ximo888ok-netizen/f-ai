import { PRESETS, clamp } from './palette.js';
import { playGlassClick, soundEnabled, toggleGlassSound } from './audio.js';
import { createSwitchInstance } from './instance.js';

export function mountMaterialSwitches() {
  const root = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  const selector = '.head-themes,.mat-theme,.glass-presets';
  const instances = new Map();
  const active = new Set();
  let raf = 0, previous = 0;
  let alpha = 0.50;
  let canAnimate = false, business = false;

  function getActiveIndex() {
    return root.dataset.material === 'gray' ? 1 : root.dataset.material === 'white' ? 2 : 0;
  }

  function frame(now) {
    raf = 0;
    if (!canAnimate || document.hidden) {
      stop();
      return;
    }
    const dt = previous ? Math.min((now - previous) / 1000, 0.033) : 1 / 60;
    previous = now;
    const timeSec = now * 0.001;
    const breath = 0.965 + 0.045 * Math.sin((timeSec * Math.PI * 2) / 3.5);
    for (const instance of active) if (!instance.step(dt, timeSec, breath)) active.delete(instance);
    if (active.size) raf = requestAnimationFrame(frame);
    else previous = 0;
  }

  function stop() {
    cancelAnimationFrame(raf);
    raf = previous = 0;
    active.clear();
  }

  function enqueue(instance) {
    if (!canAnimate || document.hidden) return;
    active.add(instance);
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function applyPreset(index, withSound = false) {
    const preset = PRESETS[index];
    if (withSound) playGlassClick(index);
    window.applyStudioTheme?.(preset.theme, preset.scheme, true, false);
    document.dispatchEvent(new CustomEvent('studio-theme', { detail: { studioTheme: preset.theme, theme: preset.scheme } }));
    syncTargets();
  }

  function toggleSound() {
    toggleGlassSound();
    for (const instance of instances.values()) instance.updateSoundBtn();
    if (soundEnabled) playGlassClick(getActiveIndex());
  }

  function syncTargets() {
    const target = PRESETS[getActiveIndex()].p;
    for (const instance of instances.values()) instance.syncTarget(target);
  }

  function updateDisplay() {
    business = root.dataset.style === 'pro';
    canAnimate = !business && !motion.matches && !['off', 'reduced'].includes(root.dataset.motion);
    stop();
    for (const instance of instances.values()) instance.syncDisplay();
  }

  function updateAlpha() {
    if (business) return;
    const css = getComputedStyle(root);
    const value = parseFloat(css.getPropertyValue('--alpha') || css.getPropertyValue('--frost-opacity'));
    const next = Number.isFinite(value) ? clamp(value, 0.15, 0.88) : 0.50;
    if (next === alpha) return;
    alpha = next;
    for (const instance of instances.values()) instance.syncAlpha();
  }

  const controls = { getActiveIndex, applyPreset, toggleSound, enqueue, animate: () => canAnimate,
    proStyle: () => business, glassAlpha: () => alpha };
  function mount(host) {
    if (instances.has(host)) return;
    instances.set(host, createSwitchInstance(host, controls));
  }

  updateDisplay();
  updateAlpha();
  document.querySelectorAll(selector).forEach(mount);
  new MutationObserver(records => {
    for (const [host, instance] of instances) {
      if (!host.isConnected) {
        active.delete(instance);
        instance.dispose();
        instances.delete(host);
      }
    }
    for (const record of records) for (const node of record.addedNodes) {
      if (!(node instanceof Element) || !node.isConnected) continue;
      if (node.matches(selector)) mount(node);
      node.querySelectorAll(selector).forEach(mount);
    }
  }).observe(document.body, { subtree: true, childList: true });
  new MutationObserver(records => {
    if (records.some(({ attributeName, oldValue }) =>
      ['data-style', 'data-motion'].includes(attributeName) && oldValue !== root.getAttribute(attributeName))) updateDisplay();
    if (records.some(record => ['data-style', 'style', 'data-material'].includes(record.attributeName))) updateAlpha();
    syncTargets();
  }).observe(root, { attributeOldValue: true, attributeFilter: ['data-style', 'data-motion', 'data-material', 'style'] });
  motion.addEventListener('change', updateDisplay);
  document.addEventListener('visibilitychange', updateDisplay);
  document.addEventListener('studio-material', updateAlpha);
}
