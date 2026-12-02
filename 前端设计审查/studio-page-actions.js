// Multiple independent forms share some pages. Keep their native submit controls and
// event handlers, and emphasize just the current page's main action.
const candidates = 'button.primary, a.primary, .btn-primary';

export function bindPageActions(main) {
  let pending = false;
  function update() {
    pending = false;
    const buttons = [...main.querySelectorAll(candidates)].filter(button => !button.closest('dialog, [popover]'));
    const shown = buttons.filter(button => button.checkVisibility({ visibilityProperty: true }));
    const primary = shown.findLast(button => button.matches('[data-tool-action="confirm"]:enabled')) ??
      shown.find(button => button.matches('.agent-send, [data-focus-form], [data-add-model]')) ??
      shown.find(button => button.matches('[type="submit"]') && !button.closest('details')) ??
      shown[0];
    // Hidden pages can be mounted before their entrance transition finishes.
    // Give only actual competing actions a secondary treatment.
    const secondary = new Set(shown.filter(button => primary && button !== primary && !button.disabled));
    for (const button of buttons) button.toggleAttribute('data-secondary-action', secondary.has(button));
  }
  function queue() {
    if (!pending) { pending = true; queueMicrotask(update); }
  }
  const containsAction = node => node.nodeType === 1 && (node.matches(candidates) || node.querySelector(candidates));
  new MutationObserver(changes => {
    if (changes.some(change => change.type === 'attributes' ? containsAction(change.target) :
      [...change.addedNodes, ...change.removedNodes].some(containsAction))) queue();
  }).observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open', 'disabled'] });
  main.addEventListener('toggle', queue, true);
  window.addEventListener('resize', queue);
  update();
}
