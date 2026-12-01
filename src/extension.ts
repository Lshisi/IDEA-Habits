import * as vscode from 'vscode';
import * as path from 'node:path';
import { SharedDiffEditor } from './diff';
import { registerProjectSwitcher } from './projects';
import { ALL_BRANCHES, GitClient, errorText } from './git';
import { MavenTools } from './maven';
import { MavenTree } from './mavenTree';
import { BranchAction, GitActions, RefRepo } from './actions';
import { HistoryFile } from './types';
import { Branch, Change, Commit, GitApi, HistoryDetail, NativeRepository, RepoState } from './types';

type ViewKind = 'commit' | 'history';

const LAYOUT_VERSION = 6;
const NATIVE_SCM_VIEWS = ['workbench.scm', 'workbench.scm.repositories', 'workbench.scm.history'];
const EXPLORER_HIDDEN_VIEWS = ['outline', 'explorer.spring', 'javaProjectExplorer'];
const MAVEN_VIEW = 'mavenProjects';
const MAVEN_PROJECTS_VIEW = 'ideaHabits.mavenProjects';
const SCM_CONTAINER = 'workbench.view.scm';
const EXPLORER_CONTAINER = 'workbench.view.explorer';
const MAVEN_CONTAINER = 'workbench.view.extension.idea-habits-maven';
const HISTORY_PAGE_SIZE = 150;
type CompareGroup = { key: string; repoId: string; repoName: string; base: string; target: string; files: HistoryFile[] };
const BRANCH_ACTIONS: BranchAction[] = ['checkout', 'newBranch', 'checkoutRebase', 'compare', 'rebaseCurrent', 'merge', 'update', 'push', 'rename', 'delete', 'workingTree'];
let logger: vscode.OutputChannel;

