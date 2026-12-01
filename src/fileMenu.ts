import * as vscode from 'vscode';
import * as path from 'node:path';
import { GitClient, errorText } from './git';
import { emptyUri, workingDiff } from './diff';
import { GitActions } from './actions';
import { Branch, Change, Commit, GitApi, NativeRepository } from './types';

/* IDEA's Git(G) menu of a file (提交文件 … 克隆) plus the changelist actions above it. Each entry is a command
 * `ideaHabits.gitFile.<action>` for the Explorer / editor context menus and a `fileAction` message from the
 * Commit tool window; both end up in FileMenu.run. */
export const FILE_ACTIONS = [
  'commit', 'add', 'annotate', 'diff', 'diffNewTab', 'open', 'compareRevision', 'compareBranch', 'history', 'currentRevision',
  'rollback', 'delete', 'createPatch', 'copyPatch', 'shelve', 'refresh',
  'push', 'pull', 'fetch', 'merge', 'rebase', 'branches', 'newBranch', 'newTag', 'resetHead', 'stash', 'unstash', 'remotes', 'clone'
] as const;
export type FileAction = typeof FILE_ACTIONS[number];

export type ChangeGroup = { repo: NativeRepository; files: Change[] };

/* What the file menu needs from the Commit tool window: the draft message, refreshes and the shared diff slot. */
export interface FileMenuHooks {
  draft(): string;
  refresh(): Promise<void>;
  /* Refreshes the repositories, reloads the log and reports the outcome, like the branch menu does. */
  finish(repos: NativeRepository[], notice: string | undefined): Promise<void>;
  openDiff(left: vscode.Uri, right: vscode.Uri, title: string): Promise<void>;
  shelve(groups: ChangeGroup[]): Promise<void>;
  showStashTab(): Promise<void>;
  showFileHistory(repo: NativeRepository, file: string): Promise<void>;
}

type BranchPick = vscode.QuickPickItem & { branch?: Branch; create?: boolean };
type CommitPick = vscode.QuickPickItem & { commit?: Commit };

const name = (repo: NativeRepository) => path.basename(repo.rootUri.fsPath);
const firstLine = (text: string) => text.split('\n')[0].trim();
const when = (seconds: number) => new Date(seconds * 1000).toLocaleString('zh-CN', { hour12: false });
const exists = (uri: vscode.Uri) => vscode.workspace.fs.stat(uri).then(() => true, () => false);
const info = (text: string) => vscode.window.showInformationMessage(text);
const currentBranch = (repo: NativeRepository): Branch | undefined => {
  const head = repo.state.HEAD;
  if (!head?.name) return undefined;
  const repoId = repo.rootUri.toString();
  return { name: head.name, ref: `refs/heads/${head.name}`, current: true, kind: 'local', repoId, repoName: name(repo) };
};

export class FileMenu {
  constructor(private readonly api: GitApi, private readonly git: GitClient, private readonly actions: GitActions,
    private readonly hooks: FileMenuHooks) {}

