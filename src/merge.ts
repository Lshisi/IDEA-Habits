import * as vscode from 'vscode';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { GitClient, errorText } from './git';
import { GitOperations } from './gitOperations';
import { autoMerge, buildMerge } from './mergeModel';
import { NativeRepository } from './types';
import { attachWebview } from './webview';

const name = (repo: NativeRepository) => path.basename(repo.rootUri.fsPath);

interface MergeSide { label: string; text: string }
interface MergeMessage {
  type: 'merge';
  repoName: string;
  file: string;
  operation?: string;
  left: MergeSide;
  base: MergeSide;
  right: MergeSide;
  binary: boolean;
  /* Both sides deleted the file: applying an empty result removes it instead of writing an empty file. */
  deleted: boolean;
}

/* IDEA's conflicts dialog and three-sided merge window. The Conflicts dialog lists the files with per-file
 * Yours/Theirs buttons and the magic wand; a file opens in the merge window, where the result starts as the
 * base with every non-conflicting change applied. */
export class MergeEditor implements vscode.Disposable {
  private panel?: MergePanel;
  private readonly conflicts = new Map<string, ConflictsPanel>();

  constructor(private readonly context: vscode.ExtensionContext, private readonly git: GitClient,
    private readonly operations: GitOperations) {}

  async open(repo: NativeRepository, file: string): Promise<void> {
    const operation = await this.git.operation(repo);
    const rebase = operation === 'rebase';
    const sides = await this.git.mergeSides(repo, file);
    if (!sides.binary && sides.base === undefined && sides.ours === undefined && sides.theirs === undefined) {
      throw new Error('文件已不再处于冲突状态。');
    }
    const message: MergeMessage = {
      type: 'merge', repoName: name(repo), file, operation, binary: sides.binary,
      deleted: !sides.binary && sides.base !== undefined && sides.ours === undefined && sides.theirs === undefined,
      left: { label: rebase ? '您的版本 · 正在变基的提交' : '您的版本', text: (rebase ? sides.theirs : sides.ours) ?? '' },
      base: { label: '基础版本', text: sides.base ?? '' },
      right: { label: rebase ? '他们的版本 · 目标分支' : '他们的版本', text: (rebase ? sides.ours : sides.theirs) ?? '' }
    };
    if (this.panel) {
      await this.panel.show(message, repo);
      return;
    }
    this.panel = new MergePanel(this.context, this.operations, message, repo, current => {
      this.panel = undefined;
      this.refreshConflicts(current);
    });
  }

  async showConflicts(repo: NativeRepository): Promise<void> {
    const id = repo.rootUri.toString();
    const existing = this.conflicts.get(id);
    if (existing) {
      await existing.refresh();
      existing.reveal();
      return;
    }
    const panel = new ConflictsPanel(this.context, this.git, this.operations, repo, file => this.open(repo, file),
      () => this.conflicts.delete(id));
    this.conflicts.set(id, panel);
  }

  refreshConflicts(repo: NativeRepository): void {
    const panel = this.conflicts.get(repo.rootUri.toString());
    if (!panel) return;
    void panel.refresh();
    panel.reveal();
  }

  dispose(): void {
    this.panel?.panel.dispose();
    for (const panel of this.conflicts.values()) panel.dispose();
    this.conflicts.clear();
  }
}

