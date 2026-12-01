/* Runs only inside the extension webviews. All repository operations stay in the extension host. */
(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const kind = document.body.dataset.view;
  const persisted = vscode.getState() || {};
  const collapsed = new Set(persisted.collapsed || []);
  const closedFolders = new Set(persisted.closedFolders || []);
  const collapsedGroups = new Set(persisted.collapsedGroups || []);
  const openedGroups = new Set(persisted.openedGroups || []);
  const pendingDetail = new Map();
  const ALL_BRANCHES = '*';
  let state = { repos: [], selected: [], recent: [], draft: '', busy: false, notice: '' };
  let history = { commits: [], branches: [], repos: [], repoId: '', ref: '', busy: false };
  let compare = null;
  let contextMenu = null;
  let activeFile = '';
  let activeCommit = '';
  let author = '';
  let dateRange = 'all';
  const COLUMNS_DEFAULT = { tree: 300, detail: 360 };
  let columns = { ...COLUMNS_DEFAULT, ...(persisted.columns || {}) };
  let columnsChosen = false;
  let draftTimer;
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
  const formatDate = time => {
    const date = new Date(time * 1000);
    const now = new Date();
    const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (sameDay(date, now)) return `今天 ${clock}`;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (sameDay(date, yesterday)) return `昨天 ${clock}`;
    const day = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return date.getFullYear() === now.getFullYear() ? day : `${date.getFullYear()}-${day}`;
  };
  const fullName = time => new Date(time * 1000).toLocaleString('zh-CN', { hour12: false });
  const persistFolders = () => vscode.setState({ collapsed: [...collapsed], closedFolders: [...closedFolders], openedGroups: [...openedGroups], collapsedGroups: [...collapsedGroups], columns });
  function applyColumns() {
    byId('history-content').style.setProperty('--tree', columns.tree + 'px');
    byId('history-content').style.setProperty('--detail', columns.detail + 'px');
  }
  /* IDEA-style splitters between the three panes; the widths are remembered by the extension host. */
  function resizer(node, edge) {
    node.addEventListener('pointerdown', event => {
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      const start = event.clientX;
      const before = { ...columns };
      document.body.classList.add('column-resizing');
      const move = current => {
        const delta = current.clientX - start;
        if (edge === 'tree') columns.tree = Math.round(Math.min(640, Math.max(180, before.tree + delta)));
        else columns.detail = Math.round(Math.min(760, Math.max(220, before.detail - delta)));
        applyColumns();
      };
      const finish = () => {
        node.removeEventListener('pointermove', move);
        document.body.classList.remove('column-resizing');
        columnsChosen = true;
        persistFolders();
        send('columns', { tree: columns.tree, detail: columns.detail });
      };
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', finish, { once: true });
      node.addEventListener('pointercancel', finish, { once: true });
    });
  }
  window.addEventListener('error', event => send('webviewError', { message: String(event.message || event.error) }));
  window.addEventListener('unhandledrejection', event => send('webviewError', { message: String(event.reason && event.reason.stack || event.reason) }));
  const reportRendered = () => {
    const rect = app.getBoundingClientRect();
    send('rendered', { width: Math.round(rect.width), height: Math.round(rect.height), children: app.children.length, visibility: document.visibilityState });
  };

  function buildCommit() {
    app.innerHTML = `<main class="commit-layout">
      <div class="toolbar" id="commit-toolbar"></div>
      <div id="change-tree" class="change-tree" role="tree" aria-label="待提交文件"></div>
      <footer class="commit-footer">
        <div class="commit-options"><label id="amend-label"><input type="checkbox" id="amend"> 修改上一次提交</label><select id="recent-messages" aria-label="最近的提交说明"><option value="">最近的说明…</option></select></div>
        <textarea id="commit-message" aria-label="提交说明" placeholder="填写提交说明…" spellcheck="false"></textarea>
        <div class="selection-summary" id="selection-summary">勾选要提交的文件</div>
        <div class="commit-buttons"><button id="submit" class="primary">提交</button><button id="submit-push" class="secondary">提交并推送…</button></div>
        <div id="commit-notice" class="notice" role="status"></div>
      </footer>
    </main>`;
    const tools = byId('commit-toolbar');
    const glyph = (name) => { const span = element('span', `codicon codicon-${name}`); return span; };
    tools.append(button('', '刷新改动', () => send('refresh')).appendChild(glyph('refresh')).parentNode,
      button('', '折叠 / 展开仓库', () => {
        const groups = GROUPS.map(group => ({
          key: group.key,
          repos: state.repos.filter(repo => repo.changes.some(group.accepts))
        })).filter(group => group.repos.length);
        const allCollapsed = groups.every(group => collapsedGroups.has(group.key) &&
          group.repos.every(repo => collapsed.has(`${repo.id}:${group.key}`)));
        for (const group of groups) {
          if (allCollapsed) collapsedGroups.delete(group.key); else collapsedGroups.add(group.key);
          for (const repo of group.repos) {
            const key = `${repo.id}:${group.key}`;
            if (allCollapsed) collapsed.delete(key); else collapsed.add(key);
          }
        }
        persistFolders();
        renderChanges();
      }).appendChild(glyph('collapse-all')).parentNode,
      button('', '打开底部 Git 日志 · ⌘9', () => send('showLog')).appendChild(glyph('git-commit')).parentNode);
    const hint = element('span', 'toolbar-hint', '正在读取仓库…');
    hint.id = 'repo-summary';
    hint.title = '未勾选的文件不会进入提交';
    tools.append(hint);
    const message = byId('commit-message');
    message.addEventListener('input', () => {
      state.draft = message.value;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => send('draft', { value: message.value }), 180);
      updateCommitControls();
    });
    message.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        requestCommit(event.shiftKey);
      }
    });
    byId('recent-messages').addEventListener('change', event => {
      if (event.target.value === '') return;
      message.value = state.recent[Number(event.target.value)];
      state.draft = message.value;
      send('draft', { value: message.value });
      event.target.value = '';
      updateCommitControls();
    });
    byId('submit').addEventListener('click', () => requestCommit(false));
    byId('submit-push').addEventListener('click', () => requestCommit(true));
    byId('amend').addEventListener('change', updateCommitControls);
    renderChanges();
  }

  function requestCommit(push) {
    if (state.busy || !state.selected.length || !byId('commit-message').value.trim()) return;
    clearTimeout(draftTimer);
    send('draft', { value: byId('commit-message').value });
    send('commit', { push, amend: byId('amend').checked });
  }

  /* IDEA-style popup menu: built in the page because webviews have no native context menu. */
  function closeMenu() {
    if (contextMenu) contextMenu.remove();
    contextMenu = null;
  }
  function showMenu(items, x, y) {
    closeMenu();
    contextMenu = element('div', 'context-menu');
    contextMenu.setAttribute('role', 'menu');
    for (const item of items) {
      if (item === '-') { contextMenu.append(element('div', 'menu-separator')); continue; }
      const node = button(item.label, '', () => { closeMenu(); item.run(); }, 'menu-item' + (item.danger ? ' danger' : ''));
      node.setAttribute('role', 'menuitem');
      if (item.hint) node.append(element('span', 'menu-hint', item.hint));
      contextMenu.append(node);
    }
    document.body.append(contextMenu);
    const rect = contextMenu.getBoundingClientRect();
    contextMenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 4))}px`;
    contextMenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))}px`;
  }
  document.addEventListener('pointerdown', event => { if (contextMenu && !contextMenu.contains(event.target)) closeMenu(); });
  window.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  window.addEventListener('blur', closeMenu);
  document.addEventListener('scroll', closeMenu, true);

  /* IDEA-style commit tool window: changelist group → repository → file, one indent step per level.
   * Unversioned files form their own group, like IDEA's "Unversioned Files" changelist. */
  const GROUPS = [
    { key: 'changes', title: '更改', accepts: file => !file.untracked },
    { key: 'unversioned', title: '未版本控制的文件', accepts: file => file.untracked }
  ];

  function caret(open, key, store, rerender) {
    const node = element('button', 'caret');
    node.type = 'button';
    node.title = open ? '折叠' : '展开';
    node.append(element('span', `codicon ${open ? 'codicon-chevron-down' : 'codicon-chevron-right'}`));
    node.addEventListener('click', event => {
      event.stopPropagation();
      if (store.has(key)) store.delete(key); else store.add(key);
      persistFolders();
      rerender();
    });
    return node;
  }

  function renderChanges() {
    const container = byId('change-tree');
    const scroll = container.scrollTop;
    container.replaceChildren();
    const selected = new Set(state.selected);
    const repos = state.repos.map((repo, index) => ({ ...repo, index }));
    let displayed = 0;
    for (const group of GROUPS) {
      const members = repos.map(repo => ({ ...repo, changes: repo.changes.filter(group.accepts) }))
        .filter(repo => repo.changes.length || (group.key === 'changes' && repo.error));
      const files = members.flatMap(repo => repo.changes).filter(file => !file.conflict);
      if (!members.length) continue;
      displayed++;
      const open = !collapsedGroups.has(group.key);
      const checkedCount = files.filter(file => selected.has(file.id)).length;
      const root = element('div', 'changes-root');
      root.setAttribute('role', 'treeitem');
      root.setAttribute('aria-level', '1');
      root.setAttribute('aria-expanded', String(open));
      root.append(caret(open, group.key, collapsedGroups, renderChanges),
        checkbox(files.length > 0 && checkedCount === files.length, checkedCount > 0 && checkedCount < files.length,
          checked => send('select', { ids: files.map(file => file.id), checked }), state.busy || !files.length),
        element('span', 'root-title', group.title),
        element('span', 'muted', `${members.reduce((count, repo) => count + repo.changes.length, 0)} 个文件`));
      container.append(root);
      if (!open) continue;
      for (const repo of members) {
        if (repo.error) {
          container.append(element('div', 'repo-error', `${repo.name}：${repo.error}`));
          continue;
        }
        const validFiles = repo.changes.filter(file => !file.conflict);
        const count = validFiles.filter(file => selected.has(file.id)).length;
        const expanded = !collapsed.has(`${repo.id}:${group.key}`);
        const header = element('div', 'repo-header');
        header.setAttribute('role', 'treeitem');
        header.setAttribute('aria-level', '2');
        header.setAttribute('aria-expanded', String(expanded));
        header.append(caret(expanded, `${repo.id}:${group.key}`, collapsed, renderChanges),
          checkbox(validFiles.length > 0 && count === validFiles.length, count > 0 && count < validFiles.length,
            checked => send('select', { ids: validFiles.map(file => file.id), checked }), state.busy || !validFiles.length),
          element('span', `repo-square color-${repo.index % 8}`), element('span', 'repo-name', repo.name),
          element('span', 'muted repo-count', `${repo.changes.length} 个文件`));
        const badge = element('span', 'branch-badge', repo.branch);
        badge.title = repo.branch;
        header.append(badge);
        container.append(header);
        if (!expanded) continue;
        const sortedFiles = [...repo.changes].sort((a, b) =>
          splitPath(a.path).name.localeCompare(splitPath(b.path).name) || a.path.localeCompare(b.path));
        for (const file of sortedFiles) {
          const pieces = splitPath(file.path);
          const row = element('div', `change-row ${activeFile === file.id ? 'active-row' : ''}`);
          row.setAttribute('role', 'treeitem');
          row.setAttribute('aria-level', '3');
          row.tabIndex = 0;
          row.title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
          const name = element('span', 'file-name ' + statusClass(file.status), pieces.name);
          row.append(checkbox(selected.has(file.id), false, checked => send('select', { ids: [file.id], checked }),
            state.busy || file.conflict), fileIcon(file.path), name,
            element('span', 'file-directory', pieces.directory), element('span', 'status-letter ' + statusClass(file.status), file.status));
          const openFile = () => { activeFile = file.id; renderChanges(); send('openDiff', { id: file.id }); };
          row.addEventListener('click', openFile);
          row.addEventListener('keydown', event => {
            if (event.key === 'Enter') openFile();
            if (event.key === ' ') { event.preventDefault(); if (!state.busy && !file.conflict) send('select', { ids: [file.id], checked: !selected.has(file.id) }); }
          });
          container.append(row);
        }
      }
    }
    if (!displayed) {
      const empty = element('div', 'empty-state');
      empty.append(element('span', `empty-mark codicon codicon-${state.discovering ? 'refresh' : 'check'}`),
        element('strong', '', state.discovering ? '正在读取仓库' : '工作区没有本地改动'),
        element('span', 'muted', '修改并保存文件后，会自动显示在这里'));
      container.append(empty);
    }
    container.scrollTop = scroll;
    byId('repo-summary').textContent = `${state.repos.length} 个仓库 · 仅提交勾选文件`;
    updateCommitControls();
  }

  function updateCommitControls() {
    const selected = new Set(state.selected);
    const repos = state.repos.filter(repo => repo.changes.some(file => selected.has(file.id)));
    byId('selection-summary').textContent = state.selected.length ?
      `已选 ${state.selected.length} 个文件 · ${repos.length} 个仓库` : '勾选要提交的文件';
    const disabled = state.busy || !state.selected.length || !byId('commit-message').value.trim();
    byId('submit').disabled = disabled;
    byId('submit-push').disabled = disabled;
    byId('submit').textContent = state.busy ? '正在处理…' : '提交';
    byId('commit-message').readOnly = state.busy;
    const amend = byId('amend');
    amend.disabled = state.busy || repos.length !== 1;
    if (repos.length !== 1) amend.checked = false;
    byId('amend-label').title = repos.length !== 1 ? '修改上一次提交时，只选择一个仓库' : '替换所选仓库的上一条提交';
    byId('commit-notice').textContent = state.notice;
  }

  function buildHistory() {
    app.innerHTML = `<main class="history-layout">
      <header class="history-toolbar">
        <label class="search-box" title="按提交说明、哈希、作者或分支名筛选"><span class="codicon codicon-search search-mark"></span><input id="log-search" placeholder="文本或哈希" aria-label="筛选提交" spellcheck="false"></label>
        <button id="branch-chip" class="chip" title="当前分支筛选；点右侧 × 回到 HEAD"></button>
        <select id="author-filter" aria-label="按作者筛选" title="按作者筛选"></select>
        <select id="date-filter" aria-label="按日期筛选" title="按日期筛选">
          <option value="all">日期: 全部</option><option value="today">日期: 今天</option>
          <option value="7d">日期: 最近 7 天</option><option value="30d">日期: 最近 30 天</option>
        </select>
        <select id="repository-filter" aria-label="选择仓库" title="只看某个仓库"></select>
        <span class="toolbar-spacer"></span>
        <span id="log-count" class="muted"></span>
        <button id="log-refresh" class="tool-button" title="刷新日志"><span class="codicon codicon-refresh"></span></button>
      </header>
      <div class="history-content" id="history-content">
        <aside id="branch-tree" class="branch-tree"></aside>
        <div class="col-resizer" data-edge="tree" title="拖动调整分支树宽度"></div>
        <section class="log-section">
          <div class="log-table-scroll" id="log-scroll">
            <table class="log-table"><thead><tr><th class="graph-heading"></th><th></th><th class="date-heading"></th></tr></thead><tbody id="log-rows"></tbody></table>
            <div id="log-empty" class="log-empty">正在读取提交历史…</div>
          </div>
        </section>
        <div class="col-resizer" data-edge="detail" title="拖动调整改动列表宽度"></div>
        <aside class="commit-detail" id="commit-detail"></aside>
      </div>
      <div class="history-status" id="history-status" role="status"></div>
    </main>`;
    byId('repository-filter').addEventListener('change', event => send('historyScope', { repoId: event.target.value, ref: history.ref }));
    byId('author-filter').addEventListener('change', event => { author = event.target.value; renderLog(); });
    byId('date-filter').addEventListener('change', event => { dateRange = event.target.value; renderLog(); });
    byId('log-search').addEventListener('input', () => renderLog());
    byId('log-refresh').addEventListener('click', () => send('refresh'));
    byId('branch-chip').addEventListener('click', event => {
      if (event.target.closest('.chip-close')) send('historyScope', { repoId: history.repoId, ref: '' });
      else send('pickBranch');
    });
    byId('log-scroll').addEventListener('scroll', event => {
      const node = event.target;
      if (history.busy || !history.commits.length) return;
      if (node.scrollTop + node.clientHeight >= node.scrollHeight - 40) send('loadMore');
    });
    applyColumns();
    for (const node of document.querySelectorAll('.col-resizer')) resizer(node, node.dataset.edge);
    renderDetail();
  }

  function scopeTitle() {
    if (history.ref === ALL_BRANCHES) return '所有分支';
    if (history.ref) return history.ref.replace(/^refs\/(heads|remotes|tags)\//, '');
    const names = [...new Set(history.repos.map(repo => repo.branch))];
    if (!history.repoId && history.repos.length > 1 && names.length > 1) return 'HEAD';
    return names[0] || 'HEAD';
  }

  function aggregateBranches(kind) {
    const byRef = new Map();
    for (const branch of history.branches) {
      if (branch.kind !== kind) continue;
      const entry = byRef.get(branch.ref) || { ref: branch.ref, name: branch.name, kind, current: false, currentRepos: 0, repos: [] };
      entry.repos.push(branch.repoName);
      entry.current = entry.current || branch.current;
      if (branch.current) entry.currentRepos++;
      byRef.set(branch.ref, entry);
    }
    return [...byRef.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function folderTree(entries) {
    const root = { folders: new Map(), leaves: [] };
    for (const entry of entries) {
      const parts = entry.name.split('/');
      let node = root;
      for (const part of parts.slice(0, -1)) {
        if (!node.folders.has(part)) node.folders.set(part, { name: part, folders: new Map(), leaves: [] });
        node = node.folders.get(part);
      }
      node.leaves.push({ ...entry, label: parts[parts.length - 1] });
    }
    return root;
  }

  /* IDEA keeps "Local" expanded and "Remote"/"Tags" collapsed until the user opens them. */
  function branchGroup(title, open, content) {
    const section = element('details', 'branch-group');
    section.open = open;
    const summary = element('summary', '');
    const chevron = element('span', 'codicon codicon-chevron-right node-chevron');
    const folder = element('span', 'codicon codicon-folder node-folder');
    summary.append(chevron, folder, element('span', 'node-label', title));
    const sync = () => {
      chevron.className = `codicon ${section.open ? 'codicon-chevron-down' : 'codicon-chevron-right'} node-chevron`;
      folder.className = `codicon ${section.open ? 'codicon-folder-opened' : 'codicon-folder'} node-folder`;
    };
    section.addEventListener('toggle', () => {
      if (section.open) { closedFolders.delete(title); openedGroups.add(title); }
      else { closedFolders.add(title); openedGroups.delete(title); }
      persistFolders();
      sync();
    });
    sync();
    section.append(summary, content);
    return section;
  }

  function renderFolder(node, container, depth) {
    for (const [name, folder] of [...node.folders].sort((a, b) => a[0].localeCompare(b[0]))) {
      const inner = element('div');
      renderFolder(folder, inner, depth + 1);
      renderLeaves(folder.leaves, inner, depth + 1);
      const section = branchGroup(name, !closedFolders.has(name), inner);
      section.querySelector('summary').style.paddingLeft = `${8 + depth * 12}px`;
      container.append(section);
    }
  }

  function branchMenu(leaf, event) {
    event.preventDefault();
    event.stopPropagation();
    const act = action => () => send('branchAction', { action, ref: leaf.ref });
    const everywhere = leaf.currentRepos === leaf.repos.length;
    const items = everywhere ? [] : [{ label: '检出', run: act('checkout') }];
    items.push({ label: `从 '${leaf.name}' 新建分支…`, run: act('newBranch') });
    items.push({ label: isFavorite(leaf) ? '从收藏移除' : '添加到收藏', run: () => send('toggleFavorite', { ref: leaf.ref }) });
    if (everywhere) items.push({ label: '与工作区比较', run: act('workingTree') });
    else {
      if (leaf.kind === 'local') items.push({ label: '基于当前分支变基并检出', run: act('checkoutRebase') });
      items.push({ label: '与当前分支比较', run: act('compare') });
      if (leaf.kind === 'local') items.push({ label: `将当前分支变基到 '${leaf.name}'`, run: act('rebaseCurrent') });
      items.push({ label: `将 '${leaf.name}' 合并到当前分支`, run: act('merge') });
    }
    items.push('-', { label: '更新', run: act('update') });
    if (leaf.kind !== 'tag') items.push({ label: '推送…', run: act('push') });
    if (leaf.kind === 'local') items.push({ label: '重命名…', hint: 'F2', run: act('rename') });
    if (!everywhere) items.push('-', { label: '删除', danger: true, run: act('delete') });
    showMenu(items, event.clientX, event.clientY);
  }

  const isFavorite = leaf => Array.isArray(history.favorites) && history.favorites.includes(`${leaf.kind}:${leaf.name}`);

  function renderLeaves(leaves, container, depth) {
    for (const leaf of leaves.sort((a, b) => a.label.localeCompare(b.label))) {
      const kindName = leaf.kind === 'tag' ? '标签' : leaf.kind === 'remote' ? '远程分支' : '分支';
      const node = button('', `${kindName} ${leaf.name}（${leaf.repos.join('、')}）`, () => send('historyScope', { repoId: history.repoId, ref: leaf.ref }), 'branch-node');
      node.addEventListener('contextmenu', event => branchMenu(leaf, event));
      node.addEventListener('keydown', event => {
        /* IDEA: select a branch, ⌘C copies its full name. */
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
          event.preventDefault();
          send('copyText', { text: leaf.name });
        }
        if (event.key === 'F2' && leaf.kind === 'local') { event.preventDefault(); send('branchAction', { action: 'rename', ref: leaf.ref }); }
      });
      node.addEventListener('copy', event => { event.clipboardData.setData('text/plain', leaf.name); event.preventDefault(); });

      node.style.paddingLeft = `${8 + depth * 12}px`;
      /* IDEA: favourite branches carry the yellow tag icon, tags a muted one, branches the git-branch icon. */
      node.append(element('span', `codicon branch-icon ${isFavorite(leaf) ? 'codicon-tag favorite' : leaf.kind === 'tag' ? 'codicon-tag tag-icon' : 'codicon-git-branch'}`),
        element('span', 'branch-label', leaf.label),
        element('span', 'branch-repos', `(${leaf.repos.join(', ')})`));
      if (history.ref === leaf.ref) node.classList.add('chosen');
      if (leaf.current) node.classList.add('current');
      container.append(node);
    }
  }

  function renderHistory() {
    if (!history.commits.some(commit => commit.key === activeCommit)) activeCommit = '';
    const chip = byId('branch-chip');
    chip.replaceChildren(element('span', 'chip-label', `分支: ${scopeTitle()}`), element('span', 'codicon codicon-close chip-close'));
    const repoSelect = byId('repository-filter');
    repoSelect.replaceChildren(new Option('仓库: 全部', ''));
    for (const repo of history.repos) repoSelect.add(new Option(`仓库: ${repo.name}`, repo.id));
    repoSelect.value = history.repoId;
    const authors = new Map();
    for (const commit of history.commits) authors.set(commit.author, (authors.get(commit.author) || 0) + 1);
    const authorSelect = byId('author-filter');
    authorSelect.replaceChildren(new Option('用户: 全部', ''));
    for (const name of [...authors.keys()].sort((a, b) => authors.get(b) - authors.get(a))) authorSelect.add(new Option(`用户: ${name}`, name));
    if (!authors.has(author)) author = '';
    authorSelect.value = author;
    byId('date-filter').value = dateRange;
    const tree = byId('branch-tree');
    tree.replaceChildren();
    const head = button('HEAD (当前分支)', '显示各仓库当前分支的日志', () => send('historyScope', { repoId: history.repoId, ref: '' }), 'branch-head');
    if (!history.ref) head.classList.add('chosen');
    tree.append(head);
    for (const [kind, label] of [['local', '本地'], ['remote', '远程'], ['tag', '标签']]) {
      const entries = aggregateBranches(kind);
      if (!entries.length) continue;
      const treeRoot = folderTree(entries);
      const inner = element('div');
      renderFolder(treeRoot, inner, 1);
      renderLeaves(treeRoot.leaves, inner, 1);
      const open = closedFolders.has(label) ? false : openedGroups.has(label) ? true : kind === 'local';
      tree.append(branchGroup(label, open, inner));
    }
    byId('history-status').textContent = '';
    renderLog();
    renderDetail();
  }

  function renderLog() {
    const query = byId('log-search').value.trim().toLowerCase();
    const since = { today: new Date().setHours(0, 0, 0, 0), '7d': Date.now() - 7 * 864e5, '30d': Date.now() - 30 * 864e5 }[dateRange] || 0;
    const commits = history.commits.filter(commit => (!query ||
      `${commit.message} ${commit.hash} ${commit.author} ${commit.refs}`.toLowerCase().includes(query)) &&
      (!author || commit.author === author) && commit.time * 1000 >= since);
    const rows = byId('log-rows');
    const scroll = byId('log-scroll').scrollTop;
    rows.replaceChildren();
    const graphs = graphLayout(commits);
    commits.forEach((commit, i) => {
      const row = element('tr', activeCommit === commit.key ? 'selected-commit' : '');
      row.tabIndex = 0;
      row.title = `${commit.repoName}\n${commit.author} · ${fullName(commit.time)}\n${commit.hash}`;
      const graphCell = element('td', 'graph-cell');
      graphCell.append(graphSvg(graphs.rows[i], graphs.width));
      const messageCell = element('td', 'commit-subject');
      const subjectRow = element('div', 'subject-row');
      const text = element('div', 'subject-line');
      text.append(element('span', 'subject-text', commit.message));
      if (!history.repoId) text.append(element('span', 'log-repo-name', commit.repoName.replace(/^52design-/, '')));
      const refs = element('div', 'commit-refs');
      for (const ref of commit.refs ? commit.refs.split(', ') : []) {
        if (ref.startsWith('HEAD -> ')) {
          refs.append(refBadge('head', 'HEAD', ref));
          refs.append(refBadge('branch', ref.slice('HEAD -> '.length), ref));
        } else if (ref.startsWith('tag: ')) refs.append(refBadge('tag', ref.slice(5), ref));
        else refs.append(refBadge(ref.includes('/') ? 'remote' : 'branch', ref, ref));
      }
      subjectRow.append(text, refs);
      messageCell.append(subjectRow);
      row.append(graphCell, messageCell, element('td', 'date-cell', formatDate(commit.time)));
      const select = () => {
        activeCommit = commit.key;
        compare = null;
        for (const old of rows.children) old.classList.toggle('selected-commit', old === row);
        renderDetail();
        send('selectCommit', { key: commit.key });
      };
      row.addEventListener('contextmenu', event => {
        event.preventDefault();
        select();
        showMenu([
          { label: '复制修订版本号', run: () => send('copyText', { text: commit.hash }) },
          { label: '复制提交说明', run: () => send('copyText', { text: commit.message }) },
          '-',
          { label: '检出此修订版本…', run: () => send('commitAction', { action: 'checkout', key: commit.key }) },
          { label: '将当前分支重置到这里…', danger: true, run: () => send('commitAction', { action: 'reset', key: commit.key }) }
        ], event.clientX, event.clientY);
      });
      row.addEventListener('click', select);

      row.addEventListener('keydown', event => { if (event.key === 'Enter') select(); });
      rows.append(row);
    });
    byId('log-scroll').scrollTop = scroll;
    byId('log-empty').textContent = history.busy ? '正在读取提交历史…' : commits.length ? '' :
      query || author || dateRange !== 'all' ? '没有匹配的提交' : '当前范围没有提交';
    byId('log-empty').hidden = !!commits.length;
    byId('log-count').textContent = `${commits.length} 条${history.busy ? ' · 读取中…' : ''}`;
  }

  function refBadge(kind, label, title) {
    const badge = element('span', 'ref-badge ' + kind);
    badge.title = title;
    badge.append(element('span', `codicon ref-icon ${kind === 'tag' ? 'codicon-tag' : kind === 'head' ? 'codicon-circle-small-filled' : 'codicon-git-branch'}`), element('span', 'ref-label', label));
    return badge;
  }

  function renderDetail() {
    const target = byId('commit-detail');
    target.replaceChildren();
    if (compare && !activeCommit) {
      const header = element('div', 'detail-header');
      header.append(element('strong', '', compare.title), element('div', 'muted', '该分支相对各仓库当前分支新增的改动'));
      target.append(header);
      const list = element('div', 'detail-files');
      for (const group of compare.groups) {
        list.append(element('div', 'detail-file-title', `${group.repoName} · ${group.base} ↔ ${group.target} · ${group.files.length} 个文件`));
        if (!group.files.length) list.append(element('div', 'detail-empty', '没有差异'));
        for (const file of group.files) {
          const row = button('', file.oldPath ? `${file.oldPath} → ${file.path}` : file.path,
            () => send('openCompareFile', { id: file.id }), 'history-file');
          row.append(element('span', 'status-letter ' + statusClass(file.status), file.status), fileIcon(file.path),
            element('span', 'history-file-path', file.path));
          list.append(row);
        }
      }
      target.append(list);
      return;
    }
    const commit = history.commits.find(item => item.key === activeCommit);
    if (!commit) {
      const empty = element('div', 'empty-state');
      empty.append(element('strong', '', '选择一条提交查看改动'));
      target.append(empty);
      return;
    }
    const header = element('div', 'detail-header');
    header.append(element('strong', '', commit.message), element('div', 'muted', `${commit.hash.slice(0, 10)} · ${commit.author}`),
      element('div', 'muted', `${fullName(commit.time)} · ${commit.repoName}`));
    target.append(header);
    const detail = pendingDetail.get(commit.key);
    if (detail) target.append(renderDetailBody(commit, detail));
    else target.append(element('div', 'detail-loading', '正在读取提交…'));
  }

  function renderDetailBody(commit, detail) {
    const body = element('div', 'detail-body-wrap');
    if (detail.message !== commit.message) body.append(element('pre', 'detail-body', detail.message));
    body.append(element('div', 'detail-file-title', `改动文件 · ${detail.files.length}`));
    const list = element('div', 'detail-files');
    for (const file of detail.files) {
      const row = button('', file.oldPath ? `${file.oldPath} → ${file.path}` : file.path,
        () => send('openHistoryFile', { id: file.id }), 'history-file');
      row.append(element('span', 'status-letter ' + statusClass(file.status), file.status), fileIcon(file.path),
        element('span', 'history-file-path', file.path));
      list.append(row);
    }
    body.append(list);
    return body;
  }

  function graphLayout(commits) {
    let lanes = [];
    let width = 1;
    const rows = [];
    const keyFor = (repoId, hash) => JSON.stringify([repoId, hash]);
    for (const commit of commits) {
      const before = [...lanes];
      let column = lanes.indexOf(commit.key);
      const incoming = column >= 0;
      if (column < 0) {
        column = lanes.indexOf(null);
        if (column < 0) column = lanes.length;
        lanes[column] = commit.key;
      }
      lanes[column] = null;
      const outgoing = [];
      commit.parents.forEach((hash, index) => {
        const key = keyFor(commit.repoId, hash);
        let parentColumn = lanes.indexOf(key);
        if (parentColumn < 0) {
          parentColumn = index === 0 && lanes[column] === null ? column : lanes.indexOf(null);
          if (parentColumn < 0) parentColumn = lanes.length;
          lanes[parentColumn] = key;
        }
        outgoing.push(parentColumn);
      });
      const through = [];
      before.forEach((key, index) => { if (key && index !== column) through.push(index); });
      width = Math.max(width, before.length, lanes.length, column + 1);
      rows.push({ column, incoming, outgoing, through });
      while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    }
    return { rows, width };
  }

  function graphSvg(graph, width) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const x = column => 10 + column * 14;
    svg.setAttribute('width', String(Math.max(32, width * 14 + 12)));
    svg.setAttribute('height', '28');
    svg.setAttribute('aria-hidden', 'true');
    const line = (d, color) => {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', `graph-line stroke-${color % 8}`);
      svg.append(path);
    };
    for (const column of graph.through) line(`M${x(column)} 0V28`, column);
    if (graph.incoming) line(`M${x(graph.column)} 0V14`, graph.column);
    for (const column of graph.outgoing) {
      line(column === graph.column ? `M${x(column)} 14V28` :
        `M${x(graph.column)} 14C${x(graph.column)} 24 ${x(column)} 19 ${x(column)} 28`, column);
    }
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', String(x(graph.column)));
    circle.setAttribute('cy', '14');
    circle.setAttribute('r', '3.4');
    circle.setAttribute('class', `graph-node stroke-${graph.column % 8}`);
    svg.append(circle);
    return svg;
  }

  window.addEventListener('message', event => {
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;
    if (kind === 'commit' && message.type === 'changes') {
      state = message;
      const textarea = byId('commit-message');
      if (textarea.value !== message.draft && (document.activeElement !== textarea || !message.draft)) textarea.value = message.draft;
      const recent = byId('recent-messages');
      recent.replaceChildren(new Option('最近的说明…', ''));
      state.recent.forEach((text, index) => recent.add(new Option(text.split('\n')[0], String(index))));
      renderChanges();
    }
    if (kind === 'history' && message.type === 'history') {
      history = { ...message, busy: false };
      compare = null;
      if (!columnsChosen && message.columns) {
        columns = { ...COLUMNS_DEFAULT, ...message.columns };
        applyColumns();
      }
      pendingDetail.clear();
      renderHistory();
    }
    if (kind === 'history' && message.type === 'favorites') {
      history.favorites = message.favorites;
      renderHistory();
    }
    if (kind === 'history' && message.type === 'compare') {
      compare = message;
      activeCommit = '';
      for (const row of byId('log-rows').children) row.classList.remove('selected-commit');
      renderDetail();
    }
    if (kind === 'history' && message.type === 'detail') {
      pendingDetail.set(message.detail.key, message.detail);
      if (message.detail.key === activeCommit) renderDetail();
    }
    if (kind === 'history' && message.type === 'historyBusy') {
      history.busy = message.busy;
      byId('log-refresh').disabled = message.busy;
      byId('log-count').textContent = `${history.commits.length} 条${message.busy ? ' · 读取中…' : ''}`;
      byId('history-status').textContent = '';
      if (message.busy) renderLog();
    }
    if (kind === 'history' && message.type === 'historyError') {
      byId('history-status').textContent = message.message;
      byId('log-refresh').disabled = false;
    }
  });
  // Initialize after GROUPS, isFavorite and message handlers exist. buildCommit renders immediately.
  if (kind === 'commit') buildCommit(); else buildHistory();
  requestAnimationFrame(reportRendered);
  send('ready');
})();
