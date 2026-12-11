import * as vscode from 'vscode';
import * as path from 'node:path';
import { emptyUri, SharedDiffEditor, workingDiff } from './diff';
import { PartialFile } from './lineChanges';
import { commitSelection } from './partialCommit';
import { registerProjectSwitcher } from './projects';
import { registerNavigation } from './navigation';
import { ALL_BRANCHES, GitClient, errorText } from './git';
import { addToGitignore } from './gitIgnore';
import { Shelf } from './shelf';
import { MavenTools } from './maven';
import { MavenBuild } from './mavenBuild';
import { MavenView } from './mavenTree';
import { BranchAction, GitActions, RefRepo } from './actions';
import { ChangeGroup, FILE_ACTIONS, FileAction, FileMenu } from './fileMenu';
import { Branch, Change, Commit, GitApi, GitStatusAction, HistoryDetail, HistoryFile, LogFilter, NativeRepository, RecentCheckout, RepoState, ShelvedChangeList, StashEntry } from './types';
import { ChangeLists } from './changelists';
import { CommitHistory } from './commitHistory';
import { GitOperations } from './gitOperations';
import { GitEditor } from './gitEditor';
import { PushView } from './push';
import { GitStatus } from './gitStatus';
import { MergeEditor } from './merge';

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
/* IDEA's VcsLogBranchesPanel keeps this many recently checked-out branches per repository. */
const RECENT_BRANCHES = 5;
const SHELF_SCHEME = 'idea-habits-shelf';
type CompareGroup = { repoId: string; repoName: string; base: string; target: string; left: string; right: string; files: HistoryFile[]; working?: boolean;
  /* IDEA "Show Repository at Revision": every file of the revision, identical ones included. */
  browse?: boolean };
const BRANCH_ACTIONS: BranchAction[] = ['checkout', 'newBranch', 'checkoutRebase', 'compare', 'rebaseCurrent', 'merge', 'update', 'push', 'rename', 'delete', 'workingTree',
  'setUpstream', 'unsetUpstream'];
type GitPathTarget = vscode.Uri | ({ webview: string } & ({ changeId: string } | { changeIds: string[] }));
type RefPick = vscode.QuickPickItem & { ref?: string };
interface BufferedEdit {
  repoId: string;
  change?: Change;
  savedVersion?: number;
}
let logger: vscode.OutputChannel;

