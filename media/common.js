/* Shared runtime for every tool window (commit / history / maven). ui.js loads this file first and then
 * <body data-view>.js; everything a renderer needs is exposed as window.ideaKit. Runs only inside the
 * extension webviews: all repository operations stay in the extension host. */
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const kind = document.body.dataset.view;
  /* Each webview keeps one persisted snapshot (expand state, draft tab, column widths ...). */
  let saved = vscode.getState() || {};
  const persist = patch => { saved = { ...saved, ...patch }; vscode.setState(saved); };
  const send = (type, data = {}) => vscode.postMessage({ type, ...data });
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const byId = id => document.getElementById(id);
  const button = (text, title, callback, className = 'tool-button') => {
    const node = element('button', className, text);
    node.title = title;
    node.type = 'button';
    node.addEventListener('click', callback);
    return node;
  };
  const checkbox = (checked, partial, callback, disabled = false) => {
    const node = element('input', 'checkbox');
    node.type = 'checkbox';
    node.checked = checked;
    node.indeterminate = partial;
    node.disabled = disabled;
    node.addEventListener('click', event => event.stopPropagation());
    node.addEventListener('change', () => callback(node.checked));
    return node;
  };
  const splitPath = path => {
    const slash = path.lastIndexOf('/');
    return { name: path.slice(slash + 1), directory: slash < 0 ? '' : path.slice(0, slash) };
  };
  const fileIcon = path => {
    const name = splitPath(path).name;
    if (name.endsWith('.java')) return element('span', 'file-icon java codicon codicon-symbol-class');
    if (name === 'pom.xml') return element('span', 'file-icon maven', 'm');
    if (/\.(ts|tsx)$/.test(name)) return element('span', 'file-icon typescript', 'TS');
    if (name.endsWith('.vue')) return element('span', 'file-icon added codicon codicon-code');
    if (name.endsWith('.sql')) return element('span', 'file-icon sql codicon codicon-database');
    if (/\.md$/i.test(name)) return element('span', 'file-icon markdown codicon codicon-markdown');
    if (/\.(xml|ya?ml|json)$/i.test(name)) return element('span', 'file-icon codicon codicon-file-code');
    return element('span', 'file-icon codicon codicon-file');
  };
  const statusClass = code => code === 'A' || code === '?' ? 'added' : code === 'D' ? 'deleted' : code === 'U' ? 'conflicted' : 'modified';
  const pad = value => String(value).padStart(2, '0');
  /* IDEA's Date column: 2026/11/28 19:26. */
  const formatDate = time => {
    const date = new Date(time * 1000);
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  /* Commit times are seconds; shelf and stash timestamps are converted before they get here. */
  const fullName = seconds => new Date(seconds * 1000).toLocaleString('zh-CN', { hour12: false });
  /* IDEA's disclosure triangle. The store is toggled, then the caller re-renders (and persists) its tree. */
  function caret(open, key, store, rerender) {
    const node = element('button', 'caret');
    node.type = 'button';
    node.title = open ? '折叠' : '展开';
    node.append(element('span', `codicon ${open ? 'codicon-chevron-down' : 'codicon-chevron-right'}`));
    node.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      if (store.has(key)) store.delete(key); else store.add(key);
      rerender();
    });
    return node;
  }
  window.addEventListener('error', event => send('webviewError', { message: String(event.message || event.error) }));
  window.addEventListener('unhandledrejection', event => send('webviewError', { message: String(event.reason && event.reason.stack || event.reason) }));
  const reportRendered = () => {
    const rect = app.getBoundingClientRect();
    send('rendered', { width: Math.round(rect.width), height: Math.round(rect.height), children: app.children.length, visibility: document.visibilityState });
  };

  /* IDEA-style popup menu, built in the page because webviews have no native context menu.
   * Items: { label, run, danger?, hint?, icon?, disabled?, items? }; "-" is a separator; items = submenu. */
  let menus = [];
  let submenuTimer;
  function closeMenu() {
    clearTimeout(submenuTimer);
    for (const menu of menus) menu.remove();
    menus = [];
  }
  function openLevel(items, x, y, depth) {
    /* Opening a level closes everything deeper, so hovering another row of the parent replaces its submenu. */
    while (menus.length > depth) menus.pop().remove();
    clearTimeout(submenuTimer);
    const menu = element('div', 'context-menu');
    menu.setAttribute('role', 'menu');
    for (const item of items) {
      if (item === '-') { menu.append(element('div', 'menu-separator')); continue; }
      const children = Array.isArray(item.items) && item.items.length ? item.items : null;
      const node = button(item.label, item.title || '', children ? () => {} : () => { closeMenu(); item.run(); },
        'menu-item' + (item.danger ? ' danger' : '') + (children ? ' has-submenu' : ''));
      node.setAttribute('role', 'menuitem');
      node.disabled = !!item.disabled;
      const entry = element('span', 'menu-entry');
      if (item.icon) entry.append(element('span', `codicon ${item.icon} menu-icon`));
      entry.append(element('span', 'menu-label', item.label));
      node.replaceChildren(entry);
      if (item.hint) node.append(element('span', 'menu-hint', item.hint));
      if (children) {
        node.setAttribute('aria-haspopup', 'menu');
        node.append(element('span', 'codicon codicon-chevron-right submenu-mark'));
        let opened = null;
        const open = () => {
          if (menus[depth + 1] === opened) return;
          const rect = node.getBoundingClientRect();
          openLevel(children, rect.right - 3, rect.top - 5, depth + 1);
          opened = menus[depth + 1];
        };
        node.addEventListener('pointerenter', open);
        node.addEventListener('click', open);
      } else {
        /* A short delay keeps a submenu open while the pointer crosses the rows below it. */
        node.addEventListener('pointerenter', () => {
          submenuTimer = setTimeout(() => { while (menus.length > depth + 1) menus.pop().remove(); }, 160);
        });
      }
      menu.append(node);
    }
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    /* Submenus open to the right of their row, or to the left when the window ends there. */
    const wanted = depth > 0 && x + rect.width > window.innerWidth - 4 ? x - rect.width + 3 : x;
    menu.style.left = `${Math.max(4, Math.min(wanted, window.innerWidth - rect.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
    menus.push(menu);
  }
  function showMenu(items, x, y) {
    closeMenu();
    openLevel(items, x, y, 0);
  }
  document.addEventListener('pointerdown', event => { if (menus.some(menu => menu.contains(event.target))) return; closeMenu(); });
  window.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  window.addEventListener('blur', closeMenu);
  document.addEventListener('scroll', closeMenu, true);

  /* Messages from the extension host are dispatched by type; each renderer registers its own handlers. */
  const handlers = new Map();
  const on = (type, handler) => handlers.set(type, [...(handlers.get(type) || []), handler]);
  window.addEventListener('message', event => {
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;
    for (const handler of handlers.get(message.type) || []) handler(message);
  });
  /* Call once the renderer is built and its handlers are registered: the extension host answers "ready" with data. */
  const ready = () => { requestAnimationFrame(reportRendered); send('ready'); };

  window.ideaKit = {
    vscode, app, kind, saved, persist, send, on, element, byId, button, checkbox, caret, splitPath, fileIcon,
    statusClass, pad, formatDate, fullName, showMenu, closeMenu, closeMenus: closeMenu, rendered: reportRendered, ready
  };
})();
