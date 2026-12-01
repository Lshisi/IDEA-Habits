/* Commit tool window: 提交 | 搁置 | 贮藏. Loaded by ui.js after common.js; helpers come from window.ideaKit. */
(() => {
  'use strict';
  const { app, saved, persist, send, on, element, byId, button, checkbox, caret, fileIcon, statusClass, splitPath,
    fullName, showMenu, ready } = window.ideaKit;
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
  let state = { repos: [], selected: [], recent: [], draft: '', busy: false, notice: '', discovering: false };
  let shelves = { repos: [], showRecycled: false };
  let stashes = { repos: [] };
  let activeFile = '';
  let selectedEntry = '';
  let draftTimer;
  const persistFolders = () => persist({ tab, collapsed: [...collapsed], collapsedGroups: [...collapsedGroups], expandedEntries: [...expandedEntries] });

  function buildCommit() {
    app.innerHTML = `<main class="commit-layout">
      <nav class="commit-tabs" role="tablist">${TABS.map(([id, label]) => `<button type="button" role="tab" class="commit-tab" data-tab="${id}">${label}</button>`).join('')}</nav>
      <div class="toolbar" id="commit-toolbar"></div>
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
    if (tab === 'commit') {
      body.innerHTML = '<div id="change-tree" class="change-tree" role="tree" aria-label="待提交文件"></div>';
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
      node.appendChild(element('span', `codicon codicon-${icon}`));
      return node;
    };
    if (tab === 'commit') {
      const hint = element('span', 'toolbar-hint', '正在读取仓库…');
      hint.id = 'repo-summary';
      hint.title = '未勾选的文件不会进入提交';
      tools.append(tool('discard', '回滚勾选的文件（IDEA: Rollback）', () => send('rollback')),
        tool('cloud-download', '更新项目…（IDEA: Update Project）', () => send('updateProject')),
        tool('eye', '显示所选文件的差异（IDEA: Show Diff）', showDiff),
        tool('add', '把勾选的未版本控制文件添加到版本控制（IDEA: Add to VCS）', () => send('addFiles')),
        tool('archive', '搁置更改…（IDEA: Shelve）', () => send('shelve')),
        element('span', 'toolbar-separator'),
        tool('refresh', '刷新改动', () => send('refresh')),
        tool('collapse-all', '折叠 / 展开仓库', toggleAllGroups),
        tool('git-commit', '打开底部 Git 日志 · ⌘9', () => send('showLog')),
        hint);
    } else if (tab === 'shelf') {
      tools.append(tool('inbox', '取消搁置：应用补丁并保留搁置列表', () => entryTool('shelf', 'unshelve'), 'needs-entry'),
        tool('eye', '显示差异', () => expandSelected('shelf'), 'needs-entry'),
        tool('edit', '重命名搁置列表…', () => entryTool('shelf', 'rename'), 'needs-entry'),
        tool('trash', '删除搁置列表（移入已删除）', () => entryTool('shelf', 'delete'), 'needs-entry'),
        element('span', 'toolbar-separator'),
        tool('eye-unwatch', '显示已删除的搁置', toggleRecycled, shelves.showRecycled ? 'checked' : ''));
    } else {
      tools.append(tool('add', '创建贮藏…', () => send('stashAction', { action: 'create' })),
        tool('git-stash-pop', '应用并删除所选贮藏', () => entryTool('stash', 'pop'), 'needs-entry'),
        tool('git-stash-apply', '应用所选贮藏（保留贮藏）', () => entryTool('stash', 'apply'), 'needs-entry'),
        tool('eye', '显示差异', () => expandSelected('stash'), 'needs-entry'),
        tool('trash', '丢弃所选贮藏', () => entryTool('stash', 'drop'), 'needs-entry'),
        tool('refresh', '刷新贮藏列表', () => send('tab', { tab })));
    }
    updateToolbarState();
    if (tab === 'commit') renderChanges();
  }

  function updateToolbarState() {
    const enabled = !!selectedEntry;
    for (const node of app.querySelectorAll('.needs-entry')) node.disabled = !enabled;
  }

  function toggleAllGroups() {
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
  }

  function showDiff() {
    const id = activeFile || state.selected[0];
    if (id) send('openDiff', { id });
  }

  function requestCommit(push) {
    if (state.busy || !state.selected.length || !byId('commit-message').value.trim()) return;
    clearTimeout(draftTimer);
    send('draft', { value: byId('commit-message').value });
    send('commit', { push, amend: byId('amend').checked });
  }

  const rerenderChanges = () => { persistFolders(); renderChanges(); };

  function renderChanges() {
    const container = byId('change-tree');
    if (!container) return;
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
      root.append(caret(open, group.key, collapsedGroups, rerenderChanges),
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
        header.append(caret(expanded, `${repo.id}:${group.key}`, collapsed, rerenderChanges),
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
          row.addEventListener('contextmenu', event => {
            event.preventDefault();
            activeFile = file.id;
            renderChanges();
            showFileMenu(file, event);
          });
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
    const summary = byId('repo-summary');
    if (summary) summary.textContent = `${state.repos.length} 个仓库 · 仅提交勾选文件`;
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

  /* IDEA's changelist context menu. The Git(G) submenu mirrors IDEA's and the Explorer's "Git (IDEA)" menu;
 * every action runs in the extension host through the fileAction message. */
  function gitMenuItems(file) {
    const act = action => () => send('fileAction', { action, id: file.id });
    const tracked = !file.untracked;
    return [
      { label: '提交文件…', run: act('commit') },
      '-',
      { label: '添加', hint: 'Ctrl+Alt+A', disabled: tracked, run: act('add') },
      '-',
      { label: '使用 Git 追溯注解', disabled: !tracked, run: act('annotate') },
      { label: '显示差异', hint: 'Ctrl+D', run: act('diff') },
      { label: '与修订比较…', disabled: !tracked, run: act('compareRevision') },
      { label: '与分支或标签比较…', disabled: !tracked, run: act('compareBranch') },
      { label: '显示历史记录', disabled: !tracked, run: act('history') },
      { label: '显示当前修订', disabled: !tracked || file.status === 'D', run: act('currentRevision') },
      { label: '回滚…', hint: 'Ctrl+Alt+Z', disabled: file.conflict, run: act('rollback') },
      '-',
      { label: '推送…', hint: 'Ctrl+Shift+K', run: act('push') },
      { label: '拉取…', run: act('pull') },
      { label: '提取', run: act('fetch') },
      '-',
      { label: '合并…', run: act('merge') },
      { label: '变基…', run: act('rebase') },
      '-',
      { label: '分支…', hint: 'Ctrl+Shift+`', run: act('branches') },
      { label: '新建分支…', hint: 'Ctrl+Alt+N', run: act('newBranch') },
      { label: '新建标记…', run: act('newTag') },
      { label: '重置 HEAD…', run: act('resetHead') },
      '-',
      { label: '隐藏更改…', disabled: file.conflict, run: act('stash') },
      { label: '取消隐藏更改…', run: act('unstash') },
      '-',
      { label: '管理远程…', run: act('remotes') },
      { label: '克隆…', run: act('clone') }
    ];
  }

  function showFileMenu(file, event) {
    const act = action => () => send('fileAction', { action, id: file.id });
    showMenu([
      { label: '提交文件…', run: act('commit') },
      '-',
      { label: '回滚…', hint: 'Ctrl+Alt+Z', disabled: file.conflict, run: act('rollback') },
      { label: '显示差异', hint: 'Ctrl+D', run: act('diff') },
      { label: '在新标签页中显示差异', run: act('diffNewTab') },
      { label: '跳转到源', run: act('open') },
      '-',
      { label: '删除…', hint: 'Delete', danger: true, run: act('delete') },
      ...(file.untracked ? [{ label: '添加到 VCS', hint: 'Ctrl+Alt+A', run: act('add') }] : []),
      '-',
      { label: '从本地更改创建补丁…', run: act('createPatch') },
      { label: '作为补丁复制到剪贴板', run: act('copyPatch') },
      { label: '搁置更改…', disabled: file.conflict, run: act('shelve') },
      '-',
      { label: '刷新', run: () => send('refresh') },
      '-',
      { label: 'Git(G)', items: gitMenuItems(file) }
    ], event.clientX, event.clientY);
  }

  /* ---------- 搁置 (Shelf) and 贮藏 (Stash) lists ---------- */

  const entryRepos = type => type === 'shelf' ? shelves.repos : stashes.repos;
  const visibleEntries = type => entryRepos(type).flatMap(repo => repo.entries)
    .filter(entry => type !== 'shelf' || !entry.recycled || shelves.showRecycled);
  const entryTitle = entry => entry.name ?? entry.message;

  function entryTool(type, action) {
    const entry = visibleEntries(type).find(item => item.id === selectedEntry);
    if (entry) send(`${type}Action`, { action, id: entry.id });
  }

  function expandSelected(type) {
    const entry = visibleEntries(type).find(item => item.id === selectedEntry);
    if (!entry) return;
    expandedEntries.add(entry.id);
    if (type === 'stash' && !stashFiles.has(entry.id)) send('stashAction', { action: 'files', id: entry.id });
    persistFolders();
    renderTab();
  }

  function toggleRecycled(event) {
    shelves.showRecycled = !shelves.showRecycled;
    event.currentTarget.classList.toggle('checked', shelves.showRecycled);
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
    for (const repo of repos) {
      const header = element('div', 'repo-header entry-repo');
      header.append(element('span', `repo-square color-${repo.index % 8}`), element('span', 'repo-name', repo.name),
        element('span', 'muted repo-count', `${repo.entries.length} 项`));
      container.append(header);
      for (const entry of repo.entries) container.append(entryNode(type, entry));
    }
    if (!repos.length) {
      const empty = element('div', 'empty-state');
      const shelf = type === 'shelf';
      empty.append(element('span', `empty-mark codicon codicon-${shelf ? 'archive' : 'git-stash'}`),
        element('strong', '', shelf ? (shelves.showRecycled ? '没有搁置的更改' : '没有搁置的更改（已删除的已隐藏）') : '没有贮藏'),
        element('span', 'muted', shelf ? '在"提交"中勾选文件后点击工具栏的"搁置"，改动会存成 .idea/shelf 下的补丁' :
          '点击工具栏的 + 创建贮藏，或用"更新项目"的"先贮藏本地改动"'));
      container.append(empty);
    }
    container.scrollTop = scroll;
    updateToolbarState();
  }

  function entryNode(type, entry) {
    const open = expandedEntries.has(entry.id);
    const files = type === 'shelf' ? entry.files : stashFiles.get(entry.id);
    const wrap = element('div', 'entry');
    const row = element('div', `entry-row${selectedEntry === entry.id ? ' active-row' : ''}`);
    row.tabIndex = 0;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', '2');
    row.setAttribute('aria-expanded', String(open));
    row.title = type === 'shelf' ? `${entry.name} · ${entry.files.length} 个文件` : entry.message;
    row.append(caret(open, entry.id, expandedEntries, () => { persistFolders(); renderTab(); }),
      element('span', `codicon entry-icon codicon-${type === 'shelf' ? 'archive' : 'git-stash'}`),
      element('span', 'entry-name' + (entry.recycled ? ' recycled' : ''), entryTitle(entry)),
      element('span', 'entry-meta', type === 'shelf' ? `${entry.files.length} 个文件 · ${fullName(entry.time / 1000)}` :
        `${entry.ref} · ${fullName(entry.time / 1000)}`));
    if (entry.recycled) row.append(element('span', 'entry-flag', '已删除'));
    const select = () => {
      if (selectedEntry !== entry.id) { selectedEntry = entry.id; renderTab(); }
    };
    const toggle = () => {
      if (expandedEntries.has(entry.id)) expandedEntries.delete(entry.id);
      else {
        expandedEntries.add(entry.id);
        if (type === 'stash') requestStashFiles(entry);
      }
      selectedEntry = entry.id;
      persistFolders();
      renderTab();
    };
    row.addEventListener('click', event => { select(); if (event.target.closest('.caret') || event.detail === 2) toggle(); });
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      selectedEntry = entry.id;
      renderTab();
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
    else if (!files.length) list.append(element('div', 'entry-files-hint', '没有文件'));
    for (const file of files || []) {
      const node = button('', file.oldPath ? `${file.oldPath} → ${file.path}` : file.path,
        () => send(`${type}Action`, { action: 'openFile', id: entry.id, fileId: file.id }), 'history-file entry-file');
      node.append(element('span', 'status-letter ' + statusClass(file.status), file.status), fileIcon(file.path),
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

  function showEntryMenu(type, entry, event) {
    const act = action => () => send(`${type}Action`, { action, id: entry.id });
    const items = type === 'shelf' ? [
      { label: '取消搁置…', run: act('unshelve') },
      { label: '取消搁置并删除', run: act('unshelveDelete') },
      '-',
      { label: '重命名…', run: act('rename') },
      ...(entry.recycled ? [{ label: '恢复', run: act('restore') }] : []),
      '-',
      { label: entry.recycled ? '彻底删除' : '删除', danger: true, run: act(entry.recycled ? 'purge' : 'delete') }
    ] : [
      { label: '应用…', run: act('apply') },
      { label: '应用并删除', run: act('pop') },
      '-',
      { label: '丢弃', danger: true, run: act('drop') }
    ];
    showMenu(items, event.clientX, event.clientY);
  }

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
    if (!visibleEntries('shelf').some(entry => entry.id === selectedEntry)) selectedEntry = '';
    if (tab === 'shelf') renderTab();
  });
  on('stash', message => {
    stashes = { repos: message.repos };
    /* stash@{n} names shift after every apply or drop, so cached file lists no longer refer to the same entry. */
    stashFiles.clear();
    requestedFiles.clear();
    if (!visibleEntries('stash').some(entry => entry.id === selectedEntry)) selectedEntry = '';
    if (tab === 'stash') renderTab();
  });
  on('stashFiles', message => {
    requestedFiles.delete(message.id);
    stashFiles.set(message.id, message.files);
    if (tab === 'stash') renderTab();
  });
  on('showTab', message => switchTab(message.tab));

  /* buildCommit renders immediately; "ready" goes out once the handlers above can receive the answer. */
  buildCommit();
  ready();
  if (tab !== 'commit') send('tab', { tab });
})();
