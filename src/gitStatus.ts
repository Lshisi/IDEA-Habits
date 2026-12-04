import * as vscode from 'vscode';
import * as path from 'node:path';
import { errorText, GitClient } from './git';
import { GitStatusAction, GitStatusMenuItem, GitTrackingStatus, NativeRepository, RepoState, RepositoryOperation } from './types';

/** VS Code status bars expose commands; repository submenus use its native Quick Pick with a Back button. */
export class GitStatus implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('ideaHabits.gitStatus', vscode.StatusBarAlignment.Right, 110);
  private readonly command: vscode.Disposable;
  private readonly tracking = new Map<string, GitTrackingStatus>();
  private readonly requests = new Map<string, number>();
  private readonly fetchButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('cloud-download'), tooltip: '获取此仓库的远端更新（Fetch）' };
  private states: RepoState[] = [];
  private busy = false;
  private operations: RepositoryOperation[] = [];
  private picker?: vscode.QuickPick<GitStatusMenuItem>;
  private scope?: string;
  private disposed = false;

  constructor(private readonly git: GitClient, private readonly repositories: () => NativeRepository[],
    private readonly action: (action: GitStatusAction, repos: NativeRepository[]) => Promise<void>) {
    this.item.name = 'Git Stat';
    this.item.command = 'ideaHabits.gitStatus';
    this.item.accessibilityInformation = { label: 'Git Stat，查看各仓库状态及刷新、获取和更新操作' };
    this.command = vscode.commands.registerCommand('ideaHabits.gitStatus', () => this.show());
  }

  update(states: RepoState[], busy: boolean, operations: RepositoryOperation[]): void {
    this.states = states; this.busy = busy; this.operations = operations; this.render();
  }

  async refresh(repos: NativeRepository[]): Promise<void> {
    await Promise.all(repos.map(async repo => {
      const id = repo.rootUri.toString();
      const request = (this.requests.get(id) ?? 0) + 1;
      this.requests.set(id, request);
      this.tracking.set(id, { ...this.tracking.get(id), loading: true });
      this.render();
      let result: GitTrackingStatus;
      try {
        const head = repo.state.HEAD?.name;
        const branches = head ? await this.git.branches(repo, `refs/heads/${head}`) : [];
        result = { branch: branches.find(branch => branch.current) };
      } catch (error) { result = { error: errorText(error) }; }
      if (this.disposed || this.requests.get(id) !== request || !this.repositories().includes(repo)) return;
      this.tracking.set(id, result); this.render();
    }));
  }

  remove(repo: NativeRepository): void {
    const id = repo.rootUri.toString(); this.requests.set(id, (this.requests.get(id) ?? 0) + 1); this.tracking.delete(id);
    if (this.scope === id) this.scope = undefined;
    this.render();
  }

  private synchronization(id: string): string {
    const tracking = this.tracking.get(id);
    if (tracking?.error) return '读取失败';
    if (!tracking || tracking.loading) return '读取中…';
    const repo = this.repositories().find(repo => repo.rootUri.toString() === id);
    if (!repo?.state.HEAD?.name) return repo?.state.HEAD?.commit ? '分离 HEAD' : '尚无提交';
    const upstream = tracking.branch?.upstream;
    if (!upstream) return 'no upstream';
    if (upstream.gone) return '上游已删除';
    return upstream.ahead || upstream.behind ? `${upstream.ahead} ↑ / ${upstream.behind} ↓` : 'up-to-date';
  }

  private description(repo: NativeRepository): string {
    const id = repo.rootUri.toString();
    const state = this.states.find(state => state.id === id);
    const operation = this.operations.find(operation => operation.repoId === id);
    return `${state?.changes.length ?? 0} Δ / ${this.synchronization(id)}${operation?.running ? ` · ${operation.running}` : operation?.operation ? ` · ${operation.operation}` : ''}`;
  }

  private render(): void {
    if (this.disposed) return;
    const repos = this.repositories();
    if (!repos.length) { this.item.hide(); this.renderMenu(); return; }
    const count = this.states.reduce((sum, state) => sum + state.changes.length, 0);
    let ahead = 0; let behind = 0; let missing = 0; let loading = false; let failed = false;
    for (const repo of repos) {
      const tracking = this.tracking.get(repo.rootUri.toString());
      if (tracking?.error) { failed = true; continue; }
      if (!tracking || tracking.loading) { loading = true; continue; }
      if (!tracking.branch?.upstream || tracking.branch.upstream.gone) { missing++; continue; }
      ahead += tracking.branch.upstream.ahead; behind += tracking.branch.upstream.behind;
    }
    const sync = failed ? 'error' : loading ? '读取中…' : missing === repos.length ? repos.length === 1 ? this.synchronization(repos[0].rootUri.toString()) : 'no upstream' :
      `${ahead || behind ? `${ahead} ↑ ${behind} ↓` : 'up-to-date'}${missing ? ` · ${missing} 无上游` : ''}`;
    this.item.text = `${this.busy ? '$(sync~spin)' : failed ? '$(warning)' : '$(git-compare)'} ${count} Δ/${sync}`;
    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown('**Git Stat**\n\n');
    for (const repo of repos) {
      const id = repo.rootUri.toString();
      const state = this.states.find(state => state.id === id);
      const upstream = this.tracking.get(id)?.branch?.upstream;
      tooltip.appendText(`${state?.name ?? path.basename(repo.rootUri.fsPath)} · ${state?.branch ?? ''}\n${this.description(repo)}${upstream ? ` · ${upstream.ref}` : ''}`);
      const error = this.tracking.get(id)?.error;
      if (error) tooltip.appendText(`\n${error}`);
      tooltip.appendMarkdown('\n\n');
    }
    tooltip.appendText('Δ：未提交文件数（包含未跟踪和未保存修改）。↑/↓：相对于上次 Fetch 的上游提交数。\n点击查看仓库与操作。');
    this.item.tooltip = tooltip; this.item.show(); this.renderMenu();
  }

  private show(): void {
    if (this.picker) { this.picker.show(); return; }
    this.scope = undefined;
    const picker = this.picker = vscode.window.createQuickPick<GitStatusMenuItem>();
    picker.matchOnDescription = true; picker.matchOnDetail = true;
    const listeners = [picker.onDidHide(() => {
      if (this.picker === picker) this.picker = undefined;
      listeners.forEach(listener => listener.dispose()); picker.dispose();
    }), picker.onDidTriggerButton(button => {
      if (button === vscode.QuickInputButtons.Back) { this.scope = undefined; picker.value = ''; this.renderMenu(); }
    }), picker.onDidAccept(() => {
      const selected = picker.selectedItems[0]; if (!selected) return;
      if (!selected.action && selected.repoId && selected.id === selected.repoId) { this.scope = selected.repoId; picker.value = ''; this.renderMenu(); return; }
      if (selected.action) {
        const repos = this.repositories().filter(repo => !selected.repoId || repo.rootUri.toString() === selected.repoId);
        picker.hide(); void this.action(selected.action, repos);
      }
    }), picker.onDidTriggerItemButton(event => {
      if (event.button !== this.fetchButton || !event.item.repoId || this.busy) return;
      const repo = this.repositories().find(repo => repo.rootUri.toString() === event.item.repoId);
      if (repo) { picker.hide(); void this.action('fetch', [repo]); }
    })];
    this.renderMenu(); picker.show();
  }

  private renderMenu(): void {
    const picker = this.picker; if (!picker) return;
    const repos = this.repositories(); const repo = repos.find(repo => repo.rootUri.toString() === this.scope);
    if (this.scope && !repo) this.scope = undefined;
    const active = picker.activeItems[0]?.id;
    const scoped = repo ? [repo] : repos;
    const repoId = repo?.rootUri.toString();
    const remotes = scoped.some(repo => repo.state.remotes.length);
    const enabled = !this.busy && scoped.length > 0;
    const items: GitStatusMenuItem[] = [
      { id: 'refresh', label: '$(refresh) 刷新状态（Refresh Status）', description: '重读本地改动及上游计数，不联网', action: 'refresh', repoId },
      { id: 'fetch', label: '$(cloud-download) 获取远端更新（Fetch）', description: this.busy ? 'Git 操作正在进行' : remotes ? '获取远端提交及引用，保留当前工作区' : '没有配置远端', action: enabled && remotes ? 'fetch' : undefined, repoId },
      { id: 'update', label: '$(sync) 更新项目（Update）…', description: this.busy ? 'Git 操作正在进行' : '选择合并或变基，更新当前分支', action: enabled ? 'update' : undefined, repoId }
    ];
    if (repo) {
      items.push({ id: 'push', label: '$(cloud-upload) 推送…', description: '查看待推送提交及远端目标', action: enabled ? 'push' : undefined, repoId },
        { id: 'state', label: '状态', kind: vscode.QuickPickItemKind.Separator },
        { id: 'changes', label: '$(git-commit) 打开提交面板', description: this.description(repo), detail: `${this.states.find(state => state.id === repoId)?.branch ?? ''} · ${repo.rootUri.fsPath}`, action: 'changes', repoId });
    } else {
      items.push({ id: 'repositories', label: 'Repositories', kind: vscode.QuickPickItemKind.Separator });
      for (const entry of repos) items.push({ id: entry.rootUri.toString(), repoId: entry.rootUri.toString(), label: `$(repo) ${path.basename(entry.rootUri.fsPath)}`,
        description: this.description(entry), detail: `${entry.state.HEAD?.name ?? entry.state.HEAD?.commit?.slice(0, 8) ?? '尚无提交'} · ${entry.rootUri.fsPath}`,
        buttons: enabled && entry.state.remotes.length ? [this.fetchButton] : [] });
    }
    picker.title = repo ? `Git Stat · ${path.basename(repo.rootUri.fsPath)}` : 'Git Stat';
    picker.placeholder = repo ? this.description(repo) : '选择操作或仓库；仓库右侧按钮可直接 Fetch';
    picker.buttons = repo ? [vscode.QuickInputButtons.Back] : [];
    picker.items = items;
    const selected = items.find(item => item.id === active); if (selected) picker.activeItems = [selected];
  }

  dispose(): void { this.disposed = true; this.picker?.hide(); this.item.dispose(); this.command.dispose(); }
}