function log(text: string): void { logger?.appendLine(text); }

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
  private readonly diff = new SharedDiffEditor();
  private readonly actions: GitActions;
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

  constructor(private readonly context: vscode.ExtensionContext, private readonly api: GitApi,
    private readonly output: vscode.OutputChannel) {
    this.git = new GitClient(api, output);
    this.actions = new GitActions(this.git, text => output.appendLine(text));
    this.draft = context.workspaceState.get<string>('draft', '');
    this.recent = context.workspaceState.get<string[]>('recentMessages', []);
    this.historyColumns = context.workspaceState.get<{ tree: number; detail: number }>('historyColumns');
    this.favorites = context.workspaceState.get<string[]>('favoriteBranches', []);
    const layout = new Layout(context, output);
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
      vscode.commands.registerCommand('ideaHabits.open', () => vscode.commands.executeCommand('ideaHabits.changes.focus')),
      vscode.commands.registerCommand('ideaHabits.log', () => this.toggleHistory()),
      vscode.commands.registerCommand('ideaHabits.refresh', async () => { await this.refreshAll(); await this.loadHistory(); }),
      vscode.commands.registerCommand('ideaHabits.layout', () => layout.apply()),
      vscode.commands.registerCommand('ideaHabits.restoreLayout', () => layout.restore())
    );
    for (const repo of api.repositories) this.addRepo(repo);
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
    if (kind === 'commit') { this.sendChanges(); await this.refreshAll(); }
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
    this.historyView.describe('Log', this.scopeLabel());
    this.historyView.post({ type: 'historyBusy', busy: true });
    try {
      const repos = [...this.repos.entries()].filter(([id]) => !this.historyRepo || id === this.historyRepo);
      const perRepo = await Promise.all(repos.map(async ([id, repo]) => {
        const branches = (await this.git.branches(repo)).map(branch => ({ ...branch, repoId: id }));
        const inScope = !this.historyRef || this.historyRef === ALL_BRANCHES || branches.some(branch => branch.ref === this.historyRef);
        const commits = inScope ? await this.git.log(repo, this.historyRef, this.historyLimit) : [];
        return { commits, branches };
      }));
      if (request !== this.historyRequest || this.disposed) return;
      this.commits = mergeLogs(perRepo.map(repo => repo.commits));
      this.branches = perRepo.flatMap(repo => repo.branches);
      this.historyDetail = undefined;
      this.historyView.post({
        type: 'history', commits: this.commits, branches: this.branches,
        repos: [...this.states.values()].map(({ id, name, branch }) => ({ id, name, branch })),
        repoId: this.historyRepo, ref: this.historyRef, limit: this.historyLimit, columns: this.historyColumns, favorites: this.favorites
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
    const uri = this.git.fileUri(repo, change.path);
    if (change.conflict) { await vscode.commands.executeCommand('vscode.open', uri, { preview: true }); return; }
    const empty = vscode.Uri.from({ scheme: 'idea-habits-empty', path: '/' + path.basename(change.path) });
    const newInIndex = change.index === 'A' && !change.oldPath;
    const left = change.untracked || newInIndex ? empty : this.api.toGitUri(this.git.fileUri(repo, change.oldPath || change.path), 'HEAD');
    const right = change.status === 'D' ? empty : uri;
    await this.diff.open(left, right,
      `${path.basename(change.path)} · ${path.basename(repo.rootUri.fsPath)}（HEAD ↔ 当前文件）`);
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

  private async receive(kind: ViewKind, data: Record<string, unknown>): Promise<void> {
    switch (data.type) {
      case 'ready': await this.ready(kind); break;
      case 'rendered': log(`webview rendered: ${kind} ${JSON.stringify(data)}`); break;
      case 'webviewError': log(`webview error: ${kind} ${String(data.message)}`); break;
      case 'refresh': if (kind === 'commit') await this.refreshAll(); else await this.loadHistory(); break;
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
  constructor(private readonly context: vscode.ExtensionContext, private readonly output: vscode.OutputChannel) {}

  private async moveViews(viewIds: string[], destinationId: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.moveViews', { viewIds, destinationId });
  }

  private async runViewCommands(command: string, viewIds: string[]): Promise<void> {
    for (const id of viewIds) {
      try { await vscode.commands.executeCommand(`${id}.${command}`); this.output.appendLine(`${id}.${command} ok`); }
      catch (error) { this.output.appendLine(`${id}.${command}：${errorText(error)}`); }
    }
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
    await this.step('隐藏原生 Git 视图', () => this.runViewCommands('removeView', NATIVE_SCM_VIEWS));
    /* Maven for Java's own explorer groups by workspace folder and cannot be flattened; IDEA's
     * structure is provided by ideaHabits.mavenProjects, so the built-in tree stays hidden. */
    await this.step('Maven for Java 视图移回资源管理器', () => this.moveViews([MAVEN_VIEW], EXPLORER_CONTAINER));
    await this.step('打开资源管理器', () => vscode.commands.executeCommand(EXPLORER_CONTAINER));
    await this.step('隐藏 Maven for Java 视图', () => this.runViewCommands('removeView', [MAVEN_VIEW]));
    await this.step('打开 Maven 入口', () => vscode.commands.executeCommand(MAVEN_CONTAINER));
    await this.step('隐藏资源管理器分区', () => this.runViewCommands('removeView', EXPLORER_HIDDEN_VIEWS));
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
    await vscode.commands.executeCommand(MAVEN_CONTAINER);
    await this.runViewCommands('removeView', [MAVEN_PROJECTS_VIEW]);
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
  const maven = new MavenTools(text => output.appendLine(text));
  context.subscriptions.push(maven);
  const mavenTree = new MavenTree(maven, context);
  context.subscriptions.push(mavenTree,
    vscode.window.createTreeView(MAVEN_PROJECTS_VIEW, { treeDataProvider: mavenTree, showCollapseAll: true }));
  try { await mavenTree.refresh(); output.appendLine(`maven · ${mavenTree['workspace']?.projects.length ?? 0} 个 pom.xml`); }
  catch (error) { output.appendLine(`maven · 扫描失败：${errorText(error)}`); }
  const extension = vscode.extensions.getExtension<{ getAPI(version: number): GitApi }>('vscode.git');
  if (!extension) throw new Error('请启用 VS Code 内置 Git 扩展。');
  const exports = extension.isActive ? extension.exports : await extension.activate();
  const layout = new Layout(context, output);
  if (layout.needed()) {
    try { await layout.apply(); }
    catch (error) { output.appendLine(`layout · 中断：${errorText(error)}`); }
  }
  const controller = new Controller(context, exports.getAPI(1), output);
  context.subscriptions.push(controller);
  try { await controller.start(); output.appendLine('IDEA Habits 已加载。'); }
  catch (error) {
    output.appendLine(errorText(error));
    await vscode.window.showErrorMessage(`IDEA Habits 初始化失败：${errorText(error)}`);
  }
}
