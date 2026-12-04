import * as vscode from 'vscode';
import { GitClient, errorText } from './git';
import { GitOperations } from './gitOperations';
import { BranchPushTarget, HistoryDetail, PushPlan, PushRequest } from './types';
import { Comparison, emptyUri } from './diff';
import { attachWebview } from './webview';

export class PushView implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private plans: PushPlan[] = [];
  private requests: PushRequest[] = [];
  private details = new Map<string, HistoryDetail>();
  private busy = false;
  private publishedBusy?: boolean;
  private limit = 100;

  constructor(private readonly context: vscode.ExtensionContext, private readonly git: GitClient,
    private readonly operations: GitOperations, private readonly openDiff: (comparison: Comparison) => Promise<void>) {}

  async show(requests: PushRequest[]): Promise<void> {
    if (this.busy) { this.panel?.reveal(); return; }
    this.busy = true; this.post();
    try {
      const plans: PushPlan[] = [];
      for (const { repo, branch } of requests) {
        const remotes = await this.git.remotes(repo);
        if (!remotes.length) throw new Error(`${branch.repoName} 没有配置远端。`);
        const target = await this.git.branchPushTarget(repo, branch.ref);
        if (!target.remote) {
          const remote = remotes.length === 1 ? remotes[0] : await vscode.window.showQuickPick(remotes,
            { title: `${branch.repoName} · 选择推送远端`, placeHolder: branch.name });
          if (!remote) return;
          target.remote = remote;
        }
        plans.push({ repoId: repo.rootUri.toString(), repoName: branch.repoName, branch, target, remotes,
          commits: [], hasMore: false, selected: true });
      }
      this.requests = requests; this.plans = plans; this.limit = 100; this.details.clear();
      if (!this.panel) {
        const panel = this.panel = vscode.window.createWebviewPanel('ideaHabits.push', '推送提交', vscode.ViewColumn.Active,
          { enableScripts: true, retainContextWhenHidden: true });
        panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; });
        attachWebview(this.context, panel, 'push', data => this.receive(data));
      } else this.panel.reveal();
      await this.load();
    } finally { this.busy = false; this.post(); }
  }

  private post(): void {
    this.publishedBusy = this.busy || this.operations.busy;
    void this.panel?.webview.postMessage({ type: 'pushState', plans: this.plans, busy: this.publishedBusy });
  }

  updateState(): void { if (this.publishedBusy !== (this.busy || this.operations.busy)) this.post(); }

  private request(id: string): PushRequest {
    const request = this.requests.find(item => item.repo.rootUri.toString() === id);
    if (!request) throw new Error('推送仓库已变化，请重新打开推送窗口。');
    return request;
  }

  private async load(): Promise<void> {
    this.busy = true; this.post();
    try {
      await Promise.all(this.plans.filter(plan => !plan.done).map(async plan => {
        const { repo } = this.request(plan.repoId);
        const ref = `refs/remotes/${plan.target.remote}/${plan.target.destination.slice('refs/heads/'.length)}`;
        const branches = await this.git.branches(repo);
        const source = branches.find(branch => branch.ref === plan.branch.ref);
        if (!source) { plan.error = '本地分支已不存在'; return; }
        plan.branch = source;
        const existing = branches.some(branch => branch.ref === ref);
        const commits = await this.git.log(repo, existing ? `${ref}..${plan.branch.ref}` : plan.branch.ref, this.limit + 1,
          undefined, undefined, undefined, existing ? undefined : plan.target.remote);
        plan.commits = commits.slice(0, this.limit); plan.hasMore = commits.length > this.limit;
      }));
    } finally { this.busy = false; this.post(); }
  }

  private async push(mode?: 'merge' | 'rebase', onlyId?: string): Promise<void> {
    if (this.busy || this.operations.busy) return;
    const plans = this.plans.filter(plan => plan.selected && !plan.done && (!onlyId || plan.repoId === onlyId));
    if (!plans.length) throw new Error('请选择要推送的仓库。');
    const details = plans.map(plan => `${plan.repoName}：${plan.branch.name} → ${plan.target.remote}/${plan.target.destination.slice(11)}`);
    const choice = await vscode.window.showWarningMessage(mode ? '更新当前分支并重试推送？' : '推送这些分支？',
      { modal: true, detail: details.join('\n') }, mode ? '更新并重试' : '推送');
    if (!choice) return;
    this.busy = true; this.post();
    try {
      await this.operations.run('推送提交', plans.map(plan => this.request(plan.repoId).repo), async progress => {
        for (const plan of plans) {
          const { repo } = this.request(plan.repoId);
          plan.error = undefined; plan.rejected = false;
          progress.report({ message: `${plan.repoName} · ${plan.branch.name}` });
          try {
            const [current] = await this.git.branches(repo, plan.branch.ref);
            if (!current || current.commit !== plan.branch.commit) throw new Error('本地分支已变化，请刷新并检查待推送提交后重试。');
            if (mode) {
              if (!current.current) throw new Error('更新并重试仅适用于当前检出的分支。');
              const ref = `refs/remotes/${plan.target.remote}/${plan.target.destination.slice(11)}`;
              await this.operations.updateOne(repo, mode, true, ref);
            }
            await repo.push(plan.target.remote, `${plan.branch.ref}:${plan.target.destination}`, plan.target.setUpstream);
            plan.done = true;
          } catch (error) {
            plan.error = errorText(error);
            plan.rejected = /rejected|non.fast.forward|fetch first/i.test(plan.error) ||
              (error as { gitErrorCode?: string }).gitErrorCode === 'PushRejected';
            this.git.output.appendLine(`${plan.repoName} · 推送失败：${plan.error}`);
          }
          this.post();
        }
      });
    } finally { this.busy = false; this.post(); }
    if (plans.every(plan => plan.done)) void vscode.window.showInformationMessage(`已推送：${plans.map(plan => plan.repoName).join('、')}`);
    else void vscode.window.showErrorMessage('部分分支未能推送，请查看推送窗口中的逐仓库结果。');
  }

  private async receive(data: Record<string, unknown>): Promise<void> {
    if (data.type === 'ready') { this.post(); return; }
    if (data.type === 'push') { await this.push(); return; }
    if (this.busy || this.operations.busy) return;
    if (data.type === 'refresh') {
      this.plans.forEach(plan => { plan.error = undefined; plan.rejected = false; });
      await this.load(); return;
    }
    if (data.type === 'more') { this.limit += 100; await this.load(); return; }
    const plan = this.plans.find(item => item.repoId === data.repoId);
    if (!plan) return;
    if (data.type === 'pushSelect') { plan.selected = data.selected === true; return; }
    if (data.type === 'retry' && (data.mode === 'merge' || data.mode === 'rebase')) { await this.push(data.mode, plan.repoId); return; }
    if (data.type === 'pushTarget') {
      if (plan.done || typeof data.remote !== 'string' || !plan.remotes.includes(data.remote) || typeof data.branch !== 'string') return;
      const branch = data.branch.trim();
      if (!branch) throw new Error('请输入远端分支名称。');
      await this.git.validBranchName(this.request(plan.repoId).repo, branch);
      const target: BranchPushTarget = { remote: data.remote, destination: `refs/heads/${branch}`, setUpstream: data.setUpstream === true };
      plan.target = target; plan.error = undefined; plan.rejected = false;
      await this.load(); return;
    }
    const commit = plan.commits.find(item => item.key === data.key);
    if (!commit) return;
    const { repo } = this.request(plan.repoId);
    if (data.type === 'pushCommit') {
      const detail = await this.git.detail(repo, commit); this.details.set(commit.key, detail);
      void this.panel?.webview.postMessage({ type: 'pushDetail', repoId: plan.repoId, commit, detail });
    } else if (data.type === 'pushFile') {
      const detail = this.details.get(commit.key);
      const file = detail?.files.find(file => file.id === data.fileId);
      if (!detail || !file) return;
      const source = this.git.fileUri(repo, file.path);
      await this.openDiff({ source, title: `${file.path} · ${commit.hash.slice(0, 7)}`,
        left: file.status === 'A' || !detail.parent ? emptyUri(file.path) : this.git.api.toGitUri(this.git.fileUri(repo, file.oldPath || file.path), detail.parent),
        right: file.status === 'D' ? emptyUri(file.path) : this.git.api.toGitUri(source, commit.hash) });
    }
  }

  dispose(): void { this.panel?.dispose(); }
}
