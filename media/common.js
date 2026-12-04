/* Shared runtime for every tool window (commit / history / maven). ui.js loads this file first and then
 * <body data-view>.js; everything a renderer needs is exposed as window.ideaKit. Runs only inside the
 * extension webviews: all repository operations stay in the extension host. */
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const kind = document.body.dataset.view;
  const mac = navigator.userAgentData.platform === 'macOS';
  /* Toolbar captions follow the keybindings in package.json: the glyphs IDEA shows on macOS, the keys elsewhere. */
  const shortcut = (macKeys, otherKeys) => (mac ? `⌘${macKeys}` : `Ctrl+${otherKeys}`);
  /* IDEA "Open In": the file manager is part of the label, so the menu reads the same as in the IDE. */
  const revealLabel = mac ? '在“访达”中显示' : '在文件管理器中显示';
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
  const tagOutline = 'M13.45 7.5 7.01 13.94a.5.5 0 0 1-.71 0L2.06 9.7a.5.5 0 0 1 0-.71L8.5 2.55a.5.5 0 0 1 .42-.14l3.72.53a.5.5 0 0 1 .42.42l.53 3.72a.5.5 0 0 1-.14.42Z';
  function ideaIcon(name) {
    if (name !== 'mainBranch' && name !== 'currentBranch') return element('span', `idea-icon ij-${name}`);
    const namespace = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(namespace, 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('class', 'idea-icon');
    const shape = document.createElementNS(namespace, 'path');
    shape.setAttribute('d', tagOutline + (name === 'mainBranch' ? 'M11.75 5.5a1.25 1.25 0 1 0-2.5 0 1.25 1.25 0 1 0 2.5 0Z' : ''));
    if (name === 'mainBranch') {
      shape.setAttribute('fill', 'currentColor');
      shape.setAttribute('fill-rule', 'evenodd');
    } else {
      shape.setAttribute('fill', 'var(--bg)');
      shape.setAttribute('stroke', 'currentColor');
      shape.setAttribute('stroke-linecap', 'round');
      shape.setAttribute('stroke-linejoin', 'round');
    }
    icon.append(shape);
    if (name === 'currentBranch') {
      const dot = document.createElementNS(namespace, 'circle');
      dot.setAttribute('cx', '10.5'); dot.setAttribute('cy', '5.5'); dot.setAttribute('r', '1'); dot.setAttribute('fill', 'currentColor');
      icon.append(dot);
    }
    return icon;
  }
  /* `title` is the tooltip text; an icon-only button also needs it as its accessible name. */
  const button = (text, title, callback, className = 'tool-button') => {
    const node = window.ideaTip.actionable(element('button', className, text));
    node.type = 'button';
    if (title) node.dataset.tip = title;
    if (!text) node.setAttribute('aria-label', title);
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
    if (name.endsWith('.java')) return ideaIcon('java');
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
    node.dataset.tip = open ? '折叠' : '展开';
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
  let menuOrigin;
  let submenuTimer;
  function closeMenu(restoreFocus = false) {
    clearTimeout(submenuTimer);
    for (const menu of menus) menu.remove();
    menus = [];
    if (restoreFocus && menuOrigin?.isConnected) menuOrigin.focus({ preventScroll: true });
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
          opened.menuParent = node;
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
    menu.addEventListener('keydown', event => {
      const entries = [...menu.querySelectorAll(':scope > .menu-item:not([aria-disabled="true"])')];
      const index = entries.indexOf(document.activeElement);
      let next;
      if (event.key === 'ArrowDown') next = entries[(index + 1) % entries.length];
      else if (event.key === 'ArrowUp') next = entries[(index - 1 + entries.length) % entries.length];
      else if (event.key === 'Home') next = entries[0];
      else if (event.key === 'End') next = entries[entries.length - 1];
      else if (event.key === 'ArrowRight' && document.activeElement?.classList.contains('has-submenu')) {
        document.activeElement.click(); menus[depth + 1]?.querySelector('.menu-item:not([aria-disabled="true"])')?.focus();
      } else if (event.key === 'ArrowLeft' && depth > 0) {
        const parent = menu.menuParent;
        while (menus.length > depth) menus.pop().remove();
        parent?.focus();
      } else if (event.key === 'Escape') closeMenu(true);
      else return;
      event.preventDefault(); event.stopPropagation(); next?.focus();
    });
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    /* Submenus open to the right of their row, or to the left when the window ends there. */
    const wanted = depth > 0 && x + rect.width > window.innerWidth - 4 ? x - rect.width + 3 : x;
    menu.style.left = `${Math.max(4, Math.min(wanted, window.innerWidth - rect.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
    menus.push(menu);
  }
  function showMenu(items, x, y) {
    window.ideaTip.hide();
    closeMenu();
    menuOrigin = document.activeElement;
    openLevel(items, x, y, 0);
    menus[0]?.querySelector('.menu-item:not([aria-disabled="true"])')?.focus({ preventScroll: true });
  }
  document.addEventListener('pointerdown', event => { if (menus.some(menu => menu.contains(event.target))) return; closeMenu(); });
  window.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(true); });
  window.addEventListener('blur', () => closeMenu());
  document.addEventListener('scroll', event => {
    if (!menus.length) return;
    const depth = menus.indexOf(event.target);
    if (depth < 0) { closeMenu(); return; }
    clearTimeout(submenuTimer);
    while (menus.length > depth + 1) menus.pop().remove();
  }, true);

  /* Messages from the extension host are dispatched by type; each renderer registers its own handlers. */
  const handlers = new Map();
  const on = (type, handler) => handlers.set(type, [...(handlers.get(type) || []), handler]);
  window.addEventListener('message', event => {
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;
    /* The handlers re-render their trees; a tooltip whose anchor is about to be replaced goes with it. */
    window.ideaTip.hide();
    for (const handler of handlers.get(message.type) || []) handler(message);
  });
  /* Call once the renderer is built and its handlers are registered: the extension host answers "ready" with data. */
  const ready = () => { requestAnimationFrame(reportRendered); send('ready'); };

  function renderOperations(container, operations, busy) {
    container.replaceChildren();
    for (const state of operations || []) {
      // Running tasks already have native progress; these rows are for recovery actions.
      if (!state.operation && !state.pending && !state.conflicts) continue;
      const row = element('div', 'git-operation');
      const label = state.conflicts ? `${state.conflicts} 个冲突` : state.operation ? `${state.operation} 进行中` : '本地修改待恢复';
      row.append(element('strong', '', state.repoName), element('span', 'git-operation-label', label));
      const action = (label, action, disabled = false) => {
        const node = button(label, '', () => send('operationAction', { repoId: state.repoId, action }), 'operation-button');
        node.disabled = busy || disabled; row.append(node);
      };
      if (state.conflicts) action('解决冲突', 'resolve');
      if (state.operation) {
        action('继续', 'continue', !!state.conflicts);
        if (state.operation !== 'merge') action('跳过', 'skip');
        action('中止', 'abort');
      } else if (state.pending) action(state.pending.phase === 'saved' ? '恢复本地修改' : '完成恢复', 'restore', !!state.conflicts);
      /* IDEA "Revert Resolved": files resolved since the operation began get their conflict markers back. */
      if (state.resolved) action(`还原已解决（${state.resolved}）`, 'revertResolved', busy);
      if (state.pending && state.operation) row.append(element('span', 'muted', '操作前的本地修改已贮藏'));
      container.append(row);
    }
    container.hidden = !container.children.length;
  }

  window.ideaKit = {
    vscode, app, kind, saved, persist, send, on, element, byId, ideaIcon, button, checkbox, caret, splitPath, fileIcon,
    statusClass, pad, formatDate, fullName, showMenu, closeMenu, closeMenus: closeMenu, rendered: reportRendered, ready, renderOperations,
    mac, shortcut, revealLabel
  };
})();
