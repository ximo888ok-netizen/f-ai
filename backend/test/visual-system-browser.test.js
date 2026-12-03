import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

const browser = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 120000 };

test('desktop frame aligns its title bar, sidebar and content at a five pixel inset', browser, async t => {
  const { page, open } = await createStudioFixture(t);
  await page.setViewportSize({ width:1360, height:880 });
  await open('chat/new', '#chatInput');
  const title = page.locator('.titlebar');
  const defaultTop = (await title.boundingBox()).y;
  await page.evaluate(() => { document.documentElement.dataset.nativeWindow = 'true'; });
  for (const style of ['glass','pro']) {
    await page.evaluate(style => window.applyStudioStyle(style), style);
    const rect = await title.boundingBox();
    const rail = await page.locator('#appSidebar').boundingBox();
    assert.deepEqual([rect.x, rect.y, 1360 - rect.x - rect.width], [5,5,5]);
    assert.deepEqual([rail.x, rail.y - rect.y - rect.height, 880 - rail.y - rail.height], [5,5,5]);
    assert.equal(await page.locator('.main-stage > .view-panel.active').evaluate(el => getComputedStyle(el).padding), '5px');
  }
  await page.setViewportSize({ width:840, height:620 });
  await page.locator('#appSidebar[inert]').waitFor({ state:'attached' });
  await page.locator('#studioMenu').click();
  await page.locator('#profile').click({trial:true});
  const drawer = await page.locator('#appSidebar').boundingBox();
  const bar = await title.boundingBox();
  assert.deepEqual([drawer.x, drawer.y - bar.y - bar.height, 620 - drawer.y - drawer.height], [5,5,5]);
  await page.setViewportSize({ width:1360, height:880 });
  await page.evaluate(() => { delete document.documentElement.dataset.nativeWindow; });
  assert.equal((await title.boundingBox()).y, defaultTop);
});

// Resolve theme tokens through the same CSSOM serializer as the component colors.
async function appearance(locator, property, token, pseudo = null) {
  return locator.evaluate(async (element, [property, token, pseudo]) => {
    // A label can inherit an in-flight color transition from its button.
    const transitions = [];
    for (let node = element; node; node = node.parentElement) {
      transitions.push(...node.getAnimations().filter(animation => animation instanceof CSSTransition));
    }
    await Promise.allSettled(transitions.map(animation => animation.finished));
    const probe = document.createElement('span');
    probe.style.setProperty('color', 'var(' + token + ')', 'important');
    element.append(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(element, pseudo)[property], expected];
  }, [property, token, pseudo]);
}

async function matchesToken(locator, property, token, pseudo) {
  const [actual, expected] = await appearance(locator, property, token, pseudo);
  assert.equal(actual, expected, `${locator} ${property} should use ${token}`);
}

test('the current rail entry and the account stay recognizable in each material and style', browser, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '.agent-starters');
  const current = page.locator('#sidebarMainMode [data-nav=chat]');
  for (const style of ['glass', 'pro']) {
    await page.evaluate(style => window.applyStudioStyle(style), style);
    for (const [palette, mode] of [['glass', 'light'], ['noir', 'dark'], ['glass', 'dark']]) {
      await page.evaluate(([palette, mode]) => window.applyStudioTheme(palette, mode), [palette, mode]);
      assert.equal(await current.getAttribute('aria-current'), 'page');
      const marker = await current.evaluate(el => getComputedStyle(el, '::before').width);
      assert.equal(marker, '2px', 'the selected rail item has a visible left marker');
      await matchesToken(current, 'backgroundColor', '--warm', '::before');
      await matchesToken(page.locator('#profile'), 'backgroundColor', '--surface-card');
      await matchesToken(page.locator('#profile .account-avatar'), 'color', '--warm-ink');
      assert.equal(await page.locator('.titlebar .dm-slot-btn').count(), 3);
    }
  }
  await page.locator('#sidebarMainMode [data-nav=workbench]').click();
  await page.waitForURL('**/#home');
  await page.evaluate(() => { window.applyStudioStyle('pro'); window.applyStudioTheme('noir', 'dark'); });
  await matchesToken(current, 'color', '--brand-hover');
  const ratio = await current.evaluate(button => {
    const paint = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
    function luminance(fill) {
      paint.fillStyle = fill;
      paint.fillRect(0, 0, 1, 1);
      return Array.from(paint.getImageData(0, 0, 1, 1).data).slice(0, 3).reduce((sum, byte, i) => {
        const s = byte / 255;
        const linear = s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
        return sum + linear * [.2126, .7152, .0722][i];
      }, 0);
    }
    luminance(getComputedStyle(button.closest('.sidebar')).backgroundColor);
    const background = luminance(getComputedStyle(button).backgroundColor);
    const foreground = luminance(getComputedStyle(button).color);
    return (foreground + .05) / (background + .05);
  });
  assert.ok(ratio >= 4.5, 'new-task text on the composite gray rail must reach 4.5:1, measured ' + ratio);
});

