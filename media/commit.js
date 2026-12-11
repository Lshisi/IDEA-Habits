/* Commit tool window: 提交 | 搁置 | 贮藏. Loaded by ui.js after common.js; helpers come from window.ideaKit. */
(() => {
  'use strict';
  const { app, saved, persist, send, on, element, byId, button, checkbox, caret, fileIcon, statusClass, splitPath,
    fullName, formatDate, ideaIcon, showMenu, ready, renderOperations, shortcut, revealLabel, mac } = window.ideaKit;
  /* IDEA-style commit tool window: changelist group → repository → file, one indent step per level.
   * Unversioned files form their own group, like IDEA's "Unversioned Files" changelist. */
  const changeGroups = () => [
    ...state.changeLists.map(list => ({ key: list.id, title: list.name + (list.id === state.defaultList ? '（默认）' : ''),
      accepts: file => !file.untracked && file.changelistId === list.id })),
    { key: 'unversioned', title: '未版本控制的文件', accepts: file => file.untracked }
  ];
  const TABS = ['commit', 'shelf', 'stash'];
  const collapsed = new Set(saved.collapsed || []);
  const collapsedGroups = new Set(saved.collapsedGroups || []);
  const expandedEntries = new Set(saved.expandedEntries || []);
  const stashFiles = new Map();
  const requestedFiles = new Set();
  let tab = TABS.includes(saved.tab) ? saved.tab : 'commit';
  let state = { repos: [], selected: [], recent: [], draft: '', busy: false, notice: '', discovering: false,
    changeLists: [{ id: 'default', name: '更改', message: '' }], activeList: 'default', defaultList: 'default', operations: [] };
  let shelves = { repos: [], showRecycled: false };
  let stashes = { repos: [] };
  let activeChangeRow = '';
  const highlightedRows = new Set();
  const treeRows = new Map();
  let rangeAnchor = '';
  let sentRowSelection = '';
  let selectedEntry = '';
  let shelfFileId = '';
  let showDirectories = saved.showDirectories !== false;
  let fileSort = saved.fileSort || 'name';
  let draftTimer;
  /* IDEA "Amend commit": `target` describes the commit being replaced, `listDraft` is the changelist's message
   * that returns when the mode is left. */
  const amend = { target: '', listDraft: '' };
  const persistFolders = () => persist({ tab, collapsed: [...collapsed], collapsedGroups: [...collapsedGroups], expandedEntries: [...expandedEntries] });
  const sendViewState = () => send('tab', { tab, fileSort });

  /* The one repository whose checked files amend its last commit; several repositories cannot share one. */
  const amendRepo = () => {
    const selected = new Set(state.selected);
    const repos = state.repos.filter(repo => repo.changes.some(file => selected.has(file.id)));
    return repos.length === 1 ? repos[0] : undefined;
  };

  /* The message of the commit being replaced fills the message area; the changelist's own message returns when
   * the mode is left. The host is told both, so the draft it commits is the one on screen. */
  function turnAmend(on) {
    const message = byId('commit-message');
    const box = byId('amend');
    clearTimeout(draftTimer);
    amend.target = '';
    if (on) {
      amend.listDraft = message.value;
      send('draft', { value: message.value, listId: state.activeList });
      send('amendMessage');
    } else {
      box.checked = false;
      message.value = amend.listDraft;
      state.draft = amend.listDraft;
      send('draft', { value: amend.listDraft, listId: state.activeList });
    }
    updateCommitControls();
  }

  /* IDEA: selecting a changelist makes it the active one, and the message area shows its message. */
  function activateList(id) {
    if (id === 'unversioned' || id === state.activeList || state.busy) return;
    const message = byId('commit-message');
    if (byId('amend').checked) turnAmend(false);
    clearTimeout(draftTimer);
    send('draft', { value: message.value, listId: state.activeList });
    send('changeListAction', { action: 'activate', listId: id });
  }

  function buildCommit() {
    app.innerHTML = `<main class="commit-layout">
      <div class="toolbar" id="commit-toolbar"></div>
      <div class="git-operations" id="commit-operations" hidden></div>
      <div id="tab-body" class="tab-body"></div>
      <footer class="commit-footer" id="commit-footer">
        <div class="commit-options"><label id="amend-label"><input type="checkbox" id="amend"> 修改上一次提交</label><select id="recent-messages" aria-label="最近的提交说明"><option value="">最近的说明…</option></select></div>
        <textarea id="commit-message" aria-label="提交说明" placeholder="填写提交说明…" spellcheck="false"></textarea>
        <div class="commit-buttons"><button id="submit" class="primary">提交</button><button id="submit-push" class="secondary">提交并推送…</button></div>
        <div id="commit-notice" class="notice" role="status"></div>
      </footer>
    </main>`;
    const message = byId('commit-message');
    message.addEventListener('input', () => {
      state.draft = message.value;
      clearTimeout(draftTimer);
      const listId = state.activeList;
      draftTimer = setTimeout(() => send('draft', { value: message.value, listId }), 180);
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
      send('draft', { value: message.value, listId: state.activeList });
      event.target.value = '';
      updateCommitControls();
    });
    byId('submit').addEventListener('click', () => requestCommit(false));
    byId('submit-push').addEventListener('click', () => requestCommit(true));
    byId('amend').addEventListener('change', () => turnAmend(byId('amend').checked));
    byId('amend-label').dataset.tipKey = mac ? '⌃⌥M' : 'Ctrl+Alt+M';
    renderToolbar();
    renderTab();
  }

  function switchTab(next) {
    if (!TABS.includes(next) || tab === next) return;
    tab = next;
    persistFolders();
    renderToolbar();
    renderTab();
    sendViewState();
  }

  function renderTab() {
    const body = byId('tab-body');
    byId('commit-footer').hidden = tab !== 'commit';
    if (tab === 'commit') {
      if (!byId('change-tree')) body.innerHTML = '<div id="change-tree" class="change-tree" role="tree" aria-multiselectable="true" aria-label="待提交文件"></div>';
      renderChanges();
    } else {
      body.innerHTML = '<div id="entry-list" class="entry-list" role="tree"></div>';
      renderEntries(tab);
    }
  }

  /* The toolbar follows IDEA's Commit tool window, action by action; `key` is the shortcut shown in the tooltip. */
  function renderToolbar() {
    const tools = byId('commit-toolbar');
    tools.replaceChildren();
    const tool = (icon, title, run, extra = '', key = '') => {
      const node = button('', title, run, 'tool-button' + (extra ? ' ' + extra : ''));
      node.setAttribute('aria-label', title);
      if (key) node.dataset.tipKey = key;
      node.append(tab === 'stash' || icon.startsWith('codicon:') ? element('span', `codicon codicon-${icon.replace('codicon:', '')}`) : ideaIcon(icon));
      return node;
    };
    if (tab === 'commit') {
      const rollback = tool('rollback', '回滚…（Rollback）', () => send('rollback', { ids: actionIds() }), 'rollback-tool');
      rollback.dataset.tipKey = mac ? '⌥⌘Z' : 'Ctrl+Alt+Z';
      tools.append(tool('refresh', '刷新（Refresh）', () => send('refresh')), rollback,
        tool('shelve', '静默搁置（Shelve Silently）', () => send('shelveSilently', { ids: actionIds() }), 'needs-changes'),
        tool('codicon:cloud-download', '获取远端更新（Fetch）', () => send('projectGitAction', { action: 'fetch' }), 'git-action'),
        tool('codicon:sync', '更新项目…', () => send('projectGitAction', { action: 'update' }), 'git-action', shortcut('T', 'T')),
        tool('codicon:cloud-upload', '推送…', () => send('projectGitAction', { action: 'push' }), 'git-action', shortcut('⇧K', 'Shift+K')),
        tool('codicon:new-folder', '新建变更列表…', () => send('changeListAction', { action: 'new' }), 'git-action'));
    } else if (tab === 'shelf') {
      tools.append(tool('unshelve', '取消搁置…（Unshelve）', () => entryTool('shelf', 'unshelve'), 'needs-entry'));
    } else {
      tools.append(tool('add', '创建贮藏…', () => send('stashAction', { action: 'create' })),
        tool('git-stash-pop', '应用并删除所选贮藏', () => entryTool('stash', 'pop'), 'needs-entry'),
        tool('git-stash-apply', '应用所选贮藏（保留贮藏）', () => entryTool('stash', 'apply'), 'needs-entry'),
        tool('eye', '显示差异', () => expandSelected('stash'), 'needs-entry'),
        tool('trash', '丢弃所选贮藏', () => entryTool('stash', 'drop'), 'needs-entry'),
        tool('refresh', '刷新贮藏列表', sendViewState));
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
    if (!highlightedRows.size) return state.selected;
    return [...new Set([...highlightedRows].flatMap(id => treeRows.get(id)?.files.map(file => file.id) || []))];
  }

  function setTreeExpanded(expand) {
    if (tab === 'shelf') {
      for (const entry of visibleEntries(tab)) {
        if (expand) expandedEntries.add(entry.id); else expandedEntries.delete(entry.id);
      }
    } else {
      for (const group of changeGroups()) {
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
        items.push({ id: sort, label, icon: fileSort === sort ? 'codicon-check' : '', run: () => { fileSort = sort; persist({ fileSort }); sendViewState(); renderChanges(); } });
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
    send('draft', { value: byId('commit-message').value, listId: state.activeList });
    send('commit', { push, amend: byId('amend').checked });
  }

  const rerenderChanges = () => { persistFolders(); renderChanges(); };

  function paintSelection() {
    const tree = byId('change-tree');
    for (const row of tree.querySelectorAll('[data-row-id]')) {
      const active = highlightedRows.has(row.dataset.rowId);
      row.classList.toggle('active-row', active);
      row.setAttribute('aria-selected', String(active));
    }
    const ids = highlightedRows.size ? actionIds() : [];
    const value = JSON.stringify(ids);
    if (value !== sentRowSelection) { sentRowSelection = value; send('rowSelection', { ids }); }
    updateToolbarState();
  }

  function highlightChange(row, key, event = {}, context = false) {
    activeChangeRow = key;
    if (!(context && highlightedRows.has(key))) {
      if (event.shiftKey && rangeAnchor && treeRows.has(rangeAnchor)) {
        const order = [...treeRows.keys()];
        const from = order.indexOf(rangeAnchor), to = order.indexOf(key);
        if (!event.metaKey && !event.ctrlKey) highlightedRows.clear();
        for (const id of order.slice(Math.min(from, to), Math.max(from, to) + 1)) {
          if (treeRows.get(id).row.classList.contains('change-row') || id === rangeAnchor || id === key) highlightedRows.add(id);
        }
      } else if (!context && (event.metaKey || event.ctrlKey)) {
        if (highlightedRows.has(key)) highlightedRows.delete(key); else highlightedRows.add(key);
        rangeAnchor = key;
      } else {
        highlightedRows.clear(); highlightedRows.add(key); rangeAnchor = key;
      }
    }
    row.focus({ preventScroll: true });
    paintSelection();
  }

  function contextFor(row, key, listId, root = false) {
    highlightChange(row, key, {}, true);
    const ids = actionIds();
    const all = state.repos.flatMap(repo => repo.changes).filter(file => ids.includes(file.id));
    /* changeId is the file under the pointer even when several rows are highlighted; commands batch changeIds. */
    row.dataset.vscodeContext = JSON.stringify({ webviewSection: root || !key.startsWith('[') ? 'commitGroup' : 'commitFile',
      preventDefaultContextMenuItems: true, changeId: row.classList.contains('change-row') ? key : ids[0], changeIds: ids, listId, changelistRoot: root && listId !== 'unversioned',
      multiSelection: ids.length !== 1, commitGroupEmpty: !ids.length, commitBusy: state.busy,
      defaultChangelist: listId === state.defaultList,
      untracked: all.every(file => file.untracked), conflict: all.some(file => file.conflict), deleted: all.every(file => file.status === 'D') });
  }

  function treeKey(event, row, key) {
    if (event.target instanceof HTMLInputElement) return;
    const order = [...treeRows.keys()];
    const index = order.indexOf(key);
    let next;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault(); highlightedRows.clear(); order.forEach(id => highlightedRows.add(id)); paintSelection(); return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
      event.preventDefault(); const ids = new Set(actionIds());
      send('copyText', { text: state.repos.flatMap(repo => repo.changes.filter(file => ids.has(file.id)).map(file => file.path)).join('\n') }); return;
    }
    if (event.key === 'ArrowDown') next = order[Math.min(order.length - 1, index + 1)];
    else if (event.key === 'ArrowUp') next = order[Math.max(0, index - 1)];
    else if (event.key === 'Home') next = order[0];
    else if (event.key === 'End') next = order[order.length - 1];
    if (next) {
      event.preventDefault(); const target = treeRows.get(next).row;
      highlightChange(target, next, event); target.scrollIntoView({ block: 'nearest' }); return;
    }
    if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
      event.preventDefault(); const rect = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.bottom }));
    } else if (event.key === ' ' && !state.busy) {
      event.preventDefault();
      if (!highlightedRows.has(key)) highlightChange(row, key);
      const ids = actionIds().filter(id => !state.repos.some(repo => repo.changes.some(file => file.id === id && file.conflict)));
      send('select', { ids, checked: ids.some(id => !state.selected.includes(id)) });
    } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!highlightedRows.has(key)) highlightChange(row, key);
      send('fileAction', { action: 'commit', ids: actionIds() });
    } else if (event.key === 'Escape') {
      highlightedRows.clear(); rangeAnchor = ''; paintSelection();
    }
  }

  function changeGroupRow(className, key, level, expanded, files, listId) {
    const row = element('div', className + (activeChangeRow === key ? ' active-row' : ''));
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(level));
    row.setAttribute('aria-expanded', String(expanded));
    row.tabIndex = 0;
    row.dataset.rowId = key;
    treeRows.set(key, { row, files });
    row.addEventListener('click', event => highlightChange(row, key, event));
    row.addEventListener('keydown', event => treeKey(event, row, key));
    row.addEventListener('contextmenu', () => {
      contextFor(row, key, listId, level === 1);
    });
    if (className === 'changes-root' && listId !== 'unversioned') {
      row.classList.toggle('active-list', listId === state.activeList);
      row.addEventListener('click', () => activateList(listId));
      row.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); activateList(listId); }
      });
    }
    return row;
  }

  function renderChanges() {
    const container = byId('change-tree');
    if (!container) return;
    const { scrollLeft, scrollTop } = container;
    const focusId = document.activeElement?.closest('[data-row-id]')?.dataset.rowId;
    container.dataset.vscodeContext = JSON.stringify({ commitBusy: state.busy });
    container.replaceChildren();
    treeRows.clear();
    const selected = new Set(state.selected);
    const partial = new Set(state.partial);
    const repos = state.repos.map((repo, index) => ({ ...repo, index }));
    let displayed = 0;
    for (const group of changeGroups()) {
      const members = repos.map(repo => ({ ...repo, changes: repo.changes.filter(group.accepts) }))
        .filter(repo => repo.changes.length || (group.key === state.defaultList && repo.error));
      const files = members.flatMap(repo => repo.changes);
      const selectable = files.filter(file => !file.conflict);
      if (!members.length && group.key === 'unversioned') continue;
      if (members.length) displayed++;
      const open = !collapsedGroups.has(group.key);
      const checkedCount = selectable.filter(file => selected.has(file.id)).length;
      const root = changeGroupRow('changes-root', group.key, 1, open, files, group.key);
      const title = element('span', 'root-title', group.title);
      if (group.key !== 'unversioned') {
        title.dataset.tip = group.key === state.activeList ? '当前变更列表：提交说明属于它' : '点击设为当前变更列表，提交说明随之切换';
      }
      root.append(caret(open, group.key, collapsedGroups, rerenderChanges),
        checkbox(selectable.length > 0 && checkedCount === selectable.length, checkedCount > 0 && (checkedCount < selectable.length || selectable.some(file => partial.has(file.id))),
          checked => send('select', { ids: selectable.map(file => file.id), checked }), state.busy || !selectable.length),
        title,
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
        const header = changeGroupRow('repo-header', repoRow, 2, expanded, repo.changes, group.key);
        const repoName = element('span', 'repo-name', repo.name);
        /* 双击仓库名称切换该仓库分组，单击箭头仍由原有控件处理。 */
        repoName.addEventListener('dblclick', event => {
          event.stopPropagation();
          if (collapsed.has(repoRow)) collapsed.delete(repoRow);
          else collapsed.add(repoRow);
          rerenderChanges();
        });
        header.append(caret(expanded, `${repo.id}:${group.key}`, collapsed, rerenderChanges),
          checkbox(validFiles.length > 0 && count === validFiles.length, count > 0 && (count < validFiles.length || validFiles.some(file => partial.has(file.id))),
            checked => send('select', { ids: validFiles.map(file => file.id), checked }), state.busy || !validFiles.length),
          element('span', `repo-square color-${repo.index % 8}`), repoName,
          element('span', 'muted repo-count', `${repo.changes.length} 个文件`));
        const badge = element('span', 'branch-badge', repo.branch);
        badge.dataset.tip = repo.branch;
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
          row.dataset.rowId = file.id;
          treeRows.set(file.id, { row, files: [file] });
          row.dataset.tip = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
          row.dataset.vscodeContext = JSON.stringify({ webviewSection: 'commitFile', changeId: file.id, untracked: file.untracked, conflict: file.conflict, deleted: file.status === 'D' });
          const name = element('span', 'file-name ' + statusClass(file.status), pieces.name);
          row.append(checkbox(selected.has(file.id) && !partial.has(file.id), partial.has(file.id), checked => send('select', { ids: [file.id], checked }),
            state.busy || file.conflict), fileIcon(file.path), name);
          if (showDirectories) row.append(element('span', 'file-directory', pieces.directory));
          row.append(element('span', 'status-letter ' + statusClass(file.status), file.status));
          const openFile = () => {
            send('openDiff', { id: file.id });
          };
          row.addEventListener('click', event => {
            highlightChange(row, file.id, event);
            if (!event.shiftKey && !event.metaKey && !event.ctrlKey) openFile();
          });
          row.addEventListener('contextmenu', () => contextFor(row, file.id, group.key));
          row.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); openFile(); }
            else treeKey(event, row, file.id);
          });
          container.append(row);
        }
      }
    }
    if (!displayed) {
      const empty = element('div', 'empty-state');
      if (state.noRepository) {
        /* IDEA "Create Git Repository": the native Source Control view with its own button is hidden by the layout. */
        const actions = element('div', 'empty-actions');
        actions.append(button('初始化仓库', '', () => send('initRepository'), 'primary'),
          button('克隆…', '', () => send('projectGitAction', { action: 'clone' }), 'secondary'));
        empty.append(element('span', 'empty-mark codicon codicon-repo'), element('strong', '', '当前工作区没有 Git 仓库'),
          element('span', 'muted', '初始化仓库或克隆一个之后，改动会显示在这里'), actions);
      } else {
        empty.append(element('span', `empty-mark codicon codicon-${state.discovering ? 'refresh' : 'check'}`),
          element('strong', '', state.discovering ? '正在读取仓库' : '工作区没有本地改动'),
          element('span', 'muted', '修改并保存文件后，会自动显示在这里'));
      }
      container.append(empty);
    }
    container.scrollTo(scrollLeft, scrollTop);
    for (const id of highlightedRows) if (!treeRows.has(id)) highlightedRows.delete(id);
    if (!treeRows.has(rangeAnchor)) rangeAnchor = '';
    paintSelection();
    if (focusId) treeRows.get(focusId)?.row.focus({ preventScroll: true });
    updateCommitControls();
  }

  function updateCommitControls() {
    updateToolbarState();
    const disabled = state.busy || !state.selected.length || !byId('commit-message').value.trim();
    byId('submit').disabled = disabled;
    byId('submit-push').disabled = disabled;
    byId('submit').textContent = state.busy ? '正在处理…' : '提交';
    byId('commit-message').readOnly = state.busy;
    const amendBox = byId('amend');
    const amendable = !!amendRepo();
    if (amendBox.checked && !amendable) turnAmend(false);
    amendBox.disabled = state.busy || !amendable;
    byId('amend-label').dataset.tip = !amendable ? '修改上一次提交时，只选择一个仓库' : amendBox.checked && amend.target ? amend.target : '替换所选仓库的上一条提交';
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
    row.dataset.tip = shelf ? `${entry.repoName} · ${entry.name} · ${fullName(entry.time / 1000)}` : entry.message;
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
        node.addEventListener('dblclick', openFile);
        node.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); openFile(); } });
      } else node.append(element('span', 'status-letter ' + statusClass(file.status), file.status), fileIcon(file.path),
        element('span', 'history-file-path', file.path));
      if (entry.id === selectedEntry && file.id === shelfFileId) node.classList.add('active-row');
      node.addEventListener('contextmenu', event => {
        event.preventDefault(); event.stopPropagation(); selectFile(); showEntryMenu(type, entry, event, file);
      });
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
    /* IDEA's changes-browser menu for one file of a shelved change list or a stash. */
    const fileItems = [
      { label: '显示差异', run: act('openFile') },
      { label: revealLabel, run: act('reveal') },
      { label: '复制路径', run: () => send('copyText', { text: file.path }) },
      '-'
    ];
    const items = type === 'shelf' ? [
      ...(file ? fileItems : []),
      { label: '取消搁置…', run: act('unshelve') },
      { label: '恢复搁置列表', disabled: !entry.recycled, run: act('restore') },
      ...(!file ? [
        { label: '显示差异', disabled: !entry.files.length, run: act('openFile') },
        { label: '在新标签页中显示差异', disabled: !entry.files.length, run: act('diffNewTab') },
        { label: '与本地文件比较', disabled: !entry.files.length, run: act('compareLocal') }
      ] : [
        { label: '在新标签页中显示差异', run: act('diffNewTab') },
        { label: '与本地文件比较', run: act('compareLocal') }
      ]),
      { label: '创建补丁…', run: act('exportPatch') },
      { label: '作为补丁复制到剪贴板', run: act('copyPatch') },
      { label: '导入补丁…', run: act('importPatch') },
      '-',
      { label: '重命名搁置列表…', run: act('rename') },
      ...(!file && !entry.recycled ? [{ label: '取消搁置并删除列表…', run: act('unshelveDelete') }] : []),
      { label: entry.recycled ? '彻底删除搁置列表…' : '删除搁置列表…', danger: true, run: act(entry.recycled ? 'purge' : 'delete') }
    ] : [
      ...(file ? fileItems : []),
      { label: '应用…', run: act('apply') },
      { label: '应用并删除', run: act('pop') },
      '-',
      { label: '丢弃', danger: true, run: act('drop') }
    ];
    showMenu(items, event.clientX, event.clientY);
  }

  on('commitViewOption', message => viewOptions().find(item => item.id === message.option)?.run());
  on('changes', message => {
    const changedList = state.activeList !== message.activeList;
    const amendBox = byId('amend');
    /* The host clears the draft once a commit went through: amend mode ends with it, as in IDEA. */
    if (amendBox.checked && !message.draft && !changedList && byId('commit-message').value) { amendBox.checked = false; amend.listDraft = ''; }
    state = message;
    const textarea = byId('commit-message');
    /* While amending, the message area holds the commit's message, which the host keeps as the draft. */
    if (!amendBox.checked && textarea.value !== message.draft && (changedList || document.activeElement !== textarea || !message.draft)) textarea.value = message.draft;
    renderOperations(byId('commit-operations'), state.operations, state.busy);
    const recent = byId('recent-messages');
    recent.replaceChildren(new Option('最近的说明…', ''));
    state.recent.forEach((text, index) => recent.add(new Option(text.split('\n')[0], String(index))));
    if (tab === 'commit') renderChanges();
    else updateCommitControls();
  });
  on('amendMessage', message => {
    if (!byId('amend').checked) return;
    const area = byId('commit-message');
    area.value = message.message;
    state.draft = message.message;
    send('draft', { value: message.message, listId: state.activeList });
    amend.target = message.hash ? `替换 ${message.hash.slice(0, 7)} “${message.subject}”` : '仓库的第一个提交';
    byId('amend-label').dataset.tip = amend.target;
  });
  /* ⌥⌃M: the checkbox of the single repository with checked files. */
  on('toggleAmend', () => {
    const box = byId('amend');
    if (box.checked) turnAmend(false);
    else if (!box.disabled && amendRepo()) { box.checked = true; turnAmend(true); }
  });
  on('shelf', message => {
    shelves = { repos: message.repos, showRecycled: shelves.showRecycled };
    if (tab === 'shelf') {
      if (!visibleEntries('shelf').some(entry => entry.id === selectedEntry)) { selectedEntry = ''; shelfFileId = ''; }
      renderEntries('shelf');
    }
  });
  on('stashChanged', () => { if (tab === 'stash') sendViewState(); });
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
  sendViewState();
})();
