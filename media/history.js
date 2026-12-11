/* Git log (bottom panel): branch tree, commit graph and the details pane. Loaded by ui.js after common.js. */
(() => {
  'use strict';
  const { app, saved, persist, send, on, element, byId, button, splitPath, formatDate, fullName,
    ideaIcon, showMenu, ready, renderOperations, mac, shortcut, revealLabel } = window.ideaKit;
  const ALL_BRANCHES = '*';
  const COPY_REVISION_SHORTCUT = mac ? '⌥⇧⌘C' : 'Ctrl+Alt+Shift+C';
  const GROUP_LABELS = [['local', '本地'], ['remote', '远程'], ['tag', '标签']];
  const closedFolders = new Set(saved.closedFolders || []);
  const openedGroups = new Set(saved.openedGroups || []);
  const COLUMNS_DEFAULT = { tree: null, detail: null };
  let columns = { ...COLUMNS_DEFAULT, ...(saved.columns || {}) };
  let columnsChosen = false;
  let history = { commits: [], branches: [], repos: [], repoId: '', ref: '', path: '', favorites: [], recent: [], noRepository: false, authors: [], operations: [], busy: false, operationBusy: false };
  let compare = null;
  let activeCommit = '';
  let detail = null;
  let selectedFile = '';
  let moreRequested = false;
  /* The commit a parent navigation wants in view: the log keeps loading pages until it is there. */
  let pendingFocus = '';
  let selectedRef = '';
  let logCommits = [];
  let logGraphs = [];
  let visibleRange = [];
  let scrollFrame = 0;
  let author = '';
  let dateRange = 'all';
  let matchCase = false;
  let favoritesOnly = false;
  let branchQuery = '';
  let filterTimer;
  const persistFolders = () => persist({ closedFolders: [...closedFolders], openedGroups: [...openedGroups], columns });

  function applyColumns() {
    const style = byId('history-content').style;
    for (const edge of ['tree', 'detail']) {
      if (columns[edge] === null) style.removeProperty(`--${edge}`);
      else style.setProperty(`--${edge}`, `${columns[edge]}px`);
    }
  }
  /* IDEA-style splitters between the three panes; the widths are remembered by the extension host. */
  function resizer(node, edge) {
    node.addEventListener('pointerdown', event => {
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      const start = event.clientX;
      const before = { tree: app.querySelector('.branch-pane').offsetWidth, detail: byId('commit-detail').offsetWidth };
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
        send('columns', { tree: app.querySelector('.branch-pane').offsetWidth, detail: byId('commit-detail').offsetWidth });
      };
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', finish, { once: true });
      node.addEventListener('pointercancel', finish, { once: true });
    });
  }

  function buildHistory() {
    app.innerHTML = `<main class="history-layout">
      <div id="log-operations" class="git-operations" hidden></div>
      <div class="history-content" id="history-content">
        <nav class="log-side-toolbar" id="log-side-toolbar" aria-label="分支操作"></nav>
        <aside class="branch-pane">
          <label class="search-box branch-search"><span class="codicon codicon-search search-mark"></span><input id="branch-filter" placeholder="分支或标签" aria-label="筛选分支或标签" spellcheck="false"></label>
          <div id="branch-tree" class="branch-tree"></div>
        </aside>
        <div class="col-resizer" data-edge="tree" data-tip="拖动调整分支树宽度"></div>
        <section class="log-section">
      <header class="history-toolbar">
        <label class="search-box" data-tip="按提交说明、哈希、作者或分支名筛选"><span class="codicon codicon-search search-mark"></span><input id="log-search" placeholder="文本或哈希" aria-label="筛选提交" spellcheck="false"></label>
        <button id="case-toggle" class="tool-button case-toggle" data-tip="区分大小写" aria-pressed="false">Cc</button>
        <button id="branch-chip" class="chip" data-tip="当前分支筛选；点右侧 × 回到 HEAD"></button>
        <button id="file-chip" class="chip file-chip" data-tip="只显示这个文件的提交；点右侧 × 回到全部文件" hidden></button>
        <label class="flat-select" id="author-select" data-tip="按作者筛选"><select id="author-filter" aria-label="按作者筛选"></select></label>
        <label class="flat-select" id="date-select" data-tip="按日期筛选"><select id="date-filter" aria-label="按日期筛选">
          <option value="all">日期: 全部</option><option value="today">日期: 今天</option>
          <option value="7d">日期: 最近 7 天</option><option value="30d">日期: 最近 30 天</option>
        </select></label>
        <label class="flat-select" id="repository-select" data-tip="只看某个仓库"><select id="repository-filter" aria-label="选择仓库"></select></label>
        <span class="toolbar-spacer"></span>
        <span id="log-count" class="muted"></span>
        <button id="log-goto" class="tool-button" data-tip="转到哈希/分支/标签" data-tip-key="${shortcut('F', 'F')}" aria-label="转到哈希/分支/标签"><span class="codicon codicon-search"></span></button>
        <button id="log-fetch" class="tool-button" data-tip="获取远端更新（Fetch）" aria-label="获取远端更新"><span class="codicon codicon-cloud-download"></span></button>
        <button id="log-push" class="tool-button" data-tip="推送…" data-tip-key="${shortcut('⇧K', 'Shift+K')}" aria-label="推送"><span class="codicon codicon-cloud-upload"></span></button>
        <button id="log-refresh" class="tool-button" data-tip="刷新日志" aria-label="刷新日志"><span class="idea-icon ij-refresh"></span></button>
      </header>
          <div class="log-table-scroll" id="log-scroll" tabindex="-1">
            <div class="log-table-frame">
            <table class="log-table" aria-label="提交历史"><colgroup><col class="repo-col"><col class="author-col"><col><col class="date-col"></colgroup><tbody id="log-rows"></tbody></table>
            <svg id="log-graph" width="0" height="0" aria-hidden="true"></svg>
            </div>
            <div id="log-empty" class="log-empty">正在读取提交历史…</div>
            <button id="log-more" class="log-more" hidden>加载更多提交</button>
          </div>
        </section>
        <div class="col-resizer" data-edge="detail" data-tip="拖动调整改动列表宽度"></div>
        <aside class="commit-detail" id="commit-detail"></aside>
      </div>
      <div class="history-status" id="history-status" role="status"></div>
    </main>`;
    /* Greyed-out fetch, push and refresh still explain themselves (tooltip.js). */
    for (const id of ['log-goto', 'log-fetch', 'log-push', 'log-refresh']) window.ideaTip.actionable(byId(id));
    byId('case-toggle').addEventListener('click', event => {
      matchCase = !matchCase;
      event.currentTarget.classList.toggle('checked', matchCase);
      event.currentTarget.setAttribute('aria-pressed', String(matchCase));
      requestFilter();
    });
    byId('branch-filter').addEventListener('input', event => { branchQuery = event.target.value.trim(); renderTree(); });
    byId('repository-filter').addEventListener('change', event => { pendingFocus = ''; send('historyScope', { repoId: event.target.value, ref: history.ref }); });
    byId('author-filter').addEventListener('change', event => { author = event.target.value; requestFilter(); });
    byId('date-filter').addEventListener('change', event => { dateRange = event.target.value; requestFilter(); });
    byId('log-search').addEventListener('input', () => { clearTimeout(filterTimer); filterTimer = setTimeout(requestFilter, 220); });
    byId('log-goto').addEventListener('click', () => send('goToRef'));
    byId('log-fetch').addEventListener('click', () => send('projectGitAction', { action: 'fetch' }));
    byId('log-push').addEventListener('click', () => send('projectGitAction', { action: 'push' }));
    byId('log-refresh').addEventListener('click', () => send('refresh'));
    byId('log-more').addEventListener('click', loadMore);
    byId('branch-chip').addEventListener('click', event => {
      if (event.target.closest('.chip-close')) { pendingFocus = ''; send('historyScope', { repoId: history.repoId, ref: '' }); }
      else send('pickBranch');
    });
    /* IDEA "Show History" for one file: the chip names the file, × lifts the filter. */
    byId('file-chip').addEventListener('click', () => { pendingFocus = ''; send('historyScope', { repoId: history.repoId, ref: history.ref, path: '' }); });
    const log = byId('log-scroll');
    log.addEventListener('scroll', event => {
      const node = event.target;
      if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; paintRows(); });
      if (node.scrollTop > 0 && node.scrollTop + node.clientHeight >= node.scrollHeight - 24) loadMore();
    });
    app.addEventListener('keydown', event => {
      if (event.key.toLowerCase() !== 'c' || !(mac ? event.metaKey : event.ctrlKey) || event.altKey !== event.shiftKey) return;
      const text = focusedCopyText(event.altKey);
      if (text === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      send('copyText', { text });
    });
    document.addEventListener('copy', event => {
      const text = focusedCopyText();
      if (text === undefined) return;
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
    });
    log.addEventListener('keydown', event => {
      if (event.key !== 'F2' || logTextSelected()) return;
      const commit = logCommits.find(item => item.key === activeCommit);
      if (commit && canRewrite(commit)) {
        event.preventDefault();
        send('commitAction', { action: 'editMessage', key: commit.key });
      }
    });
    new ResizeObserver(() => paintRows(true)).observe(log);
    applyColumns();
    for (const node of document.querySelectorAll('.col-resizer')) resizer(node, node.dataset.edge);
    buildSideToolbar();
    renderDetail();
  }

  function logTextSelected() {
    const selection = window.getSelection();
    return !!selection?.rangeCount && selection.getRangeAt(0).intersectsNode(byId('log-rows')) && !!selection.toString();
  }

  /* VS Code can dispatch a native copy event to the DOM text selection. Both copy paths use keyboard focus. */
  function focusedCopyText(revision = false) {
    const focused = document.activeElement;
    if (focused?.matches('#branch-tree .branch-node')) return revision ? undefined : focused.dataset.branchName;
    if (!focused?.closest('#log-scroll') || logTextSelected()) return;
    const commit = logCommits.find(item => item.key === activeCommit);
    if (commit) return revision ? commit.hash : commitSummary(commit);
  }

  function requestFilter() {
    clearTimeout(filterTimer);
    const since = { today: new Date().setHours(0, 0, 0, 0), '7d': Date.now() - 7 * 864e5, '30d': Date.now() - 30 * 864e5 }[dateRange] || 0;
    byId('log-scroll').scrollTop = 0;
    send('historyFilter', { text: byId('log-search').value, author, since: Math.floor(since / 1000), matchCase });
  }

  function operationState() {
    renderOperations(byId('log-operations'), history.operations, history.operationBusy);
    byId('log-fetch').disabled = byId('log-push').disabled = history.operationBusy;
    for (const node of app.querySelectorAll('.needs-selection')) node.disabled = history.operationBusy || !selectedRef;
    for (const node of app.querySelectorAll('.git-action')) node.disabled = history.operationBusy;
  }

  function loadMore() {
    if (!history.hasMore || history.busy || moreRequested) return;
    moreRequested = true;
    send('loadMore');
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
    tool('add', '新建分支…', () => send('createBranch'), 'git-action');
    tool('git-branch', '检出所选分支', branchTool('checkout'), 'needs-selection');
    tool('trash', '删除所选分支', branchTool('delete'), 'needs-selection');
    tool('compare-changes', '与当前分支比较', branchTool('compare'), 'needs-selection');
    tool('git-merge', '将当前分支变基到所选分支', branchTool('rebaseCurrent'), 'needs-selection');
    side.append(element('span', 'side-separator'));
    tool('star-full', '仅显示收藏的分支', () => {
      favoritesOnly = !favoritesOnly;
      byId('favorite-toggle').classList.toggle('checked', favoritesOnly);
      byId('favorite-toggle').dataset.tip = favoritesOnly ? '显示所有分支' : '仅显示收藏的分支';
      renderTree();
    }, 'favorite-toggle').id = 'favorite-toggle';
    tool('search', '搜索分支或标签', () => byId('branch-filter').focus());
    tool('collapse-all', '全部折叠', () => setAllFolders(true));
    tool('expand-all', '全部展开', () => setAllFolders(false));
  }

  function setAllFolders(collapse) {
    const walk = (node, prefix) => {
      for (const [name, folder] of node.folders) {
        const key = `${prefix}/${name}`;
        if (collapse) { closedFolders.add(key); openedGroups.delete(key); }
        else { closedFolders.delete(key); openedGroups.add(key); }
        walk(folder, key);
      }
    };
    for (const [kind, label] of GROUP_LABELS) {
      walk(folderTree(aggregateBranches(kind)), kind);
    }
    for (const label of ['最近', ...GROUP_LABELS.map(([, label]) => label)]) {
      if (collapse) { closedFolders.add(label); openedGroups.delete(label); }
      else { closedFolders.delete(label); openedGroups.add(label); }
    }
    persistFolders();
    renderTree();
  }

  function scopeTitle() {
    if (history.ref === ALL_BRANCHES) return '所有分支';
    /* A commit hash is a scope too: the log then continues from that commit. */
    if (history.ref) return /^[0-9a-f]{7,64}$/.test(history.ref) ? history.ref.slice(0, 8) : history.ref.replace(/^refs\/(heads|remotes|tags)\//, '');
    if (history.repoId) return history.repos.find(repo => repo.id === history.repoId)?.branch || 'HEAD';
    const names = [...new Set(history.repos.map(repo => repo.branch))];
    if (!history.repoId && history.repos.length > 1 && names.length > 1) return 'HEAD';
    return names[0] || 'HEAD';
  }

  function aggregateBranches(kind) {
    const byRef = new Map();
    const query = branchQuery.toLowerCase();
    for (const branch of history.branches) {
      if (branch.kind !== kind || (history.repoId && branch.repoId !== history.repoId)) continue;
      if (favoritesOnly && !isFavorite(branch)) continue;
      if (query && !branch.name.toLowerCase().includes(query)) continue;
      const entry = byRef.get(branch.ref) || { ref: branch.ref, name: branch.name, kind, currentRepos: [], repos: [], tracking: [], ahead: 0, behind: 0 };
      entry.repos.push(branch.repoName);
      if (branch.current) entry.currentRepos.push(branch.repoName);
      if (kind === 'local') {
        entry.tracking.push(branch);
        if (branch.upstream) { entry.ahead += branch.upstream.ahead; entry.behind += branch.upstream.behind; }
      }
      byRef.set(branch.ref, entry);
    }
    return [...byRef.values()];
  }

  function folderTree(entries) {
    const root = { folders: new Map(), leaves: [] };
    for (const entry of entries) {
      const parts = entry.name.split('/');
      let node = root;
      for (const part of parts.slice(0, -1)) {
        if (!node.folders.has(part)) node.folders.set(part, { name: part, folders: new Map(), leaves: [], current: false, favorite: false });
        node = node.folders.get(part);
        if (entry.currentRepos.length) node.current = true;
        if (isFavorite(entry)) node.favorite = true;
      }
      node.leaves.push({ ...entry, label: parts[parts.length - 1] });
    }
    return root;
  }

  /* IDEA keeps "Local" expanded and "Remote"/"Tags" collapsed until the user opens them. */
  function branchGroup(title, key, open, populate, root) {
    const section = element('details', 'branch-group' + (root ? ' root-group' : ''));
    section.open = open;
    const summary = element('summary', '');
    const chevron = ideaIcon('right');
    const folder = ideaIcon('folder');
    const content = element('div');
    let built = false;
    summary.append(chevron);
    /* Root groups (本地 / 远程 / 标签) are plain labels in IDEA; only real folders carry a folder icon. */
    if (!root) summary.append(folder);
    summary.append(element('span', 'node-label', title));
    const sync = () => {
      chevron.className = `idea-icon ij-${section.open ? 'down' : 'right'}`;
      if (section.open && !built) { populate(content); built = true; }
    };
    summary.addEventListener('click', event => {
      event.preventDefault();
      section.open = !section.open;
      if (section.open) { closedFolders.delete(key); openedGroups.add(key); }
      else { closedFolders.add(key); openedGroups.delete(key); }
      persistFolders();
      sync();
    });
    sync();
    section.append(summary, content);
    return section;
  }

  const localMaster = leaf => /^refs\/heads\/(master|main)$/.test(leaf.ref);

  function branchRank(leaf) {
    if (localMaster(leaf)) return 0;
    if (leaf.currentRepos.length) return 1;
    if (isFavorite(leaf)) return 2;
    return 5;
  }

  function renderLevel(node, container, prefix, depth = 1) {
    container.style.setProperty('--depth', depth);
    const merged = [
      ...[...node.folders.values()].map(folder => ({ folder, label: folder.name, rank: folder.favorite ? 3 : 4 })),
      ...node.leaves.map(leaf => ({ leaf, label: leaf.label, rank: branchRank(leaf) }))
    ].sort((left, right) => left.rank - right.rank || left.label.localeCompare(right.label, undefined, { sensitivity: 'base', numeric: true }));
    for (const item of merged) {
      if (item.leaf) { renderLeaf(item.leaf, container); continue; }
      const key = `${prefix}/${item.folder.name}`;
      const open = !!branchQuery || !closedFolders.has(key) && (openedGroups.has(key) || item.folder.current);
      const section = branchGroup(item.folder.name, key, open, inner => renderLevel(item.folder, inner, key, depth + 1), false);
      container.append(section);
    }
  }

  function branchMenu(leaf, event) {
    event.preventDefault();
    event.stopPropagation();
    const act = action => () => send('branchAction', { action, ref: leaf.ref });
    const everywhere = leaf.currentRepos.length === leaf.repos.length;
    const items = everywhere ? [] : [{ label: '检出', run: act('checkout') }];
    items.push({ label: `从 '${leaf.name}' 新建分支…`, run: act('newBranch') });
    if (leaf.kind === 'local') {
      items.push('-', { label: '更新', run: act('update'), disabled: !leaf.tracking.some(branch => branch.upstream),
        title: '从上游快进选中的本地分支' }, { label: '推送…', run: act('push') }, '-',
        { label: '重命名…', hint: 'F2', run: act('rename') },
        { label: '设置上游…', title: '选择要跟踪的远程分支', run: act('setUpstream') },
        { label: '取消上游', disabled: !leaf.tracking.some(branch => branch.upstream), run: act('unsetUpstream') });
    }
    items.push({ label: isFavorite(leaf) ? '从收藏移除' : '添加到收藏', run: () => send('toggleFavorite', { ref: leaf.ref }) });
    items.push({ label: '与工作区比较', run: act('workingTree') });
    if (!everywhere) {
      if (leaf.kind === 'local') items.push({ label: '基于当前分支变基并检出', run: act('checkoutRebase') });
      items.push({ label: '与当前分支比较', run: act('compare') });
      if (leaf.kind !== 'tag') items.push({ label: `将当前分支变基到 '${leaf.name}'`, run: act('rebaseCurrent') });
      items.push({ label: `将 '${leaf.name}' 合并到当前分支`, run: act('merge') });
    }
    if (!everywhere) items.push('-', { label: '删除', danger: true, run: act('delete') });
    showMenu(items.map(item => item === '-' ? item : { ...item, disabled: item.disabled || history.operationBusy }), event.clientX, event.clientY);
  }

  const isFavorite = leaf => Array.isArray(history.favorites) && history.favorites.includes(`${leaf.kind}:${leaf.name}`);

  function selectBranch(ref, node) {
    selectedRef = ref;
    pendingFocus = '';
    const tree = byId('branch-tree');
    for (const chosen of tree.querySelectorAll('.chosen')) chosen.classList.remove('chosen');
    node.classList.add('chosen');
    node.focus({ preventScroll: true });
    for (const tool of app.querySelectorAll('.needs-selection')) tool.disabled = history.operationBusy || !ref;
  }

  function bindBranch(node, ref) {
    node.dataset.ref = ref;
    const activate = () => {
      if (ref !== history.ref || history.path) { pendingFocus = ''; send('historyScope', { repoId: history.repoId, ref }); }
    };
    node.addEventListener('dblclick', activate);
    node.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); selectBranch(ref, node); activate(); }
      const nodes = [...byId('branch-tree').querySelectorAll('.branch-node, summary')].filter(node => node.offsetParent !== null);
      const index = nodes.indexOf(node);
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step && nodes[index + step]) { event.preventDefault(); nodes[index + step].focus(); }
      if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
        event.preventDefault(); const rect = node.getBoundingClientRect();
        node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 15, clientY: rect.bottom }));
      }
    });
    node.classList.toggle('chosen', selectedRef === ref);
  }

  function renderLeaf(leaf, container) {
    const kindName = leaf.kind === 'tag' ? '标签' : leaf.kind === 'remote' ? '远程分支' : '分支';
    const node = button('', `${kindName} ${leaf.name}（${leaf.repos.join('、')}）`,
      () => selectBranch(leaf.ref, node), 'branch-node');
    node.dataset.branchName = leaf.name;
    bindBranch(node, leaf.ref);
    node.addEventListener('contextmenu', event => { selectBranch(leaf.ref, node); branchMenu(leaf, event); });
    node.addEventListener('keydown', event => {
      if (event.key === 'F2' && leaf.kind === 'local') { event.preventDefault(); send('branchAction', { action: 'rename', ref: leaf.ref }); }
    });

    if (localMaster(leaf) || leaf.currentRepos.length) {
      const icon = ideaIcon(localMaster(leaf) ? 'mainBranch' : 'currentBranch');
      icon.classList.add('branch-marker');
      node.append(icon);
    } else {
      const icon = isFavorite(leaf) ? 'codicon-star-full favorite' : leaf.kind === 'tag' ? 'codicon-tag tag-icon' : 'codicon-git-branch';
      node.append(icon === 'codicon-git-branch' ? ideaIcon('branch') : element('span', `codicon branch-icon ${icon}`));
    }
    node.append(element('span', 'branch-label', leaf.label));
    if (!history.repoId && leaf.repos.length < history.repos.length) node.append(element('span', 'branch-repos', `(${leaf.repos.join(', ')})`));
    if (leaf.currentRepos.length) {
      node.dataset.tip += `\n当前检出：${leaf.currentRepos.join('、')}`;
    }
    if (isFavorite(leaf)) node.dataset.tip += '\n已收藏';
    if (leaf.recent) {
      node.dataset.recent = '';
      node.dataset.tip += '\n最近检出';
    }
    for (const { repoName, upstream } of leaf.tracking) {
      if (!upstream) { node.dataset.tip += `\n${repoName} · 未配置上游`; continue; }
      const ref = upstream.ref.replace(/^refs\/(remotes|heads)\//, '');
      const counts = [upstream.behind && `待拉取 ${upstream.behind}`, upstream.ahead && `待推送 ${upstream.ahead}`].filter(Boolean);
      const status = upstream.gone ? '上游已删除' : counts.join('、') || '已同步';
      node.dataset.tip += `\n${repoName} · ${ref} · ${status}`;
    }
    if (leaf.behind || leaf.ahead) {
      const badges = element('span', 'branch-tracking');
      for (const [count, direction, label, arrow] of [[leaf.behind, 'incoming', '待拉取', '↙'], [leaf.ahead, 'outgoing', '待推送', '↗']]) {
        if (!count) continue;
        const badge = element('span', direction, `${arrow} ${count > 99 ? '99+' : count}`);
        badge.setAttribute('aria-label', `${label} ${count} 个提交`);
        badges.append(badge);
      }
      node.append(badges);
    }
    container.append(node);
  }

  function renderHistory(treeChanged) {
    renderTree(treeChanged);
    byId('history-status').textContent = '';
    renderLog();
  }

  /* IDEA's "Recent" group: the local branches checked out last in the repositories in scope, newest first.
   * A branch checked out in several repositories is one leaf, at its newest checkout. */
  function recentLeaves() {
    const locals = new Map(aggregateBranches('local').map(entry => [entry.ref, entry]));
    const repos = history.repoId ? new Set([history.repoId]) : new Set(history.repos.map(repo => repo.id));
    const leaves = new Map();
    for (const { repoId, branch } of history.recent) {
      if (!repos.has(repoId)) continue;
      const entry = locals.get(`refs/heads/${branch}`);
      if (entry && !leaves.has(entry.ref)) leaves.set(entry.ref, { ...entry, label: branch.slice(branch.lastIndexOf('/') + 1), recent: true });
    }
    return [...leaves.values()];
  }

  function renderTree(rebuild = true) {
    const chip = byId('branch-chip');
    chip.replaceChildren(element('span', 'chip-label', `分支: ${scopeTitle()}`), element('span', 'codicon codicon-close chip-close'));
    const fileChip = byId('file-chip');
    fileChip.hidden = !history.path;
    fileChip.dataset.tip = history.path ? `跟随改名的文件历史，点 × 回到全部文件\n${history.path}` : '';
    if (history.path) fileChip.replaceChildren(element('span', 'chip-label', `文件: ${splitPath(history.path).name}`),
      element('span', 'codicon codicon-close chip-close'));
    const repoSelect = byId('repository-filter');
    repoSelect.replaceChildren(new Option('仓库: 全部', ''));
    for (const repo of history.repos) repoSelect.add(new Option(`仓库: ${repo.name}`, repo.id));
    repoSelect.value = history.repoId;
    const authors = new Set(history.authors);
    if (author) authors.add(author);
    const authorSelect = byId('author-filter');
    authorSelect.replaceChildren(new Option('用户: 全部', ''));
    for (const name of [...authors].sort()) authorSelect.add(new Option(`用户: ${name}`, name));
    authorSelect.value = author;
    byId('date-filter').value = dateRange;
    const tree = byId('branch-tree');
    if (!rebuild) {
      for (const node of tree.querySelectorAll('[data-ref]')) node.classList.toggle('chosen', node.dataset.ref === selectedRef);
      return;
    }
    const focused = tree.contains(document.activeElement) && document.activeElement.closest('[data-ref]');
    tree.replaceChildren();
    const head = button('', '双击显示各仓库当前分支的日志', () => selectBranch('', head), 'branch-node branch-head');
    head.dataset.branchName = 'HEAD';
    head.append(element('span', 'branch-label', 'HEAD（当前分支）'));
    bindBranch(head, '');
    if (!branchQuery && !favoritesOnly) tree.append(head);
    const recent = branchQuery || favoritesOnly ? [] : recentLeaves();
    if (recent.length) {
      tree.append(branchGroup('最近', '最近', !closedFolders.has('最近'), inner => {
        inner.style.setProperty('--depth', '1');
        for (const leaf of recent) renderLeaf(leaf, inner);
      }, true));
    }
    for (const [kind, label] of GROUP_LABELS) {
      const entries = aggregateBranches(kind);
      if (!entries.length) continue;
      const open = !!branchQuery || (!closedFolders.has(label) && (openedGroups.has(label) || kind === 'local'));
      tree.append(branchGroup(label, label, open, inner => renderLevel(folderTree(entries), inner, kind), true));
    }
    if (!tree.children.length) tree.append(element('div', 'tree-empty', '没有匹配的分支'));
    if (focused) {
      const replacement = [...tree.querySelectorAll('[data-ref]')].find(node =>
        node.dataset.ref === focused.dataset.ref && node.dataset.recent === focused.dataset.recent);
      replacement?.focus({ preventScroll: true });
    }
    for (const node of app.querySelectorAll('.needs-selection')) node.disabled = history.operationBusy || !selectedRef;
  }

  function renderLog() {
    const query = byId('log-search').value.trim();
    const commits = history.commits;
    logCommits = commits;
    logGraphs = window.ideaLogGraph.layout(history.commits, commits).rows;
    visibleRange = [];
    if (!compare && !commits.some(commit => commit.key === activeCommit)) selectCommit(commits[0]?.key || '');
    byId('log-empty').textContent = history.busy ? '正在读取提交历史…' : commits.length ? '' : history.noRepository ? '当前工作区没有 Git 仓库' :
      query || author || dateRange !== 'all' ? '没有匹配的提交' : '当前范围没有提交';
    byId('log-empty').hidden = !!commits.length;
    byId('log-count').textContent = `${commits.length} 条${history.busy ? ' · 读取中…' : ''}`;
    byId('log-more').hidden = !history.hasMore;
    byId('log-more').disabled = history.busy || moreRequested;
    paintRows();
  }

  function paintGraph(first) {
    window.ideaLogGraph.draw(byId('log-graph'), logGraphs, first, byId('log-rows').querySelectorAll('.commit-subject'));
  }

  function focusRow(key) {
    const index = logCommits.findIndex(item => item.key === key);
    if (index < 0) return;
    const scroll = byId('log-scroll');
    scroll.scrollTop = Math.max(0, index * 22 - scroll.clientHeight / 3);
    selectCommit(key);
    paintRows();
    /* The rows are rebuilt only when the visible range moved; the selection is painted either way. */
    const rows = byId('log-rows');
    const row = rows.querySelector(`[data-index="${index}"]`);
    for (const old of rows.children) old.classList.toggle('selected-commit', old === row);
    row?.focus({ preventScroll: true });
  }

  /* IDEA has the whole history loaded, so → (the parent row) and ← (the child row) only move the selection.
   * Here the log keeps loading pages until the wanted commit is in view. */
  function goToParent(commit) {
    if (!commit.parents.length) return;
    pendingFocus = JSON.stringify([commit.repoId, commit.parents[0]]);
    revealPending();
  }

  function goToChild(commit) {
    const child = logCommits.find(item => item.repoId === commit.repoId && item.parents.includes(commit.hash));
    if (child) focusRow(child.key);
  }

  function revealPending() {
    if (!pendingFocus) return;
    if (logCommits.some(item => item.key === pendingFocus)) {
      const key = pendingFocus;
      pendingFocus = '';
      focusRow(key);
    } else if (history.hasMore) loadMore();
    else pendingFocus = '';
  }

  function currentBranch(commit) {
    return history.branches.find(branch => branch.repoId === commit.repoId && branch.current);
  }

  function canRewrite(commit) {
    return !!currentBranch(commit) && !commit.merge && !history.operationBusy &&
      !history.operations.some(state => state.repoId === commit.repoId && (state.operation || state.pending || state.conflicts));
  }

  function showCommitMenu(commit, x, y) {
    const action = (label, action, options = {}) => ({
      label, disabled: history.operationBusy, ...options, run: () => send('commitAction', { action, key: commit.key })
    });
    const rewrite = !canRewrite(commit);
    const current = currentBranch(commit);
    showMenu([
      { label: '复制修订版本号', hint: COPY_REVISION_SHORTCUT, run: () => send('copyText', { text: commit.hash }) },
      { label: '复制提交摘要', hint: shortcut('C', 'C'), run: () => send('copyText', { text: commitSummary(commit) }) },
      { label: '复制提交说明', run: () => send('copyText', { text: commit.description ? `${commit.message}\n\n${commit.description}` : commit.message }) },
      { label: '创建补丁…', disabled: history.operationBusy, run: () => send('createPatch', { key: commit.key }) },
      action('拣选提交（Cherry-pick）…', 'cherry-pick'),
      '-',
      action('检出此修订版本…', 'checkout'),
      action('显示该版本的仓库…', 'browseRevision', { disabled: false }),
      action('与本地比较', 'compareWorking', { disabled: false }),
      '-',
      action('将当前分支重置到这里…', 'reset', { danger: true }),
      action('还原提交（Revert）…', 'revert'),
      action('撤销提交…', 'undo', { disabled: rewrite || commit.merge || current.commit !== commit.hash || !commit.parents.length }),
      '-',
      action('编辑提交说明…', 'editMessage', { hint: 'F2', disabled: rewrite }),
      action('并入提交（Fixup）…', 'fixup', { disabled: rewrite }),
      action('压缩并入提交（Squash Into）…', 'squash', { disabled: rewrite }),
      action('丢弃提交', 'drop', { danger: true, disabled: rewrite }),
      action('从此处交互式变基…', 'interactiveRebase', { disabled: rewrite }),
      action('推送至此处…', 'pushThrough', { disabled: history.operationBusy || !current }),
      '-',
      action('从此提交新建分支…', 'newBranch'),
      action('新建标签…', 'newTag'),
      '-',
      { label: '转到子提交', hint: '←', disabled: !logCommits.some(item => item.repoId === commit.repoId && item.parents.includes(commit.hash)), run: () => goToChild(commit) },
      { label: '转到父提交', hint: '→', disabled: !commit.parents.length, run: () => goToParent(commit) }
    ], x, y);
  }

  function paintRows(resized = false) {
    const scroll = byId('log-scroll');
    const first = Math.max(0, Math.min(logCommits.length, Math.floor(scroll.scrollTop / 22)) - 6);
    const last = Math.min(logCommits.length, first + Math.ceil(scroll.clientHeight / 22) + 14);
    if (visibleRange[0] === first && visibleRange[1] === last) {
      if (resized) paintGraph(first);
      return;
    }
    visibleRange = [first, last];
    const rows = byId('log-rows');
    const rowHadFocus = rows.contains(document.activeElement);
    const fragment = document.createDocumentFragment();
    const spacer = count => {
      if (!count) return;
      const row = element('tr', 'virtual-space');
      const cell = element('td');
      cell.colSpan = 4;
      cell.style.height = `${count * 22}px`;
      row.setAttribute('aria-hidden', 'true');
      row.append(cell); fragment.append(row);
    };
    spacer(first);
    const repoColors = new Map(history.repos.map((repo, index) => [repo.id, index % 8]));
    for (let index = first; index < last; index++) {
      const commit = logCommits[index];
      const row = element('tr', activeCommit === commit.key ? 'selected-commit' : '');
      if (commit.merge) row.classList.add('merge-commit');
      row.tabIndex = 0;
      /* IDEA's commit tooltip: the message with its body, then the author, the date and the hash. */
      row.dataset.tip = `${commit.message}${commit.description ? `\n\n${commit.description}` : ''}\n\n${commit.author} · ${fullName(commit.time)}\n${commit.hash.slice(0, 8)}`;
      const messageCell = element('td', 'commit-subject');
      const subjectRow = element('div', 'subject-row');
      subjectRow.style.setProperty('--graph-width', `${logGraphs[index].width}px`);
      const text = element('div', 'subject-line');
      text.append(element('span', 'subject-text', commit.message));
      const refs = element('div', 'commit-refs');
      addRefs(refs, commit.refs);
      subjectRow.append(text, refs);
      messageCell.append(subjectRow);
      const repoCell = element('td', 'log-root');
      const stripe = element('span', `color-${repoColors.get(commit.repoId) ?? 0}`);
      stripe.dataset.tip = commit.repoName;
      repoCell.append(stripe);
      row.append(repoCell, element('td', 'author-cell', commit.author), messageCell, element('td', 'date-cell', logDate(commit.time)));
      const select = () => {
        row.focus({ preventScroll: true });
        selectCommit(commit.key);
        for (const old of rows.children) old.classList.toggle('selected-commit', old === row);
      };
      row.addEventListener('contextmenu', event => {
        event.preventDefault();
        select();
        showCommitMenu(commit, event.clientX, event.clientY);
      });
      row.addEventListener('click', select);

      row.addEventListener('keydown', event => {
        if (event.key === 'Enter') select();
        if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
          event.preventDefault();
          select();
          const rect = row.getBoundingClientRect();
          showCommitMenu(commit, rect.left + 15, rect.bottom);
          return;
        }
        if (event.key === 'ArrowRight') { event.preventDefault(); goToParent(commit); return; }
        if (event.key === 'ArrowLeft') { event.preventDefault(); goToChild(commit); return; }
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (step && logCommits[index + step]) {
          event.preventDefault();
          const top = (index + step) * 22;
          if (top < scroll.scrollTop) scroll.scrollTop = top;
          else if (top + 22 > scroll.scrollTop + scroll.clientHeight) scroll.scrollTop = top + 22 - scroll.clientHeight;
          paintRows();
          const next = rows.querySelector(`[data-index="${index + step}"]`);
          next.focus({ preventScroll: true }); next.click();
        }
      });
      row.dataset.index = index;
      fragment.append(row);
    }
    spacer(logCommits.length - last);
    rows.replaceChildren(fragment);
    if (rowHadFocus) (rows.querySelector('.selected-commit') || scroll).focus({ preventScroll: true });
    paintGraph(first);
  }

  function selectCommit(key) {
    if (key === activeCommit && !compare) return;
    activeCommit = key;
    selectedFile = '';
    detail = null;
    compare = null;
    renderDetail();
    if (key) send('selectCommit', { key });
  }

  function logDate(seconds, clipboard = false) {
    const date = new Date(seconds * 1000);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const day = date.toDateString();
    let prefix = '';
    if (day === today.toDateString()) prefix = clipboard ? 'Today' : '今天';
    else if (day === yesterday.toDateString()) prefix = clipboard ? 'Yesterday' : '昨天';
    return prefix ? `${prefix} ${formatDate(seconds).split(' ')[1]}` : formatDate(seconds);
  }

  function commitSummary(commit) {
    return [commit.author, commit.message, logDate(commit.time, true)].join(' ');
  }

  function addRefs(container, decorations) {
    const refs = decorations.split(', ').filter(Boolean).map(ref => ref.replace(/^HEAD -> |^tag: /, ''));
    const locals = refs.filter(ref => ref.startsWith('refs/heads/')).map(ref => ref.slice(11));
    const remotes = refs.filter(ref => ref.startsWith('refs/remotes/')).map(ref => ref.slice(13));
    const paired = new Set();
    for (const local of locals) {
      const matches = remotes.filter(remote => remote.slice(remote.indexOf('/') + 1) === local);
      matches.forEach(remote => paired.add(remote));
      const label = [...matches.map(remote => remote.slice(0, remote.indexOf('/'))), local].join(' & ');
      container.append(refBadge(matches.length ? 'paired' : 'branch', label, [local, ...matches].join('\n')));
    }
    for (const remote of remotes) if (!paired.has(remote)) container.append(refBadge('remote', remote, remote));
    for (const ref of refs.filter(ref => ref.startsWith('refs/tags/'))) container.append(refBadge('tag', ref.slice(10), ref));
    if (refs.includes('HEAD')) container.append(refBadge('head', 'HEAD', 'HEAD'));
  }

  function refBadge(kind, label, title) {
    const badge = element('span', 'ref-badge ' + kind);
    badge.dataset.tip = title;
    if (kind === 'paired') {
      const back = ideaIcon('currentBranch');
      back.classList.add('ref-icon', 'paired-tag');
      badge.append(back);
    }
    const icon = ideaIcon('currentBranch');
    icon.classList.add('ref-icon');
    badge.append(icon, element('span', 'ref-label', label));
    return badge;
  }

  function renderDetail() {
    const target = byId('commit-detail');
    target.replaceChildren();
    const commit = history.commits.find(item => item.key === activeCommit);
    if (!compare && !commit) {
      target.append(element('div', 'detail-loading', '选择一条提交查看改动'));
      return;
    }
    const list = element('div', 'detail-files');
    const toolbar = element('div', 'detail-toolbar');
    const openFile = id => send(compare ? 'openCompareFile' : 'openHistoryFile', { id });
    const action = (icon, title, run) => {
      const tool = button('', title, run);
      tool.setAttribute('aria-label', title);
      tool.append(ideaIcon(icon));
      toolbar.append(tool);
      return tool;
    };
    const diff = action('diff', '显示所选文件的差异', () => openFile(selectedFile));
    diff.disabled = !selectedFile;
    toolbar.append(element('span', 'toolbar-spacer'));
    const expand = action('expand', '全部展开', () => list.querySelectorAll('details').forEach(folder => { folder.open = true; }));
    const collapse = action('collapse', '全部折叠', () => list.querySelectorAll('details').forEach(folder => { folder.open = false; }));
    const groups = compare ? compare.groups : detail ? [{ files: detail.files }] : [];
    for (const group of groups) {
      if (compare) list.append(element('div', 'detail-file-title', `${group.repoName} · ${group.base} ↔ ${group.target}`));
      list.append(window.ideaLogFiles.tree(group.files, selectedFile, id => {
        selectedFile = id;
        diff.disabled = false;
        openFile(id);
      }, (file, event) => {
        selectedFile = file.id;
        diff.disabled = false;
        showFileMenu(file, event);
      }, !group.browse));
    }
    if (!groups.length) list.append(element('div', 'detail-loading', '正在读取提交…'));
    expand.disabled = collapse.disabled = !list.querySelector('details');
    const header = element('div', 'detail-header');
    header.append(element('strong', '', compare ? compare.title : commit.message));
    if (commit) {
      if (detail?.message.includes('\n')) header.append(element('pre', 'detail-body', detail.message.slice(detail.message.indexOf('\n') + 1).trim()));
      header.append(element('div', 'muted', `${commit.hash.slice(0, 8)}  ${commit.author} · ${commit.repoName}`),
        element('div', 'muted', fullName(commit.time)));
    }
    target.append(toolbar, list, header);
  }

  /* IDEA's changes-browser menu on a file of the selected commit or of a branch comparison. */
  function showFileMenu(file, event) {
    /* A comparison with the working tree has no revision to show, annotate, apply, get or make a patch of. */
    const revision = !compare || !compare.groups.find(group => group.files.includes(file))?.working;
    const act = (type, extra = {}) => () => send(type, { id: file.id, ...extra });
    showMenu([
      { label: '显示差异', run: () => send(compare ? 'openCompareFile' : 'openHistoryFile', { id: file.id }) },
      { label: '与本地文件比较', run: () => send('compareHistoryFile', { id: file.id }) },
      { label: '跳转到源文件', run: () => send('openHistorySource', { id: file.id }) },
      /* IDEA Vcs.RepositoryChangesBrowserMenu and Vcs.FileHistory.ContextMenu, on the file of this revision. */
      ...(revision ? [
        { label: '显示历史记录', title: '这个文件到该提交为止的历史', run: act('fileHistory') },
        { label: '按修订显示文件', disabled: file.status === 'D', run: act('openRevision') },
        { label: '注解此修订', disabled: file.status === 'D', run: act('annotateRevision') }
      ] : []),
      '-',
      ...(revision ? [
        { label: '应用所选更改', title: '把这个提交里该文件的改动套用到工作区', run: act('applyFile') },
        { label: '还原所选更改', title: '撤销这个提交里该文件的改动', run: act('applyFile', { reverse: true }) },
        { label: '获取此版本', disabled: file.status === 'D', title: '用该提交里的文件替换本地文件', run: act('getFile') },
        '-'
      ] : []),
      { label: '创建补丁…', disabled: !revision, run: act('createPatch') },
      ...(history.path && !compare ? [{ label: '显示所有受影响的文件', title: '这个提交里的全部文件', run: () => send('selectCommit', { key: activeCommit, all: true }) }] : []),
      '-',
      { label: revealLabel, run: () => send('revealFile', { id: file.id }) },
      { label: '复制路径', run: () => send('copyText', { text: file.path }) }
    ], event.clientX, event.clientY);
  }

  on('history', message => {
    const changedScope = ['repoId', 'ref', 'path'].some(field => history[field] !== message[field]);
    if (changedScope) { byId('log-scroll').scrollTop = 0; selectedRef = message.ref; }
    const treeChanged = !!message.branches || message.repoId !== history.repoId || message.recent !== history.recent;
    history = { ...history, ...message, busy: false };
    if (message.filter) {
      author = message.filter.author;
      matchCase = message.filter.matchCase;
      byId('case-toggle').classList.toggle('checked', matchCase);
      byId('case-toggle').setAttribute('aria-pressed', String(matchCase));
      if (document.activeElement !== byId('log-search')) byId('log-search').value = message.filter.text;
    }
    moreRequested = false;
    compare = null;
    if (!columnsChosen && message.columns) {
      columns = { ...COLUMNS_DEFAULT, ...message.columns };
      applyColumns();
    }
    renderHistory(treeChanged);
    operationState();
    revealPending();
  });
  on('favorites', message => {
    history.favorites = message.favorites;
    renderTree();
  });
  on('operations', message => {
    history.operations = message.operations; history.operationBusy = message.busy; operationState();
  });
  on('compare', message => {
    compare = message;
    selectedFile = '';
    activeCommit = '';
    for (const row of byId('log-rows').children) row.classList.remove('selected-commit');
    renderDetail();
  });
  on('detail', message => {
    if (message.detail.key === activeCommit) {
      detail = message.detail;
      /* The file history lists the followed file alone, under the name it had in this commit: it is selected,
       * so its diff is one click away. */
      if (history.path && detail.files.length === 1) selectedFile = detail.files[0].id;
      renderDetail();
    }
  });
  on('focusCommit', message => focusRow(message.key));
  on('historyBusy', message => {
    history.busy = message.busy;
    byId('log-refresh').disabled = message.busy;
    byId('log-count').textContent = `${history.commits.length} 条${message.busy ? ' · 读取中…' : ''}`;
    if (message.busy) byId('history-status').textContent = '';
  });
  on('historyError', message => {
    moreRequested = false;
    byId('log-more').disabled = false;
    byId('history-status').textContent = message.message;
    byId('log-refresh').disabled = false;
  });

  buildHistory();
  ready();
})();
