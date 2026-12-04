/* Commit tool window: 提交 | 搁置 | 贮藏. Loaded by ui.js after common.js; helpers come from window.ideaKit. */
(() => {
  'use strict';
  const { app, saved, persist, send, on, element, byId, button, checkbox, caret, fileIcon, statusClass, splitPath,
    fullName, formatDate, ideaIcon, showMenu, ready, renderOperations } = window.ideaKit;
  /* IDEA-style commit tool window: changelist group → repository → file, one indent step per level.
   * Unversioned files form their own group, like IDEA's "Unversioned Files" changelist. */
  const GROUPS = [
    { key: 'changes', title: '更改', accepts: file => !file.untracked },
    { key: 'unversioned', title: '未版本控制的文件', accepts: file => file.untracked }
  ];
  const TABS = [['commit', '提交'], ['shelf', '搁置'], ['stash', '贮藏']];
  const collapsed = new Set(saved.collapsed || []);
  const collapsedGroups = new Set(saved.collapsedGroups || []);
  const expandedEntries = new Set(saved.expandedEntries || []);
  const stashFiles = new Map();
  const requestedFiles = new Set();
  let tab = TABS.some(([id]) => id === saved.tab) ? saved.tab : 'commit';
  let state = { repos: [], selected: [], recent: [], draft: '', busy: false, notice: '', discovering: false,
    operations: [] };
  let shelves = { repos: [], showRecycled: false };
  let stashes = { repos: [] };
  let activeChangeRow = '';
  let selectedEntry = '';
  let shelfFileId = '';
  let showDirectories = saved.showDirectories !== false;
  let fileSort = saved.fileSort || 'name';
  let draftTimer;
  const persistFolders = () => persist({ tab, collapsed: [...collapsed], collapsedGroups: [...collapsedGroups], expandedEntries: [...expandedEntries] });

  function buildCommit() {
    app.innerHTML = `<main class="commit-layout">
      <div class="commit-heading"><nav class="commit-tabs" role="tablist">${TABS.map(([id, label]) => `<button type="button" role="tab" class="commit-tab" data-tab="${id}">${label}</button>`).join('')}</nav><button id="commit-more" class="tool-button" title="更多 Git 操作" aria-label="更多 Git 操作" aria-haspopup="menu"><span class="codicon codicon-ellipsis"></span></button></div>
      <div class="toolbar" id="commit-toolbar"></div>
      <div class="git-operations" id="commit-operations" hidden></div>
      <div id="tab-body" class="tab-body"></div>
      <footer class="commit-footer" id="commit-footer">
        <div class="commit-options"><label id="amend-label"><input type="checkbox" id="amend"> 修改上一次提交</label><select id="recent-messages" aria-label="最近的提交说明"><option value="">最近的说明…</option></select></div>
        <textarea id="commit-message" aria-label="提交说明" placeholder="填写提交说明…" spellcheck="false"></textarea>
        <div class="selection-summary" id="selection-summary">勾选要提交的文件</div>
        <div class="commit-buttons"><button id="submit" class="primary">提交</button><button id="submit-push" class="secondary">提交并推送…</button></div>
        <div id="commit-notice" class="notice" role="status"></div>
      </footer>
    </main>`;
    for (const node of app.querySelectorAll('.commit-tab')) node.addEventListener('click', () => switchTab(node.dataset.tab));
    const more = byId('commit-more');
    more.addEventListener('contextmenu', () => {
      const noRepository = !state.repos.length;
      more.dataset.vscodeContext = JSON.stringify({ webviewSection: 'commitMore', preventDefaultContextMenuItems: true,
        commitTab: tab, commitFileSort: fileSort, commitNoRepository: noRepository, commitBusy: state.busy,
        ...(noRepository || state.busy ? { operationInProgress: true, gitRebaseInProgress: false } : {}) });
    });
    more.addEventListener('click', () => {
      const rect = more.getBoundingClientRect();
      more.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: rect.left, clientY: rect.bottom }));
    });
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
    renderToolbar();
    renderTab();
  }

  function switchTab(next) {
    if (!TABS.some(([id]) => id === next) || tab === next) return;
    tab = next;
    persistFolders();
    renderToolbar();
    renderTab();
    send('tab', { tab });
  }

  function renderTab() {
    const body = byId('tab-body');
    for (const node of app.querySelectorAll('.commit-tab')) {
      const active = node.dataset.tab === tab;
      node.hidden = node.dataset.tab === 'stash' && !active;
      node.classList.toggle('active', active);
      node.setAttribute('aria-selected', String(active));
    }
    byId('commit-footer').hidden = tab !== 'commit';
    if (tab === 'commit') {
      if (!byId('change-tree')) body.innerHTML = '<div id="change-tree" class="change-tree" role="tree" aria-label="待提交文件"></div>';
      renderChanges();
    } else {
      body.innerHTML = '<div id="entry-list" class="entry-list" role="tree"></div>';
      renderEntries(tab);
    }
  }

  /* The toolbar follows IDEA's Commit tool window, action by action. */
  function renderToolbar() {
    const tools = byId('commit-toolbar');
    tools.replaceChildren();
    const tool = (icon, title, run, extra = '') => {
      const node = button('', title, run, 'tool-button' + (extra ? ' ' + extra : ''));
      node.setAttribute('aria-label', title);
      node.append(tab === 'stash' ? element('span', `codicon codicon-${icon}`) : ideaIcon(icon));
      return node;
    };
    if (tab === 'commit') {
      tools.append(tool('refresh', '刷新（Refresh）', () => send('refresh')),
        tool('rollback', '回滚…（Rollback）', () => send('rollback', { ids: actionIds() }), 'rollback-tool'),
        tool('shelve', '静默搁置（Shelve Silently）', () => send('shelveSilently', { ids: actionIds() }), 'needs-changes'));
    } else if (tab === 'shelf') {
      tools.append(tool('unshelve', '取消搁置…（Unshelve）', () => entryTool('shelf', 'unshelve'), 'needs-entry'));
    } else {
      tools.append(tool('add', '创建贮藏…', () => send('stashAction', { action: 'create' })),
        tool('git-stash-pop', '应用并删除所选贮藏', () => entryTool('stash', 'pop'), 'needs-entry'),
        tool('git-stash-apply', '应用所选贮藏（保留贮藏）', () => entryTool('stash', 'apply'), 'needs-entry'),
        tool('eye', '显示差异', () => expandSelected('stash'), 'needs-entry'),
        tool('trash', '丢弃所选贮藏', () => entryTool('stash', 'drop'), 'needs-entry'),
        tool('refresh', '刷新贮藏列表', () => send('tab', { tab })));
    }
    if (tab !== 'stash') {
      const options = tool('options', '视图选项', showViewOptions, 'view-options');
      options.setAttribute('aria-haspopup', 'menu');
      tools.append(options, tool('expand', '全部展开（Expand All）', () => setTreeExpanded(true)),
        tool('collapse', '全部折叠（Collapse All）', () => setTreeExpanded(false)));
    }
    updateToolbarState();
  }

  function updateToolbarState() {
    for (const node of app.querySelectorAll('.needs-changes')) node.disabled = state.busy || !actionIds().length;
    const rollback = app.querySelector('.rollback-tool');
    if (rollback) rollback.disabled = state.busy || !state.repos.some(repo => repo.changes.some(file => !file.conflict));
    const enabled = tab !== 'commit' && visibleEntries(tab).some(entry => entry.id === selectedEntry);
    for (const node of app.querySelectorAll('.needs-entry')) node.disabled = !enabled || state.busy;
    for (const node of app.querySelectorAll('.git-action')) node.disabled = state.busy;
  }

  function actionIds() {
    if (state.selected.length || !activeChangeRow) return state.selected;
    return state.repos.flatMap(repo => repo.changes.filter(file => {
      const group = file.untracked ? 'unversioned' : 'changes';
      return !file.conflict && (activeChangeRow === file.id || activeChangeRow === group || activeChangeRow === `${repo.id}:${group}`);
    }).map(file => file.id));
  }

  function setTreeExpanded(expand) {
    if (tab === 'shelf') {
      for (const entry of visibleEntries(tab)) {
        if (expand) expandedEntries.add(entry.id); else expandedEntries.delete(entry.id);
      }
    } else {
      for (const group of GROUPS) {
        if (expand) collapsedGroups.delete(group.key); else collapsedGroups.add(group.key);
        for (const repo of state.repos) {
          const key = `${repo.id}:${group.key}`;
          if (expand) collapsed.delete(key); else collapsed.add(key);
        }
      }
    }
    persistFolders();
    renderTab();
  }

  function viewOptions() {
    const items = [{ id: 'directories', label: '显示文件目录', icon: showDirectories ? 'codicon-check' : '', run: () => {
      showDirectories = !showDirectories;
      persist({ showDirectories });
      renderTab();
    } }];
    if (tab === 'commit') {
      items.push('-');
      for (const [sort, label] of [['name', '按文件名排序'], ['path', '按路径排序'], ['status', '按状态排序']]) {
        items.push({ id: sort, label, icon: fileSort === sort ? 'codicon-check' : '', run: () => { fileSort = sort; persist({ fileSort }); renderChanges(); } });
      }
    }
    if (tab === 'shelf') items.push({ id: 'recycled', label: '显示已删除的搁置', icon: shelves.showRecycled ? 'codicon-check' : '', run: () => {
      shelves.showRecycled = !shelves.showRecycled;
      renderTab();
    } });
    return items;
  }

  function showViewOptions(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    showMenu(viewOptions(), rect.left, rect.bottom);
  }

  function requestCommit(push) {
    if (state.busy || !state.selected.length || !byId('commit-message').value.trim()) return;
    clearTimeout(draftTimer);
    send('draft', { value: byId('commit-message').value });
    send('commit', { push, amend: byId('amend').checked });
  }

  const rerenderChanges = () => { persistFolders(); renderChanges(); };

  function highlightChange(row, key) {
    activeChangeRow = key;
    byId('change-tree').querySelector('.active-row')?.classList.remove('active-row');
    row.classList.add('active-row');
    updateToolbarState();
  }

  function changeGroupRow(className, key, level, expanded, files) {
    const row = element('div', className + (activeChangeRow === key ? ' active-row' : ''));
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(level));
    row.setAttribute('aria-expanded', String(expanded));
    row.tabIndex = 0;
    row.addEventListener('click', () => highlightChange(row, key));
    row.addEventListener('contextmenu', () => {
      highlightChange(row, key);
      row.dataset.vscodeContext = JSON.stringify({ webviewSection: 'commitGroup', preventDefaultContextMenuItems: true,
        changeIds: files.map(file => file.id), commitGroupEmpty: !files.length });
    });
    return row;
  }

  function renderChanges() {
    const container = byId('change-tree');
    if (!container) return;
    const { scrollLeft, scrollTop } = container;
    container.dataset.vscodeContext = JSON.stringify({ commitBusy: state.busy });
    container.replaceChildren();
    const selected = new Set(state.selected);
    const partial = new Set(state.partial);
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
      const root = changeGroupRow('changes-root', group.key, 1, open, files);
      root.append(caret(open, group.key, collapsedGroups, rerenderChanges),
        checkbox(files.length > 0 && checkedCount === files.length, checkedCount > 0 && (checkedCount < files.length || files.some(file => partial.has(file.id))),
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
        const repoRow = `${repo.id}:${group.key}`;
        const expanded = !collapsed.has(repoRow);
        const header = changeGroupRow('repo-header', repoRow, 2, expanded, validFiles);
        header.append(caret(expanded, `${repo.id}:${group.key}`, collapsed, rerenderChanges),
          checkbox(validFiles.length > 0 && count === validFiles.length, count > 0 && (count < validFiles.length || validFiles.some(file => partial.has(file.id))),
            checked => send('select', { ids: validFiles.map(file => file.id), checked }), state.busy || !validFiles.length),
          element('span', `repo-square color-${repo.index % 8}`), element('span', 'repo-name', repo.name),
          element('span', 'muted repo-count', `${repo.changes.length} 个文件`));
        const badge = element('span', 'branch-badge', repo.branch);
        badge.title = repo.branch;
        header.append(badge);
        container.append(header);
        if (!expanded) continue;
        const sortedFiles = [...repo.changes].sort((a, b) => (fileSort === 'status' ? a.status.localeCompare(b.status) :
          fileSort === 'name' ? splitPath(a.path).name.localeCompare(splitPath(b.path).name) : 0) || a.path.localeCompare(b.path));
        for (const file of sortedFiles) {
          const pieces = splitPath(file.path);
          const row = element('div', `change-row ${activeChangeRow === file.id ? 'active-row' : ''}`);
          row.setAttribute('role', 'treeitem');
          row.setAttribute('aria-level', '3');
          row.tabIndex = 0;
          row.title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
          row.dataset.vscodeContext = JSON.stringify({ webviewSection: 'commitFile', changeId: file.id, untracked: file.untracked, conflict: file.conflict, deleted: file.status === 'D' });
          const name = element('span', 'file-name ' + statusClass(file.status), pieces.name);
          row.append(checkbox(selected.has(file.id) && !partial.has(file.id), partial.has(file.id), checked => send('select', { ids: [file.id], checked }),
            state.busy || file.conflict), fileIcon(file.path), name);
          if (showDirectories) row.append(element('span', 'file-directory', pieces.directory));
          row.append(element('span', 'status-letter ' + statusClass(file.status), file.status));
          const openFile = () => {
            highlightChange(row, file.id);
            send('openDiff', { id: file.id });
          };
          row.addEventListener('click', openFile);
          row.addEventListener('contextmenu', () => highlightChange(row, file.id));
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
    container.scrollTo(scrollLeft, scrollTop);
    updateCommitControls();
  }

  function updateCommitControls() {
    updateToolbarState();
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

  /* ---------- 搁置 (Shelf) and 贮藏 (Stash) lists ---------- */

  const entryRepos = type => type === 'shelf' ? shelves.repos : stashes.repos;
  const visibleEntries = type => entryRepos(type).flatMap(repo => repo.entries)
    .filter(entry => type !== 'shelf' || !entry.recycled || shelves.showRecycled);
  const entryTitle = entry => entry.name ?? entry.message;

  function entryTool(type, action) {
    const entry = visibleEntries(type).find(item => item.id === selectedEntry);
    if (entry) send(`${type}Action`, { action, id: entry.id, fileId: type === 'shelf' ? shelfFileId || undefined : undefined });
  }

  function expandSelected(type) {
    const entry = visibleEntries(type).find(item => item.id === selectedEntry);
    if (!entry) return;
    expandedEntries.add(entry.id);
    if (type === 'stash' && !stashFiles.has(entry.id)) send('stashAction', { action: 'files', id: entry.id });
    persistFolders();
    renderTab();
  }

  function renderEntries(type) {
    const container = byId('entry-list');
    if (!container) return;
    const scroll = container.scrollTop;
    container.replaceChildren();
    const repos = entryRepos(type).map((repo, index) => ({
      ...repo, index,
      entries: [...repo.entries].sort((a, b) => b.time - a.time)
        .filter(entry => type !== 'shelf' || !entry.recycled || shelves.showRecycled)
    })).filter(repo => repo.entries.length);
    if (type === 'shelf') {
      const entries = repos.flatMap(repo => repo.entries).sort((left, right) => right.time - left.time);
      for (const entry of entries) container.append(entryNode(type, entry));
      container.oncontextmenu = event => {
        event.preventDefault();
        showMenu([{ label: '导入补丁…', run: () => send('shelfAction', { action: 'importPatch' }) }], event.clientX, event.clientY);
      };
    } else {
      for (const repo of repos) {
        const header = element('div', 'repo-header entry-repo');
        header.append(element('span', `repo-square color-${repo.index % 8}`), element('span', 'repo-name', repo.name),
          element('span', 'muted repo-count', `${repo.entries.length} 项`));
        container.append(header);
        for (const entry of repo.entries) container.append(entryNode(type, entry));
      }
    }
    if (!repos.length) {
      const empty = element('div', 'empty-state');
      const shelf = type === 'shelf';
      empty.append(element('span', `empty-mark codicon codicon-${shelf ? 'archive' : 'git-stash'}`),
        element('strong', '', shelf ? (shelves.showRecycled ? '没有搁置的更改' : '没有搁置的更改（已删除的已隐藏）') : '没有贮藏'),
        element('span', 'muted', shelf ? '在「提交」中勾选文件，再点击向下箭头静默搁置。' :
          '点击工具栏的 + 创建贮藏，或用"更新项目"的"先贮藏本地改动"'));
      container.append(empty);
    }
    container.scrollTop = scroll;
    updateToolbarState();
  }

  function entryNode(type, entry) {
    const open = expandedEntries.has(entry.id);
    const files = type === 'shelf' ? entry.files : stashFiles.get(entry.id);
    const shelf = type === 'shelf';
    const wrap = element('div', shelf ? 'entry shelf-entry' : 'entry');
    const row = element('div', `entry-row${selectedEntry === entry.id && !(shelf && shelfFileId) ? ' active-row' : ''}`);
    row.tabIndex = 0;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', shelf ? '1' : '2');
    row.setAttribute('aria-expanded', String(open));
    const count = shelf && entry.large ? '大型补丁' : `${entry.files?.length ?? 0} 个文件`;
    row.title = shelf ? `${entry.repoName} · ${entry.name} · ${fullName(entry.time / 1000)}` : entry.message;
    row.append(caret(open, entry.id, expandedEntries, () => { persistFolders(); renderEntries(type); }));
    if (!shelf) row.append(element('span', 'codicon entry-icon codicon-git-stash'));
    const when = Date.now() - entry.time < 60000 ? '刚刚' : formatDate(entry.time / 1000);
    row.append(element('span', 'entry-name' + (entry.recycled ? ' recycled' : ''), entryTitle(entry)),
      element('span', 'entry-meta', shelf ? `${count}${entry.binaryFiles ? '（另含二进制附件）' : ''}，${when}` :
        `${entry.ref} · ${fullName(entry.time / 1000)}`));
    if (entry.recycled) row.append(element('span', 'entry-flag', '已删除'));
    const select = (fileId = '') => {
      selectedEntry = entry.id;
      shelfFileId = fileId;
      for (const active of byId('entry-list').querySelectorAll('.active-row')) active.classList.remove('active-row');
      if (!fileId) row.classList.add('active-row');
      updateToolbarState();
    };
    const toggle = () => {
      if (expandedEntries.has(entry.id)) expandedEntries.delete(entry.id);
      else {
        expandedEntries.add(entry.id);
        if (type === 'stash') requestStashFiles(entry);
      }
      select();
      persistFolders();
      renderTab();
    };
    row.addEventListener('click', () => select());
    row.addEventListener('dblclick', toggle);
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      select();
      showEntryMenu(type, entry, event);
    });
    row.addEventListener('keydown', event => {
      if (event.key === 'Enter') select();
      if (event.key === 'ArrowRight' && !open) toggle();
      if (event.key === 'ArrowLeft' && open) toggle();
    });
    wrap.append(row);
    if (!open) return wrap;
    const list = element('div', 'entry-files');
    if (type === 'stash') requestStashFiles(entry);
    if (!files) list.append(element('div', 'entry-files-hint', '正在读取文件…'));
    else if (!files.length) list.append(element('div', 'entry-files-hint', entry.large ? '补丁超过 16 MiB，文件列表不展开' : '没有可预览的文件'));
    for (const file of files || []) {
      const openFile = () => send(`${type}Action`, { action: 'openFile', id: entry.id, fileId: file.id });
      const selectFile = () => { select(file.id); node.classList.add('active-row'); };
      const node = button('', file.oldPath ? `${file.oldPath} → ${file.path}` : file.path, shelf ? selectFile : openFile, 'history-file entry-file');
      if (shelf) {
        const pieces = splitPath(file.path);
        node.append(fileIcon(file.path), element('span', 'file-name ' + statusClass(file.status), pieces.name));
        if (showDirectories) node.append(element('span', 'file-directory', pieces.directory));
        if (entry.id === selectedEntry && file.id === shelfFileId) node.classList.add('active-row');
        node.addEventListener('dblclick', openFile);
        node.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); openFile(); } });
        node.addEventListener('contextmenu', event => {
          event.preventDefault(); event.stopPropagation(); selectFile(); showEntryMenu(type, entry, event, file);
        });
      } else node.append(element('span', 'status-letter ' + statusClass(file.status), file.status), fileIcon(file.path),
        element('span', 'history-file-path', file.path));
      list.append(node);
    }
    wrap.append(list);
    return wrap;
  }

  function requestStashFiles(entry) {
    if (stashFiles.has(entry.id) || requestedFiles.has(entry.id)) return;
    requestedFiles.add(entry.id);
    send('stashAction', { action: 'files', id: entry.id });
  }

  function showEntryMenu(type, entry, event, file) {
    const act = action => () => send(`${type}Action`, { action, id: entry.id, fileId: file?.id });
    const items = type === 'shelf' ? [
      { label: '取消搁置…', run: act('unshelve') },
      { label: '恢复搁置列表', disabled: !entry.recycled, run: act('restore') },
      { label: '显示差异', disabled: !entry.files.length, run: act('openFile') },
      { label: '在新标签页中显示差异', disabled: !entry.files.length, run: act('diffNewTab') },
      { label: '与本地文件比较', disabled: !entry.files.length, run: act('compareLocal') },
      { label: '创建补丁…', run: act('exportPatch') },
      { label: '作为补丁复制到剪贴板', run: act('copyPatch') },
      { label: '导入补丁…', run: act('importPatch') },
      '-',
      { label: '重命名搁置列表…', run: act('rename') },
      ...(!file && !entry.recycled ? [{ label: '取消搁置并删除列表…', run: act('unshelveDelete') }] : []),
      { label: entry.recycled ? '彻底删除搁置列表…' : '删除搁置列表…', danger: true, run: act(entry.recycled ? 'purge' : 'delete') }
    ] : [
      { label: '应用…', run: act('apply') },
      { label: '应用并删除', run: act('pop') },
      '-',
      { label: '丢弃', danger: true, run: act('drop') }
    ];
    showMenu(items, event.clientX, event.clientY);
  }

  on('commitViewOption', message => viewOptions().find(item => item.id === message.option)?.run());
  on('changes', message => {
    state = message;
    const textarea = byId('commit-message');
    if (textarea.value !== message.draft && (document.activeElement !== textarea || !message.draft)) textarea.value = message.draft;
    const recent = byId('recent-messages');
    recent.replaceChildren(new Option('最近的说明…', ''));
    state.recent.forEach((text, index) => recent.add(new Option(text.split('\n')[0], String(index))));
    if (tab === 'commit') renderChanges();
    else updateCommitControls();
  });
  on('shelf', message => {
    shelves = { repos: message.repos, showRecycled: shelves.showRecycled };
    if (tab === 'shelf') {
      if (!visibleEntries('shelf').some(entry => entry.id === selectedEntry)) { selectedEntry = ''; shelfFileId = ''; }
      renderEntries('shelf');
    }
  });
  on('stashChanged', () => { if (tab === 'stash') send('tab', { tab }); });
  on('stash', message => {
    stashes = { repos: message.repos };
    /* stash@{n} names shift after every apply or drop, so cached file lists no longer refer to the same entry. */
    stashFiles.clear();
    requestedFiles.clear();
    if (tab === 'stash') {
      if (!visibleEntries('stash').some(entry => entry.id === selectedEntry)) selectedEntry = '';
      renderEntries('stash');
    }
  });
  on('stashFiles', message => {
    requestedFiles.delete(message.id);
    stashFiles.set(message.id, message.files);
    if (tab === 'stash') renderTab();
  });
  on('showTab', message => {
    if (message.tab === 'shelf' && message.id) {
      selectedEntry = message.id;
      shelfFileId = '';
      expandedEntries.add(message.id);
    }
    if (tab === message.tab) { persistFolders(); renderTab(); }
    else switchTab(message.tab);
  });

  /* buildCommit renders immediately; "ready" goes out once the handlers above can receive the answer. */
  buildCommit();
  ready();
  if (tab !== 'commit') send('tab', { tab });
})();
