// Compile from the repository root with tsc --strict --target ES2022 --module ES2022 前端设计审查/liquid-glass.ts
const surfaceSelector = '.topline, .app-shell .rail, .card, .live-panel, dialog, .ui-dialog, .composerShell';
const glassSelector = surfaceSelector + ', button, a:is(.smallbtn, .primary, .plain, .start), .uploadButton, .navitem, #queueLink';
const highlightSelector = '.topline, .primary, .workspace-new, .quick-drop, [data-spotlight], .glass-card';
const root = document.documentElement;
const opticalGlow = () => root.dataset.style !== 'pro' && !document.hidden && !['off', 'reduced'].includes(root.dataset.motion ?? 'on');
let initialized = false;
function markSurfaces(container) {
    if (container.matches(glassSelector))
        container.classList.add('liquid-glass');
    for (const element of container.querySelectorAll(glassSelector)) {
        element.classList.add('liquid-glass');
    }
}
function bindMouseHighlight() {
    const motion = matchMedia('(any-hover: hover) and (any-pointer: fine) and (forced-colors: none) and (prefers-reduced-motion: no-preference)');
    const contrast = matchMedia('(prefers-contrast: more), (prefers-reduced-transparency: reduce)');
    let target = null;
    let active = null;
    let clientX = 0;
    let clientY = 0;
    let frame = null;
    function clearActive() {
        active?.classList.remove('liquid-highlight');
        active?.style.removeProperty('--mouse-x');
        active?.style.removeProperty('--mouse-y');
        active?.style.removeProperty('--mx');
        active?.style.removeProperty('--my');
        active = null;
    }
    let glowNeedsClearing = true;
    function clearGlowItems() {
        if (!glowNeedsClearing)
            return;
        glowNeedsClearing = false;
        for (const el of document.querySelectorAll('.glass-glow-item')) {
            el.style.setProperty('--glow-opacity', '0');
        }
    }
    function clear() {
        if (frame !== null)
            cancelAnimationFrame(frame);
        frame = null;
        target = null;
        clearActive();
        clearGlowItems();
    }
    function paintGlowItems() {
        glowNeedsClearing = true;
        const proximity = 220;
        const items = [...document.querySelectorAll('.glass-glow-item')]
            .map(element => [element, element.getBoundingClientRect()]);
        for (const [el, bounds] of items) {
            if (!bounds.width || !bounds.height)
                continue;
            const dx = Math.max(bounds.left - clientX, 0, clientX - bounds.right);
            const dy = Math.max(bounds.top - clientY, 0, clientY - bounds.bottom);
            const dist = Math.hypot(dx, dy);
            if (dist < proximity) {
                const prox = Math.max(0, 1 - dist / proximity);
                const eased = dist === 0 ? 1 : prox * prox * (3 - 2 * prox);
                el.style.setProperty('--mx', (clientX - bounds.left).toFixed(1) + 'px');
                el.style.setProperty('--my', (clientY - bounds.top).toFixed(1) + 'px');
                el.style.setProperty('--glow-opacity', eased.toFixed(3));
            }
            else {
                el.style.setProperty('--glow-opacity', '0');
            }
        }
    }
    function paint() {
        frame = null;
        if (target !== active || !target?.isConnected)
            clearActive();
        active = target?.isConnected ? target : null;
        if (active) {
            const bounds = active.getBoundingClientRect();
            const lx = (clientX - bounds.left) + 'px';
            const ly = (clientY - bounds.top) + 'px';
            active.style.setProperty('--mouse-x', lx);
            active.style.setProperty('--mouse-y', ly);
            active.style.setProperty('--mx', lx);
            active.style.setProperty('--my', ly);
            active.classList.add('liquid-highlight');
        }
        paintGlowItems();
    }
    window.addEventListener('pointermove', event => {
        if (event.pointerType === 'touch' || !opticalGlow() || !motion.matches || contrast.matches) {
            clear();
            return;
        }
        clientX = event.clientX;
        clientY = event.clientY;
        const surface = event.target instanceof Element
            ? event.target.closest(highlightSelector)
            : null;
        if (surface instanceof HTMLElement && !surface.matches(':disabled, [aria-disabled="true"]')) {
            target = surface;
        }
        else {
            target = null;
        }
        frame ??= requestAnimationFrame(paint);
    }, { passive: true });
    root.addEventListener('pointerleave', clear);
    document.addEventListener('scroll', clear, { capture: true, passive: true });
    window.addEventListener('hashchange', clear);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    motion.addEventListener('change', clear);
    contrast.addEventListener('change', clear);
    new MutationObserver(clear).observe(root, { attributeFilter: ['data-motion', 'data-style'] });
}
function bindDesktopComposerGlow() {
    const main = document.querySelector('#main');
    if (!main)
        return;
    const forcedColors = matchMedia('(forced-colors: active)');
    let composer;
    let frame = 0, x = 0, y = 0;
    function clear() {
        if (frame)
            cancelAnimationFrame(frame);
        frame = 0;
        composer?.style.removeProperty('--glow-opacity');
        composer = undefined;
    }
    main.addEventListener('pointermove', (event) => {
        if (!(event instanceof PointerEvent))
            return;
        const target = event.target instanceof Element && event.target.closest('.agent-composer.glass-glow-item');
        if (!target || event.pointerType === 'touch' || forcedColors.matches || ['off', 'reduced'].includes(root.dataset.motion ?? '')) {
            clear();
            return;
        }
        if (target !== composer) {
            clear();
            composer = target;
        }
        x = event.clientX;
        y = event.clientY;
        if (frame)
            return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (!composer?.isConnected) {
                clear();
                return;
            }
            const bounds = composer.getBoundingClientRect();
            composer.style.setProperty('--mx', (x - bounds.left).toFixed(1) + 'px');
            composer.style.setProperty('--my', (y - bounds.top).toFixed(1) + 'px');
            composer.style.setProperty('--glow-opacity', '1');
        });
    }, { passive: true });
    main.addEventListener('pointerout', (event) => {
        if (event instanceof PointerEvent && event.target instanceof Node && composer?.contains(event.target) &&
            !(event.relatedTarget instanceof Node && composer.contains(event.relatedTarget)))
            clear();
    }, { passive: true });
    main.addEventListener('pointercancel', clear);
    window.addEventListener('hashchange', clear);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    forcedColors.addEventListener('change', clear);
    new MutationObserver(clear).observe(root, { attributeFilter: ['data-motion', 'data-style'] });
}
export function initLiquidGlass() {
    if (initialized)
        return;
    initialized = true;
    if (root.hasAttribute('data-desktop-lite')) {
        bindDesktopComposerGlow();
        return;
    }
    if (root.dataset.style !== 'pro')
        markSurfaces(document.body);
    new MutationObserver(() => {
        if (root.dataset.style !== 'pro')
            markSurfaces(document.body);
    }).observe(root, { attributeFilter: ['data-style'] });
    bindMouseHighlight();
    new MutationObserver(records => {
        if (root.dataset.style === 'pro')
            return;
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node instanceof HTMLElement)
                    markSurfaces(node);
            }
        }
    }).observe(document.body, { subtree: true, childList: true });
}
initLiquidGlass();
