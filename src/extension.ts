import * as vscode from 'vscode';
import * as path from 'node:path';
import { SharedDiffEditor, workingDiff } from './diff';
import { registerProjectSwitcher } from './projects';
import { registerNavigation } from './navigation';
import { ALL_BRANCHES, GitClient, errorText } from './git';
import { Shelf } from './shelf';
import { MavenTools } from './maven';
import { MavenView } from './mavenTree';
import { BranchAction, GitActions, RefRepo } from './actions';
import { FILE_ACTIONS, FileAction, FileMenu } from './fileMenu';
import { Branch, Change, Commit, GitApi, HistoryDetail, HistoryFile, NativeRepository, RepoState, ShelvedChangeList, StashEntry, UpdateMode } from './types';

type ViewKind = 'commit' | 'history';

const LAYOUT_VERSION = 7;
const NATIVE_SCM_VIEWS = ['workbench.scm', 'workbench.scm.repositories', 'workbench.scm.history'];
/* VS Code 1.148 names the built-in Source Control Graph "workbench.scm.history"; it registers only once the Git
 * extension reports a history provider, i.e. after the first layout pass has usually run. */
const SCM_GRAPH_VIEW = 'workbench.scm.history';
/* Outline, Spring's "Logical Structure", "Java Projects" and ESP-IDF's "项目组件": IDEA's Project view has none of them. */
const EXPLORER_HIDDEN_VIEWS = ['outline', 'explorer.spring', 'javaProjectExplorer', 'idfComponents'];
const MAVEN_VIEW = 'mavenProjects';
const MAVEN_PROJECTS_VIEW = 'ideaHabits.mavenProjects';
const SCM_CONTAINER = 'workbench.view.scm';
const EXPLORER_CONTAINER = 'workbench.view.explorer';
const MAVEN_CONTAINER = 'workbench.view.extension.idea-habits-maven';
const HISTORY_PAGE_SIZE = 150;
const SHELF_SCHEME = 'idea-habits-shelf';
type CompareGroup = { key: string; repoId: string; repoName: string; base: string; target: string; files: HistoryFile[] };
const BRANCH_ACTIONS: BranchAction[] = ['checkout', 'newBranch', 'checkoutRebase', 'compare', 'rebaseCurrent', 'merge', 'update', 'push', 'rename', 'delete', 'workingTree'];
type ChangeGroup = { repo: NativeRepository; files: Change[] };
let logger: vscode.OutputChannel;

function log(text: string): void { logger?.appendLine(text); }
const repoName = (repo: NativeRepository) => path.basename(repo.rootUri.fsPath);
const firstLine = (text: string) => text.split('\n')[0].trim();

class View implements vscode.WebviewViewProvider {
  view?: vscode.WebviewView;

  constructor(private readonly context: vscode.ExtensionContext, private readonly kind: ViewKind,
    private readonly receive: (kind: ViewKind, data: Record<string, unknown>) => Promise<void>,
    private readonly ready: (kind: ViewKind) => Promise<void>) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    log(`webview resolve: ${this.kind} visible=${view.visible}`);
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const asset = (file: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, file)).toString();
    view.webview.html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; font-src ${view.webview.cspSource}; script-src ${view.webview.cspSource}; img-src ${view.webview.cspSource} data:;">
      <link rel="stylesheet" href="${asset('codicon.css')}">
      <link rel="stylesheet" href="${asset('style.css')}"></head>
      <body data-view="${this.kind}"><div id="app"></div><script src="${asset('ui.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage(async (data: unknown) => {
      if (!data || typeof data !== 'object' || !('type' in data) || typeof data.type !== 'string') return;
      try { await this.receive(this.kind, data as Record<string, unknown>); }
      catch (error) { await vscode.window.showErrorMessage(`IDEA Habits：${errorText(error)}`); }
    }, undefined, this.context.subscriptions);
    view.onDidChangeVisibility(() => { if (view.visible) void this.ready(this.kind); }, undefined, this.context.subscriptions);
  }

  post(data: unknown): void { void this.view?.webview.postMessage(data); }

  /* The panel tab reads "Log <scope>", like IDEA's "Log: test". */
  describe(title: string, description: string): void {
    if (!this.view) return;
    this.view.title = title;
    this.view.description = description;
  }
}

class Controller implements vscode.Disposable {
  private readonly commitView: View;
  private readonly historyView: View;
  private readonly git: GitClient;
  private readonly shelf: Shelf;
  private readonly diff = new SharedDiffEditor();
  private readonly actions: GitActions;
  private readonly fileMenu: FileMenu;
  private readonly repos = new Map<string, NativeRepository>();
  private readonly states = new Map<string, RepoState>();
  private readonly subscriptions = new Map<string, vscode.Disposable>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly refreshAgain = new Set<string>();
  private readonly selected = new Set<string>();
  private draft: string;
  private recent: string[];
  private busy = false;
  private notice = '';
  private historyRepo = '';
  private historyRef = '';
  /* IDEA "Show History" of one file: a repository-relative path, lifted by the log's file chip. */
  private historyPath = '';
  private historyLimit = HISTORY_PAGE_SIZE;
  private historyRequest = 0;
  private detailRequest = 0;
  private commits: Commit[] = [];
  private branches: Branch[] = [];
  private historyDetail?: HistoryDetail;
  private compare?: { title: string; groups: CompareGroup[] };
  private favorites: string[];
  private historyColumns: { tree: number; detail: number } | undefined;
  private logTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private shelves: ShelvedChangeList[] = [];
  private stashes: StashEntry[] = [];