function log(text: string): void { logger?.appendLine(text); }
const repoName = (repo: NativeRepository) => path.basename(repo.rootUri.fsPath);
const firstLine = (text: string) => text.split('\n')[0].trim();
/* A log scope may be a commit hash: the log then continues from that commit. */
const isHash = (ref: string) => /^[0-9a-f]{7,64}$/.test(ref);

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
  private readonly diff: SharedDiffEditor;
  private readonly merge: MergeEditor;
  private readonly actions: GitActions;
  private readonly history: CommitHistory;
  private readonly fileMenu: FileMenu;
  private readonly operations: GitOperations;
  private readonly gitStatus: GitStatus;
  private readonly pushView: PushView;
  private readonly changeLists: ChangeLists;
  private readonly repos = new Map<string, NativeRepository>();
  private readonly states = new Map<string, RepoState>();
  private readonly subscriptions = new Map<string, vscode.Disposable>();
  private readonly selected = new Set<string>();
  private readonly rowSelection = new Set<string>();
  private readonly partials = new Map<string, PartialFile>();
  private readonly branchLists = new Map<string, Promise<Branch[]>>();
  private readonly logPages = new Map<string, Map<string, Commit[]>>();
  private readonly authorLists = new Map<string, Map<string, Promise<string[]>>>();
  private logCancellation?: vscode.CancellationTokenSource;
  private sentBranches?: Promise<Branch[]>[];
  private readonly bufferedEdits = new Map<vscode.TextDocument, BufferedEdit>();
  private readonly saveRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private draft: string;
  private recent: string[];
  private localBusy = false;
  private get busy(): boolean { return this.localBusy || this.operations.busy; }
  private set busy(value: boolean) { this.localBusy = value; }
  private notice = '';
  private historyRepo = '';
  private historyRef = '';
  /* IDEA "Show History" of one file: a repository-relative path, lifted by the log's file chip. */
  private historyPath = '';
  private historyLimit = HISTORY_PAGE_SIZE;
  private historyRequest = 0;
  private historyFilter: LogFilter = { text: '', author: '', since: 0, matchCase: false };
  private detailRequest = 0;
  private commits: Commit[] = [];
  private branches: Branch[] = [];
  private historyDetail?: HistoryDetail;
  private compare?: { title: string; groups: CompareGroup[] };
  private favorites: string[];
  /* IDEA's "Recent" branches: the local branches checked out last, newest first; each repository keeps five. */
  private recentCheckouts: RecentCheckout[];
  private historyColumns: { tree: number; detail: number } | undefined;
  private logTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private shelves: ShelvedChangeList[] = [];
  private stashes: StashEntry[] = [];

  constructor(private readonly context: vscode.ExtensionContext, private readonly api: GitApi,
    private readonly output: vscode.OutputChannel, private readonly layout: Layout) {
    this.git = new GitClient(api, output);
    this.changeLists = new ChangeLists(context.workspaceState);
    this.operations = new GitOperations(this.git, context.workspaceState, repos => this.operationChanged(repos), () => this.localBusy);
    this.merge = new MergeEditor(context, this.git, this.operations);
    this.history = new CommitHistory(this.git, this.operations, new GitEditor(context, this.git));
    this.gitStatus = new GitStatus(this.git, () => [...this.repos.values()], (action, repos) => this.guard(() => this.statusAction(action, repos)));
    this.diff = new SharedDiffEditor(context.extensionUri, {
      get: (id, snapshot) => {
        for (const state of this.viewStates()) {
          const change = state.changes.find(file => file.id === id);
          if (!change) continue;
          const partial = this.partials.get(id);
          const matches = partial && (!snapshot || partial.before === snapshot.before && partial.after === snapshot.after);
          return { selected: this.selected.has(id), enabled: !this.busy && !change.conflict,
            chunks: change.status === 'M' && !change.oldPath && change.index !== 'T' && change.working !== 'T', included: partial ? matches ? partial.included : [] : undefined };
        }
      },
      set: (id, selected) => this.selectFiles([id], selected),
      partial: (id, file) => { this.partials.set(id, file); this.selected.add(id); this.sendChanges(); }
    });
    this.shelf = new Shelf(this.git, () => this.repos.values());
    this.pushView = new PushView(context, this.git, this.operations, comparison => this.diff.open(comparison));
    this.actions = new GitActions(this.git, text => output.appendLine(text), this.operations, refs => this.pushView.show(refs),
      (repo, branch) => this.rememberCheckout(repo, branch));
    this.fileMenu = new FileMenu(api, this.git, this.actions, this.operations, {
      draft: () => this.draft,
      refresh: () => this.refreshAll(),
      finish: (repos, notice) => this.finishGitAction(repos, notice),
      openDiff: (comparison, newTab) => this.diff.open(comparison, newTab),
      commit: (groups, message) => this.doCommit(false, false, new Set(groups.flatMap(group => group.files.map(file => file.id))), message),
      rollback: groups => this.rollback(groups),
      shelve: groups => this.shelve(groups),
      showStashTab: () => this.showStashTab(),
      showFileHistory: (repo, file) => this.showFileHistory(repo, file),
      resolve: repo => this.merge.showConflicts(repo),
      resolveFile: (repo, file) => this.merge.open(repo, file)
    });
    this.draft = this.changeLists.active.message;
    this.recent = context.workspaceState.get<string[]>('recentMessages', []);
    this.historyColumns = context.workspaceState.get<{ tree: number; detail: number }>('historyColumns');
    this.favorites = context.workspaceState.get<string[]>('favoriteBranches', []);
    this.recentCheckouts = context.workspaceState.get<RecentCheckout[]>('recentCheckouts', []);
    this.commitView = new View(context, 'commit', (kind, data) => this.receive(kind, data), kind => this.ready(kind));
    this.historyView = new View(context, 'history', (kind, data) => this.receive(kind, data), kind => this.ready(kind));
    /* IDEA's Git tool window button stays in reach once the tool window is hidden; the panel tab does not,
     * so the status bar carries the entry where the native provider item sits, left of the project name. */
    const gitEntry = vscode.window.createStatusBarItem('ideaHabits.log', vscode.StatusBarAlignment.Left, 91);
    gitEntry.name = 'Git 日志';
    gitEntry.text = '$(git-branch) Git';
    gitEntry.tooltip = '打开 / 收起底部 Git 日志';
    gitEntry.accessibilityInformation = { label: 'Git 日志，打开或收起底部 Git 日志面板' };
    gitEntry.command = 'ideaHabits.log';
    gitEntry.show();
    context.subscriptions.push(
      gitEntry,
      vscode.window.registerWebviewViewProvider('ideaHabits.changes', this.commitView, { webviewOptions: { retainContextWhenHidden: true } }),
      vscode.window.registerWebviewViewProvider('ideaHabits.history', this.historyView, { webviewOptions: { retainContextWhenHidden: true } }),
      api.onDidOpenRepository(repo => this.addRepo(repo)),
      api.onDidCloseRepository(repo => this.removeRepo(repo)),
      vscode.workspace.onDidChangeTextDocument(event => void this.trackBuffer(event.document)),
      vscode.workspace.onDidSaveTextDocument(document => this.scheduleSavedStatus(document)),
      vscode.workspace.onDidCloseTextDocument(document => this.scheduleSavedStatus(document)),
      vscode.workspace.registerTextDocumentContentProvider('idea-habits-empty', { provideTextDocumentContent: () => '' }),
      vscode.workspace.registerTextDocumentContentProvider(SHELF_SCHEME, { provideTextDocumentContent: uri => this.shelfContent(uri) }),
      vscode.commands.registerCommand('ideaHabits.open', () => vscode.commands.executeCommand('ideaHabits.changes.focus')),
      vscode.commands.registerCommand('ideaHabits.log', () => this.toggleHistory()),
      vscode.commands.registerCommand('ideaHabits.diff.goToSource', () => this.diff.goToSource()),
      vscode.commands.registerCommand('ideaHabits.diff.save', () => this.diff.save()),
      vscode.commands.registerCommand('ideaHabits.refresh', async () => { await this.refreshAll(); await this.loadHistory(true); }),
      vscode.commands.registerCommand('ideaHabits.resolveConflicts', () => this.guard(() => this.resolveConflicts())),
      vscode.commands.registerCommand('ideaHabits.layout', () => this.layout.apply()),
      vscode.commands.registerCommand('ideaHabits.restoreLayout', () => this.layout.restore()),
      vscode.commands.registerCommand('ideaHabits.rollback', () => this.guard(() => this.rollback(this.rowSelection.size ? this.fileGroups([...this.rowSelection]) : this.selectedChanges()))),
      vscode.commands.registerCommand('ideaHabits.updateProject', () => this.guard(() => this.updateProject())),
      vscode.commands.registerCommand('ideaHabits.fetch', () => this.guard(() => this.projectGitAction('fetch'))),
      vscode.commands.registerCommand('ideaHabits.push', () => this.guard(() => this.projectGitAction('push'))),
      vscode.commands.registerCommand('ideaHabits.branches', () => this.guard(() => this.projectGitAction('branches'))),
      ...(['newBranch', 'merge', 'rebase', 'remotes', 'newTag', 'stash'] as const).map(action =>
        vscode.commands.registerCommand(`ideaHabits.${action}`, () => this.guard(() => this.projectGitAction(action)))),
      vscode.commands.registerCommand('ideaHabits.showOutput', () => this.output.show()),
      ...['new', 'rename', 'delete', 'default', 'move'].map(action => vscode.commands.registerCommand(`ideaHabits.changeList.${action}`,
        (target?: Record<string, unknown>) => this.guard(() => this.changeListAction(action, target ?? {})))),
      vscode.commands.registerCommand('ideaHabits.gitFile.clone', () => this.busy ? undefined : vscode.commands.executeCommand('git.clone')),
      vscode.commands.registerCommand('ideaHabits.git.init', () => this.guard(() => this.initRepository())),
      vscode.commands.registerCommand('ideaHabits.git.applyPatch', () => this.guard(() => this.applyPatch(false))),
      vscode.commands.registerCommand('ideaHabits.git.applyPatchFromClipboard', () => this.guard(() => this.applyPatch(true))),
      vscode.commands.registerCommand('ideaHabits.commitView.diff', () => this.guard(async () => {
        const id = this.diffTarget();
        if (id) await this.openChange(id);
      })),
      vscode.commands.registerCommand('ideaHabits.commitView.amend', () => this.commitView.post({ type: 'toggleAmend' })),
      vscode.commands.registerCommand('ideaHabits.log.goToRef', () => this.guard(() => this.goToRef())),
      ...(['commit', 'shelf'] as const).map(tab => vscode.commands.registerCommand(`ideaHabits.commitView.${tab}`,
        () => this.commitView.post({ type: 'showTab', tab }))),
      vscode.commands.registerCommand('ideaHabits.commitView.stash', () => this.guard(() => this.showStashTab())),
      vscode.commands.registerCommand('ideaHabits.commitView.log', () => vscode.commands.executeCommand('ideaHabits.history.focus')),
      ...['directories', 'name', 'path', 'status', 'recycled'].map(option => vscode.commands.registerCommand(`ideaHabits.commitView.${option}`,
        () => this.commitView.post({ type: 'commitViewOption', option }))),
      ...(['add', 'ignore'] as const).map(action => vscode.commands.registerCommand(`ideaHabits.gitFile.${action}`,
        (target?: GitPathTarget) => this.guard(() => this.applyGitPathAction(action, target)))),
      ...FILE_ACTIONS.map(action => vscode.commands.registerCommand(`ideaHabits.gitFile.${action}`,
        (target?: GitPathTarget, selectedUris?: vscode.Uri[]) => this.guard(async () => {
          if (this.busy) throw new Error('已有 Git 操作正在进行，请等待完成。');
          if (target && !(target instanceof vscode.Uri)) {
            if (target.webview !== 'ideaHabits.changes') return;
            const ids = 'changeIds' in target ? target.changeIds : [target.changeId];
            await this.fileMenu.runMany(action, this.fileGroups(ids));
          } else if (selectedUris && selectedUris.length > 1) {
            const ids: string[] = [];
            for (const uri of selectedUris) {
              const { repo, file } = this.explorerFile(uri);
              const change = await this.git.changeAt(repo, file);
              if (change) ids.push(change.id);
            }
            if (ids.length !== selectedUris.length) throw new Error('批量文件操作请选择有本地改动的文件。');
            await this.fileMenu.runMany(action, this.fileGroups(ids));
          } else await this.explorerFileAction(action, target);
        }))),
      /* IDEA "Open In | Finder": one command per platform, so the menu names the file manager the IDE names. */
      ...(['revealFinder', 'revealExplorer'] as const).map(command => vscode.commands.registerCommand(`ideaHabits.gitFile.${command}`,
        (target?: GitPathTarget) => this.guard(() => this.revealChange(target))))
    );
    for (const repo of api.repositories) this.addRepo(repo);
  }

  private async guard(action: () => Promise<void>): Promise<void> {
    try { await action(); }
    catch (error) { await vscode.window.showErrorMessage(`IDEA Habits：${errorText(error)}`); }
  }

  private async operationChanged(repos: NativeRepository[]): Promise<void> {
    for (const repo of repos) {
      const id = repo.rootUri.toString();
      this.invalidateHistory(id);
      this.changeLists.sync(id, this.git.scmState(repo).changes, !this.operations.hasPending(id));
    }
    this.sendChanges();
    if (repos.length) void this.gitStatus.refresh(repos);
    this.historyView.post({ type: 'operations', operations: this.operations.snapshot, busy: this.busy });
    if (repos.length) await this.loadHistory();
  }

  private async pickRepositories(title: string): Promise<NativeRepository[]> {
    const repos = [...this.repos.values()];
    if (!repos.length) throw new Error('工作区没有 Git 仓库。');
    if (repos.length === 1) return repos;
    const picked = await vscode.window.showQuickPick(repos.map(repo => ({ label: repoName(repo), description: repo.state.HEAD?.name,
      detail: repo.rootUri.fsPath, picked: true, repo })), { title, canPickMany: true, placeHolder: '选择本次操作的仓库' });
    return picked?.map(item => item.repo) ?? [];
  }

  /* IDEA "Resolve Conflicts…": the Conflicts dialog of the repository that owns the conflicts. */
  private async resolveConflicts(): Promise<void> {
    const repos = [...this.repos.values()].filter(repo => repo.state.mergeChanges.length);
    if (!repos.length) {
      void vscode.window.showInformationMessage('没有需要解决的冲突。');
      return;
    }
    const picked = repos.length === 1 ? { repo: repos[0] } : await vscode.window.showQuickPick(
      repos.map(repo => ({ label: repoName(repo), description: repo.state.HEAD?.name, repo })), { title: '解决冲突', placeHolder: '选择仓库' });
    if (picked) await this.merge.showConflicts(picked.repo);
  }

  private async statusAction(action: GitStatusAction, repos: NativeRepository[]): Promise<void> {
    if (!repos.length) return;
    if (action === 'refresh') {
      await Promise.all(repos.map(repo => this.refreshRepo(repo)));
      await this.gitStatus.refresh(repos);
      for (const repo of repos) this.invalidateHistory(repo.rootUri.toString());
      await this.loadHistory(true);
    } else if (action === 'update') await this.updateProject(repos);
    else if (action === 'changes') await vscode.commands.executeCommand('ideaHabits.changes.focus');
    else await this.projectGitAction(action, repos);
  }

  private async projectGitAction(action: 'fetch' | 'push' | 'branches' | 'newBranch' | 'merge' | 'rebase' | 'remotes' | 'newTag' | 'stash', repos?: NativeRepository[]): Promise<void> {
    if (this.busy) throw new Error('已有 Git 操作正在进行。');
    const titles = { fetch: '获取远端更新', push: '推送', branches: '检出分支', newBranch: '新建分支', merge: '合并分支', rebase: '变基当前分支',
      remotes: '管理远程', newTag: '新建标签', stash: '贮藏本地修改' };
    const selected = repos ?? await this.pickRepositories(titles[action]);
    if (!selected.length) return;
    if (action === 'fetch') await this.finishGitAction(selected, await this.operations.fetch(selected));
    else if (action === 'push') {
      const refs: RefRepo[] = [];
      for (const repo of selected) {
        const branch = (await this.git.branches(repo)).find(branch => branch.current);
        if (!branch) throw new Error(`${repoName(repo)} 处于分离 HEAD，请先创建分支。`);
        refs.push({ repo, branch });
      }
      await this.pushView.show(refs);
    } else if (action === 'newBranch') await this.finishGitAction(selected, await this.actions.createBranch(selected));
    else if (action === 'stash') {
      const groups = this.selectedChanges('all').filter(group => selected.includes(group.repo));
      if (!groups.length) throw new Error('所选仓库没有可贮藏的本地修改。');
      await this.fileMenu.runMany('stash', groups);
    } else for (const repo of selected) await this.fileMenu.run(action, repo, '');
  }

  private fileGroups(ids: string[]): ChangeGroup[] {
    const groups = new Map<NativeRepository, Change[]>();
    for (const id of new Set(ids)) {
      const { repo, change } = this.findChange(id);
      const files = groups.get(repo) ?? []; files.push(change); groups.set(repo, files);
    }
    return [...groups].map(([repo, files]) => ({ repo, files }));
  }

  private async changeListAction(action: string, data: Record<string, unknown>): Promise<void> {
    if (this.busy) return;
    const id = typeof data.listId === 'string' ? data.listId : this.changeLists.state.activeId;
    if (action === 'activate') {
      await this.changeLists.message(this.draft);
      await this.changeLists.activate(id); this.draft = this.changeLists.active.message;
    } else if (action === 'new' || action === 'rename') {
      const value = await vscode.window.showInputBox({ title: action === 'new' ? '新建变更列表' : '重命名变更列表',
        value: action === 'rename' ? this.changeLists.get(id).name : '',
        validateInput: value => { try { this.changeLists.checkName(value, action === 'rename' ? id : undefined); return undefined; } catch (error) { return errorText(error); } } });
      if (value === undefined) return;
      if (action === 'new') await this.changeLists.create(value); else await this.changeLists.rename(id, value);
    } else if (action === 'default') await this.changeLists.setDefault(id, this.viewStates().flatMap(repo => repo.changes));
    else if (action === 'delete') {
      const list = this.changeLists.get(id);
      if (await vscode.window.showWarningMessage(`删除变更列表“${list.name}”？`, { modal: true,
        detail: '文件修改会移到默认变更列表，不会丢弃。' }, '删除') !== '删除') return;
      await this.changeLists.remove(id); this.draft = this.changeLists.active.message;
    } else if (action === 'move') {
      const ids = Array.isArray(data.changeIds) ? data.changeIds.filter((id): id is string => typeof id === 'string') :
        [...(this.rowSelection.size ? this.rowSelection : this.selected)];
      const groups = this.fileGroups(ids);
      const picked = await vscode.window.showQuickPick(this.changeLists.state.lists.map(list => ({ label: list.name, id: list.id })),
        { title: '移动到变更列表', placeHolder: `选中的 ${ids.length} 个文件` });
      if (!picked) return;
      await this.operations.each('移动文件到变更列表', groups.map(group => group.repo), async repo => {
        const untracked = groups.find(group => group.repo === repo)!.files.filter(file => file.untracked);
        if (untracked.length) await this.git.add(repo, untracked);
        return '文件已准备就绪';
      });
      await this.changeLists.move(groups.flatMap(group => group.files), picked.id);
      await this.refreshAll();
    }
    this.sendChanges();
  }

  /* The context-menu commands receive the file URI (Explorer) or fall back to the active editor. */
  private explorerFile(uri?: vscode.Uri): { repo: NativeRepository; file: string } {
    const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    if (!target) throw new Error('请先选择一个文件。');
    const repo = this.api.getRepository(target);
    if (!repo) throw new Error('这个文件不在 Git 仓库中。');
    const file = path.relative(repo.rootUri.fsPath, target.fsPath).split(path.sep).join('/');
    return { repo, file };
  }

  private async explorerFileAction(action: FileAction, uri?: vscode.Uri): Promise<void> {
    const { repo, file } = this.explorerFile(uri);
    const change = this.viewStates().find(state => state.id === repo.rootUri.toString())?.changes.find(item => item.path === file);
    await this.fileMenu.run(action, repo, file, change);
  }

  /* The working file of a change in the Commit tool window; the menu offers this for one file at a time. */
  private async revealChange(target?: GitPathTarget): Promise<void> {
    if (!target || target instanceof vscode.Uri || target.webview !== 'ideaHabits.changes') return;
    const ids = 'changeIds' in target ? target.changeIds : [target.changeId];
    const { repo, change } = this.findChange(ids[0]);
    await this.reveal(this.git.fileUri(repo, change.path));
  }

  /* IDEA "Show Diff" (⌘D) in the Commit tool window: the highlighted file, else the first included one. */
  private diffTarget(): string | undefined {
    return [...(this.rowSelection.size ? this.rowSelection : this.selected)][0];
  }

  /* IDEA "Create Git Repository": the built-in Git extension picks the folder (when there are several) and opens
   * the repository it created, which then shows up here like any other. */
  private async initRepository(): Promise<void> {
    await vscode.commands.executeCommand('git.init', (vscode.workspace.workspaceFolders?.length ?? 0) === 1);
    await this.refreshAll();
  }

  /* IDEA "Apply Patch": from a patch file, or from the clipboard, onto the working tree of the chosen repositories. */
  private async applyPatch(fromClipboard: boolean): Promise<void> {
    if (this.busy) throw new Error('已有 Git 操作正在进行。');
    const patch = fromClipboard ? await vscode.env.clipboard.readText() : await this.readPatchFile();
    if (!patch.trim()) { await vscode.window.showInformationMessage(fromClipboard ? '剪贴板中没有补丁。' : '补丁文件是空的。'); return; }
    const repos = await this.pickRepositories('应用补丁');
    if (repos.length) await this.finishGitAction(repos, await this.operations.applyPatch(repos, patch));
  }

  private async readPatchFile(): Promise<string> {
    const [uri] = await vscode.window.showOpenDialog({ title: '应用补丁', canSelectMany: false, filters: { Patch: ['patch', 'diff'] } }) ?? [];
    return uri ? Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8') : '';
  }

  /* Finder has nothing to select for a path that is not on disk: a file deleted from the working tree
   * reveals its folder. The files of a remote workspace live on the other machine and cannot be revealed. */
  private async reveal(uri: vscode.Uri): Promise<void> {
    if (vscode.env.remoteName && !vscode.env.remoteName.startsWith('wsl')) {
      throw new Error('文件在远程主机上，无法在本机的文件管理器中显示。');
    }
    await vscode.commands.executeCommand('revealFileInOS', await this.onDisk(uri) ? uri : vscode.Uri.file(path.dirname(uri.fsPath)));
  }

  private async onDisk(uri: vscode.Uri): Promise<boolean> {
    try { await vscode.workspace.fs.stat(uri); return true; }
    catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') return false;
      throw error;
    }
  }

  private async applyGitPathAction(action: 'add' | 'ignore', target?: GitPathTarget): Promise<void> {
    if (this.busy) return;
    let groups: { repo: NativeRepository; files: Pick<Change, 'path'>[] }[];
    if (target && !(target instanceof vscode.Uri)) {
      if (target.webview !== 'ideaHabits.changes') return;
      const ids = 'changeIds' in target ? target.changeIds : [target.changeId];
      const selection = this.fileGroups(ids);
      if (selection.some(group => group.files.some(file => file.conflict))) throw new Error('请先解决所选文件的冲突。');
      groups = selection;
      if (!groups.length) throw new Error('所选文件已变化，请重新选择。');
    } else {
      const { repo, file } = this.explorerFile(target);
      groups = [{ repo, files: [{ path: file }] }];
    }
    this.busy = true;
    this.sendChanges();
    let updated = 0;
    const failures: string[] = [];
    try {
      for (const { repo, files } of groups) {
        try {
          updated += action === 'add' ? await this.git.add(repo, files) : await addToGitignore(repo, files.map(file => file.path));
          await this.refreshRepo(repo);
        } catch (error) { failures.push(`${repoName(repo)}：${errorText(error)}`); }
      }
    } finally {
      this.busy = false;
      this.pruneSelection();
      this.sendChanges();
    }
    const result = action === 'add' ? `已暂存 ${updated} 个文件的改动` : `已向 .gitignore 添加 ${updated} 条规则`;
    if (failures.length) throw new Error([result, ...failures].join('\n'));
    const unchanged = action === 'add' ? '所选文件没有待暂存的改动。' : '所选路径已在 .gitignore 中。';
    void vscode.window.showInformationMessage(updated ? result : unchanged);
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
    const updateOperation = () => void this.operations.refreshState(repo).then(() => {
      this.sendChanges();
      this.historyView.post({ type: 'operations', operations: this.operations.snapshot, busy: this.busy });
    }, error => this.output.appendLine(errorText(error)));
    const listeners = [repo.state.onDidChange(() => {
      this.acceptState(this.git.scmState(repo)); updateOperation(); void this.gitStatus.refresh([repo]);
    })];
    const subscription = new vscode.Disposable(() => listeners.forEach(listener => listener.dispose()));
    this.subscriptions.set(id, subscription);
    this.acceptState(this.git.scmState(repo));
    void this.gitStatus.refresh([repo]);
    updateOperation();
    for (const document of vscode.workspace.textDocuments) {
      if (document.isDirty && this.api.getRepository(document.uri)?.rootUri.toString() === id) void this.trackBuffer(document);
    }
    void this.git.run(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).then(directory => {
      if (this.subscriptions.get(id) !== subscription || this.disposed) return;
      const commonDir = directory.trimEnd();
      const stashLog = path.join(commonDir, 'logs', 'refs', 'stash');
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(commonDir), '{config,packed-refs,refs/**,logs/refs/stash}'));
      const invalidate = (uri: vscode.Uri) => {
        if (uri.fsPath === stashLog) { this.commitView.post({ type: 'stashChanged' }); return; }
        this.invalidateHistory(id);
        void this.gitStatus.refresh([repo]);
        if (!this.historyRepo || this.historyRepo === id) this.queueHistory();
      };
      listeners.push(watcher, watcher.onDidChange(invalidate), watcher.onDidCreate(invalidate), watcher.onDidDelete(invalidate));
    }, error => this.output.appendLine(errorText(error)));
    void this.git.run(repo, ['rev-parse', '--absolute-git-dir']).then(directory => {
      if (this.subscriptions.get(id) !== subscription || this.disposed) return;
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(directory.trimEnd()),
        '{MERGE_HEAD,CHERRY_PICK_HEAD,REVERT_HEAD,rebase-merge/**,rebase-apply/**,sequencer/**}'));
      listeners.push(watcher, watcher.onDidChange(updateOperation), watcher.onDidCreate(updateOperation), watcher.onDidDelete(updateOperation));
    }, error => this.output.appendLine(errorText(error)));
  }

  private removeRepo(repo: NativeRepository): void {
    const id = repo.rootUri.toString();
    for (const [document, edit] of this.bufferedEdits) {
      if (edit.repoId === id) this.bufferedEdits.delete(document);
    }
    clearTimeout(this.saveRefreshTimers.get(id));
    this.saveRefreshTimers.delete(id);
    this.subscriptions.get(id)?.dispose();
    this.subscriptions.delete(id);
    this.repos.delete(id);
    this.states.delete(id);
    this.branchLists.delete(id);
    this.logPages.delete(id);
    this.authorLists.delete(id);
    this.operations.remove(repo);
    this.gitStatus.remove(repo);
    if (this.historyRepo === id) { this.historyRepo = ''; }
    this.pruneSelection();
    this.sendChanges();
    this.queueHistory();
  }

  private async trackBuffer(document: vscode.TextDocument): Promise<void> {
    if (document.uri.scheme !== 'file') return;
    if (!document.isDirty) return this.scheduleSavedStatus(document);
    const previous = this.bufferedEdits.get(document);
    if (previous) {
      previous.savedVersion = undefined;
      return;
    }
    const repo = this.api.getRepository(document.uri);
    if (!repo || !this.repos.has(repo.rootUri.toString())) return;
    const repoId = repo.rootUri.toString();
    const file = path.relative(repo.rootUri.fsPath, document.uri.fsPath).split(path.sep).join('/');
    const id = JSON.stringify([repoId, file]);
    const edit: BufferedEdit = { repoId };
    this.bufferedEdits.set(document, edit);
    const diskChange = this.states.get(repoId)?.changes.find(change => change.id === id);
    if (diskChange && diskChange.status !== 'M') return;
    if (!diskChange && !await this.git.inHead(repo, file)) return;
    if (this.bufferedEdits.get(document) !== edit) return;
    edit.change = { id, repoId, path: file, status: 'M', index: ' ', working: 'M', conflict: false, untracked: false };
    if (!this.states.get(repoId)?.changes.some(change => change.id === id)) this.sendChanges();
  }

  private scheduleSavedStatus(document: vscode.TextDocument): void {
    const edit = this.bufferedEdits.get(document);
    if (!edit || edit.savedVersion === document.version || (document.isDirty && !document.isClosed)) return;
    edit.savedVersion = document.version;
    const repo = this.repos.get(edit.repoId)!;
    clearTimeout(this.saveRefreshTimers.get(edit.repoId));
    this.saveRefreshTimers.set(edit.repoId, setTimeout(() => {
      void this.refreshRepo(repo).catch(error => this.output.appendLine(`Git 状态刷新失败 · ${errorText(error)}`));
    }, 150));
  }

  private async refreshRepo(repo: NativeRepository): Promise<void> {
    const id = repo.rootUri.toString();
    clearTimeout(this.saveRefreshTimers.get(id));
    this.saveRefreshTimers.delete(id);
    const saved = [...this.bufferedEdits].filter(([, edit]) => edit.repoId === id && edit.savedVersion !== undefined)
      .map(([document, edit]) => ({ document, edit, version: edit.savedVersion }));
    await repo.status();
    this.changeLists.sync(id, this.git.scmState(repo).changes, !this.busy && !this.operations.hasPending(id));
    if (!saved.length || this.disposed || this.repos.get(id) !== repo) return;
    const state = this.git.scmState(repo);
    const diskIds = new Set(state.changes.map(change => change.id));
    let removed = false;
    for (const { document, edit, version } of saved) {
      if (this.bufferedEdits.get(document) !== edit || edit.savedVersion !== version) continue;
      this.bufferedEdits.delete(document);
      if (edit.change && !diskIds.has(edit.change.id)) removed = true;
    }
    this.acceptState(state, removed);
  }

  private acceptState(state: RepoState, removedBuffer = false): void {
    if (this.disposed || !this.repos.has(state.id)) return;
    const previous = this.states.get(state.id);
    if (!previous || previous.head !== state.head || previous.branch !== state.branch) {
      this.invalidateHistory(state.id);
      this.queueHistory();
    } else if (!removedBuffer && JSON.stringify(previous.changes) === JSON.stringify(state.changes)) return;
    this.states.set(state.id, state);
    this.changeLists.sync(state.id, state.changes, !this.operations.busy && !this.operations.hasPending(state.id));
    this.pruneSelection();
    this.sendChanges();
  }

  private invalidateHistory(id: string): void { this.branchLists.delete(id); this.logPages.delete(id); this.authorLists.delete(id); }

  private async refreshAll(): Promise<void> {
    const repos = [...this.repos.values()];
    await Promise.all(repos.map(repo => this.refreshRepo(repo)));
    await this.gitStatus.refresh(repos);
  }

  private viewStates(): RepoState[] {
    return [...this.states.values()].map(state => {
      const files = new Map(state.changes.map(change => [change.id, change]));
      for (const { change } of this.bufferedEdits.values()) {
        if (change?.repoId === state.id && !files.has(change.id)) files.set(change.id, change);
      }
      return { ...state, changes: [...files.values()].map(file => ({ ...file, changelistId: this.changeLists.listOf(file) })) };
    });
  }

  private pruneSelection(): void {
    const valid = new Set(this.viewStates().flatMap(repo => repo.changes.map(change => change.id)));
    if (!this.busy) for (const id of this.selected) if (!valid.has(id)) { this.selected.delete(id); this.partials.delete(id); }
    for (const id of this.rowSelection) if (!valid.has(id)) this.rowSelection.delete(id);
  }

  private sendChanges(): void {
    const states = this.viewStates();
    this.diff.updateSelection();
    this.pushView.updateState();
    this.gitStatus.update(states, this.busy, this.operations.snapshot);
    void vscode.commands.executeCommand('setContext', 'commitBusy', this.busy);
    void vscode.commands.executeCommand('setContext', 'commitNoRepository', states.length === 0);
    this.commitView.post({
      type: 'changes', repos: states, selected: [...this.selected], partial: [...this.partials.keys()],
      draft: this.draft, recent: this.recent, busy: this.busy, notice: this.notice,
      changeLists: this.changeLists.state.lists, activeList: this.changeLists.state.activeId, defaultList: this.changeLists.state.defaultId,
      operations: this.operations.snapshot, noRepository: this.repos.size === 0,
      discovering: this.states.size < this.repos.size
    });
  }

  private selectFiles(ids: unknown[], selected: boolean): void {
    if (this.busy) return;
    for (const id of ids) {
      const { change } = this.findChange(id);
      if (change.conflict) continue;
      this.partials.delete(change.id);
      if (selected) this.selected.add(change.id); else this.selected.delete(change.id);
    }
    this.sendChanges();
  }

  private async ready(kind: ViewKind): Promise<void> {
    log(`webview ready: ${kind}`);
    /* Our own view lives in the Source Control container: whenever it is shown, that container is the active one,
     * which is the only moment the native views can be hidden. */
    if (kind === 'commit') { this.sendChanges(); this.layout.hideNative(); }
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

  private async loadHistory(force = false): Promise<void> {
    if (!this.historyView.view?.visible) return;
    const request = ++this.historyRequest;
    this.logCancellation?.cancel(); this.logCancellation?.dispose();
    const cancellation = this.logCancellation = new vscode.CancellationTokenSource();
    const { historyRef: ref, historyPath: file, historyLimit: limit } = this;
    const filter = { ...this.historyFilter };
    this.historyView.describe('Log', this.historyPath ? `${this.scopeLabel()} · ${path.basename(this.historyPath)}` : this.scopeLabel());
    this.historyView.post({ type: 'historyBusy', busy: true });
    try {
      const repos = [...this.repos.entries()].filter(([id]) => !this.historyRepo || id === this.historyRepo);
      const sources = repos.map(([id, repo]) => {
        if (force) this.invalidateHistory(id);
        let source = this.branchLists.get(id);
        if (!source) {
          source = this.git.branches(repo);
          this.branchLists.set(id, source);
          void source.catch(() => { if (this.branchLists.get(id) === source) this.branchLists.delete(id); });
        }
        return source;
      });
      const perRepo = await Promise.all(repos.map(async ([id, repo], index) => {
        const branches = await sources[index];
        if (request !== this.historyRequest) return { commits: [], hasMore: false, branches, authors: [] };
        const inScope = !ref || ref === ALL_BRANCHES || isHash(ref) || branches.some(branch => branch.ref === ref);
        if (!inScope) return { commits: [], hasMore: false, branches, authors: [] };
        const authors = this.authorLists.get(id) ?? new Map<string, Promise<string[]>>();
        this.authorLists.set(id, authors);
        const authorKey = JSON.stringify([ref, file]);
        let authorSource = authors.get(authorKey);
        if (!authorSource) {
          authorSource = this.git.authors(repo, ref, file ? [file] : undefined);
          authors.set(authorKey, authorSource);
          void authorSource.catch(() => authors.delete(authorKey));
        }
        const pages = this.logPages.get(id) ?? new Map<string, Commit[]>();
        this.logPages.set(id, pages);
        const key = JSON.stringify([ref, file, limit, filter]);
        let page = pages.get(key);
        if (!page) {
          page = await this.git.log(repo, ref, limit + 1, file ? [file] : undefined, filter, cancellation.token, undefined, !!file);
          if (pages.size >= 12) pages.delete(pages.keys().next().value!);
          pages.set(key, page);
        }
        return { commits: page.slice(0, limit), hasMore: page.length > limit, branches, authors: await authorSource };
      }));
      if (request !== this.historyRequest || this.disposed) return;
      this.commits = mergeLogs(perRepo.map(repo => repo.commits));
      this.branches = perRepo.flatMap(repo => repo.branches);
      if (!this.commits.some(commit => commit.key === this.historyDetail?.key)) this.historyDetail = undefined;
      this.compare = undefined;
      const changed = !this.sentBranches || sources.length !== this.sentBranches.length || sources.some((source, index) => source !== this.sentBranches![index]);
      this.sentBranches = sources;
      this.historyView.post({
        type: 'history', commits: this.commits, ...(changed ? { branches: this.branches } : {}),
        repos: [...this.states.values()].map(({ id, name, branch }) => ({ id, name, branch })),
        repoId: this.historyRepo, ref: this.historyRef, path: this.historyPath, hasMore: perRepo.some(group => group.hasMore), columns: this.historyColumns,
        favorites: this.favorites, recent: this.recentCheckouts, noRepository: this.repos.size === 0,
        filter, authors: [...new Set(perRepo.flatMap(group => group.authors))].sort(), operations: this.operations.snapshot, operationBusy: this.busy
      });
    } catch (error) {
      if (request === this.historyRequest && !(error instanceof vscode.CancellationError)) this.historyView.post({ type: 'historyError', message: errorText(error) });
    } finally {
      if (request === this.historyRequest) this.historyView.post({ type: 'historyBusy', busy: false });
    }
  }

  private scopeLabel(): string {
    if (this.historyRef === ALL_BRANCHES) return '所有分支';
    if (this.historyRef) return isHash(this.historyRef) ? this.historyRef.slice(0, 8) : this.historyRef.replace(/^refs\/(heads|remotes|tags)\//, '');
    const names = new Set([...this.states.values()]
      .filter(repo => !this.historyRepo || repo.id === this.historyRepo)
      .map(repo => repo.branch.replace(/^分离 HEAD .*$/, 'HEAD')));
    return names.size === 1 ? [...names][0] : 'HEAD';
  }

  /* IDEA's branch popup list: HEAD, all branches, then every branch, remote branch and tag of the repositories in
   * scope grouped by ref; `description` names the repositories holding the ref. */
  private refItems(): RefPick[] {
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
    const items: RefPick[] = [
      { label: '$(target) HEAD（当前分支）', description: head.length > 1 ? `${head.length} 个仓库` : head[0], ref: '' },
      { label: '$(git-branch) 所有分支', description: '包含所有仓库的本地、远程分支与标签', ref: ALL_BRANCHES }
    ];
    const order: Branch['kind'][] = ['local', 'remote', 'tag'];
    const icons = { local: '$(git-branch)', remote: '$(cloud)', tag: '$(tag)' };
    const labels = { local: '本地分支', remote: '远程分支', tag: '标签' };
    for (const kind of order) {
      const rank = (ref: string, current: boolean) => {
        if (/^refs\/heads\/(master|main)$/.test(ref)) return 0;
        if (current) return 1;
        const name = ref.replace(/^refs\/(heads|remotes|tags)\//, '');
        return this.favorites.includes(`${kind}:${name}`) ? 2 : 3;
      };
      const entries = [...grouped.entries()].filter(([, entry]) => entry.kind === kind).sort(([left, leftEntry], [right, rightEntry]) =>
        rank(left, leftEntry.current) - rank(right, rightEntry.current) || left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true }));
      if (!entries.length) continue;
      items.push({ label: labels[kind], kind: vscode.QuickPickItemKind.Separator } as RefPick);
      for (const [ref, entry] of entries) {
        const name = ref.replace(/^refs\/(heads|remotes|tags)\//, '');
        items.push({
          label: `${entry.current || /^refs\/heads\/(master|main)$/.test(ref) ? '$(tag)' : icons[kind]} ${name}${entry.current ? '  (当前)' : ''}`,
          description: entry.repos.join('、'), ref
        });
      }
    }
    return items;
  }

  /* IDEA's "Branch: <name>" filter chip: pick any branch of any repository from one list. */
  private async pickBranch(): Promise<void> {
    const picked = await vscode.window.showQuickPick(this.refItems(), {
      title: 'Git 日志 · 选择分支', matchOnDescription: true, placeHolder: '选择要查看日志的分支'
    });
    if (!picked || picked.kind === vscode.QuickPickItemKind.Separator) return;
    this.historyRef = picked.ref ?? '';
    this.historyLimit = HISTORY_PAGE_SIZE;
    await this.loadHistory();
  }

  /* The log continues from `ref` (a branch, tag or hash) in the repository that has it; `hash` is then selected. */
  private async showAt(repoId: string, ref: string, hash: string): Promise<void> {
    this.historyRepo = repoId;
    this.historyPath = '';
    this.historyRef = ref;
    this.historyLimit = HISTORY_PAGE_SIZE;
    await this.loadHistory();
    this.historyView.post({ type: 'focusCommit', key: JSON.stringify([repoId, hash]) });
  }

  /* IDEA "Go To Hash/Branch/Tag" (⌘F in the log): the log continues from the commit a name or a hash points to.
   * Text that matches no listed ref is read as a hash or revision in each repository in scope. */
  private async goToRef(): Promise<void> {
    const repos = this.scopedRepos();
    if (!repos.length) return;
    const picker = vscode.window.createQuickPick<RefPick>();
    picker.title = 'Git 日志 · 转到哈希/分支/标签';
    picker.placeholder = '输入哈希、分支或标签名称';
    picker.matchOnDescription = true;
    picker.items = this.refItems();
    const chosen = await new Promise<RefPick | string | undefined>(resolve => {
      const listeners = [picker.onDidAccept(() => resolve(picker.activeItems[0] || picker.value.trim() || undefined)),
        picker.onDidHide(() => resolve(undefined))];
      picker.onDidHide(() => listeners.forEach(listener => listener.dispose()));
      picker.show();
    });
    picker.dispose();
    if (chosen === undefined) return;
    if (typeof chosen === 'string') {
      for (const repo of repos) {
        const hash = await this.git.resolveRevision(repo, chosen).catch(() => undefined);
        if (hash) { await this.showAt(repo.rootUri.toString(), hash, hash); return; }
      }
      throw new Error(`没有找到提交或引用：${chosen}`);
    }
    if (chosen.ref === undefined) return;
    /* A ref the repositories in scope do not have is looked up in the others. */
    const branch = this.branches.find(item => item.ref === chosen.ref && (!this.historyRepo || item.repoId === this.historyRepo)) ??
      this.branches.find(item => item.ref === chosen.ref);
    if (branch) await this.showAt(branch.repoId, chosen.ref, branch.commit);
    else { this.historyRef = chosen.ref; this.historyLimit = HISTORY_PAGE_SIZE; await this.loadHistory(); }
  }

  /* IDEA "Compare with current branch": per repository, the files the branch adds since it diverged. */
  private async compareWithCurrent(refs: RefRepo[], working = false): Promise<void> {
    const groups: CompareGroup[] = [];
    for (const { repo, branch } of refs) {
      const current = repo.state.HEAD?.name;
      if (!current && !working) continue;
      if (working) await this.git.saveRepository(repo);
      const diff = working ? { left: branch.ref, right: '', files: await this.git.changesWithWorkingTree(repo, branch.ref) } :
        await this.git.changesBetween(repo, 'HEAD', branch.ref);
      groups.push({
        repoId: repo.rootUri.toString(), repoName: path.basename(repo.rootUri.fsPath), base: working ? branch.name : current!,
        target: working ? '工作区' : branch.name, working, ...diff
      });
    }
    if (!groups.length) throw new Error('仓库处于分离 HEAD，没有可比较的当前分支。');
    this.showComparison(`${refs[0].branch.name} ↔ ${working ? '工作区' : '当前分支'}`, groups);
  }

  private showComparison(title: string, groups: CompareGroup[]): void {
    this.compare = { title, groups };
    ++this.detailRequest;
    this.historyDetail = undefined;
    this.historyView.post({ type: 'compare', ...this.compare });
  }

  /* IDEA "Compare with Local" and "Show Repository at Revision": the selected commit against the working copy,
   * the latter listing the whole repository with the files that differ marked. */
  private async compareRevisionWithWorkingTree(commit: Commit, repo: NativeRepository, wholeRepository: boolean): Promise<void> {
    await this.git.saveRepository(repo);
    const id = commit.hash.slice(0, 7);
    const changed = await this.git.changesWithWorkingTree(repo, commit.hash);
    const files = wholeRepository ? await this.git.revisionFiles(repo, commit.hash, changed) : changed;
    this.showComparison(wholeRepository ? `${id} 的仓库 · ${files.length} 个文件` : `${id} ↔ 本地`, [{
      repoId: commit.repoId, repoName: commit.repoName, base: id, target: '本地', left: commit.hash, right: '', working: true, browse: wholeRepository, files
    }]);
  }

  /* A file listed in the log's details: of the selected commit, where the left side is the parent revision, or
   * of a branch comparison, where it is the compared branch and `right` is undefined for the working tree.
   * `file` is the file as of that revision (its name before a rename, in the file history); `local` is the working
   * file it is compared with, the one whose history is shown. */
  private historyFile(id: unknown): { repo: NativeRepository; file: HistoryFile; base: string; right?: string; title: string; localTitle: string;
    local: string; source: vscode.Uri } {
    if (typeof id !== 'string') throw new Error('请选择一个文件。');
    const detail = this.historyDetail;
    const commit = this.commits.find(item => item.key === detail?.key);
    const repo = commit && this.repos.get(commit.repoId);
    const committed = detail?.files.find(item => item.id === id);
    if (detail && commit && repo && committed) {
      const hash = commit.hash.slice(0, 7);
      const local = this.historyPath || committed.path;
      const name = path.basename(local);
      return { repo, file: committed, base: detail.parent, right: commit.hash, title: `${name} · ${hash}`,
        localTitle: `${name} · 提交 ${hash} 之前 ↔ 本地`, local, source: this.git.fileUri(repo, local) };
    }
    for (const group of this.compare?.groups || []) {
      const file = group.files.find(item => item.id === id);
      const owner = this.repos.get(group.repoId);
      if (!file || !owner) continue;
      return { repo: owner, file, base: group.left, right: group.working ? undefined : group.right,
        title: `${path.basename(file.path)} · ${group.repoName}（${group.base} ↔ ${group.target}）`,
        localTitle: `${path.basename(file.path)} · ${group.base} ↔ 本地`, local: file.path, source: this.git.fileUri(owner, file.path) };
    }
    throw new Error('文件列表已变化，请重新选择。');
  }

  /* The file as it was in `base`; an addition, or the root commit, has nothing on the left. */
  private baseVersion(repo: NativeRepository, file: HistoryFile, base: string): vscode.Uri {
    return file.status === 'A' || !base ? emptyUri(file.path) : this.api.toGitUri(this.git.fileUri(repo, file.oldPath || file.path), base);
  }

  private async openCompareFile(id: unknown): Promise<void> {
    const { repo, file, base, right, title, source } = this.historyFile(id);
    await this.diff.open({ left: this.baseVersion(repo, file, base),
      /* Without a revision on the right the comparison is with the working file, when it still exists. */
      right: !right ? await this.onDisk(source) ? source : emptyUri(file.path)
        : file.status === 'D' ? emptyUri(file.path) : this.api.toGitUri(this.git.fileUri(repo, file.path), right),
      source, title });
  }

  /* IDEA "Show Diff with Local" from the log's changes browser: the base revision against the working file. */
  private async compareHistoryFileWithLocal(id: unknown): Promise<void> {
    const { repo, file, base, localTitle, source } = this.historyFile(id);
    await this.diff.open({ left: this.baseVersion(repo, file, base), right: await this.onDisk(source) ? source : emptyUri(file.path), source, title: localTitle });
  }

  private async openHistorySource(id: unknown): Promise<void> {
    const { local, source } = this.historyFile(id);
    if (!await this.onDisk(source)) { void vscode.window.showInformationMessage(`${path.basename(local)} 在工作区中不存在。`); return; }
    await vscode.commands.executeCommand('vscode.open', source, { preview: false });
  }

  private async revealHistoryFile(id: unknown): Promise<void> {
    const { source } = this.historyFile(id);
    await this.reveal(source);
  }

  /* IDEA "Show History for Revision": the file's history up to the selected commit, or up to the tip of a
   * compared branch. */
  private async showRevisionHistory(id: unknown): Promise<void> {
    const { repo, file, right } = this.historyFile(id);
    if (right) await this.showFileHistory(repo, file.path, right);
  }

  /* IDEA "Open Repository Version" and "Annotate Revision": the file of that revision, read-only; the annotation
   * is the blame decoration VS Code draws for a `git:` document up to its revision. */
  private async showRevisionFile(id: unknown, annotate: boolean): Promise<void> {
    const { repo, file, right } = this.historyFile(id);
    if (!right || file.status === 'D') { await vscode.window.showInformationMessage(`${path.basename(file.path)} 在这个提交中不存在。`); return; }
    const document = await vscode.workspace.openTextDocument(this.api.toGitUri(this.git.fileUri(repo, file.path), right));
    await vscode.window.showTextDocument(document, { preview: false });
    if (annotate) await vscode.commands.executeCommand('git.blame.toggleEditorDecoration');
  }

  /* IDEA "Apply Selected Changes" / "Revert Selected Changes": this file's change of the commit, applied to the
   * working tree or undone there. `git apply` changes nothing unless the whole change fits. */
  private async applyRevisionFile(id: unknown, reverse: boolean): Promise<void> {
    const { repo, file, base, right, local } = this.historyFile(id);
    if (!right) throw new Error('与工作区的比较没有可应用的提交。');
    const action = reverse ? '还原所选更改' : '应用所选更改';
    await this.finishGitAction([repo], await this.operations.each(action, [repo], async repo => {
      await this.operations.ready(repo);
      const paths = [...new Set([file.oldPath, file.path, local])].filter((path): path is string => !!path);
      await this.git.saveChanges(repo, paths.map(path => ({ path })));
      const patch = await this.git.between(repo, base, right, [file]);
      await this.git.run(repo, ['apply', ...(reverse ? ['--reverse'] : []), '--whitespace=nowarn', '-'], patch, false);
      return `已${reverse ? '还原' : '应用'} ${file.path}`;
    }));
  }

  /* IDEA "Get": the selected revision of the file replaces the working copy. */
  private async getRevisionFile(id: unknown): Promise<void> {
    const { repo, file, right, local, source } = this.historyFile(id);
    if (!right || file.status === 'D') { await vscode.window.showInformationMessage(`${path.basename(file.path)} 在这个提交中不存在。`); return; }
    const short = right.slice(0, 7);
    if (await vscode.window.showWarningMessage(`用提交 ${short} 的版本替换本地文件？`, { modal: true,
      detail: `${repoName(repo)}\n${local}\n本地未提交的修改将丢失。` }, '获取') !== '获取') return;
    await this.finishGitAction([repo], await this.operations.each('获取文件版本', [repo], async repo => {
      await this.operations.ready(repo);
      await this.git.saveChanges(repo, [{ path: local }]);
      await vscode.workspace.fs.writeFile(source, await this.git.content(repo, right, file.path));
      return `已获取 ${path.basename(local)}`;
    }));
  }

  /* IDEA "Create Patch from Changes" in the log: the right-clicked file, or every file of the selected commit. */
  private async revisionPatch(data: Record<string, unknown>): Promise<{ repo: NativeRepository; patch: Buffer; name: string }> {
    if (typeof data.id === 'string') {
      const { repo, file, base, right } = this.historyFile(data.id);
      if (!right) throw new Error('与工作区的比较没有可创建补丁的提交。');
      return { repo, patch: await this.git.between(repo, base, right, [file]), name: `${path.basename(file.path, path.extname(file.path))}.patch` };
    }
    const commit = this.commits.find(item => item.key === data.key);
    const repo = commit && this.repos.get(commit.repoId);
    if (!commit || !repo) throw new Error('请先选中一条提交。');
    /* The details may list one file only (file history): the patch is the whole commit. */
    const detail = await this.git.detail(repo, commit);
    return { repo, patch: await this.git.between(repo, detail.parent, commit.hash, detail.files), name: `${commit.hash.slice(0, 8)}.patch` };
  }

  private async exportRevisionPatch(data: Record<string, unknown>): Promise<void> {
    const { repo, patch, name } = await this.revisionPatch(data);
    const target = await vscode.window.showSaveDialog({ title: '创建补丁', defaultUri: vscode.Uri.joinPath(repo.rootUri, name),
      filters: { Patch: ['patch', 'diff'] } });
    if (target) await vscode.workspace.fs.writeFile(target, patch);
  }

  /* IDEA's "Recent" branches: the local branches checked out last, newest first over every repository;
   * each repository keeps the five checked out last in it. */
  private rememberCheckout(repo: NativeRepository, branch: string): void {
    const repoId = repo.rootUri.toString();
    const kept = new Map<string, number>();
    this.recentCheckouts = [{ repoId, branch }, ...this.recentCheckouts.filter(item => item.repoId !== repoId || item.branch !== branch)]
      .filter(item => {
        const count = (kept.get(item.repoId) ?? 0) + 1;
        kept.set(item.repoId, count);
        return count <= RECENT_BRANCHES;
      });
    void this.context.workspaceState.update('recentCheckouts', this.recentCheckouts);
  }

  private async finishGitAction(repos: NativeRepository[], notice: string | undefined): Promise<void> {
    if (!notice) return;
    if (notice === '已取消。') return;
    for (const repo of repos) this.invalidateHistory(repo.rootUri.toString());
    await Promise.all(repos.map(repo => repo.status()));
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
    if (this.busy) throw new Error('已有 Git 操作正在进行。');
    const action = data.action as BranchAction;
    const ref = typeof data.ref === 'string' ? data.ref : '';
    if (!BRANCH_ACTIONS.includes(action) || !ref.startsWith('refs/')) return;
    const refs: RefRepo[] = this.branches.filter(branch => branch.ref === ref && (!this.historyRepo || branch.repoId === this.historyRepo)).flatMap(branch => {
      const repo = this.repos.get(branch.repoId);
      return repo ? [{ repo, branch }] : [];
    });
    if (!refs.length) throw new Error('分支信息已过期，请刷新后再试。');
    if (action === 'workingTree') { await this.compareWithCurrent(refs, true); return; }
    if (action === 'compare') { await this.compareWithCurrent(refs); return; }
    await this.finishGitAction(refs.map(entry => entry.repo), await this.actions.branch(action, refs));
  }

  private async commitAction(data: Record<string, unknown>): Promise<void> {
    const commit = this.commits.find(item => item.key === data.key);
    const repo = commit && this.repos.get(commit.repoId);
    if (!commit || !repo) throw new Error('请先选中一条提交。');
    const action = data.action;
    if (action === 'compareWorking') { await this.compareRevisionWithWorkingTree(commit, repo, false); return; }
    if (action === 'browseRevision') { await this.compareRevisionWithWorkingTree(commit, repo, true); return; }
    if (this.busy) throw new Error('已有 Git 操作正在进行。');
    let notice: string | undefined;
    if (action === 'reset') notice = await this.actions.resetTo(commit, repo);
    else if (action === 'checkout') notice = await this.actions.checkoutRevision(commit, repo);
    else if (action === 'cherry-pick' || action === 'revert') {
      let parent: string[] = [];
      if (commit.merge) {
        const selected = await vscode.window.showQuickPick(commit.parents.map((hash, index) => ({ label: `父提交 ${index + 1} · ${hash.slice(0, 8)}`, value: String(index + 1) })),
          { title: '选择合并提交的主线父提交' });
        if (!selected) return;
        parent = ['-m', selected.value];
      }
      if (await vscode.window.showWarningMessage(`${action === 'revert' ? '还原' : '拣选'}提交 ${commit.hash.slice(0, 8)}？`,
        { modal: true, detail: `${repoName(repo)}\n${commit.message}` }, '执行') !== '执行') return;
      notice = await this.operations.each(action === 'revert' ? '还原提交' : '拣选提交', [repo], async repo => {
        await this.operations.preserve(repo, action, () => this.git.run(repo, [action, '--no-edit', ...parent, commit.hash], undefined, false, { GIT_EDITOR: 'true' }).then(() => undefined));
        return `已${action === 'revert' ? '还原' : '拣选'} ${commit.hash.slice(0, 8)}`;
      });
    } else if (action === 'newBranch') {
      notice = await this.actions.branch('newBranch', [{ repo, branch: { ref: commit.hash, name: commit.hash.slice(0, 8), commit: commit.hash,
        current: false, kind: 'tag', repoId: commit.repoId, repoName: commit.repoName } }]);
    } else if (action === 'newTag') {
      await this.fileMenu.newTag(repo, commit.hash); return;
    } else if (action === 'pushThrough') {
      /* IDEA "Push All up to Here": the push window reviews the current branch up to the selected commit. */
      const branch = await this.history.currentBranch(repo, commit);
      await this.pushView.show([{ repo, branch, through: commit.hash }]); return;
    } else if (action === 'undo') {
      notice = await this.history.undo(repo, commit, message => this.restoreUndoneCommit(repo, commit, message));
    } else if (action === 'fixup' || action === 'squash') {
      notice = await this.history.absorb(repo, commit, action);
    } else if (action === 'editMessage' || action === 'drop' || action === 'interactiveRebase') {
      notice = await this.history.rewrite(repo, commit, action);
    }
    await this.finishGitAction([repo], notice);
  }

  /* IDEA "Undo Commit" brings the changes back in a changelist named after the commit, with its message. */
  private async restoreUndoneCommit(repo: NativeRepository, commit: Commit, message: string): Promise<void> {
    const paths = new Set((await this.git.detail(repo, commit)).files.flatMap(file => file.oldPath ? [file.oldPath, file.path] : [file.path]));
    const files = (await this.git.readState(repo)).changes.filter(file => paths.has(file.path));
    const list = this.changeLists.state.lists.find(item => item.name === commit.message)
      ?? await this.changeLists.create(commit.message);
    list.message = message;
    await this.changeLists.activate(list.id);
    await this.changeLists.move(files, list.id);
    this.draft = message;
    this.sendChanges();
  }

  private findChange(id: unknown): { repo: NativeRepository; change: Change } {
    if (typeof id !== 'string') throw new Error('请选择一个文件。');
    for (const state of this.viewStates()) {
      const change = state.changes.find(item => item.id === id);
      const repo = this.repos.get(state.id);
      if (change && repo) return { repo, change };
    }
    throw new Error('文件状态已变化，请刷新后重新选择。');
  }

  private async openChange(id: unknown): Promise<void> {
    const { repo, change } = this.findChange(id);
    if (change.conflict) {
      await this.merge.open(repo, change.path);
      return;
    }
    await this.diff.open(workingDiff(this.api, this.git, repo, change));
  }

  private async filesToCommit(group: ChangeGroup): Promise<Change[]> {
    await this.git.saveChanges(group.repo, group.files);
    const selected = new Set(group.files.map(file => file.id));
    const files = (await this.git.readState(group.repo)).changes.filter(file => selected.has(file.id));
    if (files.length !== selected.size) throw new Error('所选文件的状态已变化，请重新勾选。');
    if (files.some(file => file.conflict)) throw new Error('所选文件存在合并冲突，请先解决。');
    return files;
  }

  private async doCommit(push: boolean, amend: boolean, selection: ReadonlySet<string> = this.selected, commitMessage = this.draft): Promise<void> {
    if (this.busy) return;
    const message = commitMessage.trim();
    if (!message) throw new Error('请填写提交说明。');
    if (!selection.size) throw new Error('请选择要提交的文件。');
    this.busy = true;
    this.notice = '';
    this.sendChanges();
    const completed: NativeRepository[] = [];
    try {
      const groups = this.viewStates().map(state => ({
        repo: this.repos.get(state.id)!,
        files: state.changes.filter(file => selection.has(file.id))
      })).filter(group => group.files.length);
      if (!groups.length) throw new Error('所选文件已经没有改动。');
      if (groups.reduce((total, group) => total + group.files.length, 0) !== selection.size) throw new Error('部分所选文件的状态已变化，请重新选择。');
      if (groups.some(group => group.files.some(file => file.conflict))) throw new Error('所选文件存在合并冲突，请先解决。');
      if (amend) {
        if (groups.length !== 1) throw new Error('修改上一次提交时，请只选择一个仓库。');
        const choice = await vscode.window.showWarningMessage('修改上一次提交会替换该仓库最新一条提交。',
          { modal: true, detail: path.basename(groups[0].repo.rootUri.fsPath) }, '修改上一次提交');
        if (!choice) return;
      }
      for (const group of groups) {
        await this.operations.ready(group.repo);
        const name = path.basename(group.repo.rootUri.fsPath);
        this.notice = `正在提交 ${name}…`;
        this.sendChanges();
        const files = await this.filesToCommit(group);
        await commitSelection(this.git, group.repo, files, this.partials, message, amend);
        completed.push(group.repo);
        for (const file of group.files) { this.selected.delete(file.id); this.partials.delete(file.id); }
      }
      this.recent = [message, ...this.recent.filter(item => item !== message)].slice(0, 20);
      if (selection === this.selected) this.draft = '';
      await Promise.all([
        this.context.workspaceState.update('recentMessages', this.recent),
        this.changeLists.message(this.draft)
      ]);
      this.notice = `已提交 ${completed.length} 个仓库`;
      await vscode.window.showInformationMessage(`已提交：${completed.map(repo => path.basename(repo.rootUri.fsPath)).join('、')}`);
      if (push) await this.openPushReview(completed);
    } catch (error) {
      const prefix = completed.length ? `已经提交：${completed.map(repo => path.basename(repo.rootUri.fsPath)).join('、')}。其余未完成。\n` : '';
      this.notice = completed.length ? '提交成功，推送未完成' : '提交未完成，请查看错误信息';
      throw new Error(prefix + errorText(error));
    } finally {
      this.busy = false;
      await this.refreshAll();
      this.pruneSelection();
      this.sendChanges();
      this.queueHistory();
    }
  }

  private async openPushReview(repos: NativeRepository[]): Promise<void> {
    const refs: RefRepo[] = [];
    for (const repo of repos) {
      const branch = (await this.git.branches(repo)).find(branch => branch.current);
      if (!branch) throw new Error('分离 HEAD 不能直接推送，请先创建分支。');
      refs.push({ repo, branch });
    }
    await this.pushView.show(refs);
    this.notice = '提交完成，请在推送窗口检查并确认推送';
  }

  private scopedRepos(): NativeRepository[] {
    return [...this.repos.values()].filter(repo => !this.historyRepo || repo.rootUri.toString() === this.historyRepo);
  }

  /* Checked files of the Commit tab; conflicts are never touched by rollback, stash or shelve. */
  private selectedChanges(selection: ReadonlySet<string> | 'all' = this.selected): ChangeGroup[] {
    const groups: ChangeGroup[] = [];
    for (const state of this.viewStates()) {
      const repo = this.repos.get(state.id);
      if (!repo) continue;
      const files = state.changes.filter(file => !file.conflict && (selection === 'all' || selection.has(file.id)));
      if (files.length) groups.push({ repo, files });
    }
    return groups;
  }

  private async confirmAction(message: string, repo: NativeRepository, action: string): Promise<boolean> {
    return (await vscode.window.showWarningMessage(message, { modal: true, detail: repoName(repo) }, action)) === action;
  }

  /* IDEA Commit toolbar "Rollback". */
  private async rollback(groups = this.selectedChanges()): Promise<void> {
    if (this.busy) return;
    if (groups.some(group => group.files.some(file => file.conflict))) throw new Error('请先解决所选文件的冲突。');
    if (!groups.length) {
      const files = this.selectedChanges('all').flatMap(group => group.files.map(file => ({
        label: file.path, description: repoName(group.repo), id: file.id
      })));
      if (!files.length) return;
      const picked = await vscode.window.showQuickPick(files, { title: '回滚改动', placeHolder: '选择要回滚的文件', canPickMany: true });
      if (!picked?.length) return;
      groups = this.selectedChanges(new Set(picked.map(item => item.id)));
      if (!groups.length) return;
    }
    const total = groups.reduce((count, group) => count + group.files.length, 0);
    const untracked = groups.reduce((count, group) => count + group.files.filter(file => file.untracked).length, 0);
    if (groups.some(group => group.files.some(file => this.partials.has(file.id)))) throw new Error('要还原已勾选的部分改动，请在差异窗口点击对应片段的还原箭头。');
    const confirmed = await vscode.window.showWarningMessage(`回滚 ${total} 个文件的改动？`, {
      modal: true,
      detail: `${total === 1 ? groups[0].files[0].path : groups.map(group => repoName(group.repo)).join('、')}${untracked ? `\n其中 ${untracked} 个未版本控制的文件将被删除。` : ''}\n此操作无法撤销。`
    }, '回滚');
    if (confirmed !== '回滚' || this.busy) return;
    this.busy = true;
    this.sendChanges();
    try {
      for (const group of groups) {
        await this.git.saveChanges(group.repo, group.files);
        await this.git.restore(group.repo, group.files);
      }
      void vscode.window.showInformationMessage(`已回滚 ${total} 个文件`);
    } finally {
      this.busy = false;
      await this.refreshAll();
      this.sendChanges();
    }
  }

  /* IDEA "Update Project" dialog: update type, and whether local changes are stashed around the pull. */
  private async updateProject(selected?: NativeRepository[]): Promise<void> {
    if (this.busy) throw new Error('已有 Git 操作正在进行。');
    const repos = selected ?? await this.pickRepositories('更新项目 · 选择仓库');
    if (repos.length) await this.finishGitAction(repos, await this.operations.chooseUpdate(repos));
  }

  private async shelve(groups: ChangeGroup[], silently = false): Promise<void> {
    if (this.busy) return;
    if (!groups.length) throw new Error('请选择要搁置的改动。');
    if (groups.some(group => group.files.some(file => this.partials.has(file.id)))) throw new Error('搁置按文件保存。请在提交面板勾选整个文件后再搁置。');
    this.busy = true;
    this.sendChanges();
    let created: ShelvedChangeList | undefined;
    try {
      const title = silently ? 'Changes' : (await vscode.window.showInputBox({
        title: '搁置更改', prompt: '搁置列表的名称', value: firstLine(this.draft) || 'Changes', ignoreFocusOut: true
      }))?.trim();
      if (!title) return;
      for (const group of groups) {
        await this.git.saveChanges(group.repo, group.files);
        created = await this.shelf.shelve(group.repo, group.files, title);
        for (const file of group.files) { this.selected.delete(file.id); this.partials.delete(file.id); }
      }
    } finally {
      this.busy = false;
      await this.refreshAll();
      this.sendChanges();
      await this.sendShelves();
      if (created) this.commitView.post({ type: 'showTab', tab: 'shelf', id: created.id });
    }
  }

  /* IDEA "Unstash Changes": the 贮藏 tab lists what the repository has stashed. */
  private async showStashTab(): Promise<void> {
    await this.sendStashes();
    this.commitView.post({ type: 'showTab', tab: 'stash' });
    await vscode.commands.executeCommand('ideaHabits.open');
  }

  /* IDEA "Show History" of a file: the log narrows to its repository and path until the file chip is closed, and
   * follows the file through renames. With a revision the history stops there ("Show History for Revision"). */
  private async showFileHistory(repo: NativeRepository, file: string, ref = ''): Promise<void> {
    this.historyRepo = repo.rootUri.toString();
    this.historyRef = ref;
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
    const action = data.action;
    if (action === 'importPatch') { await this.importShelf(data.id); return; }
    const { repo, list } = this.findShelf(data.id);
    const fileId = typeof data.fileId === 'string' ? data.fileId : undefined;
    const selected = fileId === undefined ? undefined : list.files.find(file => file.id === fileId);
    if (data.fileId !== undefined && !selected) throw new Error('所选文件已变化，请重新选择。');
    if (action === 'unshelve' || action === 'unshelveDelete') {
      if (this.busy || (fileId && action === 'unshelveDelete')) return;
      this.busy = true;
      this.sendChanges();
      try {
        const result = await this.shelf.unshelve(repo, list, fileId);
        if (action === 'unshelveDelete' && result === 'applied') await this.shelf.recycle(repo, list);
        const target = selected?.path ?? list.name;
        void vscode.window.showInformationMessage(result === 'conflicts' ? `应用「${target}」时遇到冲突，搁置仍保留。` : `已取消搁置「${target}」`);
      } finally {
        this.busy = false;
        await this.refreshAll();
        this.sendChanges();
        await this.sendShelves();
      }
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
    } else if (action === 'copyPatch' || action === 'exportPatch') {
      const patch = await this.shelf.exportPatch(repo, list, fileId);
      if (action === 'copyPatch') { await vscode.env.clipboard.writeText(patch.toString('utf8')); return; }
      const name = path.basename(selected?.path ?? list.fileName, path.extname(selected?.path ?? list.fileName));
      const uri = await vscode.window.showSaveDialog({ title: '从搁置创建补丁', defaultUri: vscode.Uri.joinPath(repo.rootUri, `${name}.patch`), filters: { Patch: ['patch', 'diff'] } });
      if (uri) await vscode.workspace.fs.writeFile(uri, patch);
    } else if (action === 'reveal') {
      if (!selected) throw new Error('请选择一个文件。');
      await this.reveal(this.shelf.workingFile(repo, selected));
    } else if (action === 'openFile' || action === 'diffNewTab' || action === 'compareLocal') {
      const file = selected ?? (list.files.length === 1 ? list.files[0] : (await vscode.window.showQuickPick(
        list.files.map(item => ({ label: item.path, file: item })), { title: `选择要比较的文件 · ${list.name}` }))?.file);
      if (!file) return;
      const version = (side: 'before' | 'after') => vscode.Uri.from({ scheme: SHELF_SCHEME, path: '/' + path.basename(file.path),
        query: JSON.stringify({ id: list.id, fileId: file.id, side }) });
      const empty = emptyUri(file.path);
      const source = this.shelf.workingFile(repo, file);
      const shelved = file.status === 'D' ? empty : version('after');
      let left = file.status === 'A' ? empty : version('before');
      let right = shelved;
      if (action === 'compareLocal') {
        left = shelved;
        try { await vscode.workspace.fs.stat(source); right = source; }
        catch (error) { if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') throw error; right = empty; }
      }
      const title = `${path.basename(file.path)} · ${list.name}${action === 'compareLocal' ? ' ↔ 本地' : '（搁置）'}`;
      await this.diff.open({ left, right, source, title }, action === 'diffNewTab');
    }
  }

  private async shelfContent(uri: vscode.Uri): Promise<string> {
    const { id, fileId, side } = JSON.parse(uri.query);
    const { repo, list } = this.findShelf(id);
    const versions = await this.shelf.versions(repo, list, fileId);
    return side === 'before' ? versions.before : versions.after;
  }

  private async importShelf(id: unknown): Promise<void> {
    const repos = [...this.repos.values()];
    const repo = id ? this.findShelf(id).repo : repos.length === 1 ? repos[0] : (await vscode.window.showQuickPick(
      repos.map(item => ({ label: repoName(item), repo: item })), { title: '将补丁导入哪个仓库的 Shelf？' }))?.repo;
    if (!repo) return;
    const [uri] = await vscode.window.showOpenDialog({ title: '导入补丁到 Shelf', canSelectMany: false, filters: { Patch: ['patch', 'diff'] } }) ?? [];
    if (!uri) return;
    const list = await this.shelf.store(repo, Buffer.from(await vscode.workspace.fs.readFile(uri)), path.basename(uri.fsPath, path.extname(uri.fsPath)));
    await this.sendShelves();
    this.commitView.post({ type: 'showTab', tab: 'shelf', id: list.id });
  }

  private async stashAction(data: Record<string, unknown>): Promise<void> {
    if (this.busy && data.action !== 'files' && data.action !== 'openFile' && data.action !== 'reveal') throw new Error('已有 Git 操作正在进行。');
    if (data.action === 'create') { await this.createStash(); return; }
    const { repo, entry } = this.findStash(data.id);
    const action = data.action;
    if (action === 'apply' || action === 'pop') {
      await this.operations.each('应用贮藏', [repo], async repo => {
        await this.operations.ready(repo);
        await this.git.stashApply(repo, entry, action === 'pop');
        return `已应用 ${entry.ref}`;
      });
      await this.refreshAll();
      this.sendChanges();
      await this.sendStashes();
      await vscode.window.showInformationMessage(`已${action === 'pop' ? '应用并删除' : '应用'}贮藏 ${entry.ref}`);
    } else if (action === 'drop') {
      if (!await this.confirmAction(`丢弃贮藏 ${entry.ref}？`, repo, '丢弃')) return;
      await this.operations.each('丢弃贮藏', [repo], async repo => { await this.git.stashDrop(repo, entry); return `已丢弃 ${entry.ref}`; });
      await this.sendStashes();
    } else if (action === 'files') {
      this.commitView.post({ type: 'stashFiles', id: entry.id, files: await this.git.stashFiles(repo, entry) });
    } else if (action === 'reveal') {
      const file = (await this.git.stashFiles(repo, entry)).find(item => item.id === data.fileId);
      if (!file) throw new Error('文件列表已变化，请刷新后重试。');
      await this.reveal(this.git.fileUri(repo, file.path));
    } else if (action === 'openFile') {
      const file = (await this.git.stashFiles(repo, entry)).find(item => item.id === data.fileId);
      if (!file) throw new Error('文件列表已变化，请刷新后重试。');
      const empty = emptyUri(file.path);
      const source = this.git.fileUri(repo, file.path);
      const left = file.status === 'A' || file.untracked ? empty :
        this.api.toGitUri(this.git.fileUri(repo, file.oldPath || file.path), `${entry.ref}^`);
      const right = file.status === 'D' ? empty :
        this.api.toGitUri(source, file.untracked ? `${entry.ref}^3` : entry.ref);
      await this.diff.open({ left, right, source, title: `${path.basename(file.path)} · ${entry.ref}（贮藏）` });
    }
  }

  private async createStash(): Promise<void> {
    const selected = this.selectedChanges();
    const groups = this.selectedChanges('all').filter(group => !selected.length || selected.some(entry => entry.repo === group.repo));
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
    const targets = (scope.picked ? selected : groups).map(group => ({ repo: group.repo, files: group.files.filter(file => scope.untracked || !file.untracked) }))
      .filter(group => group.files.length);
    if (!targets.length) throw new Error('所选范围内没有可贮藏的改动。');
    if (scope.picked && targets.some(group => group.files.some(file => this.partials.has(file.id)))) throw new Error('Git 贮藏按文件保存。请勾选整个文件后再贮藏。');
    await this.operations.each('创建贮藏', targets.map(group => group.repo), async repo => {
      const group = targets.find(group => group.repo === repo)!;
      await this.operations.ready(repo); await this.git.saveChanges(repo, group.files);
      await this.git.stashPush(repo, message.trim(), scope.untracked, scope.picked ? group.files.map(file => file.path) : undefined);
      return `已贮藏 ${group.files.length} 个文件`;
    });
    await this.refreshAll();
    this.sendChanges();
    await this.sendStashes();
    await vscode.window.showInformationMessage(`已在 ${targets.map(group => repoName(group.repo)).join('、')} 创建贮藏`);
  }

  private async receive(kind: ViewKind, data: Record<string, unknown>): Promise<void> {
    switch (data.type) {
      case 'ready': if (kind === 'history') this.sentBranches = undefined; await this.ready(kind); break;
      case 'rendered': log(`webview rendered: ${kind} ${JSON.stringify(data)}`); break;
      case 'webviewError': log(`webview error: ${kind} ${String(data.message)}`); break;
      case 'refresh': if (kind === 'commit') await this.refreshAll(); else await this.loadHistory(true); break;
      case 'projectGitAction': {
        if (data.action === 'clone') { await vscode.commands.executeCommand('git.clone'); break; }
        if (data.action === 'fetch' || data.action === 'push' || data.action === 'branches') {
          await this.projectGitAction(data.action, kind === 'history' ? this.scopedRepos() : undefined);
        } else if (data.action === 'update') await this.updateProject();
        break;
      }
      case 'changeListAction': if (kind === 'commit' && typeof data.action === 'string') await this.changeListAction(data.action, data); break;
      case 'initRepository': await this.initRepository(); break;
      case 'amendMessage': await this.sendAmendMessage(); break;
      case 'fileAction': {
        if (this.busy || kind !== 'commit' || !FILE_ACTIONS.includes(data.action as FileAction) || !Array.isArray(data.ids) || !data.ids.every((id): id is string => typeof id === 'string')) return;
        await this.fileMenu.runMany(data.action as FileAction, this.fileGroups(data.ids)); break;
      }
      case 'operationAction': {
        if (this.busy || typeof data.repoId !== 'string') return;
        const repo = this.repos.get(data.repoId);
        if (!repo) return;
        if (data.action === 'resolve') {
          await this.merge.showConflicts(repo);
        } else if (data.action === 'continue' || data.action === 'skip' || data.action === 'abort' || data.action === 'restore') {
          await this.finishGitAction([repo], await this.operations.resume(repo, data.action));
        } else if (data.action === 'revertResolved') await this.finishGitAction([repo], await this.operations.revertResolved(repo));
        break;
      }
      case 'tab': {
        if (kind !== 'commit' || (data.tab !== 'commit' && data.tab !== 'shelf' && data.tab !== 'stash')) break;
        if (data.fileSort !== 'name' && data.fileSort !== 'path' && data.fileSort !== 'status') break;
        this.commitView.describe(data.tab === 'commit' ? '提交' : data.tab === 'shelf' ? '搁置' : '贮藏', '');
        await Promise.all([
          vscode.commands.executeCommand('setContext', 'commitTab', data.tab),
          vscode.commands.executeCommand('setContext', 'commitFileSort', data.fileSort)
        ]);
        if (data.tab === 'shelf') await this.sendShelves();
        else if (data.tab === 'stash') await this.sendStashes();
        break;
      }
      case 'rollback':
      case 'shelveSilently': {
        if (kind !== 'commit' || !Array.isArray(data.ids) || !data.ids.every((id): id is string => typeof id === 'string')) return;
        const groups = this.selectedChanges(new Set(data.ids));
        if (data.ids.length && !groups.length) throw new Error('所选文件已变化，请重新选择。');
        if (data.type === 'rollback') await this.rollback(groups);
        else await this.shelve(groups, true);
        break;
      }
      case 'shelfAction': await this.shelfAction(data); break;
      case 'stashAction': await this.stashAction(data); break;
      case 'createBranch': {
        if (this.busy) throw new Error('已有 Git 操作正在进行。');
        const repos = this.scopedRepos();
        await this.finishGitAction(repos, await this.actions.createBranch(repos));
        break;
      }
      case 'select': {
        if (Array.isArray(data.ids) && typeof data.checked === 'boolean') this.selectFiles(data.ids, data.checked);
        break;
      }
      case 'rowSelection': {
        if (kind !== 'commit' || !Array.isArray(data.ids) || !data.ids.every((id): id is string => typeof id === 'string')) return;
        const valid = new Set(this.viewStates().flatMap(repo => repo.changes.map(file => file.id)));
        this.rowSelection.clear();
        for (const id of data.ids) if (valid.has(id)) this.rowSelection.add(id);
        break;
      }
      case 'draft': {
        if (typeof data.value !== 'string' || this.busy) return;
        const id = typeof data.listId === 'string' ? data.listId : this.changeLists.state.activeId;
        this.changeLists.get(id).message = data.value;
        if (id === this.changeLists.state.activeId) this.draft = data.value;
        await this.changeLists.save();
        break;
      }
      case 'openDiff': await this.openChange(data.id); break;
      case 'commit': await this.doCommit(data.push === true, data.amend === true); break;
      case 'pickBranch': await this.pickBranch(); break;
      case 'goToRef': await this.goToRef(); break;
      case 'branchAction': await this.branchAction(data); break;
      case 'toggleFavorite': await this.toggleFavorite(data.ref); break;
      case 'commitAction': await this.commitAction(data); break;
      case 'openCompareFile': await this.openCompareFile(data.id); break;
      case 'compareHistoryFile': await this.compareHistoryFileWithLocal(data.id); break;
      case 'openHistorySource': await this.openHistorySource(data.id); break;
      case 'revealFile': await this.revealHistoryFile(data.id); break;
      case 'fileHistory': await this.showRevisionHistory(data.id); break;
      case 'openRevision': await this.showRevisionFile(data.id, false); break;
      case 'annotateRevision': await this.showRevisionFile(data.id, true); break;
      case 'applyFile': await this.applyRevisionFile(data.id, data.reverse === true); break;
      case 'getFile': await this.getRevisionFile(data.id); break;
      case 'createPatch': await this.exportRevisionPatch(data); break;
      case 'copyText': if (typeof data.text === 'string') await vscode.env.clipboard.writeText(data.text); break;
      case 'columns': {
        if (typeof data.tree !== 'number' || typeof data.detail !== 'number') return;
        this.historyColumns = { tree: data.tree, detail: data.detail };
        await this.context.workspaceState.update('historyColumns', this.historyColumns);
        break;
      }
      case 'historyFilter': {
        if (kind !== 'history' || typeof data.text !== 'string' || typeof data.author !== 'string' || typeof data.matchCase !== 'boolean' ||
          typeof data.since !== 'number' || !Number.isFinite(data.since) || data.since < 0) return;
        this.historyFilter = { text: data.text.trim(), author: data.author, since: data.since, matchCase: data.matchCase };
        this.historyLimit = HISTORY_PAGE_SIZE;
        await this.loadHistory(); break;
      }
      case 'historyScope': {
        if (typeof data.repoId !== 'string' || typeof data.ref !== 'string') return;
        if (data.repoId && !this.repos.has(data.repoId)) return;
        if (data.ref && data.ref !== ALL_BRANCHES && !data.ref.startsWith('refs/') && !isHash(data.ref)) return;
        if (data.repoId === this.historyRepo && data.ref === this.historyRef && (data.path || '') === this.historyPath) return;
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
        /* In the file history only the followed file is listed, under the name it had in this commit, unless all
         * the files of the commit were asked for. */
        const detail = await this.git.detail(repo, commit, data.all === true || !this.historyPath ? undefined : commit.followedPath);
        if (request === this.detailRequest && this.commits.some(item => item.key === commit.key)) { this.historyDetail = detail; this.historyView.post({ type: 'detail', detail }); }
        break;
      }
      case 'openHistoryFile': await this.openCompareFile(data.id); break;
    }
  }

  /* IDEA "Amend commit": the message of the commit the selected repository is about to replace. */
  private async sendAmendMessage(): Promise<void> {
    const repos = [...new Set(this.selectedChanges().map(group => group.repo))];
    if (repos.length !== 1) return;
    const repo = repos[0];
    const head = repo.state.HEAD?.commit ? await this.git.headMessage(repo) : { hash: '', message: '' };
    this.commitView.post({ type: 'amendMessage', ...head, subject: firstLine(head.message) });
  }

  dispose(): void {
    this.disposed = true;
    this.bufferedEdits.clear();
    for (const timer of this.saveRefreshTimers.values()) clearTimeout(timer);
    this.saveRefreshTimers.clear();
    this.diff.dispose();
    this.merge.dispose();
    this.pushView.dispose();
    this.gitStatus.dispose();
    this.logCancellation?.cancel(); this.logCancellation?.dispose();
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
  registerNavigation(context, output);
  const maven = new MavenTools(context, text => output.appendLine(text));
  context.subscriptions.push(maven);
  context.subscriptions.push(vscode.tasks.registerTaskProvider(MavenBuild.TYPE, new MavenBuild(maven, text => output.appendLine(text))));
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
  try {
    context.subscriptions.push(new Controller(context, exports.getAPI(1), output, layout));
    output.appendLine('IDEA Habits 已加载。');
  }
  catch (error) {
    output.appendLine(errorText(error));
    await vscode.window.showErrorMessage(`IDEA Habits 初始化失败：${errorText(error)}`);
  }
}