  async run(action: FileAction, repo: NativeRepository, file: string, change?: Change): Promise<void> {
    switch (action) {
      case 'open': await this.open(repo, file); return;
      case 'annotate': await this.annotate(repo, file); return;
      case 'currentRevision': await this.showRevision(repo, file); return;
      case 'history': await this.hooks.showFileHistory(repo, file); return;
      case 'compareRevision': await this.compareWith(repo, file, 'revision'); return;
      case 'compareBranch': await this.compareWith(repo, file, 'ref'); return;
      case 'push': await this.push(repo); return;
      case 'pull': await this.pull(repo); return;
      case 'fetch': await this.fetch(repo); return;
      case 'merge': case 'rebase': await this.mergeOrRebase(repo, action); return;
      case 'branches': await this.branches(repo); return;
      case 'newBranch': await this.hooks.finish([repo], await this.actions.createBranch([repo])); return;
      case 'newTag': await this.newTag(repo); return;
      case 'resetHead': await this.resetHead(repo); return;
      case 'unstash': await this.hooks.showStashTab(); return;
      case 'remotes': await this.remotes(repo); return;
      case 'clone': await vscode.commands.executeCommand('git.clone'); return;
      case 'refresh': await this.hooks.refresh(); return;
    }
    /* Everything else acts on the file's local change. */
    const current = change ?? await this.git.changeAt(repo, file);
    const label = path.basename(file);
    switch (action) {
      case 'diff': case 'diffNewTab': await this.diff(repo, current, action, label); return;
      case 'commit': await this.commit(repo, current, label); return;
      case 'add': await this.add(repo, current); return;
      case 'rollback': await this.rollback(repo, current, label); return;
      case 'delete': await this.delete(repo, file, current); return;
      case 'createPatch': case 'copyPatch': await this.patch(repo, current, action, label); return;
      case 'shelve':
        if (!current) await info(`${label} 没有本地改动。`);
        else if (current.conflict) await info(`${label} 有未解决的冲突，请先解决再搁置。`);
        else await this.hooks.shelve([{ repo, files: [current] }]);
        return;
      case 'stash': await this.stash(repo, current); return;
    }
  }

  /* IDEA "Jump to Source". A file deleted from disk can only be shown from HEAD. */
  private async open(repo: NativeRepository, file: string): Promise<void> {
    const uri = this.git.fileUri(repo, file);
    const target = await exists(uri) ? uri : this.api.toGitUri(uri, 'HEAD');
    await vscode.commands.executeCommand('vscode.open', target, { preview: false });
  }

  /* IDEA "Annotate": the built-in Git blame decoration of the editor we just opened. */
  private async annotate(repo: NativeRepository, file: string): Promise<void> {
    if (!await this.git.inHead(repo, file)) { await info(`${path.basename(file)} 还没有提交，无法追溯注解。`); return; }
    await vscode.window.showTextDocument(this.git.fileUri(repo, file), { preview: false });
    await vscode.commands.executeCommand('git.blame.toggleEditorDecoration');
  }

  /* IDEA "Show Current Revision": the HEAD version in a read-only editor. */
  private async showRevision(repo: NativeRepository, file: string): Promise<void> {
    if (!await this.git.inHead(repo, file)) { await info(`${path.basename(file)} 还没有提交。`); return; }
    await vscode.commands.executeCommand('vscode.open', this.api.toGitUri(this.git.fileUri(repo, file), 'HEAD'), { preview: false });
  }

