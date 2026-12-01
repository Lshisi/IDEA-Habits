/* Git log (bottom panel): branch tree, commit graph and the details pane. Loaded by ui.js after common.js. */
(() => {
  'use strict';
  const { app, saved, persist, send, on, element, byId, button, fileIcon, statusClass, splitPath, formatDate, fullName,
    showMenu, ready } = window.ideaKit;
  const ALL_BRANCHES = '*';
  const GROUP_LABELS = [['local', '本地'], ['remote', '远程'], ['tag', '标签']];
  const closedFolders = new Set(saved.closedFolders || []);
  const openedGroups = new Set(saved.openedGroups || []);
  const pendingDetail = new Map();
  const COLUMNS_DEFAULT = { tree: 300, detail: 360 };
  let columns = { ...COLUMNS_DEFAULT, ...(saved.columns || {}) };
  let columnsChosen = false;
  let history = { commits: [], branches: [], repos: [], repoId: '', ref: '', path: '', favorites: [], busy: false };
  let compare = null;
  let activeCommit = '';
  let selectedRef = '';
  let author = '';
  let dateRange = 'all';
  let matchCase = false;
  let favoritesOnly = false;
  let branchQuery = '';
  const persistFolders = () => persist({ closedFolders: [...closedFolders], openedGroups: [...openedGroups], columns });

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

  function buildHistory() {
    app.innerHTML = `<main class="history-layout">
      <header class="history-toolbar">
        <label class="search-box" title="按提交说明、哈希、作者或分支名筛选"><span class="codicon codicon-search search-mark"></span><input id="log-search" placeholder="文本或哈希" aria-label="筛选提交" spellcheck="false"></label>
        <button id="case-toggle" class="tool-button case-toggle" title="区分大小写" aria-pressed="false">Cc</button>
        <button id="branch-chip" class="chip" title="当前分支筛选；点右侧 × 回到 HEAD"></button>
        <button id="file-chip" class="chip file-chip" title="只显示这个文件的提交；点右侧 × 回到全部文件" hidden></button>
        <label class="flat-select" id="author-select" title="按作者筛选"><select id="author-filter" aria-label="按作者筛选"></select></label>
        <label class="flat-select" id="date-select" title="按日期筛选"><select id="date-filter" aria-label="按日期筛选">
          <option value="all">日期: 全部</option><option value="today">日期: 今天</option>
          <option value="7d">日期: 最近 7 天</option><option value="30d">日期: 最近 30 天</option>
        </select></label>
        <label class="flat-select" id="repository-select" title="只看某个仓库"><select id="repository-filter" aria-label="选择仓库"></select></label>
        <span class="toolbar-spacer"></span>
        <span id="log-count" class="muted"></span>
        <button id="log-refresh" class="tool-button" title="刷新日志"><span class="codicon codicon-refresh"></span></button>
      </header>
      <div class="history-content" id="history-content">
        <nav class="log-side-toolbar" id="log-side-toolbar" aria-label="分支操作"></nav>
        <aside class="branch-pane">
          <label class="search-box branch-search"><span class="codicon codicon-search search-mark"></span><input id="branch-filter" placeholder="分支或标签" aria-label="筛选分支或标签" spellcheck="false"></label>
          <div id="branch-tree" class="branch-tree"></div>
        </aside>
        <div class="col-resizer" data-edge="tree" title="拖动调整分支树宽度"></div>
        <section class="log-section">
          <div class="log-table-scroll" id="log-scroll">
            <table class="log-table"><thead><tr><th class="graph-heading"></th><th></th><th class="author-heading"></th><th class="date-heading"></th></tr></thead><tbody id="log-rows"></tbody></table>
            <div id="log-empty" class="log-empty">正在读取提交历史…</div>
          </div>
        </section>
        <div class="col-resizer" data-edge="detail" title="拖动调整改动列表宽度"></div>
        <aside class="commit-detail" id="commit-detail"></aside>
      </div>
      <div class="history-status" id="history-status" role="status"></div>
    </main>`;
    byId('case-toggle').addEventListener('click', event => {
      matchCase = !matchCase;
      event.currentTarget.classList.toggle('checked', matchCase);
      event.currentTarget.setAttribute('aria-pressed', String(matchCase));
      renderLog();
    });
    byId('branch-filter').addEventListener('input', event => { branchQuery = event.target.value.trim(); renderTree(); });
    byId('repository-filter').addEventListener('change', event => send('historyScope', { repoId: event.target.value, ref: history.ref }));
    byId('author-filter').addEventListener('change', event => { author = event.target.value; renderLog(); });
    byId('date-filter').addEventListener('change', event => { dateRange = event.target.value; renderLog(); });
    byId('log-search').addEventListener('input', () => renderLog());
    byId('log-refresh').addEventListener('click', () => send('refresh'));
    byId('branch-chip').addEventListener('click', event => {
      if (event.target.closest('.chip-close')) send('historyScope', { repoId: history.repoId, ref: '' });
      else send('pickBranch');
    });
    /* IDEA "Show History" for one file: the chip names the file, × lifts the filter. */
    byId('file-chip').addEventListener('click', () => send('historyScope', { repoId: history.repoId, ref: history.ref, path: '' }));
    byId('log-scroll').addEventListener('scroll', event => {
      const node = event.target;
      if (history.busy || !history.commits.length) return;
      if (node.scrollTop + node.clientHeight >= node.scrollHeight - 40) send('loadMore');
    });
    applyColumns();
    for (const node of document.querySelectorAll('.col-resizer')) resizer(node, node.dataset.edge);
    buildSideToolbar();
    renderDetail();
  }

  /* IDEA's vertical toolbar on the left of the log: acts on the branch selected in the tree. */
  function buildSideToolbar() {
    const side = byId('log-side-toolbar');
    const tool = (icon, title, run, extra = '') => {
      const node = button('', title, run, 'side-button' + (extra ? ' ' + extra : ''));
      node.appendChild(element('span', `codicon codicon-${icon}`));
      side.append(node);
      return node;
    };
    const branchTool = action => () => { if (selectedRef) send('branchAction', { action, ref: selectedRef }); };
    tool('add', '新建分支…', () => send('createBranch'));
    tool('git-branch', '检出所选分支', branchTool('checkout'), 'needs-selection');
    tool('trash', '删除所选分支', branchTool('delete'), 'needs-selection');
    tool('compare-changes', '与当前分支比较', branchTool('compare'), 'needs-selection');
    tool('git-merge', '将当前分支变基到所选分支', branchTool('rebaseCurrent'), 'needs-selection');
    side.append(element('span', 'side-separator'));
    tool('star-full', '仅显示收藏的分支', () => {
      favoritesOnly = !favoritesOnly;
      byId('favorite-toggle').classList.toggle('checked', favoritesOnly);
      byId('favorite-toggle').title = favoritesOnly ? '显示所有分支' : '仅显示收藏的分支';
      renderTree();
    }, 'favorite-toggle').id = 'favorite-toggle';
    tool('search', '搜索分支或标签', () => byId('branch-filter').focus());
    tool('collapse-all', '全部折叠', () => setAllFolders(true));
    tool('expand-all', '全部展开', () => setAllFolders(false));
  }

  function setAllFolders(collapse) {
    const walk = node => {
      for (const [name, folder] of node.folders) {
        if (collapse) closedFolders.add(name); else closedFolders.delete(name);
        walk(folder);
      }
    };
    for (const [kind, label] of GROUP_LABELS) {
      walk(folderTree(aggregateBranches(kind)));
      if (collapse) { closedFolders.add(label); openedGroups.delete(label); }
      else { closedFolders.delete(label); openedGroups.add(label); }
    }
    persistFolders();
    renderTree();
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
    const query = branchQuery.toLowerCase();
    for (const branch of history.branches) {
      if (branch.kind !== kind) continue;
      if (favoritesOnly && !isFavorite(branch)) continue;
      if (query && !branch.name.toLowerCase().includes(query)) continue;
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
  function branchGroup(title, open, content, root) {
    const section = element('details', 'branch-group' + (root ? ' root-group' : ''));
    section.open = open;
    const summary = element('summary', '');
    const chevron = element('span', 'codicon codicon-chevron-right node-chevron');
    const folder = element('span', 'codicon codicon-folder node-folder');
    summary.append(chevron);
    /* Root groups (本地 / 远程 / 标签) are plain labels in IDEA; only real folders carry a folder icon. */
    if (!root) summary.append(folder);
    summary.append(element('span', 'node-label', title));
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

  /* IDEA: favourites first, then folders and branches interleaved in one alphabetical order. */
  function renderLevel(node, container, depth) {
    const byLabel = (a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase());
    const leaves = [...node.leaves].sort(byLabel);
    const folders = [...node.folders.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    const merged = [
      ...folders.map(folder => ({ folder, key: folder.name.toLowerCase() })),
      ...leaves.filter(leaf => !isFavorite(leaf)).map(leaf => ({ leaf, key: leaf.label.toLowerCase() }))
    ].sort((a, b) => a.key.localeCompare(b.key));
    for (const leaf of leaves.filter(isFavorite)) renderLeaf(leaf, container, depth);
    for (const item of merged) {
      if (item.leaf) { renderLeaf(item.leaf, container, depth); continue; }
      const inner = element('div');
      renderLevel(item.folder, inner, depth + 1);
      const section = branchGroup(item.folder.name, !closedFolders.has(item.folder.name), inner, false);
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

  function renderLeaf(leaf, container, depth) {
    const kindName = leaf.kind === 'tag' ? '标签' : leaf.kind === 'remote' ? '远程分支' : '分支';
    const node = button('', `${kindName} ${leaf.name}（${leaf.repos.join('、')}）`,
      () => { selectedRef = leaf.ref; send('historyScope', { repoId: history.repoId, ref: leaf.ref }); }, 'branch-node');
    node.addEventListener('contextmenu', event => { selectedRef = leaf.ref; branchMenu(leaf, event); });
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
    /* IDEA: favourite branches carry a yellow star, tags a muted tag icon, branches the git-branch icon. */
    const icon = isFavorite(leaf) ? 'codicon-star-full favorite' : leaf.kind === 'tag' ? 'codicon-tag tag-icon' : 'codicon-git-branch';
    node.append(element('span', `codicon branch-icon ${icon}`),
      element('span', 'branch-label', leaf.label),
      element('span', 'branch-repos', `(${leaf.repos.join(', ')})`));
    if (history.ref === leaf.ref) node.classList.add('chosen');
    if (leaf.current) node.classList.add('current');
    if (selectedRef === leaf.ref) node.classList.add('focused');
    container.append(node);
  }

  function renderHistory() {
    renderTree();
    byId('history-status').textContent = '';
    renderLog();
    renderDetail();
  }

  function renderTree() {
    const chip = byId('branch-chip');
    chip.replaceChildren(element('span', 'chip-label', `分支: ${scopeTitle()}`), element('span', 'codicon codicon-close chip-close'));
    const fileChip = byId('file-chip');
    fileChip.hidden = !history.path;
    fileChip.title = history.path || '';
    if (history.path) fileChip.replaceChildren(element('span', 'chip-label', `文件: ${splitPath(history.path).name}`),
      element('span', 'codicon codicon-close chip-close'));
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
    const head = button('', '显示各仓库当前分支的日志', () => send('historyScope', { repoId: history.repoId, ref: '' }), 'branch-node branch-head');
    head.append(element('span', 'codicon branch-icon codicon-target'), element('span', 'branch-label', 'HEAD'),
      element('span', 'branch-repos', '当前分支'));
    if (!history.ref) head.classList.add('chosen');
    if (!branchQuery && !favoritesOnly) tree.append(head);
    for (const [kind, label] of GROUP_LABELS) {
      const entries = aggregateBranches(kind);
      if (!entries.length) continue;
      const inner = element('div');
      renderLevel(folderTree(entries), inner, 1);
      const open = closedFolders.has(label) ? false : openedGroups.has(label) ? true : kind === 'local';
      tree.append(branchGroup(label, open, inner, true));
    }
    if (!tree.children.length) tree.append(element('div', 'tree-empty', '没有匹配的分支'));
    for (const node of app.querySelectorAll('.needs-selection')) node.disabled = !selectedRef;
  }

  function renderLog() {
    const query = byId('log-search').value.trim();
    const needle = matchCase ? query : query.toLowerCase();
    const since = { today: new Date().setHours(0, 0, 0, 0), '7d': Date.now() - 7 * 864e5, '30d': Date.now() - 30 * 864e5 }[dateRange] || 0;
    const haystack = commit => `${commit.message} ${commit.hash} ${commit.author} ${commit.refs}`;
    const commits = history.commits.filter(commit => (!needle ||
      (matchCase ? haystack(commit) : haystack(commit).toLowerCase()).includes(needle)) &&
      (!author || commit.author === author) && commit.time * 1000 >= since);
    const rows = byId('log-rows');
    const scroll = byId('log-scroll').scrollTop;
    rows.replaceChildren();
    const graphs = graphLayout(commits);
    document.querySelector('.graph-heading').style.width = `${Math.max(32, graphs.width * 14 + 18)}px`;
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
      /* IDEA columns: Graph | Message (refs right-aligned) | Author | Date. */
      row.append(graphCell, messageCell, element('td', 'author-cell', commit.author), element('td', 'date-cell', formatDate(commit.time)));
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

  on('history', message => {
    history = { ...message, busy: false };
    compare = null;
    if (!columnsChosen && message.columns) {
      columns = { ...COLUMNS_DEFAULT, ...message.columns };
      applyColumns();
    }
    pendingDetail.clear();
    renderHistory();
  });
  on('favorites', message => {
    history.favorites = message.favorites;
    renderTree();
  });
  on('compare', message => {
    compare = message;
    activeCommit = '';
    for (const row of byId('log-rows').children) row.classList.remove('selected-commit');
    renderDetail();
  });
  on('detail', message => {
    pendingDetail.set(message.detail.key, message.detail);
    if (message.detail.key === activeCommit) renderDetail();
  });
  on('historyBusy', message => {
    history.busy = message.busy;
    byId('log-refresh').disabled = message.busy;
    byId('log-count').textContent = `${history.commits.length} 条${message.busy ? ' · 读取中…' : ''}`;
    byId('history-status').textContent = '';
    if (message.busy) renderLog();
  });
  on('historyError', message => {
    byId('history-status').textContent = message.message;
    byId('log-refresh').disabled = false;
  });

  buildHistory();
  ready();
})();