  constructor(private readonly context: vscode.ExtensionContext, private readonly api: GitApi,
    private readonly output: vscode.OutputChannel, private readonly layout: Layout) {
    this.git = new GitClient(api, output);
    this.shelf = new Shelf(this.git);
    this.actions = new GitActions(this.git, text => output.appendLine(text));
    this.fileMenu = new FileMenu(api, this.git, this.actions, {
      draft: () => this.draft,
      refresh: () => this.refreshAll(),
      finish: (repos, notice) => this.finishGitAction(repos, notice),
      openDiff: (left, right, title) => this.diff.open(left, right, title),
      shelve: groups => this.shelve(groups),
      showStashTab: () => this.showStashTab(),
      showFileHistory: (repo, file) => this.showFileHistory(repo, file)
    });
    this.draft = context.workspaceState.get<string>('draft', '');
    this.recent = context.workspaceState.get<string[]>('recentMessages', []);
    this.historyColumns = context.workspaceState.get<{ tree: number; detail: number }>('historyColumns');
    this.favorites = context.workspaceState.get<string[]>('favoriteBranches', []);
    this.commitView = new View(context, 'commit', (kind, data) => this.receive(kind, data), kind => this.ready(kind));
    this.historyView = new View(context, 'history', (kind, data) => this.receive(kind, data), kind => this.ready(kind));
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider('ideaHabits.changes', this.commitView, { webviewOptions: { retainContextWhenHidden: true } }),
      vscode.window.registerWebviewViewProvider('ideaHabits.history', this.historyView, { webviewOptions: { retainContextWhenHidden: true } }),
      api.onDidOpenRepository(repo => this.addRepo(repo)),
      api.onDidCloseRepository(repo => this.removeRepo(repo)),
      vscode.workspace.onDidSaveTextDocument(document => {
        const repo = api.getRepository(document.uri);
        if (repo) this.schedule(repo.rootUri.toString());
      }),
      vscode.workspace.registerTextDocumentContentProvider('idea-habits-empty', { provideTextDocumentContent: () => '' }),
      vscode.workspace.registerTextDocumentContentProvider(SHELF_SCHEME, { provideTextDocumentContent: uri => this.shelfContent(uri) }),
      vscode.commands.registerCommand('ideaHabits.open', () => vscode.commands.executeCommand('ideaHabits.changes.focus')),
      vscode.commands.registerCommand('ideaHabits.log', () => this.toggleHistory()),
      vscode.commands.registerCommand('ideaHabits.refresh', async () => { await this.refreshAll(); await this.loadHistory(); }),
      vscode.commands.registerCommand('ideaHabits.layout', () => this.layout.apply()),
      vscode.commands.registerCommand('ideaHabits.restoreLayout', () => this.layout.restore()),
      vscode.commands.registerCommand('ideaHabits.rollback', () => this.guard(() => this.rollback())),
      vscode.commands.registerCommand('ideaHabits.updateProject', () => this.guard(() => this.updateProject())),
      /* IDEA's Git(G) menu in the Explorer / editor context menus: one command per entry, all on the file's repository. */
      ...FILE_ACTIONS.map(action => vscode.commands.registerCommand(`ideaHabits.gitFile.${action}`,
        (uri?: vscode.Uri) => this.guard(() => this.explorerFileAction(action, uri))))
    );
    for (const repo of api.repositories) this.addRepo(repo);
  }

  private async guard(action: () => Promise<void>): Promise<void> {
    try { await action(); }
    catch (error) { await vscode.window.showErrorMessage(`IDEA Habits：${errorText(error)}`); }
  }

  /* The context-menu commands receive the file URI (Explorer) or fall back to the active editor. */
  private async explorerFileAction(action: FileAction, uri?: vscode.Uri): Promise<void> {
    const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    if (!target) throw new Error('请先选择一个文件。');
    const repo = this.api.getRepository(target);
    if (!repo) throw new Error('这个文件不在 Git 仓库中。');
    const file = path.relative(repo.rootUri.fsPath, target.fsPath).split(path.sep).join('/');
    await this.fileMenu.run(action, repo, file);
  }

  private addRepo(repo: NativeRepository): void {
    const id = repo.rootUri.toString();
    if (this.repos.has(id)) return;
    const folders = vscode.workspace.workspaceFolders || [];
    if (!folders.some(folder => {
      const relative = path.relative(folder.uri.fsPath, repo.rootUri.fsPath);
      return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
    })) return;
    this.repos.set(id, repo);
    this.subscriptions.set(id, repo.state.onDidChange(() => this.schedule(id)));
    void this.refreshRepo(id);
  }

  private removeRepo(repo: NativeRepository): void {
    const id = repo.rootUri.toString();
    this.subscriptions.get(id)?.dispose();
    this.subscriptions.delete(id);
    this.repos.delete(id);
    this.states.delete(id);
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
    if (this.historyRepo === id) { this.historyRepo = ''; }
    this.pruneSelection();
    this.sendChanges();
    this.queueHistory();
  }

  private schedule(id: string): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id);
      void this.refreshRepo(id);
    }, 180));
  }

  private async refreshRepo(id: string): Promise<void> {
    if (this.inFlight.has(id)) { this.refreshAgain.add(id); return this.inFlight.get(id); }
    const repo = this.repos.get(id);
    if (!repo || this.disposed) return;
    const task = (async () => {
      const previousHead = this.states.get(id)?.head;
      try {
        const state = await this.git.readState(repo);
        if (!this.repos.has(id) || this.disposed) return;
        this.states.set(id, state);
        if (previousHead !== state.head) this.queueHistory();
      } catch (error) {
        this.states.set(id, {
          id, name: path.basename(repo.rootUri.fsPath), branch: repo.state.HEAD?.name || '',
          changes: [], error: errorText(error)
        });
      }
      this.pruneSelection();
      this.sendChanges();
    })();
    this.inFlight.set(id, task);
    try { await task; }
    finally {
      this.inFlight.delete(id);
      if (this.refreshAgain.delete(id) && !this.disposed) this.schedule(id);
    }
  }

  private async refreshAll(): Promise<void> { await Promise.all([...this.repos.keys()].map(id => this.refreshRepo(id))); }

  private pruneSelection(): void {
    const valid = new Set([...this.states.values()].flatMap(repo => repo.changes.map(change => change.id)));
    for (const id of this.selected) if (!valid.has(id)) this.selected.delete(id);
  }

  private sendChanges(): void {
    this.commitView.post({
      type: 'changes', repos: [...this.states.values()], selected: [...this.selected],
      draft: this.draft, recent: this.recent, busy: this.busy, notice: this.notice,
      discovering: this.states.size < this.repos.size
    });
  }

  private async ready(kind: ViewKind): Promise<void> {
    log(`webview ready: ${kind}`);
    /* Our own view lives in the Source Control container: whenever it is shown, that container is the active one,
     * which is the only moment the native views can be hidden. */
    if (kind === 'commit') { this.sendChanges(); this.layout.hideNative(); await this.refreshAll(); }
    else await this.loadHistory();
  }

  private async toggleHistory(): Promise<void> {
    if (this.historyView.view?.visible) { await vscode.commands.executeCommand('workbench.action.togglePanel'); return; }
    await vscode.commands.executeCommand('ideaHabits.history.focus');
  }

  private queueHistory(): void {
    if (this.logTimer) clearTimeout(this.logTimer);
    if (!this.historyView.view?.visible) return;
    this.logTimer = setTimeout(() => void this.loadHistory(), 400);
  }

  private async loadHistory(): Promise<void> {
    if (!this.historyView.view?.visible) return;
    const request = ++this.historyRequest;
    this.historyView.describe('Log', this.historyPath ? `${this.scopeLabel()} · ${path.basename(this.historyPath)}` : this.scopeLabel());
    this.historyView.post({ type: 'historyBusy', busy: true });
    try {
      const repos = [...this.repos.entries()].filter(([id]) => !this.historyRepo || id === this.historyRepo);
      const perRepo = await Promise.all(repos.map(async ([id, repo]) => {
        const branches = (await this.git.branches(repo)).map(branch => ({ ...branch, repoId: id }));
        const inScope = !this.historyRef || this.historyRef === ALL_BRANCHES || branches.some(branch => branch.ref === this.historyRef);
        const commits = inScope ? await this.git.log(repo, this.historyRef, this.historyLimit, this.historyPath ? [this.historyPath] : undefined) : [];
        return { commits, branches };
      }));
      if (request !== this.historyRequest || this.disposed) return;
      this.commits = mergeLogs(perRepo.map(repo => repo.commits));
      this.branches = perRepo.flatMap(repo => repo.branches);
      this.historyDetail = undefined;
      this.historyView.post({
        type: 'history', commits: this.commits, branches: this.branches,
        repos: [...this.states.values()].map(({ id, name, branch }) => ({ id, name, branch })),
        repoId: this.historyRepo, ref: this.historyRef, path: this.historyPath, limit: this.historyLimit, columns: this.historyColumns, favorites: this.favorites
      });
    } catch (error) {
      if (request === this.historyRequest) this.historyView.post({ type: 'historyError', message: errorText(error) });
    } finally {
      if (request === this.historyRequest) this.historyView.post({ type: 'historyBusy', busy: false });
    }
  }

  private scopeLabel(): string {
    if (this.historyRef === ALL_BRANCHES) return '所有分支';
    if (this.historyRef) return this.historyRef.replace(/^refs\/(heads|remotes|tags)\//, '');
    const names = new Set([...this.states.values()]
      .filter(repo => !this.historyRepo || repo.id === this.historyRepo)
      .map(repo => repo.branch.replace(/^分离 HEAD .*$/, 'HEAD')));
    return names.size === 1 ? [...names][0] : 'HEAD';
  }

  /* IDEA's "Branch: <name>" filter chip: pick any branch of any repository from one list. */
  private async pickBranch(): Promise<void> {
    type Pick = vscode.QuickPickItem & { ref?: string };
    const grouped = new Map<string, { kind: Branch['kind']; repos: string[]; current: boolean }>();
    for (const branch of this.branches) {
      const entry = grouped.get(branch.ref) || { kind: branch.kind, repos: [], current: false };
      entry.repos.push(branch.repoName);
      entry.current = entry.current || branch.current;
      grouped.set(branch.ref, entry);
    }
    const head = [...this.states.values()]
      .filter(repo => !this.historyRepo || repo.id === this.historyRepo)
      .map(repo => `${repo.name}: ${repo.branch}`);
    const items: Pick[] = [
      { label: '$(target) HEAD（当前分支）', description: head.length > 1 ? `${head.length} 个仓库` : head[0], ref: '' },
      { label: '$(git-branch) 所有分支', description: '包含所有仓库的本地、远程分支与标签', ref: ALL_BRANCHES }
    ];
    const order: Branch['kind'][] = ['local', 'remote', 'tag'];
    const icons = { local: '$(git-branch)', remote: '$(cloud)', tag: '$(tag)' };
    const labels = { local: '本地分支', remote: '远程分支', tag: '标签' };
    for (const kind of order) {
      const entries = [...grouped.entries()].filter(([, entry]) => entry.kind === kind).sort((a, b) => a[0].localeCompare(b[0]));
      if (!entries.length) continue;
      items.push({ label: labels[kind], kind: vscode.QuickPickItemKind.Separator } as Pick);
      for (const [ref, entry] of entries) {
        const name = ref.replace(/^refs\/(heads|remotes|tags)\//, '');
        items.push({
          label: `${icons[kind]} ${name}${entry.current ? '  (当前)' : ''}`,
          description: entry.repos.join('、'), ref
        });
      }
    }
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Git 日志 · 选择分支', matchOnDescription: true, placeHolder: '选择要查看日志的分支'
    });
    if (!picked || picked.kind === vscode.QuickPickItemKind.Separator) return;
    this.historyRef = picked.ref ?? '';
    this.historyLimit = HISTORY_PAGE_SIZE;
    await this.loadHistory();
  }

  /* IDEA "Compare with current branch": per repository, the files the branch adds since it diverged. */
  private async compareWithCurrent(refs: RefRepo[]): Promise<void> {
    const groups: CompareGroup[] = [];
    for (const { repo, branch } of refs) {
      const current = repo.state.HEAD?.name;
      if (!current) continue;
      const files = await this.git.changesBetween(repo, current, branch.name);
      groups.push({
        key: JSON.stringify([repo.rootUri.toString(), current, branch.name]), repoId: repo.rootUri.toString(),
        repoName: path.basename(repo.rootUri.fsPath), base: current, target: branch.name, files
      });
    }
    if (!groups.length) throw new Error('仓库处于分离 HEAD，没有可比较的当前分支。');
    this.compare = { title: `${refs[0].branch.name} ↔ 当前分支`, groups };
    this.historyDetail = undefined;
    this.historyView.post({ type: 'compare', ...this.compare });
  }

  private async openCompareFile(id: unknown): Promise<void> {
    for (const group of this.compare?.groups || []) {
      const file = group.files.find(item => item.id === id);
      const repo = this.repos.get(group.repoId);
      if (!file || !repo) continue;
      const empty = vscode.Uri.from({ scheme: 'idea-habits-empty', path: '/' + path.basename(file.path) });
      const left = file.status === 'A' ? empty : this.api.toGitUri(this.git.fileUri(repo, file.oldPath || file.path), group.base);
      const right = file.status === 'D' ? empty : this.api.toGitUri(this.git.fileUri(repo, file.path), group.target);
      await this.diff.open(left, right,
        `${path.basename(file.path)} · ${group.repoName}（${group.base} ↔ ${group.target}）`);
      return;
    }
    throw new Error('文件状态已变化，请刷新后重新选择。');
  }

  private async finishGitAction(repos: NativeRepository[], notice: string | undefined): Promise<void> {
    if (!notice) return;
    if (notice === '已取消。') return;
    await Promise.all(repos.map(repo => repo.status()));
    await this.refreshAll();
    this.compare = undefined;
    await this.loadHistory();
    await vscode.window.showInformationMessage(`Git：${notice}`);
  }

  /* IDEA "Add to Favorites": starred branches keep the yellow tag icon across sessions. */
  private async toggleFavorite(ref: unknown): Promise<void> {
    if (typeof ref !== 'string') return;
    const branch = this.branches.find(item => item.ref === ref);
    if (!branch) throw new Error('分支信息已过期，请刷新后再试。');
    const key = `${branch.kind}:${branch.name}`;
    this.favorites = this.favorites.includes(key) ? this.favorites.filter(item => item !== key) : [...this.favorites, key];
    await this.context.workspaceState.update('favoriteBranches', this.favorites);
    this.historyView.post({ type: 'favorites', favorites: this.favorites });
  }

  private async branchAction(data: Record<string, unknown>): Promise<void> {
    const action = data.action as BranchAction;
    const ref = typeof data.ref === 'string' ? data.ref : '';
    if (!BRANCH_ACTIONS.includes(action) || !ref.startsWith('refs/')) return;
    const refs: RefRepo[] = this.branches.filter(branch => branch.ref === ref).flatMap(branch => {
      const repo = this.repos.get(branch.repoId);
      return repo ? [{ repo, branch }] : [];
    });
    if (!refs.length) throw new Error('分支信息已过期，请刷新后再试。');
    if (action === 'workingTree') { await vscode.commands.executeCommand('ideaHabits.open'); return; }
    if (action === 'compare') { await this.compareWithCurrent(refs); return; }
    await this.finishGitAction(refs.map(entry => entry.repo), await this.actions.branch(action, refs));
  }

  private async commitAction(data: Record<string, unknown>): Promise<void> {
    const commit = this.commits.find(item => item.key === data.key);
    const repo = commit && this.repos.get(commit.repoId);
    if (!commit || !repo) throw new Error('请先选中一条提交。');
    const notice = data.action === 'reset' ? await this.actions.resetTo(commit, repo) :
      data.action === 'checkout' ? await this.actions.checkoutRevision(commit, repo) : undefined;
    await this.finishGitAction([repo], notice);
  }

  private findChange(id: unknown): { repo: NativeRepository; change: Change } {
    if (typeof id !== 'string') throw new Error('请选择一个文件。');
    for (const state of this.states.values()) {
      const change = state.changes.find(item => item.id === id);
      const repo = this.repos.get(state.id);
      if (change && repo) return { repo, change };
    }
    throw new Error('文件状态已变化，请刷新后重新选择。');
  }

  private async openChange(id: unknown): Promise<void> {
    const { repo, change } = this.findChange(id);
    if (change.conflict) {
      await vscode.commands.executeCommand('vscode.open', this.git.fileUri(repo, change.path), { preview: true });
      return;
    }
    const { left, right, title } = workingDiff(this.api, this.git, repo, change);
    await this.diff.open(left, right, title);
  }

  private async openHistoryFile(id: unknown): Promise<void> {
    const detail = this.historyDetail;
    const file = detail?.files.find(item => item.id === id);
    const commit = this.commits.find(item => item.key === detail?.key);
    const repo = commit && this.repos.get(commit.repoId);
    if (!detail || !file || !commit || !repo) throw new Error('请先选中一条提交。');
    const empty = vscode.Uri.from({ scheme: 'idea-habits-empty', path: '/' + path.basename(file.path) });
    const left = file.status === 'A' || !commit.parents.length ? empty :
      this.api.toGitUri(this.git.fileUri(repo, file.oldPath || file.path), commit.parents[0]);
    const right = file.status === 'D' ? empty : this.api.toGitUri(this.git.fileUri(repo, file.path), commit.hash);
    await this.diff.open(left, right,
      `${path.basename(file.path)} · ${commit.hash.slice(0, 7)}`);
  }

  private async doCommit(push: boolean, amend: boolean): Promise<void> {
    if (this.busy) return;
    const message = this.draft.trim();
    if (!message) throw new Error('请填写提交说明。');
    if (!this.selected.size) throw new Error('请勾选要提交的文件。');
    this.busy = true;
    this.notice = '';
    this.sendChanges();
    const completed: NativeRepository[] = [];
    try {
      await vscode.workspace.saveAll(false);
      await this.refreshAll();
      const groups = [...this.states.values()].map(state => ({
        repo: this.repos.get(state.id)!,
        files: state.changes.filter(file => this.selected.has(file.id))
      })).filter(group => group.files.length);
      if (!groups.length) throw new Error('所选文件已经没有改动。');
      if (groups.some(group => group.files.some(file => file.conflict))) throw new Error('所选文件存在合并冲突，请先解决。');
      if (amend) {
        if (groups.length !== 1) throw new Error('修改上一次提交时，请只选择一个仓库。');
        const choice = await vscode.window.showWarningMessage('修改上一次提交会替换该仓库最新一条提交。',
          { modal: true, detail: path.basename(groups[0].repo.rootUri.fsPath) }, '修改上一次提交');
        if (!choice) return;
      }
      for (const group of groups) {
        const name = path.basename(group.repo.rootUri.fsPath);
        this.notice = `正在提交 ${name}…`;
        this.sendChanges();
        await this.git.commit(group.repo, group.files, message, amend);
        completed.push(group.repo);
        for (const file of group.files) this.selected.delete(file.id);
      }
      this.recent = [message, ...this.recent.filter(item => item !== message)].slice(0, 20);
      this.draft = '';
      await Promise.all([
        this.context.workspaceState.update('recentMessages', this.recent),
        this.context.workspaceState.update('draft', '')
      ]);
      this.notice = `已提交 ${completed.length} 个仓库`;
      await vscode.window.showInformationMessage(`已提交：${completed.map(repo => path.basename(repo.rootUri.fsPath)).join('、')}`);
      if (push) await this.confirmPush(completed);
    } catch (error) {
      const prefix = completed.length ? `已经提交：${completed.map(repo => path.basename(repo.rootUri.fsPath)).join('、')}。其余未完成。\n` : '';
      this.notice = completed.length ? '提交成功，推送未完成' : '提交未完成，请查看错误信息';
      throw new Error(prefix + errorText(error));
    } finally {
      this.busy = false;
      await this.refreshAll();
      this.sendChanges();
      this.queueHistory();
    }
  }

  private async confirmPush(repos: NativeRepository[]): Promise<void> {
    const details = repos.map(repo => `${path.basename(repo.rootUri.fsPath)} · ${repo.state.HEAD?.name || '分离 HEAD'}`).join('\n');
    const confirmed = await vscode.window.showInformationMessage('提交完成。现在推送到远端？', { modal: true, detail: details }, '推送');
    if (!confirmed) return;
    for (const repo of repos) {
      if (repo.state.HEAD?.upstream) { await repo.push(); continue; }
      const branch = repo.state.HEAD?.name;
      if (!branch) throw new Error('分离 HEAD 不能直接推送，请先创建分支。');
      const remotes = (await this.git.run(repo, ['remote'])).trim().split('\n').filter(Boolean);
      if (!remotes.length) throw new Error(`${path.basename(repo.rootUri.fsPath)} 没有配置远端。`);
      const remote = await vscode.window.showQuickPick(remotes, { title: `${path.basename(repo.rootUri.fsPath)}：选择推送远端`, placeHolder: `将创建远端分支 ${branch}` });
      if (!remote) return;
      await repo.push(remote, branch, true);
    }
    this.notice = '提交并推送完成';
  }

  private scopedRepos(): NativeRepository[] {
    return [...this.repos.values()].filter(repo => !this.historyRepo || repo.rootUri.toString() === this.historyRepo);
  }

  /* Checked files of the Commit tab; conflicts are never touched by rollback, stash or shelve. */
  private selectedChanges(onlySelected = true): ChangeGroup[] {
    const groups: ChangeGroup[] = [];
    for (const state of this.states.values()) {
      const repo = this.repos.get(state.id);
      if (!repo) continue;
      const files = state.changes.filter(file => !file.conflict && (!onlySelected || this.selected.has(file.id)));
      if (files.length) groups.push({ repo, files });
    }
    return groups;
  }

  private async confirmAction(message: string, repo: NativeRepository, action: string): Promise<boolean> {
    return (await vscode.window.showWarningMessage(message, { modal: true, detail: repoName(repo) }, action)) === action;
  }

  /* IDEA Commit toolbar "Rollback". */
  private async rollback(): Promise<void> {
    const groups = this.selectedChanges();
    if (!groups.length) throw new Error('请先勾选要回滚的文件。');
    const total = groups.reduce((count, group) => count + group.files.length, 0);
    const untracked = groups.reduce((count, group) => count + group.files.filter(file => file.untracked).length, 0);
    const confirmed = await vscode.window.showWarningMessage(`回滚 ${total} 个文件的改动？`, {
      modal: true,
      detail: `${groups.map(group => repoName(group.repo)).join('、')}${untracked ? `\n其中 ${untracked} 个未版本控制的文件将被删除。` : ''}\n此操作无法撤销。`
    }, '回滚');
    if (confirmed !== '回滚') return;
    for (const group of groups) await this.git.restore(group.repo, group.files);
    await this.refreshAll();
    await vscode.window.showInformationMessage(`已回滚 ${total} 个文件`);
  }

  /* IDEA Commit toolbar "Add to VCS". */
  private async addFiles(): Promise<void> {
    const groups = this.selectedChanges()
      .map(group => ({ repo: group.repo, files: group.files.filter(file => file.untracked) }))
      .filter(group => group.files.length);
    if (!groups.length) throw new Error('请先勾选未版本控制的文件。');
    for (const group of groups) await this.git.add(group.repo, group.files);
    await this.refreshAll();
    await vscode.window.showInformationMessage(`已添加 ${groups.reduce((count, group) => count + group.files.length, 0)} 个文件到版本控制`);
  }

  /* IDEA "Update Project" dialog: update type, and whether local changes are stashed around the pull. */
  private async updateProject(): Promise<void> {
    const repos = this.scopedRepos();
    if (!repos.length) throw new Error('工作区没有 Git 仓库。');
    const mode = await vscode.window.showQuickPick([
      { label: '$(git-merge) 合并', description: 'git pull --no-rebase', mode: 'merge' as UpdateMode, stash: false },
      { label: '$(arrow-swap) 变基', description: 'git pull --rebase', mode: 'rebase' as UpdateMode, stash: false },
      { label: '$(cloud-download) 仅获取', description: 'git fetch，不改动工作区', mode: 'fetch' as UpdateMode, stash: false },
      { label: '$(git-merge) 合并，先贮藏本地改动', description: '拉取后自动恢复', mode: 'merge' as UpdateMode, stash: true },
      { label: '$(arrow-swap) 变基，先贮藏本地改动', description: '拉取后自动恢复', mode: 'rebase' as UpdateMode, stash: true }
    ], { title: `更新项目 · ${repos.length} 个仓库`, placeHolder: '选择更新方式' });
    if (!mode) return;
    const notes: string[] = [];
    for (const repo of repos) {
      try { notes.push(`${repoName(repo)}：${await this.git.update(repo, mode.mode, mode.stash)}`); }
      catch (error) { notes.push(`${repoName(repo)}：${errorText(error).split('\n')[0]}`); }
    }
    await this.refreshAll();
    this.compare = undefined;
    await this.loadHistory();
    await vscode.window.showInformationMessage(notes.join('\n'), { modal: true });
  }

  /* IDEA "Shelve": the given files (the checked ones, or everything) become a patch under .idea/shelf. */
  private async shelve(groups: ChangeGroup[] = []): Promise<void> {
    if (!groups.length) groups = this.selectedChanges().length ? this.selectedChanges() : this.selectedChanges(false);
    if (!groups.length) throw new Error('没有可搁置的改动。');
    const now = new Date();
    const title = await vscode.window.showInputBox({
      title: '搁置更改', prompt: '搁置列表的名称。改动保存为 .idea/shelf 下的补丁，IntelliJ IDEA 也能看到。',
      value: firstLine(this.draft) || `搁置的更改 ${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`, ignoreFocusOut: true
    });
    if (!title?.trim()) return;
    for (const group of groups) await this.shelf.shelve(group.repo, group.files, title.trim());
    await this.refreshAll();
    this.sendChanges();
    await this.sendShelves();
    this.commitView.post({ type: 'showTab', tab: 'shelf' });
    await vscode.window.showInformationMessage(`已搁置 ${groups.map(group => repoName(group.repo)).join('、')} 的更改：${title.trim()}`);
  }

  /* IDEA "Unstash Changes": the 贮藏 tab lists what the repository has stashed. */
  private async showStashTab(): Promise<void> {
    await this.sendStashes();
    this.commitView.post({ type: 'showTab', tab: 'stash' });
    await vscode.commands.executeCommand('ideaHabits.open');
  }

  /* IDEA "Show History" of a file: the log narrows to its repository and path until the file chip is closed. */
  private async showFileHistory(repo: NativeRepository, file: string): Promise<void> {
    this.historyRepo = repo.rootUri.toString();
    this.historyRef = '';
    this.historyPath = file;
    this.historyLimit = HISTORY_PAGE_SIZE;
    await vscode.commands.executeCommand('ideaHabits.history.focus');
    await this.loadHistory();
  }

  private async sendShelves(): Promise<void> {
    const groups: { id: string; name: string; entries: ShelvedChangeList[] }[] = [];
    for (const repo of this.repos.values()) {
      let entries: ShelvedChangeList[] = [];
      try { entries = await this.shelf.list(repo); }
      catch (error) { this.output.appendLine(`shelf · ${repoName(repo)}：${errorText(error)}`); }
      if (entries.length) groups.push({ id: repo.rootUri.toString(), name: repoName(repo), entries });
    }
    this.shelves = groups.flatMap(group => group.entries);
    this.shelf.invalidate();
    this.commitView.post({ type: 'shelf', repos: groups });
  }

  private async sendStashes(): Promise<void> {
    const groups: { id: string; name: string; entries: StashEntry[] }[] = [];
    for (const repo of this.repos.values()) {
      let entries: StashEntry[] = [];
      try { entries = await this.git.stashes(repo); }
      catch (error) { this.output.appendLine(`stash · ${repoName(repo)}：${errorText(error)}`); }
      if (entries.length) groups.push({ id: repo.rootUri.toString(), name: repoName(repo), entries });
    }
    this.stashes = groups.flatMap(group => group.entries);
    this.commitView.post({ type: 'stash', repos: groups });
  }

  private findShelf(id: unknown): { repo: NativeRepository; list: ShelvedChangeList } {
    const list = this.shelves.find(item => item.id === id);
    const repo = list && this.repos.get(list.repoId);
    if (!list || !repo) throw new Error('搁置列表已变化，请刷新后重试。');
    return { repo, list };
  }

  private findStash(id: unknown): { repo: NativeRepository; entry: StashEntry } {
    const entry = this.stashes.find(item => item.id === id);
    const repo = entry && this.repos.get(entry.repoId);
    if (!entry || !repo) throw new Error('贮藏列表已变化，请刷新后重试。');
    return { repo, entry };
  }

  private async shelfAction(data: Record<string, unknown>): Promise<void> {
    const { repo, list } = this.findShelf(data.id);
    const action = data.action;
    if (action === 'unshelve' || action === 'unshelveDelete') {
      const result = await this.shelf.unshelve(repo, list);
      if (action === 'unshelveDelete' && result === 'applied') await this.shelf.recycle(repo, list);
      await this.refreshAll();
      this.sendChanges();
      await this.sendShelves();
      await vscode.window.showInformationMessage(result === 'conflicts' ?
        `已取消搁置「${list.name}」，但存在冲突，请在文件中解决冲突标记。` :
        `已取消搁置「${list.name}」${action === 'unshelveDelete' ? '，搁置列表已删除' : ''}`);
    } else if (action === 'delete') {
      if (!await this.confirmAction(`删除搁置列表「${list.name}」？`, repo, '删除')) return;
      await this.shelf.recycle(repo, list);
      await this.sendShelves();
    } else if (action === 'restore') {
      await this.shelf.restore(repo, list);
      await this.sendShelves();
    } else if (action === 'purge') {
      if (!await this.confirmAction(`彻底删除搁置列表「${list.name}」？补丁文件将被移除。`, repo, '删除')) return;
      await this.shelf.purge(repo, list);
      await this.sendShelves();
    } else if (action === 'rename') {
      const title = await vscode.window.showInputBox({ title: '重命名搁置列表', value: list.name, ignoreFocusOut: true });
      if (!title?.trim() || title.trim() === list.name) return;
      await this.shelf.rename(repo, list, title.trim());
      await this.sendShelves();
    } else if (action === 'openFile') {
      const file = list.files.find(item => item.id === data.fileId);
      if (!file) throw new Error('文件列表已变化，请刷新后重试。');
      const empty = vscode.Uri.from({ scheme: 'idea-habits-empty', path: '/' + path.basename(file.path) });
      const left = file.status === 'A' ? empty : this.api.toGitUri(this.git.fileUri(repo, file.oldPath || file.path), 'HEAD');
      const right = file.status === 'D' ? empty : vscode.Uri.from({
        scheme: SHELF_SCHEME, path: '/shelf',
        query: `repo=${encodeURIComponent(list.repoId)}&list=${encodeURIComponent(list.fileName)}&file=${encodeURIComponent(file.path)}`
      });
      await this.diff.open(left, right, `${path.basename(file.path)} · ${list.name}（搁置）`);
    }
  }

  private async shelfContent(uri: vscode.Uri): Promise<string> {
    const query = new URL(uri.toString()).searchParams;
    const repoId = query.get('repo') ?? '';
    const list = this.shelves.find(item => item.id === JSON.stringify([repoId, query.get('list')]));
    const repo = this.repos.get(repoId);
    if (!list || !repo) return '';
    return (await this.shelf.contents(repo, list)).get(query.get('file') ?? '') ?? '';
  }

  private async stashAction(data: Record<string, unknown>): Promise<void> {
    if (data.action === 'create') { await this.createStash(); return; }
    const { repo, entry } = this.findStash(data.id);
    const action = data.action;
    if (action === 'apply' || action === 'pop') {
      await this.git.stashApply(repo, entry, action === 'pop');
      await this.refreshAll();
      this.sendChanges();
      await this.sendStashes();
      await vscode.window.showInformationMessage(`已${action === 'pop' ? '应用并删除' : '应用'}贮藏 ${entry.ref}`);
    } else if (action === 'drop') {
      if (!await this.confirmAction(`丢弃贮藏 ${entry.ref}？`, repo, '丢弃')) return;
      await this.git.stashDrop(repo, entry);
      await this.sendStashes();
    } else if (action === 'files') {
      this.commitView.post({ type: 'stashFiles', id: entry.id, files: await this.git.stashFiles(repo, entry) });
    } else if (action === 'openFile') {
      const file = (await this.git.stashFiles(repo, entry)).find(item => item.id === data.fileId);
      if (!file) throw new Error('文件列表已变化，请刷新后重试。');
      const empty = vscode.Uri.from({ scheme: 'idea-habits-empty', path: '/' + path.basename(file.path) });
      const left = file.status === 'A' || file.untracked ? empty :
        this.api.toGitUri(this.git.fileUri(repo, file.oldPath || file.path), `${entry.ref}^`);
      const right = file.status === 'D' ? empty :
        this.api.toGitUri(this.git.fileUri(repo, file.path), file.untracked ? `${entry.ref}^3` : entry.ref);
      await this.diff.open(left, right, `${path.basename(file.path)} · ${entry.ref}（贮藏）`);
    }
  }

  private async createStash(): Promise<void> {
    const selected = this.selectedChanges();
    const groups = selected.length ? selected : this.selectedChanges(false);
    if (!groups.length) throw new Error('没有可贮藏的改动。');
    const branches = [...new Set(groups.map(group => group.repo.state.HEAD?.name).filter((name): name is string => !!name))];
    const message = await vscode.window.showInputBox({
      title: '创建贮藏', prompt: '贮藏说明', value: firstLine(this.draft) || `WIP on ${branches.join('、')}`, ignoreFocusOut: true
    });
    if (message === undefined) return;
    const scope = await vscode.window.showQuickPick([
      { label: '已跟踪的改动', description: '暂存与未暂存，不含未跟踪文件', untracked: false, picked: false },
      { label: '所有改动', description: '含未跟踪文件', untracked: true, picked: false },
      ...selected.length ? [
        { label: '仅勾选的文件', description: `${this.selected.size} 个文件`, untracked: false, picked: true },
        { label: '仅勾选的文件（含未跟踪）', untracked: true, picked: true }
      ] : []
    ], { title: '创建贮藏 · 范围', placeHolder: '选择要贮藏的改动' });
    if (!scope) return;
    for (const group of groups) {
      const files = scope.picked && selected.length ? group.files : undefined;
      await this.git.stashPush(group.repo, message.trim(), scope.untracked,
        files?.filter(file => scope.untracked || !file.untracked).map(file => file.path));
    }
    await this.refreshAll();
    this.sendChanges();
    await this.sendStashes();
    await vscode.window.showInformationMessage(`已在 ${groups.map(group => repoName(group.repo)).join('、')} 创建贮藏`);
  }

  private async receive(kind: ViewKind, data: Record<string, unknown>): Promise<void> {
    switch (data.type) {
      case 'ready': await this.ready(kind); break;
      case 'rendered': log(`webview rendered: ${kind} ${JSON.stringify(data)}`); break;
      case 'webviewError': log(`webview error: ${kind} ${String(data.message)}`); break;
      case 'refresh': if (kind === 'commit') await this.refreshAll(); else await this.loadHistory(); break;
      case 'tab':
        if (data.tab === 'shelf') await this.sendShelves();
        else if (data.tab === 'stash') await this.sendStashes();
        break;
      case 'rollback': await this.rollback(); break;
      case 'addFiles': await this.addFiles(); break;
      case 'updateProject': await this.updateProject(); break;
      case 'shelve': await this.shelve(); break;
      case 'shelfAction': await this.shelfAction(data); break;
      case 'stashAction': await this.stashAction(data); break;
      case 'fileAction': {
        /* The Commit tool window's file context menu; the Explorer's menu goes through explorerFileAction. */
        if (typeof data.action !== 'string') return;
        const action = data.action as FileAction;
        if (!FILE_ACTIONS.includes(action)) return;
        const { repo, change } = this.findChange(data.id);
        await this.fileMenu.run(action, repo, change.path, change);
        break;
      }
      case 'createBranch': {
        const repos = this.scopedRepos();
        await this.finishGitAction(repos, await this.actions.createBranch(repos));
        break;
      }
      case 'select': {
        if (this.busy || !Array.isArray(data.ids) || typeof data.checked !== 'boolean') return;
        for (const id of data.ids) {
          const { change } = this.findChange(id);
          if (change.conflict) continue;
          if (data.checked) this.selected.add(change.id); else this.selected.delete(change.id);
        }
        this.sendChanges(); break;
      }
      case 'draft': {
        if (typeof data.value !== 'string' || this.busy) return;
        this.draft = data.value;
        await this.context.workspaceState.update('draft', this.draft);
        break;
      }
      case 'openDiff': await this.openChange(data.id); break;
      case 'commit': await this.doCommit(data.push === true, data.amend === true); break;
      case 'showLog': await vscode.commands.executeCommand('ideaHabits.history.focus'); break;
      case 'pickBranch': await this.pickBranch(); break;
      case 'branchAction': await this.branchAction(data); break;
      case 'toggleFavorite': await this.toggleFavorite(data.ref); break;
      case 'commitAction': await this.commitAction(data); break;
      case 'openCompareFile': await this.openCompareFile(data.id); break;
      case 'copyText': if (typeof data.text === 'string') await vscode.env.clipboard.writeText(data.text); break;
      case 'columns': {
        if (typeof data.tree !== 'number' || typeof data.detail !== 'number') return;
        this.historyColumns = { tree: data.tree, detail: data.detail };
        await this.context.workspaceState.update('historyColumns', this.historyColumns);
        break;
      }
      case 'historyScope': {
        if (typeof data.repoId !== 'string' || typeof data.ref !== 'string') return;
        if (data.repoId && !this.repos.has(data.repoId)) return;
        if (data.ref && data.ref !== ALL_BRANCHES && !data.ref.startsWith('refs/')) return;
        this.historyRepo = data.repoId;
        this.historyRef = data.ref;
        /* Only the file chip sends a path; any other scope change lifts the file filter. */
        this.historyPath = typeof data.path === 'string' ? data.path : '';
        this.historyLimit = HISTORY_PAGE_SIZE;
        await this.loadHistory(); break;
      }
      case 'loadMore': this.historyLimit += HISTORY_PAGE_SIZE; await this.loadHistory(); break;
      case 'selectCommit': {
        const commit = this.commits.find(item => item.key === data.key);
        const repo = commit && this.repos.get(commit.repoId);
        if (!commit || !repo) return;
        const request = ++this.detailRequest;
        const detail = await this.git.detail(repo, commit);
        if (request === this.detailRequest) { this.historyDetail = detail; this.historyView.post({ type: 'detail', detail }); }
        break;
      }
      case 'openHistoryFile': await this.openHistoryFile(data.id); break;
    }
  }

  async start(): Promise<void> {
    await this.refreshAll();
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    if (this.logTimer) clearTimeout(this.logTimer);
    for (const subscription of this.subscriptions.values()) subscription.dispose();
  }
}