test('home aligns the hero, category starters and suggested routes with the composer', browser, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '.agent-starters');
  const pills = page.locator('.agent-starters .skill-pill');
  const categories = ['image', 'video', 'product', 'copy', 'image', 'task'];
  assert.deepEqual(await pills.evaluateAll(nodes => nodes.map(el => el.dataset.category)), categories);
  for (const style of ['glass', 'pro']) {
    await page.evaluate(style => window.applyStudioStyle(style), style);
    const orb = await page.locator('.agent-heading .ai-orb-logo').boundingBox();
    const title = await page.locator('#agent-title').boundingBox();
    const composer = await page.locator('.agent-composer').boundingBox();
    assert.ok(Math.abs(orb.width - 56) < 1);
    assert.ok(Math.abs(orb.x - composer.x) <= 1 && Math.abs(title.x - composer.x) <= 1);
    const heading = await page.locator('#agent-title').evaluate(el => getComputedStyle(el).fontWeight);
    assert.equal(heading, '600');
    for (const [i, category] of categories.entries()) {
      await matchesToken(pills.nth(i).locator('svg'), 'color', '--cat-' + category);
      await matchesToken(pills.nth(i).locator('span'), 'color', '--ink-2');
    }
    const card = page.locator('.suggest-card').first();
    const details = await card.evaluate(el => {
      const style = getComputedStyle(el);
      const stripe = getComputedStyle(el, '::before');
      const textStart = el.firstElementChild.getBoundingClientRect().x - el.getBoundingClientRect().x;
      return [style.borderRadius, style.backdropFilter, stripe.width, Math.round(textStart), Math.round(el.getBoundingClientRect().height)];
    });
    assert.deepEqual(details, ['12px', 'none', '2px', 27, 52]);
  }
  await page.evaluate(() => { window.applyStudioStyle('glass'); document.documentElement.dataset.desktopLite = 'true'; });
  await matchesToken(page.locator('.glow-body'), 'backgroundColor', '--surface-card');
  assert.equal(await page.locator('.glow-body').evaluate(el => getComputedStyle(el).backdropFilter), 'none');
  await page.setViewportSize({ width: 390, height: 844 });
  const first = await page.locator('.suggest-card').first().boundingBox();
  const second = await page.locator('.suggest-card').last().boundingBox();
  assert.ok(second.y >= first.y + first.height, 'suggestions form a single column on phones');
  for (const control of await page.locator('.agent-bar button:visible, .skill-pill').all()) {
    const box = await control.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, 'control fits mobile viewport');
  }
  await page.locator('.suggest-card').last().press('Enter');
  await page.waitForURL('**/#desk/copywriting');
});

test('the composer exposes a keyboard focus ring and its send and message colors follow the theme', browser, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '.agent-starters');
  const input = page.locator('#chatInput');
  const send = page.getByRole('button', { name: '发送消息' });
  // A pending confirmation becomes the primary action. The disabled composer
  // retains its disabled appearance while the confirmation is visible.
  await page.evaluate(()=>{
    const confirm=document.createElement('button');
    confirm.type='button';confirm.className='primary';confirm.dataset.toolAction='confirm';
    confirm.id='visual-confirm-action';confirm.textContent='确认';
    document.querySelector('#chatStage').append(confirm);
  });
  await matchesToken(send,'backgroundColor','--surface-sunken');
  assert.equal(await send.getAttribute('data-secondary-action'),null);
  await page.locator('#visual-confirm-action').evaluate(el=>el.remove());
  for (const style of ['glass', 'pro']) {
    await page.evaluate(style => window.applyStudioStyle(style), style);
    assert.ok(await send.isDisabled());
    await matchesToken(send, 'backgroundColor', '--surface-sunken');
    await matchesToken(send, 'color', '--ink-muted');
    await input.fill('查看最近任务');
    assert.ok(await send.isEnabled());
    assert.deepEqual(await send.evaluate(el => {
      const {width, height} = el.getBoundingClientRect();
      return [Math.round(width), Math.round(height), getComputedStyle(el).borderRadius];
    }), [36, 36, '50%']);
    await matchesToken(send, 'backgroundColor', '--action-strong');
    await matchesToken(send, 'color', '--on-action-strong');
    const focus = await page.locator('.glow-body').evaluate(el => getComputedStyle(el).boxShadow);
    assert.match(focus, /0px 0px 0px 3px/);
    await input.fill('');
  }
  await page.getByRole('button', { name: '看最近任务' }).press('Enter');
  const sent = page.locator('.agent-message.from-user');
  const reply = page.locator('.agent-message.from-agent').first();
  await reply.waitFor();
  assert.match(await sent.innerText(), /查看最近任务/);
  await matchesToken(sent, 'backgroundColor', '--brand-soft');
  await matchesToken(reply.locator('.agent-author'), 'color', '--ink-3');
  assert.equal(await reply.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
});

test('home respects reduced transparency and increased contrast on shell and content surfaces', browser, async t => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '.agent-starters');
  const session = await page.context().newCDPSession(page);
  for (const [name, value] of [['prefers-reduced-transparency', 'reduce'], ['prefers-contrast', 'more']]) {
    await session.send('Emulation.setEmulatedMedia', {features:[{name, value}]});
    assert.ok(await page.evaluate(([name, value]) => matchMedia('(' + name + ': ' + value + ')').matches, [name, value]));
    for (const style of ['glass', 'pro']) {
      await page.evaluate(style => window.applyStudioStyle(style), style);
      for (const [selector, surface] of [
        ['.titlebar, .sidebar', '--surface-rail'], ['.suggest-card, .skill-pill, .glow-body', '--surface-card'],
      ]) {
        for (const node of await page.locator(selector).all()) {
          await matchesToken(node, 'backgroundColor', surface);
          assert.equal(await node.evaluate(el => getComputedStyle(el).backdropFilter), 'none', selector + ' in ' + name);
        }
      }
    }
  }
  await session.detach();
});
