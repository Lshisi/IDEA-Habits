/* Loader for the extension webviews. The HTML shell only links style.css and this file; everything else is
 * per tool window: <body data-view="commit|history|maven"> selects <view>.css, then tooltip.js, common.js and
 * <view>.js (in that order, from this file's directory). The view script finds its helpers on window.ideaKit. */
(() => {
  'use strict';
  const base = document.currentScript.src;
  const kind = document.body.dataset.view;
  if (!kind) { console.error('IDEA Habits: webview without data-view'); return; }
  const url = file => new URL(file, base).toString();
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = url(`${kind}.css`);
  document.head.append(stylesheet);
  /* async=false keeps classic scripts in insertion order, and they wait for the stylesheet above. */
  for (const file of ['tooltip.js', 'common.js', ...(kind === 'history' ? ['logGraph.js', 'logFiles.js'] : []), `${kind}.js`]) {
    const script = document.createElement('script');
    script.src = url(file);
    script.async = false;
    document.body.append(script);
  }
})();