  /* IDEA "Show Diff" (the shared diff slot) and "Show Diff in New Tab" (its own tab every time). */
  private async diff(repo: NativeRepository, change: Change | undefined, action: 'diff' | 'diffNewTab', label: string): Promise<void> {
    if (!change) { await info(`${label} 没有本地改动。`); return; }
    if (change.conflict) { await vscode.commands.executeCommand('vscode.open', this.git.fileUri(repo, change.path), { preview: true }); return; }
    const { left, right, title } = workingDiff(this.api, this.git, repo, change);
    if (action === 'diff') await this.hooks.openDiff(left, right, title);
    else await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: false });
  }

  /* IDEA "Compare with Revision" / "Compare with Branch or Tag": the picked version against the working file. */
  private async compareWith(repo: NativeRepository, file: string, kind: 'revision' | 'ref'): Promise<void> {
    const label = path.basename(file);
    if (!await this.git.inHead(repo, file)) { await info(`${label} 还没有提交，没有可比较的版本。`); return; }
    let revision: string | undefined;
    if (kind === 'revision') {
      const commits = await this.git.log(repo, '', 30, [file]);
      if (!commits.length) { await info(`${label} 在当前分支上还没有提交。`); return; }
      const items: CommitPick[] = commits.map(commit => ({
        label: `$(${commit.parents.length ? 'git-commit' : 'git-branch'}) ${commit.hash.slice(0, 7)}  ${firstLine(commit.message)}`,
        description: `${commit.author} · ${when(commit.time)}`, commit
      }));
      const picked = await vscode.window.showQuickPick(items, {
        title: `与修订比较 · ${label}`, placeHolder: '选择要与当前文件比较的修订', matchOnDescription: true
      });
      if (picked?.commit) revision = picked.commit.hash;
    } else {
      const picked = await this.pickBranch(repo, `与分支或标签比较 · ${label}`, '选择要与当前文件比较的分支或标签', ['local', 'remote', 'tag']);
      if (picked && picked !== 'new') revision = picked.ref;
    }
    if (!revision) return;
    const uri = this.git.fileUri(repo, file);
    const short = kind === 'revision' ? revision.slice(0, 7) : revision.replace(/^refs\/(heads|remotes|tags)\//, '');
    await this.hooks.openDiff(this.api.toGitUri(uri, revision), await exists(uri) ? uri : emptyUri(file),
      `${label} · ${short} ↔ 当前文件`);
  }

  /* IDEA "Commit File": the commit dialog for this file alone. */
  private async commit(repo: NativeRepository, change: Change | undefined, label: string): Promise<void> {
    if (!change) { await info(`${label} 没有本地改动。`); return; }
    if (change.conflict) { await info(`${label} 有未解决的冲突，请先解决。`); return; }
    const message = await vscode.window.showInputBox({
      title: `提交文件 · ${name(repo)}`, prompt: change.oldPath ? `${change.oldPath} → ${change.path}` : change.path,
      value: firstLine(this.hooks.draft()), placeHolder: '提交说明', ignoreFocusOut: true
    });
    if (message === undefined) return;
    if (!message.trim()) { await vscode.window.showWarningMessage('请填写提交说明。'); return; }
    await this.git.commit(repo, [change], message.trim(), false);
    await this.hooks.finish([repo], `已提交 ${label}`);
  }

  /* IDEA "Add to VCS" (Ctrl+Alt+A). */
  private async add(repo: NativeRepository, change: Change | undefined): Promise<void> {
    if (!change?.untracked) { await info('这个文件已经在版本控制中。'); return; }
    await this.git.add(repo, [change]);
    await this.hooks.refresh();
    await info(`已添加 ${path.basename(change.path)} 到版本控制`);
  }

  /* IDEA "Rollback" (Ctrl+Alt+Z). */
  private async rollback(repo: NativeRepository, change: Change | undefined, label: string): Promise<void> {
    if (!change) { await info(`${label} 没有本地改动。`); return; }
    if (change.conflict) { await info(`${label} 有未解决的冲突，请在编辑器中解决。`); return; }
    const confirmed = await vscode.window.showWarningMessage(`回滚 ${label} 的改动？`, {
      modal: true, detail: `${name(repo)}${change.untracked ? '\n这是一个未版本控制的文件，将被删除。' : ''}\n此操作无法撤销。`
    }, '回滚');
    if (confirmed !== '回滚') return;
    await this.git.restore(repo, [change]);
    await this.hooks.refresh();
    await info(`已回滚 ${label}`);
  }

  /* IDEA "Delete": the file leaves the working tree; a tracked one then shows as deleted until the next commit. */
  private async delete(repo: NativeRepository, file: string, change: Change | undefined): Promise<void> {
    const uri = this.git.fileUri(repo, file);
    const label = path.basename(file);
    if (!await exists(uri)) { await info(`${label} 已经不存在。`); return; }
    const confirmed = await vscode.window.showWarningMessage(`删除 ${label}？`, {
      modal: true,
      detail: change?.untracked ? '这是一个未版本控制的文件，删除后无法通过 Git 恢复。' :
        `${name(repo)}\n已跟踪的文件会显示为已删除，提交后生效。`
    }, '删除');
    if (confirmed !== '删除') return;
    await vscode.workspace.fs.delete(uri, { useTrash: false });
    await this.hooks.refresh();
  }

  /* IDEA "Create Patch from Local Changes" and "Copy as Patch to Clipboard". */
  private async patch(repo: NativeRepository, change: Change | undefined, action: 'createPatch' | 'copyPatch', label: string): Promise<void> {
    if (!change) { await info(`${label} 没有本地改动。`); return; }
    const text = await this.git.patch(repo, [change]);
    if (!text.trim()) { await info(`${label} 没有可导出的改动。`); return; }
    if (action === 'copyPatch') {
      await vscode.env.clipboard.writeText(text);
      await info(`${label} 的补丁已复制到剪贴板`);
      return;
    }
    const folder = vscode.workspace.getWorkspaceFolder(repo.rootUri);
    const target = await vscode.window.showSaveDialog({
      title: `从本地更改创建补丁 · ${label}`, saveLabel: '保存',
      defaultUri: vscode.Uri.joinPath(folder?.uri ?? repo.rootUri, `${label}.patch`),
      filters: { Patch: ['patch', 'diff'], '所有文件': ['*'] }
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(text, 'utf8'));
    await info(`补丁已保存：${path.basename(target.fsPath)}`);
  }

  /* IDEA "Stash Changes" (隐藏更改) of one file: the stash keeps this path only. */
  private async stash(repo: NativeRepository, change: Change | undefined): Promise<void> {
    if (!change) { await info('这个文件没有本地改动。'); return; }
    const message = await vscode.window.showInputBox({
      title: `隐藏更改 · ${name(repo)}`, prompt: change.path, value: `WIP on ${repo.state.HEAD?.name ?? 'HEAD'}`,
      placeHolder: '贮藏说明', ignoreFocusOut: true
    });
    if (message === undefined) return;
    await this.git.stashPush(repo, message.trim(), change.untracked, [change.path]);
    await this.hooks.refresh();
    await info(`已贮藏 ${path.basename(change.path)} 的更改`);
  }

  /* IDEA "Push": the current branch of the file's repository, through the branch menu's confirmations. */
  private async push(repo: NativeRepository): Promise<void> {
    const branch = currentBranch(repo);
    if (!branch) { await vscode.window.showErrorMessage(`${name(repo)} 处于分离 HEAD，没有可推送的分支。`); return; }
    await this.hooks.finish([repo], await this.actions.branch('push', [{ repo, branch }]));
  }

  /* IDEA "Pull": fetch, then merge the upstream into the current branch. */
  private async pull(repo: NativeRepository): Promise<void> {
    await this.hooks.finish([repo], await this.git.update(repo, 'merge', false));
  }

  private async fetch(repo: NativeRepository): Promise<void> {
    await this.git.run(repo, ['fetch', '--all', '--prune'], undefined, false);
    await this.hooks.finish([repo], '已提取远端更新');
  }

  private async mergeOrRebase(repo: NativeRepository, action: 'merge' | 'rebase'): Promise<void> {
    const current = currentBranch(repo);
    if (!current) { await vscode.window.showErrorMessage(`${name(repo)} 处于分离 HEAD，无法${action === 'merge' ? '合并' : '变基'}。`); return; }
    const target = await this.pickBranch(repo, `${action === 'merge' ? '合并' : '变基'} · ${name(repo)}`,
      action === 'merge' ? `选择要合并到 ${current.name} 的分支` : `选择 ${current.name} 要变基到的分支`, ['local', 'remote']);
    if (!target || target === 'new') return;
    await this.hooks.finish([repo], await this.actions.branch(action === 'merge' ? 'merge' : 'rebaseCurrent', [{ repo, branch: target }]));
  }

  /* IDEA "Branches": check out a branch, or create a new one. */
  private async branches(repo: NativeRepository): Promise<void> {
    const target = await this.pickBranch(repo, `分支 · ${name(repo)}`, '选择要检出的分支', ['local', 'remote'], true);
    if (!target) return;
    await this.hooks.finish([repo], target === 'new' ? await this.actions.createBranch([repo]) :
      await this.actions.branch('checkout', [{ repo, branch: target }]));
  }

  /* IDEA's branch popup: one list per kind, the current branch marked; "新建分支…" on request. */
  private async pickBranch(repo: NativeRepository, title: string, placeHolder: string, kinds: Branch['kind'][],
    createNew = false): Promise<Branch | 'new' | undefined> {
    const branches = (await this.git.branches(repo)).filter(branch => kinds.includes(branch.kind));
    const icons = { local: '$(git-branch)', remote: '$(cloud)', tag: '$(tag)' };
    const labels = { local: '本地分支', remote: '远程分支', tag: '标签' };
    const items: BranchPick[] = createNew ? [{ label: '$(add) 新建分支…', create: true }] : [];
    for (const kind of kinds) {
      const entries = branches.filter(branch => branch.kind === kind);
      if (!entries.length) continue;
      items.push({ label: labels[kind], kind: vscode.QuickPickItemKind.Separator } as BranchPick);
      for (const branch of entries) {
        items.push({ label: `${icons[kind]} ${branch.name}${branch.current ? '  (当前)' : ''}`, description: branch.current ? '当前分支' : '', branch });
      }
    }
    const picked = await vscode.window.showQuickPick(items, { title, placeHolder, matchOnDescription: true });
    if (!picked || picked.kind === vscode.QuickPickItemKind.Separator) return undefined;
    return picked.create ? 'new' : picked.branch;
  }

  /* IDEA "New Tag": annotated when a message is given, lightweight otherwise. */
  private async newTag(repo: NativeRepository): Promise<void> {
    const tag = await vscode.window.showInputBox({
      title: `新建标记 · ${name(repo)}`, prompt: '标记名称', placeHolder: 'v1.0.0', ignoreFocusOut: true,
      validateInput: async value => {
        const candidate = value.trim();
        if (!candidate) return '请输入标记名称。';
        try { await this.git.run(repo, ['check-ref-format', `refs/tags/${candidate}`]); }
        catch (error) { return errorText(error); }
        return await this.git.tagExists(repo, candidate) ? '已存在同名标记。' : undefined;
      }
    });
    if (!tag?.trim()) return;
    const message = await vscode.window.showInputBox({ title: `新建标记 ${tag.trim()}`, prompt: '提交信息（留空则创建轻量标记）' });
    if (message === undefined) return;
    await this.git.createTag(repo, tag.trim(), message.trim());
    await this.hooks.finish([repo], `已创建标记 ${tag.trim()}`);
  }

  /* IDEA "Reset HEAD": pick a commit, then the reset mode (the branch menu's dialog). */
  private async resetHead(repo: NativeRepository): Promise<void> {
    const commits = await this.git.log(repo, '', 30);
    if (!commits.length) { await info(`${name(repo)} 还没有提交。`); return; }
    const items: CommitPick[] = commits.map(commit => ({
      label: `$(${commit.parents.length > 1 ? 'git-merge' : 'git-commit'}) ${commit.hash.slice(0, 7)}  ${firstLine(commit.message)}`,
      description: `${commit.author} · ${when(commit.time)}`, commit
    }));
    const picked = await vscode.window.showQuickPick(items, {
      title: `重置 HEAD · ${name(repo)}`, placeHolder: '选择要重置到的提交', matchOnDescription: true
    });
    if (!picked?.commit) return;
    await this.hooks.finish([repo], await this.actions.resetTo(picked.commit, repo));
  }

  /* IDEA "Manage Remotes": the built-in Git prompts for the name and URL. */
  private async remotes(repo: NativeRepository): Promise<void> {
    const current = await this.git.remotes(repo);
    type RemotePick = vscode.QuickPickItem & { action: 'add' | 'remove' };
    const picked = await vscode.window.showQuickPick<RemotePick>([
      { label: '$(add) 添加远程…', action: 'add' },
      { label: '$(remove) 移除远程…', action: 'remove', description: current.join('、') || '没有远程' }
    ], { title: `管理远程 · ${name(repo)}`, placeHolder: current.length ? `远程：${current.join('、')}` : '这个仓库还没有远程' });
    if (!picked) return;
    if (picked.action === 'add') await vscode.commands.executeCommand('git.addRemote');
    else if (current.length) await vscode.commands.executeCommand('git.removeRemote');
    await this.hooks.refresh();
  }
}
