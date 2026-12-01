/* IDEA's Maven tool window, rendered in the extension webview (body[data-view="maven"]).
 * Shared helpers come from window.ideaKit (media/common.js); Maven state lives here.
 * Every Maven run is a message to the extension host, which calls Maven for Java. */
(() => {
  'use strict';
  const kit = window.ideaKit;
  if (!kit) return;
  const { element, byId, button, checkbox, caret, showMenu, send, on } = kit;
  const expanded = new Set((kit.saved && kit.saved.mavenExpanded) || []);
  /* Codicon names for the row icons that are not image files (see maven.css for the image ones). */
  const CODEICONS = { gear: 'gear', plugin: 'extensions', goal: 'symbol-method', cloud: 'cloud' };
  let maven = { loading: true, roots: [], skipTests: false, offline: false };
  let selected = '';
  let focusId = '';

  const persist = () => kit.persist({ mavenExpanded: [...expanded] });
  const run = (command, args) => send('command', { command: `ideaHabits.maven.${command}`, args });
  const glyph = name => element('span', `codicon codicon-${name}`);
  const icon = name => element('span', `mv-icon mv-icon-${name}` + (CODEICONS[name] ? ` codicon codicon-${CODEICONS[name]}` : ''));
  const badged = (main, badge) => { const node = element('span', 'mv-badged'); node.append(glyph(main), glyph(badge)); return node; };

  /* Toolbar in IDEA's order: Sync ▾ | Generate sources, Download sources | Add, Unlink | Run, Execute, Offline, Skip tests | Settings. */
  function renderToolbar() {
    const bar = byId('mv-toolbar');
    bar.replaceChildren();
    const action = (command, title, content, className = 'tool-button') => {
      const node = button('', title, () => run(command), className);
      node.append(...content);
      return node;
    };
    const separator = () => element('span', 'mv-separator');
    /* "Sync All" is a split button: the arrow opens Sync / Reload, like IDEA's ▾. */
    const split = element('div', 'mv-split');
    split.append(action('syncAll', '同步所有 Maven 项目（重新扫描 pom.xml）', [glyph('sync')], 'tool-button mv-split-main'));
    const arrow = button('', '同步 / 重新加载…', event => {
      const rect = event.currentTarget.getBoundingClientRect();
      showMenu([
        { label: '同步所有 Maven 项目', icon: 'codicon-sync', run: () => run('syncAll') },
        { label: '重新加载所有 Maven 项目', icon: 'codicon-sync mv-reload', run: () => run('reloadAll') }
      ], rect.left, rect.bottom + 2);
    }, 'tool-button mv-split-arrow');
    arrow.append(glyph('chevron-down'));
    split.append(arrow);
    const toggleButton = (command, image, on, label) => {
      const node = action(command, `${label}：当前${on ? '开启，点击关闭' : '关闭，点击开启'}`, [element('span', `mv-image mv-image-${image}`)], 'tool-button mv-toggle');
      node.classList.toggle('active', on);
      node.setAttribute('aria-pressed', String(on));
      return node;
    };
    bar.append(
      split, separator(),
      action('generateSources', '生成源代码并更新所有项目的文件夹', [badged('folder', 'sync')]),
      action('downloadSources', '下载源代码和/或文档…', [glyph('cloud-download')]), separator(),
      action('addProject', '添加 Maven 项目…', [glyph('add')]),
      action('unlinkProject', '取消链接 Maven 项目…', [glyph('remove')]), separator(),
      action('runGoal', '运行 Maven 构建…（选择项目与目标）', [glyph('play')]),
      action('executeGoal', '执行 Maven 命令…（输入命令，或选择最近的命令）', [glyph('terminal')]),
      toggleButton('offline', 'offline', maven.offline, '离线模式'),
      toggleButton('skipTests', 'skip-tests', maven.skipTests, '跳过测试'), separator(),
      action('settings', 'Maven 设置', [glyph('settings-gear')]));
  }

  function empty(iconName, title, hint) {
    const box = element('div', 'empty-state');
    box.append(element('span', `empty-mark codicon codicon-${iconName}`), element('strong', '', title));
    if (hint) box.append(element('span', 'muted', hint));
    return box;
  }

  /* IDEA's row menus: run on the POM, open it, effective POM, unlink. */
  function rowMenu(node) {
    const pom = [{ pomPath: node.pomPath }];
    const open = { label: '打开 pom.xml', run: () => run('openPom', pom) };
    if (node.kind === 'project') return [
      { label: '运行阶段或收藏命令…', run: () => run('projectGoal', pom) }, open,
      { label: '显示有效 POM', run: () => run('effectivePom', pom) }, '-',
      { label: '取消链接 Maven 项目…', danger: true, run: () => run('unlinkProject', pom) }
    ];
    if (node.kind === 'phase') return [{ label: `运行 '${node.label}'`, run: () => run('phase', [{ pomPath: node.pomPath, phase: node.phase }]) }, '-', open];
    if (node.kind === 'goal') return [{ label: `运行 '${node.label}'`, run: () => run('goal', [{ pomPath: node.pomPath, goal: node.goal }]) }, '-', open];
    if (node.kind === 'plugin') return [{ label: '运行目标…', run: () => run('goal', pom) }, '-', open];
    return [];
  }

  /* A click selects; on a branch it toggles, on a phase or goal it runs, like the native tree did. */
  function activate(node) {
    selected = node.id;
    if ((node.children || []).length) {
      if (expanded.has(node.id)) expanded.delete(node.id); else expanded.add(node.id);
      renderTree();
      return;
    }
    if (node.kind === 'phase') run('phase', [{ pomPath: node.pomPath, phase: node.phase }]);
    else if (node.kind === 'goal') run('goal', [{ pomPath: node.pomPath, goal: node.goal }]);
    else if (node.kind === 'plugin') run('goal', [{ pomPath: node.pomPath }]);
    renderTree();
  }

  function focusNeighbor(id, step) {
    const rows = [...byId('mv-tree').querySelectorAll('.mv-row')];
    const target = rows[rows.findIndex(line => line.dataset.id === id) + step];
    if (target) target.focus();
  }

  function row(node, depth) {
    const children = node.children || [];
    const open = expanded.has(node.id);
    const line = element('div', `mv-row mv-${node.kind}${selected === node.id ? ' selected' : ''}`);
    line.dataset.id = node.id;
    line.tabIndex = 0;
    line.title = node.tooltip || node.label;
    line.setAttribute('role', 'treeitem');
    line.setAttribute('aria-level', String(depth + 1));
    if (children.length) line.setAttribute('aria-expanded', String(open));
    line.style.paddingLeft = `${6 + depth * 16}px`;
    line.append(children.length ? caret(open, node.id, expanded, renderTree) : element('span', 'mv-caret-space'));
    if (node.kind === 'profile') line.append(checkbox(!!node.checked, false, checked => run('toggleProfile', [{ id: node.profile }])));
    else line.append(icon(node.icon));
    /* IDEA: with "Skip Tests" on, the test phase is struck through and still runnable. */
    line.append(element('span', `mv-label${node.skipped ? ' mv-skipped' : ''}`, node.label));
    if (node.description) line.append(element('span', 'mv-description', node.description));
    if (node.kind === 'project') {
      const play = button('', '运行阶段或收藏命令…', event => { event.stopPropagation(); run('projectGoal', [{ pomPath: node.pomPath }]); }, 'mv-inline');
      play.append(glyph('play'));
      line.append(play);
    }
    line.addEventListener('click', () => activate(node));
    line.addEventListener('contextmenu', event => {
      event.preventDefault();
      for (const other of byId('mv-tree').querySelectorAll('.mv-row.selected')) other.classList.remove('selected');
      selected = node.id;
      line.classList.add('selected');
      const items = rowMenu(node);
      if (items.length) showMenu(items, event.clientX, event.clientY);
    });
    line.addEventListener('keydown', event => {
      /* Keys pressed on the chevron or the inline ▷ belong to that button, which already handles them. */
      if (event.target !== line) return;
      if (event.key === 'Enter') { event.preventDefault(); activate(node); }
      else if (event.key === 'ArrowLeft' && open) { event.preventDefault(); activate(node); }
      else if (event.key === 'ArrowRight' && children.length && !open) { event.preventDefault(); activate(node); }
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); focusNeighbor(node.id, 1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); focusNeighbor(node.id, -1); }
      else if (event.key === ' ' && node.kind === 'profile') { event.preventDefault(); run('toggleProfile', [{ id: node.profile }]); }
    });
    return { line, open, children };
  }

  /* The expansion set is the only persisted state; every render writes it back (the shared caret no longer does). */
  function renderTree() {
    persist();
    const tree = byId('mv-tree');
    const scroll = tree.scrollTop;
    tree.replaceChildren();
    if (maven.loading) tree.append(empty('refresh', '正在扫描 pom.xml…', ''));
    else if (!maven.roots.length) tree.append(empty('folder-library', '工作区里没有 Maven 项目', '点击工具栏的 + 添加 pom.xml'));
    const walk = (node, depth) => {
      const { line, open, children } = row(node, depth);
      tree.append(line);
      if (open) for (const child of children) walk(child, depth + 1);
    };
    for (const root of maven.roots) walk(root, 0);
    tree.scrollTop = scroll;
    if (focusId) {
      const target = [...tree.querySelectorAll('.mv-row')].find(line => line.dataset.id === focusId);
      if (target) target.focus();
    }
  }

  function renderMaven() {
    renderToolbar();
    renderTree();
  }

  function buildMaven() {
    kit.app.innerHTML = `<main class="mv-layout">
      <div class="mv-toolbar" id="mv-toolbar" role="toolbar" aria-label="Maven"></div>
      <div class="mv-tree" id="mv-tree" role="tree" aria-label="Maven 项目"></div>
    </main>`;
    byId('mv-tree').addEventListener('focusin', event => {
      const line = event.target.closest('.mv-row');
      if (line) focusId = line.dataset.id;
    });
    renderMaven();
  }

  /* The whole tree arrives in one message: profiles, every root project with its modules. */
  on('tree', message => {
    if (!message || typeof message !== 'object') return;
    maven = { loading: !!message.loading, roots: message.roots || [], skipTests: !!message.skipTests, offline: !!message.offline };
    renderMaven();
  });
  buildMaven();
  requestAnimationFrame(() => kit.rendered());
  send('ready');
})();
