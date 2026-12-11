/* IDEA's Maven tool window, rendered in the extension webview (body[data-view="maven"]).
 * Shared helpers come from window.ideaKit (media/common.js); Maven state lives here.
 * The extension host executes selected goals as tracked VS Code tasks. */
(() => {
  'use strict';
  const kit = window.ideaKit;
  if (!kit) return;
  const { element, byId, button, checkbox, caret, showMenu, send, on } = kit;
  const expanded = new Set((kit.saved && kit.saved.mavenExpanded) || []);
  /* Codicon names for the row icons that are not image files (see maven.css for the image ones). */
  const CODEICONS = { gear: 'gear', plugin: 'extensions', goal: 'symbol-method', cloud: 'cloud' };
  let maven = { loading: true, roots: [], skipTests: false, offline: false };
  const selected = new Set();
  let selectionAnchor = '';
  let visibleNodes = new Map();
  let focusId = '';

  const persist = () => kit.persist({ mavenExpanded: [...expanded] });
  const run = (command, args) => send('command', { command: `ideaHabits.maven.${command}`, args });
  const goalOf = node => node.phase || node.goal;
  const actionIcon = name => element('span', `mv-glyph mv-${name}`);
  const icon = name => element('span', `mv-icon mv-icon-${name}` + (CODEICONS[name] ? ` codicon codicon-${CODEICONS[name]}` : ''));

  function toolbarButton(image, title, callback) {
    const node = button('', title, callback);
    node.setAttribute('aria-label', title);
    node.append(actionIcon(image));
    return node;
  }

  function selectedGoals() {
    return [...visibleNodes.values()].filter(node => selected.has(node.id) && goalOf(node))
      .map(node => ({ pomPath: node.pomPath, goal: goalOf(node) }));
  }

  function expandBranches(nodes) {
    for (const node of nodes) {
      if (node.children?.length) {
        expanded.add(node.id);
        expandBranches(node.children);
      }
    }
  }

  function renderToolbar() {
    const bar = byId('mv-toolbar');
    const action = (command, image, title) => toolbarButton(image, title, () => run(command));
    const separator = () => element('span', 'mv-separator');
    const arrow = toolbarButton('buttonDropTriangle', '同步 / 重新加载…', event => {
      const rect = event.currentTarget.getBoundingClientRect();
      showMenu([
        { label: '同步所有 Maven 项目', icon: 'mv-glyph mv-refresh', run: () => run('syncAll') },
        { label: '重新加载所有 Maven 项目', icon: 'mv-glyph mv-forceRefresh', run: () => run('reloadAll') }
      ], rect.left, rect.bottom + 2);
    });
    arrow.classList.add('mv-sync-arrow');
    arrow.setAttribute('aria-haspopup', 'menu');
    const toggleButton = (command, image, pressed, label) => {
      const node = action(command, image, `${label}：当前${pressed ? '开启，点击关闭' : '关闭，点击开启'}`);
      node.setAttribute('aria-pressed', String(pressed));
      return node;
    };
    const unlink = action('unlinkProject', 'remove', '取消链接 Maven 项目…');
    const build = toolbarButton('run', '运行选中的 Maven 目标', () => {
      const goals = selectedGoals();
      if (goals.length) run('runSelection', [goals]);
      else run('runGoal');
    });
    build.id = 'mv-run-selection';
    const dependencies = toolbarButton('dependencyAnalyzer', '分析 Maven 依赖（查看项目依赖树）', () => {
      const pomPath = byId('mv-tree').querySelector('.mv-row.selected')?.dataset.pomPath;
      run('showDependencies', pomPath ? [{ pomPath }] : []);
    });
    const expand = toolbarButton('expandAll', '全部展开', () => { expandBranches(maven.roots); renderTree(); });
    const collapse = toolbarButton('collapseAll', '全部折叠', () => { expanded.clear(); renderTree(); });
    const hasProjects = maven.roots.some(root => root.kind === 'project');
    for (const control of [unlink, build, dependencies, expand, collapse]) control.disabled = !hasProjects;
    bar.replaceChildren(
      action('syncAll', 'refresh', '同步所有 Maven 项目（重新扫描 pom.xml）'), arrow,
      action('generateSources', 'updateFolders', '生成源代码并更新所有项目的文件夹'),
      action('downloadSources', 'download', '下载源代码和/或文档…'), separator(),
      action('addProject', 'add', '添加 Maven 项目…'), unlink, separator(),
      build, action('executeGoal', 'runAnything', '执行 Maven 命令…（输入命令，或选择最近的命令）'),
      toggleButton('offline', 'toggleOfflineMode', maven.offline, '离线模式'),
      toggleButton('skipTests', 'showIgnored', maven.skipTests, '跳过测试'), separator(),
      dependencies, separator(), expand, collapse, separator(), action('settings', 'settings', 'Maven 设置'));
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
    if (goalOf(node)) {
      const goals = selectedGoals();
      const label = goals.length > 1 ? `运行所选 ${goals.length} 个目标` : `运行 '${node.label}'`;
      return [{ label, run: () => run('runSelection', [goals]) }, '-', open];
    }
    if (node.kind === 'plugin') return [{ label: '运行目标…', run: () => run('goal', pom) }, '-', open];
    return [];
  }

  function paintSelection() {
    for (const line of byId('mv-tree').querySelectorAll('.mv-row')) {
      const active = selected.has(line.dataset.id);
      line.classList.toggle('selected', active);
      line.setAttribute('aria-selected', String(active));
    }
    const count = selectedGoals().length;
    const label = count ? `运行所选 ${count} 个 Maven 目标` : '运行 Maven 构建…（选择项目与目标）';
    const build = byId('mv-run-selection');
    build.dataset.tip = label;
    build.setAttribute('aria-label', label);
  }

  function select(node, line, event) {
    if (event.shiftKey && visibleNodes.has(selectionAnchor)) {
      const order = [...visibleNodes.keys()];
      const from = order.indexOf(selectionAnchor);
      const to = order.indexOf(node.id);
      if (!event.metaKey && !event.ctrlKey) selected.clear();
      for (const id of order.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.add(id);
    } else if (event.metaKey || event.ctrlKey) {
      if (selected.has(node.id)) selected.delete(node.id); else selected.add(node.id);
      selectionAnchor = node.id;
    } else {
      selected.clear();
      selected.add(node.id);
      selectionAnchor = node.id;
    }
    line.focus({ preventScroll: true });
    paintSelection();
  }

  function toggleBranch(node) {
    if (expanded.has(node.id)) expanded.delete(node.id); else expanded.add(node.id);
    renderTree();
  }

  function activate(node) {
    if (node.children?.length) toggleBranch(node);
    else if (goalOf(node)) run('runSelection', [selectedGoals()]);
    else if (node.kind === 'plugin') run('goal', [{ pomPath: node.pomPath }]);
  }

  function focusNeighbor(id, step, event) {
    const rows = [...byId('mv-tree').querySelectorAll('.mv-row')];
    const target = rows[rows.findIndex(line => line.dataset.id === id) + step];
    if (target) select(visibleNodes.get(target.dataset.id), target, event);
  }

  function row(node, depth) {
    const children = node.children || [];
    const open = expanded.has(node.id);
    const line = element('div', `mv-row mv-${node.kind}`);
    line.dataset.id = node.id;
    if (node.pomPath) line.dataset.pomPath = node.pomPath;
    line.tabIndex = 0;
    line.dataset.tip = node.tooltip || node.label;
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
      play.append(actionIcon('run'));
      line.append(play);
    }
    line.addEventListener('click', event => {
      if (event.target.closest('button, input') || event.detail > 1) return;
      select(node, line, event);
    });
    line.addEventListener('dblclick', event => {
      if (event.target.closest('button, input') || event.shiftKey || event.metaKey || event.ctrlKey) return;
      activate(node);
    });
    line.addEventListener('contextmenu', event => {
      event.preventDefault();
      if (!selected.has(node.id)) select(node, line, {});
      else line.focus({ preventScroll: true });
      const items = rowMenu(node);
      if (items.length) showMenu(items, event.clientX, event.clientY);
    });
    line.addEventListener('keydown', event => {
      /* Keys pressed on the chevron or the inline ▷ belong to that button, which already handles them. */
      if (event.target !== line) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (event.repeat) return;
        if (!selected.has(node.id)) select(node, line, {});
        activate(node);
      }
      else if (event.key === 'ArrowLeft' && open) { event.preventDefault(); toggleBranch(node); }
      else if (event.key === 'ArrowRight' && children.length && !open) { event.preventDefault(); toggleBranch(node); }
      else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); focusNeighbor(node.id, 1, event); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); focusNeighbor(node.id, -1, event); }
      else if (event.key === ' ' && node.kind === 'profile') { event.preventDefault(); run('toggleProfile', [{ id: node.profile }]); }
    });
    return { line, open, children };
  }

  /* The expansion set is the only persisted state; every render writes it back (the shared caret no longer does). */
  function renderTree() {
    persist();
    const tree = byId('mv-tree');
    const scroll = tree.scrollTop;
    const restoreFocus = tree.contains(document.activeElement);
    tree.replaceChildren();
    visibleNodes = new Map();
    if (maven.loading) tree.append(empty('refresh', '正在扫描 pom.xml…', ''));
    else if (!maven.roots.length) tree.append(empty('folder-library', '工作区里没有 Maven 项目', '点击工具栏的 + 添加 pom.xml'));
    const walk = (node, depth) => {
      visibleNodes.set(node.id, node);
      const { line, open, children } = row(node, depth);
      tree.append(line);
      if (open) for (const child of children) walk(child, depth + 1);
    };
    for (const root of maven.roots) walk(root, 0);
    for (const id of selected) if (!visibleNodes.has(id)) selected.delete(id);
    paintSelection();
    tree.scrollTop = scroll;
    if (restoreFocus && focusId) {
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
      <div class="mv-tree" id="mv-tree" role="tree" aria-label="Maven 项目" aria-multiselectable="true"></div>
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