/* Layout runs before any webview view of this extension is registered: VS Code keeps
 * webviews that were already loaded in a container blank once that container is restructured. */
class Layout {
  private readonly unregistered = new Set<string>();

  /* hasMaven: the Maven entry only exists once the scan found a pom.xml (the view's `when` clause). */
  constructor(private readonly context: vscode.ExtensionContext, private readonly output: vscode.OutputChannel,
    private readonly hasMaven: () => boolean = () => true) {}

  private async moveViews(viewIds: string[], destinationId: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.moveViews', { viewIds, destinationId });
  }

  private async runViewCommands(command: string, viewIds: string[], quiet = false): Promise<void> {
    for (const id of viewIds) {
      const key = `${id}.${command}`;
      try { await vscode.commands.executeCommand(key); if (!quiet) this.output.appendLine(`${key} ok`); }
      catch (error) {
        if (quiet && this.unregistered.has(key)) continue;
        this.unregistered.add(key);
        this.output.appendLine(`${key}：${errorText(error)}`);
      }
    }
  }

  /* `<view>.removeView` is a container action: it only takes effect while the view's container is the active one,
   * and a view guarded by a `when` clause registers (and shows itself) long after startup, so keep trying until it exists. */
  private async hide(viewIds: string[], waitFor: string | null, timeoutMs: number, quiet = false): Promise<void> {
    const started = Date.now();
    for (;;) {
      await this.runViewCommands('removeView', viewIds, quiet);
      if (!waitFor || Date.now() - started >= timeoutMs) return;
      if ((await vscode.commands.getCommands()).includes(`${waitFor}.removeView`)) return;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }

  /* Undefined until the first apply: still IDEA mode, never "the user asked for the default layout back". */
  private ideaMode(): boolean { return this.context.workspaceState.get<string>('layoutMode') !== 'default'; }

  hideNative(): void { if (this.ideaMode()) void this.hide(NATIVE_SCM_VIEWS, null, 0, true); }

  /* Views contributed by extensions that activate late (Java, Spring, ESP-IDF, the Source Control Graph) would
   * otherwise pop up after the one-time layout pass. Cheap and idempotent: removeView is a no-op for a hidden view. */
  sweep(): void {
    let ticks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      if (!this.ideaMode()) return;
      void this.hide([...NATIVE_SCM_VIEWS, MAVEN_VIEW, ...EXPLORER_HIDDEN_VIEWS], null, 0, true);
      if (++ticks < 40) timer = setTimeout(step, ticks <= 10 ? 1000 : 2500);
    };
    timer = setTimeout(step, 1000);
    this.context.subscriptions.push({ dispose: () => { if (timer) clearTimeout(timer); } });
  }

