import { openSettings } from '../test-support/studio-menu.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('glass and business appearances leave the main thread idle after controls settle',
  { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 180000 }, async t => {
    const { page, open } = await createStudioFixture(t);
    page.setDefaultTimeout(45000);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addInitScript(() => {
      const requestFrame = window.requestAnimationFrame;
      const cancelFrame = window.cancelAnimationFrame;
      const delayedFrames = new Map();
      let delayedId = 0;
      window.studioFrameRequests = 0;
      window.requestAnimationFrame = callback => {
        window.studioFrameRequests++;
        if (!window.studioSlowFrames) return requestFrame(callback);
        const id = --delayedId;
        delayedFrames.set(id, setTimeout(() => {
          delayedFrames.delete(id);
          callback(performance.now());
        }, 150));
        return id;
      };
      window.cancelAnimationFrame = id => {
        if (id >= 0) return cancelFrame(id);
        clearTimeout(delayedFrames.get(id));
        delayedFrames.delete(id);
      };
      window.studioMetrics = { lcpMs: 0, cls: 0, longTasks: 0, maxTaskMs: 0, maxObservedInteractionMs: 0 };
      const observe = (type, update, options = {}) => {
        if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
        new PerformanceObserver(entries => entries.getEntries().forEach(update)).observe({ type, buffered: true, ...options });
      };
      observe('largest-contentful-paint', entry => { window.studioMetrics.lcpMs = Math.round(entry.startTime); });
      observe('layout-shift', entry => { if (!entry.hadRecentInput) window.studioMetrics.cls += entry.value; });
      observe('longtask', entry => {
        window.studioMetrics.longTasks++;
        window.studioMetrics.maxTaskMs = Math.max(window.studioMetrics.maxTaskMs, Math.round(entry.duration));
      });
      observe('event', entry => {
        if (entry.interactionId) window.studioMetrics.maxObservedInteractionMs =
          Math.max(window.studioMetrics.maxObservedInteractionMs, entry.duration);
      }, { durationThreshold: 16 });
    });
    await open('chat/new', '.agent-composer');
    t.diagnostic('Authenticated composer loaded');
    const switcher = page.locator('.head-themes .dm-track');
    await switcher.waitFor({ state: 'attached' });
    t.diagnostic('Material switch mounted');
    const standbyRendering = await page.evaluate(async () => {
      const { standby } = await import('/studio/live-agent-thinking.js');
      const status = standby();
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const before = window.studioFrameRequests;
      status.moveTo(icon);
      const painted = icon.childElementCount > 0;
      status.hide();
      return {painted, frames:window.studioFrameRequests - before};
    });
    assert.deepEqual(standbyRendering, {painted:true, frames:0}, 'a static standby orb paints without scheduling an animation frame');
    async function idleFrameRequests(settleMs, sampleMs = 5000) {
      return page.evaluate(async ({ settleMs, sampleMs }) => {
        await new Promise(resolve => setTimeout(resolve, settleMs));
        const before = window.studioFrameRequests;
        await new Promise(resolve => setTimeout(resolve, sampleMs));
        return window.studioFrameRequests - before;
      }, { settleMs, sampleMs });
    }
    await page.waitForFunction(() => document.querySelector('#glassFilters filter[id^=refraction-] feImage'));
    assert.ok(await page.locator('#glassFilters filter').count() <= 4);
    assert.equal(await page.locator('.card:not(.composerShell)[style*="--edge-filter"]').count(), 0);
    const lens = page.locator('#glassFilters feImage').first();
    assert.equal(await lens.evaluate(async node => {
      const image = new Image();
      image.src = node.getAttribute('href');
      await image.decode();
      return image.naturalWidth > 0;
    }), true);
    assert.match(await page.locator('.titlebar').evaluate(node => getComputedStyle(node).backdropFilter), /url\(/);
    assert.equal(await idleFrameRequests(600), 0, 'glass must leave requestAnimationFrame idle after its lens is ready');
    const metrics = await page.evaluate(() => ({
      ...window.studioMetrics,
      glassRefreshMs: Math.round(performance.getEntriesByName('studio:glass-refresh').at(-1).duration * 10) / 10,
    }));
    t.diagnostic('Initial glass paint ' + JSON.stringify(metrics));

    await openSettings(page);
    await switcher.focus();
    await switcher.press('End');
    const thumb = switcher.locator('.dm-thumb-mover');
    await page.waitForFunction(() => {
      const track = document.querySelector('.head-themes .dm-track');
      const grip = track.querySelector('.dm-thumb-mover').getBoundingClientRect();
      return document.documentElement.dataset.material === 'white' &&
        grip.left - track.getBoundingClientRect().left > track.clientWidth / 2;
    });
    const beforeSelection = await page.evaluate(() => window.studioFrameRequests);
    await page.evaluate(() => { window.studioSlowFrames = true; });
    await switcher.press('Home');
    await page.waitForFunction(() => document.documentElement.dataset.material === 'dark');
    assert.equal(await switcher.getByRole('radio', { name: '黑曜玻璃', checked: true }).count(), 1);
    assert.ok(await page.evaluate(before => window.studioFrameRequests > before, beforeSelection), 'material changes schedule frames');
    assert.equal(await idleFrameRequests(2500, 1500), 0, 'material motion stops after settling and stays idle');
    const left = await thumb.evaluate(node => node.getBoundingClientRect().left - node.parentElement.getBoundingClientRect().left);
    assert.ok(Math.abs(left) < 3, 'the thumb settles at the first slot of the track');
    await page.evaluate(() => { window.studioSlowFrames = false; });
    await page.evaluate(() => window.applyStudioStyle('pro'));
    await switcher.press('End');
    await page.waitForFunction(() => document.documentElement.dataset.material === 'white');
    assert.equal(await page.locator('html').getAttribute('data-style'), 'pro');
    assert.equal(await idleFrameRequests(600), 0, 'business style must leave requestAnimationFrame idle');
    assert.equal(await page.locator('#glassFilters filter').count(), 0, 'business style releases lens resources');
    t.diagnostic('Largest observed interaction duration ' + await page.evaluate(() => window.studioMetrics.maxObservedInteractionMs) + 'ms');
  });
