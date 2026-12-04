/* IDEA-style tooltips, shared by the tool windows (ui.js) and the diff view (diffView.js).
 *
 * The native `title` tooltip belongs to the browser, not to the IDE: it only appears after about a second of
 * holding still, as plain text in the system style, without the shortcut, and it can be neither placed nor
 * themed. The text lives in `data-tip` (newlines allowed), an optional shortcut in `data-tip-key`.
 *
 * `actionable()` replaces a button's native `disabled` attribute with `aria-disabled`, so a greyed-out button
 * still takes pointer events like any other and its tooltip shows too. `button.disabled = value` keeps working
 * through the accessor: clicks are swallowed and Tab skips the button. */
(() => {
  'use strict';
  /* Half a second, like VS Code's own hovers (workbench.hover.delay); IDEA waits 1.2 s (ide.tooltip.initialDelay).
   * While the pointer travels on from a tooltip that has just been dismissed, the next one comes sooner. */
  const INITIAL_DELAY = 500;
  const RESHOW_DELAY = 150;
  const RESHOW_WINDOW = 400;
  let node;
  let timer;
  let dismissed = 0;
  const anchorOf = target => target instanceof Element ? target.closest('[data-tip]') || undefined : undefined;

  function hide() {
    clearTimeout(timer);
    if (!node) return;
    node.remove();
    node = undefined;
    dismissed = Date.now();
  }

  function show(anchor) {
    hide();
    /* A focused field explains itself while it is being edited; an anchor that a re-render removed is gone. */
    if (!anchor.isConnected || anchor.matches('label, input, select, textarea') && anchor.contains(document.activeElement)) return;
    node = document.createElement('div');
    node.className = 'idea-tooltip';
    node.setAttribute('role', 'tooltip');
    const text = document.createElement('span');
    text.className = 'tip-text';
    text.textContent = anchor.dataset.tip;
    node.append(text);
    if (anchor.dataset.tipKey) {
      const key = document.createElement('kbd');
      key.className = 'tip-key';
      key.textContent = anchor.dataset.tipKey;
      node.append(key);
    }
    document.body.append(node);
    const rect = anchor.getBoundingClientRect();
    const size = node.getBoundingClientRect();
    const left = Math.max(2, Math.min(rect.left + (rect.width - size.width) / 2, window.innerWidth - size.width - 2));
    const top = rect.bottom + 6 + size.height <= window.innerHeight - 2 ? rect.bottom + 6 : rect.top - size.height - 6;
    node.style.left = `${left}px`;
    node.style.top = `${Math.max(2, top)}px`;
  }

  document.addEventListener('pointerover', event => {
    const anchor = anchorOf(event.target);
    if (!anchor || anchor === anchorOf(event.relatedTarget)) return;
    hide();
    const delay = Date.now() - dismissed < RESHOW_WINDOW ? RESHOW_DELAY : INITIAL_DELAY;
    timer = setTimeout(() => show(anchor), delay);
  });
  document.addEventListener('pointerout', event => { if (anchorOf(event.target) !== anchorOf(event.relatedTarget)) hide(); });
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);

  function actionable(button) {
    button.setAttribute('aria-disabled', 'false');
    /* Registered before the button's own handler, so stopImmediatePropagation keeps a greyed-out click from it. */
    button.addEventListener('click', event => {
      if (button.getAttribute('aria-disabled') !== 'true') return;
      event.preventDefault();
      event.stopImmediatePropagation();
    });
    Object.defineProperty(button, 'disabled', {
      get: () => button.getAttribute('aria-disabled') === 'true',
      set: value => {
        const disabled = !!value;
        button.setAttribute('aria-disabled', String(disabled));
        button.tabIndex = disabled ? -1 : 0;
      }
    });
    return button;
  }

  window.ideaTip = { actionable, hide };
})();