class MergePanel {
  private ready = false;
  private disposed = false;
  readonly panel: vscode.WebviewPanel;
  private readonly listeners: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext, private readonly operations: GitOperations,
    private message: MergeMessage, private repo: NativeRepository,
    private readonly onDispose: (repo: NativeRepository) => void) {
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    const dist = vscode.Uri.joinPath(context.extensionUri, 'dist');
    const panel = this.panel = vscode.window.createWebviewPanel('ideaHabits.merge', `合并: ${path.basename(message.file)}`,
      vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, enableFindWidget: true, localResourceRoots: [media, dist] });
    panel.iconPath = { light: vscode.Uri.joinPath(media, 'git-icons/diff.svg'), dark: vscode.Uri.joinPath(media, 'git-icons/diff_dark.svg') };
    panel.onDidDispose(() => {
      this.disposed = true;
      this.listeners.forEach(listener => listener.dispose());
      onDispose(this.repo);
    });
    panel.webview.onDidReceiveMessage(async data => {
      try {
        if (data?.type === 'ready') {
          this.ready = true;
          await panel.webview.postMessage(this.message);
          return;
        }
        if (this.disposed) return;
        if (data?.type === 'apply') await this.apply(typeof data.content === 'string' ? data.content : '');
        else if (data?.type === 'accept') await this.accept(data.side === 'left' ? 'ours' : 'theirs');
        else if (data?.type === 'cancel') panel.dispose();
      } catch (error) {
        const text = errorText(error);
        void vscode.window.showErrorMessage(`IDEA Habits：${text}`);
        if (this.ready && !this.disposed) void panel.webview.postMessage({ type: 'error', message: text });
      }
    }, undefined, this.listeners);
    const asset = (folder: vscode.Uri, file: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(folder, file));
    const origin = panel.webview.cspSource;
    const nonce = randomBytes(16).toString('base64');
    panel.webview.html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${origin} 'nonce-${nonce}'; font-src ${origin}; script-src ${origin}; img-src ${origin};">
      <link rel="stylesheet" href="${asset(media, 'style.css')}"><link rel="stylesheet" href="${asset(media, 'codicon.css')}">
      <link rel="stylesheet" href="${asset(media, 'diff.css')}"><link rel="stylesheet" href="${asset(media, 'merge.css')}"></head>
      <body><main id="app" data-nonce="${nonce}"></main>
      <script src="${asset(media, 'tooltip.js')}"></script>
      <script src="${asset(dist, 'mergeView.js')}"></script></body></html>`;
  }

  async show(message: MergeMessage, repo: NativeRepository): Promise<void> {
    this.message = message;
    this.repo = repo;
    this.panel.title = `合并: ${path.basename(message.file)}`;
    this.panel.reveal(this.panel.viewColumn);
    if (this.ready) await this.panel.webview.postMessage(message);
  }

  private async apply(content: string): Promise<void> {
    await this.operations.applyMerge(this.repo, this.message.file, content, this.message.deleted && content === '');
    this.panel.dispose();
  }

  private async accept(side: 'ours' | 'theirs'): Promise<void> {
    await this.operations.accept(this.repo, [this.message.file], side);
    this.panel.dispose();
  }
}

class ConflictsPanel {
  readonly panel: vscode.WebviewPanel;
  private disposed = false;
  private readonly listeners: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext, private readonly git: GitClient,
    private readonly operations: GitOperations, readonly repo: NativeRepository,
    private readonly merge: (file: string) => Promise<void>, private readonly onDispose: () => void) {
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel('ideaHabits.conflicts', `冲突 · ${name(repo)}`, vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
    this.panel.iconPath = { light: vscode.Uri.joinPath(media, 'git-icons/diff.svg'), dark: vscode.Uri.joinPath(media, 'git-icons/diff_dark.svg') };
    attachWebview(context, this.panel, 'conflicts', data => this.receive(data), this.listeners);
    this.panel.onDidDispose(() => {
      this.disposed = true;
      this.listeners.forEach(listener => listener.dispose());
      onDispose();
    });
    void this.refresh();
  }

  reveal(): void { if (!this.disposed) this.panel.reveal(this.panel.viewColumn); }

  dispose(): void { this.panel.dispose(); }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    const [state, operation] = await Promise.all([this.git.readState(this.repo), this.git.operation(this.repo)]);
    const description = await conflictDescription(this.git, this.repo, operation);
    if (this.disposed) return;
    await this.panel.webview.postMessage({
      type: 'conflicts', repoName: name(this.repo), description, operation, busy: this.operations.busy,
      files: state.changes.filter(change => change.conflict).map(change => ({ path: change.path, status: change.status }))
    });
  }

  private async receive(data: Record<string, unknown>): Promise<void> {
    if (this.disposed) return;
    if (data.type === 'ready') {
      await this.refresh();
      return;
    }
    if (data.type === 'merge' && typeof data.path === 'string') {
      await this.merge(data.path);
      return;
    }
    if (data.type === 'accept' && typeof data.path === 'string' && (data.side === 'left' || data.side === 'right')) {
      await this.operations.accept(this.repo, [data.path], data.side === 'left' ? 'ours' : 'theirs');
      await this.refresh();
      return;
    }
    if (data.type === 'auto') {
      const text = await this.autoResolve().catch(error => `自动解决失败：${errorText(error)}`);
      if (!this.disposed) await this.panel.webview.postMessage({ type: 'autoResult', text });
      await this.refresh();
      return;
    }
    if (data.type === 'close') {
      this.panel.dispose();
      return;
    }
    if (data.type === 'finish') {
      const operation = await this.git.operation(this.repo);
      this.panel.dispose();
      if (operation) await this.operations.resume(this.repo, 'continue');
    }
  }

  /* IDEA's "Resolve Automatically": every file whose conflicts are all simple is merged in memory and staged. */
  private async autoResolve(): Promise<string> {
    const operation = await this.git.operation(this.repo);
    const rebase = operation === 'rebase';
    const files = (await this.git.readState(this.repo)).changes.filter(change => change.conflict);
    let resolved = 0;
    for (const file of files) {
      const sides = await this.git.mergeSides(this.repo, file.path);
      if (sides.binary) continue;
      const model = buildMerge(sides.base ?? '', (rebase ? sides.theirs : sides.ours) ?? '', (rebase ? sides.ours : sides.theirs) ?? '');
      const result = autoMerge(model, true);
      if (result.changes.some(change => !change.resolved)) continue;
      const remove = sides.base !== undefined && sides.ours === undefined && sides.theirs === undefined;
      await this.operations.applyMerge(this.repo, file.path, result.lines.join(''), remove);
      resolved++;
    }
    return resolved ? `已自动解决 ${resolved} 个文件。` : '没有可自动解决的冲突。';
  }
}

/* IDEA's GitDefaultMergeDialogCustomizer: the Conflicts dialog says which branch is being merged or rebased. */
async function conflictDescription(git: GitClient, repo: NativeRepository, operation?: string): Promise<string> {
  const dir = (await git.run(repo, ['rev-parse', '--absolute-git-dir'])).trim();
  if (operation === 'merge') {
    const message = await fs.readFile(path.join(dir, 'MERGE_MSG'), 'utf8').catch(() => '');
    const match = /^Merge (?:remote-tracking )?branch '([^']+)'(?: of \S+)?(?: into (\S+))?/.exec(message);
    if (!match) return '正在合并，以下文件存在冲突';
    return match[2] ? `正在将分支 ${match[1]} 合并到 ${match[2]}` : `正在合并分支 ${match[1]}`;
  }
  if (operation === 'rebase') {
    const [head, onto] = await Promise.all([
      fs.readFile(path.join(dir, 'rebase-merge', 'head-name'), 'utf8').catch(() => ''),
      fs.readFile(path.join(dir, 'rebase-merge', 'onto'), 'utf8').catch(() => '')
    ]);
    const branch = head.trim().replace(/^refs\/heads\//, '');
    return branch && onto.trim() ? `正在将分支 ${branch} 变基到 ${onto.trim().slice(0, 7)}` : '正在变基，以下文件存在冲突';
  }
  if (operation === 'cherry-pick') return '正在应用提交，以下文件存在冲突';
  if (operation === 'revert') return '正在还原提交，以下文件存在冲突';
  return '以下文件存在冲突';
}