  private async step(name: string, action: () => Thenable<unknown>): Promise<void> {
    try { await action(); this.output.appendLine(`layout · ${name} ok`); }
    catch (error) { this.output.appendLine(`layout · ${name} 失败：${errorText(error)}`); }
  }

  needed(): boolean {
    const mode = this.context.workspaceState.get<string>('layoutMode');
    const version = this.context.workspaceState.get<number>('layoutVersion');
    return mode !== 'default' && version !== LAYOUT_VERSION;
  }

  async apply(): Promise<void> {
    this.output.appendLine('layout · 开始');
    await this.step('面板到底部', () => vscode.commands.executeCommand('workbench.action.positionPanelBottom'));
    await this.step('面板对齐', () => vscode.commands.executeCommand('workbench.action.alignPanelJustify'));
    await this.step('原生 Git 视图回到左侧', () => this.moveViews(NATIVE_SCM_VIEWS, SCM_CONTAINER));
    await this.step('打开源代码管理', () => vscode.commands.executeCommand(SCM_CONTAINER));
    await this.step('隐藏原生 Git 视图', () => this.hide(NATIVE_SCM_VIEWS, SCM_GRAPH_VIEW, 3000));
    /* Maven for Java's own explorer groups by workspace folder and cannot be flattened; IDEA's
     * structure is provided by ideaHabits.mavenProjects, so the built-in tree stays hidden. */
    await this.step('Maven for Java 视图移回资源管理器', () => this.moveViews([MAVEN_VIEW], EXPLORER_CONTAINER));
    await this.step('打开资源管理器', () => vscode.commands.executeCommand(EXPLORER_CONTAINER));
    await this.step('隐藏资源管理器分区', () => this.hide([MAVEN_VIEW, ...EXPLORER_HIDDEN_VIEWS], 'javaProjectExplorer', 2500));
    if (this.hasMaven()) await this.step('打开 Maven 入口', () => vscode.commands.executeCommand(MAVEN_CONTAINER));
    await this.step('回到资源管理器', () => vscode.commands.executeCommand(EXPLORER_CONTAINER));
    await this.step('回到编辑器', () => vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup'));
    await this.context.workspaceState.update('layoutVersion', LAYOUT_VERSION);
    await this.context.workspaceState.update('layoutMode', 'idea');
    this.output.appendLine('layout · 完成');
  }

  async restore(): Promise<void> {
    await this.moveViews([MAVEN_VIEW], EXPLORER_CONTAINER);
    await vscode.commands.executeCommand(EXPLORER_CONTAINER);
    await this.runViewCommands('toggleVisibility', EXPLORER_HIDDEN_VIEWS);
    await this.runViewCommands('toggleVisibility', [MAVEN_VIEW]);
    if (this.hasMaven()) {
      await vscode.commands.executeCommand(MAVEN_CONTAINER);
      await this.runViewCommands('removeView', [MAVEN_PROJECTS_VIEW]);
    }
    await this.moveViews(NATIVE_SCM_VIEWS, SCM_CONTAINER);
    await vscode.commands.executeCommand(SCM_CONTAINER);
    await this.runViewCommands('toggleVisibility', NATIVE_SCM_VIEWS);
    await this.context.workspaceState.update('layoutMode', 'default');
    this.output.appendLine('已恢复 VS Code 默认视图位置。');
  }
}

function mergeLogs(lists: Commit[][]): Commit[] {
  const positions = lists.map(() => 0);
  const result: Commit[] = [];
  for (;;) {
    let chosen = -1;
    for (let i = 0; i < lists.length; i++) {
      const candidate = lists[i][positions[i]];
      if (candidate && (chosen < 0 || candidate.time > lists[chosen][positions[chosen]].time)) chosen = i;
    }
    if (chosen < 0) return result;
    result.push(lists[chosen][positions[chosen]++]);
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('IDEA Habits');
  logger = output;
  context.subscriptions.push(output);
  registerProjectSwitcher(context);
  registerNavigation(context);
  const maven = new MavenTools(context, text => output.appendLine(text));
  context.subscriptions.push(maven);
  const mavenView = new MavenView(maven, context, text => output.appendLine(text));
  context.subscriptions.push(mavenView, vscode.window.registerWebviewViewProvider(MAVEN_PROJECTS_VIEW, mavenView));
  try { const workspace = await mavenView.refresh(); output.appendLine(`maven · ${workspace.projects.length} 个 pom.xml`); }
  catch (error) { output.appendLine(`maven · 扫描失败：${errorText(error)}`); }
  const extension = vscode.extensions.getExtension<{ getAPI(version: number): GitApi }>('vscode.git');
  if (!extension) throw new Error('请启用 VS Code 内置 Git 扩展。');
  const exports = extension.isActive ? extension.exports : await extension.activate();
  const layout = new Layout(context, output, () => mavenView.projectCount > 0);
  if (layout.needed()) {
    try { await layout.apply(); }
    catch (error) { output.appendLine(`layout · 中断：${errorText(error)}`); }
  }
  layout.sweep();
  const controller = new Controller(context, exports.getAPI(1), output, layout);
  context.subscriptions.push(controller);
  try { await controller.start(); output.appendLine('IDEA Habits 已加载。'); }
  catch (error) {
    output.appendLine(errorText(error));
    await vscode.window.showErrorMessage(`IDEA Habits 初始化失败：${errorText(error)}`);
  }
}
