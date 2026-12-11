import * as vscode from 'vscode';
import * as path from 'node:path';
import { GitClient, errorText } from './git';
import { Comparison, emptyUri, workingDiff } from './diff';
import { GitActions } from './actions';
import { Branch, Change, Commit, GitApi, NativeRepository } from './types';
import { GitOperations } from './gitOperations';
import { patchFiles, repoPatch } from './shelfPatch';

export const FILE_ACTIONS = [
  'commit', 'annotate', 'diff', 'diffNewTab', 'open', 'compareRevision', 'compareBranch', 'history', 'currentRevision',
  'rollback', 'delete', 'createPatch', 'copyPatch', 'shelve', 'refresh',
  'push', 'pull', 'fetch', 'merge', 'rebase', 'branches', 'newBranch', 'newTag', 'resetHead', 'stash', 'unstash', 'remotes', 'resolve', 'markResolved',
  'acceptYours', 'acceptTheirs'
] as const;
export type FileAction = typeof FILE_ACTIONS[number];

export type ChangeGroup = { repo: NativeRepository; files: Change[] };

/* What the file menu needs from the Commit tool window: the draft message, refreshes and the shared diff slot. */
export interface FileMenuHooks {
  commit(groups: ChangeGroup[], message: string): Promise<void>;
  draft(): string;
  refresh(): Promise<void>;
  /* Refreshes the repositories, reloads the log and reports the outcome, like the branch menu does. */
  finish(repos: NativeRepository[], notice: string | undefined): Promise<void>;
  openDiff(comparison: Comparison, newTab?: boolean): Promise<void>;
  rollback(groups: ChangeGroup[]): Promise<void>;
  shelve(groups: ChangeGroup[]): Promise<void>;
  showStashTab(): Promise<void>;
  showFileHistory(repo: NativeRepository, file: string): Promise<void>;
  /* IDEA "Resolve Conflicts…": the conflicts dialog, or the merge window for one file. */
  resolve(repo: NativeRepository): Promise<void>;
  resolveFile(repo: NativeRepository, file: string): Promise<void>;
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
  return { name: head.name, ref: `refs/heads/${head.name}`, current: true, kind: 'local', repoId, repoName: name(repo), commit: head.commit ?? '' };
};

export class FileMenu {
  constructor(private readonly api: GitApi, private readonly git: GitClient, private readonly actions: GitActions,
    private readonly operations: GitOperations, private readonly hooks: FileMenuHooks) {}

  async runMany(action: FileAction, groups: ChangeGroup[]): Promise<void> {
    const all = groups.flatMap(group => group.files);
    const repos = groups.map(group => group.repo);
    if (!all.length) throw new Error('请选择要操作的文件。');
    if (action === 'push') {
      const refs = repos.map(repo => ({ repo, branch: currentBranch(repo) }));
      if (refs.some(ref => !ref.branch)) throw new Error('分离 HEAD 没有可推送的分支。');
      await this.actions.branch('push', refs as {repo: NativeRepository; branch: Branch}[]); return;
    }
    if (action === 'fetch') { await this.hooks.finish(repos, await this.operations.fetch(repos)); return; }
    if (action === 'pull') { await this.hooks.finish(repos, await this.operations.chooseUpdate(repos)); return; }
    if (action === 'newBranch') { await this.hooks.finish(repos, await this.actions.createBranch(repos)); return; }
    if (action === 'refresh') { await this.hooks.refresh(); return; }
    if (action === 'unstash') { await this.hooks.showStashTab(); return; }
    if (action === 'resolve') {
      for (const repo of new Set(groups.map(group => group.repo))) await this.hooks.resolve(repo);
      return;
    }
    if (action === 'markResolved') {
      for (const group of groups) await this.hooks.finish([group.repo], await this.operations.markResolved(group.repo, group.files.map(file => file.path)));
      return;
    }
    if (action === 'acceptYours' || action === 'acceptTheirs') {
      for (const group of groups) {
        const files = group.files.filter(file => file.conflict).map(file => file.path);
        if (files.length) await this.hooks.finish([group.repo], await this.operations.accept(group.repo, files, action === 'acceptYours' ? 'ours' : 'theirs'));
      }
      return;
    }
    if (['commit', 'rollback', 'shelve', 'stash', 'createPatch', 'copyPatch'].includes(action) && all.some(file => file.conflict)) {
      throw new Error('所选文件包含未解决的冲突，请先解决。');
    }
    if (action === 'commit') {
      const message = await vscode.window.showInputBox({ title: `提交选中的 ${all.length} 个文件 · ${groups.length} 个仓库`,
        prompt: all.map(file => file.path).join('、'), value: this.hooks.draft(), ignoreFocusOut: true,
        validateInput: value => value.trim() ? undefined : '请输入提交说明。' });
      if (message !== undefined) await this.hooks.commit(groups, message.trim());
      return;
    }
    if (action === 'rollback') { await this.hooks.rollback(groups); return; }
    if (action === 'shelve') { await this.hooks.shelve(groups); return; }
    if (action === 'stash') {
      const message = await vscode.window.showInputBox({ title: `贮藏选中的 ${all.length} 个文件`, value: firstLine(this.hooks.draft()) || '选中的本地修改', ignoreFocusOut: true });
      if (message === undefined) return;
      const note = await this.operations.each('贮藏选中的文件', repos, async repo => {
        const files = groups.find(group => group.repo === repo)!.files;
        await this.operations.ready(repo); await this.git.saveChanges(repo, files);
        await this.git.stashPush(repo, message.trim(), files.some(file => file.untracked), files.map(file => file.path));
        return `已贮藏 ${files.length} 个文件`;
      });
      await this.hooks.finish(repos, note); return;
    }
    if (action === 'createPatch' || action === 'copyPatch') {
      const parts: Buffer[] = [];
      let base = repos[0].rootUri.fsPath;
      const sharedRoot = repos.every(repo => path.parse(repo.rootUri.fsPath).root === path.parse(base).root);
      if (sharedRoot) for (const repo of repos) {
        while (path.relative(base, repo.rootUri.fsPath).split(path.sep)[0] === '..') base = path.dirname(base);
      }
      for (const group of groups) {
        await this.git.saveChanges(group.repo, group.files);
        const patch = Buffer.from(await this.git.patch(group.repo, group.files));
        if (groups.length === 1) parts.push(patch);
        else {
          const root = path.parse(group.repo.rootUri.fsPath).root;
          const prefix = sharedRoot ? path.relative(base, group.repo.rootUri.fsPath).split(path.sep).join('/') :
            path.posix.join(root.replace(/:/g, '').split(path.sep).filter(Boolean).join('/'), path.relative(root, group.repo.rootUri.fsPath).split(path.sep).join('/'));
          for (const file of patchFiles(patch)) parts.push(repoPatch(file, path.posix.join(prefix, file.oldPath ?? file.path), path.posix.join(prefix, file.path)));
        }
      }
      const patch = Buffer.concat(parts);
      if (!patch.length) { await info('所选文件没有可导出的改动。'); return; }
      if (action === 'copyPatch') await vscode.env.clipboard.writeText(patch.toString('utf8'));
      else {
        const target = await vscode.window.showSaveDialog({ title: '从选中的更改创建补丁', defaultUri: vscode.Uri.joinPath(repos[0].rootUri, 'changes.patch'), filters: { Patch: ['patch', 'diff'] } });
        if (target) await vscode.workspace.fs.writeFile(target, patch);
      }
      return;
    }
    if (action === 'delete') {
      const choice = await vscode.window.showWarningMessage(`删除选中的 ${all.length} 个文件？`, { modal: true,
        detail: `${all.map(file => file.path).join('\n')}\n未跟踪文件删除后无法通过 Git 恢复。` }, '删除');
      if (!choice) return;
      await this.operations.each('删除文件', repos, async repo => {
        const files = groups.find(group => group.repo === repo)!.files;
        for (const file of files) if (await exists(this.git.fileUri(repo, file.path))) await vscode.workspace.fs.delete(this.git.fileUri(repo, file.path), { useTrash: false });
        return `已删除 ${files.length} 个文件`;
      });
      return;
    }
    if (action === 'open' || action === 'diff' || action === 'diffNewTab') {
      for (const group of groups) for (const file of group.files) await this.run(action === 'diff' && all.length > 1 ? 'diffNewTab' : action, group.repo, file.path, file);
      return;
    }
    if (all.length !== 1) throw new Error('此操作请只选择一个文件。');
    await this.run(action, groups[0].repo, all[0].path, all[0]);
  }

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
      case 'resolve': await this.hooks.resolveFile(repo, file); return;
      case 'markResolved': await this.hooks.finish([repo], await this.operations.markResolved(repo, [file])); return;
      case 'refresh': await this.hooks.refresh(); return;
    }
    /* Everything else acts on the file's local change. */
    const current = change ?? await this.git.changeAt(repo, file);
    const label = path.basename(file);
    if (action === 'diff' || action === 'diffNewTab') { await this.diff(repo, current, action, label); return; }
    if (action === 'delete' && !current) { await this.delete(repo, file); return; }
    if (!current) { await info(`${label} 没有本地改动。`); return; }
    await this.runMany(action, [{ repo, files: [current] }]);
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
    if (change.conflict) { await this.hooks.resolveFile(repo, change.path); return; }
    await this.hooks.openDiff(workingDiff(this.api, this.git, repo, change), action === 'diffNewTab');
  }

  /* IDEA "Compare with Revision" / "Compare with Branch or Tag": the picked version against the working file. */
  private async compareWith(repo: NativeRepository, file: string, kind: 'revision' | 'ref'): Promise<void> {
    const label = path.basename(file);
    if (!await this.git.inHead(repo, file)) { await info(`${label} 还没有提交，没有可比较的版本。`); return; }
    let revision: string | undefined;
    /* A commit before a rename holds the file under its earlier name (git.ts log --follow). */
    let revisionPath = file;
    if (kind === 'revision') {
      const commits = await this.git.log(repo, '', 30, [file], undefined, undefined, undefined, true);
      if (!commits.length) { await info(`${label} 在当前分支上还没有提交。`); return; }
      const items: CommitPick[] = commits.map(commit => ({
        label: `$(${commit.parents.length ? 'git-commit' : 'git-branch'}) ${commit.hash.slice(0, 7)}  ${firstLine(commit.message)}`,
        description: `${commit.author} · ${when(commit.time)}`, commit
      }));
      const picked = await vscode.window.showQuickPick(items, {
        title: `与修订比较 · ${label}`, placeHolder: '选择要与当前文件比较的修订', matchOnDescription: true
      });
      if (picked?.commit?.followedPath) { revision = picked.commit.hash; revisionPath = picked.commit.followedPath; }
    } else {
      const picked = await this.pickBranch(repo, `与分支或标签比较 · ${label}`, '选择要与当前文件比较的分支或标签', ['local', 'remote', 'tag']);
      if (picked && picked !== 'new') revision = picked.ref;
    }
    if (!revision) return;
    const uri = this.git.fileUri(repo, file);
    const short = kind === 'revision' ? revision.slice(0, 7) : revision.replace(/^refs\/(heads|remotes|tags)\//, '');
    await this.hooks.openDiff({ left: this.api.toGitUri(this.git.fileUri(repo, revisionPath), revision), right: await exists(uri) ? uri : emptyUri(file),
      source: uri, title: `${label} · ${short} ↔ 当前文件` });
  }

  /* Deleting a clean file is available from the Explorer as well. */
  private async delete(repo: NativeRepository, file: string): Promise<void> {
    const uri = this.git.fileUri(repo, file);
    const label = path.basename(file);
    if (!await exists(uri)) { await info(`${label} 已经不存在。`); return; }
    const confirmed = await vscode.window.showWarningMessage(`删除 ${label}？`, {
      modal: true, detail: `${name(repo)}\n已跟踪的文件会显示为已删除，提交后生效。`
    }, '删除');
    if (confirmed !== '删除') return;
    await this.operations.each('删除文件', [repo], async () => {
      await vscode.workspace.fs.delete(uri, { useTrash: false }); return `已删除 ${label}`;
    });
    await this.hooks.refresh();
  }

  /* IDEA "Push": the current branch of the file's repository, through the branch menu's confirmations. */
  private async push(repo: NativeRepository): Promise<void> {
    const branch = currentBranch(repo);
    if (!branch) { await vscode.window.showErrorMessage(`${name(repo)} 处于分离 HEAD，没有可推送的分支。`); return; }
    await this.hooks.finish([repo], await this.actions.branch('push', [{ repo, branch }]));
  }

  /* IDEA "Pull": fetch, then merge the upstream into the current branch. */
  private async pull(repo: NativeRepository): Promise<void> {
    await this.hooks.finish([repo], await this.operations.chooseUpdate([repo]));
  }

  private async fetch(repo: NativeRepository): Promise<void> {
    await this.hooks.finish([repo], await this.operations.fetch([repo]));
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
  async newTag(repo: NativeRepository, revision?: string): Promise<void> {
    const tag = await vscode.window.showInputBox({
      title: `新建标签 · ${name(repo)}${revision ? ` · ${revision.slice(0, 8)}` : ''}`,
      prompt: '标签名称', placeHolder: 'v1.0.0', ignoreFocusOut: true,
      validateInput: async value => {
        const candidate = value.trim();
        if (!candidate) return '请输入标签名称。';
        try { await this.git.run(repo, ['check-ref-format', `refs/tags/${candidate}`]); }
        catch (error) { return errorText(error); }
        return await this.git.tagExists(repo, candidate) ? '已存在同名标签。' : undefined;
      }
    });
    if (!tag?.trim()) return;
    const message = await vscode.window.showInputBox({ title: `新建标签 ${tag.trim()}`, prompt: '标签说明（留空则创建轻量标签）' });
    if (message === undefined) return;
    await this.hooks.finish([repo], await this.operations.each('创建标签', [repo], async repo => {
      await this.git.createTag(repo, tag.trim(), message.trim(), revision); return `已创建标签 ${tag.trim()}`;
    }));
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
    type RemotePick = vscode.QuickPickItem & { action: 'add' | 'remove' | 'edit' };
    const picked = await vscode.window.showQuickPick<RemotePick>([
      { label: '$(add) 添加远程…', action: 'add' },
      { label: '$(edit) 编辑远程 URL…', action: 'edit', description: current.join('、') },
      { label: '$(remove) 移除远程…', action: 'remove', description: current.join('、') || '没有远程' }
    ], { title: `管理远程 · ${name(repo)}`, placeHolder: current.length ? `远程：${current.join('、')}` : '这个仓库还没有远程' });
    if (!picked) return;
    const remote = picked.action === 'add' ? await vscode.window.showInputBox({ title: `${name(repo)} · 远程名称`,
      validateInput: value => !value.trim() || value.startsWith('-') || /[\s:]/.test(value) || current.includes(value.trim()) ? '请输入未使用的远程名称。' : undefined }) :
      await vscode.window.showQuickPick(current, { title: `${name(repo)} · 选择远程` });
    if (!remote) return;
    if (picked.action === 'remove') {
      if (await vscode.window.showWarningMessage(`移除远程 ${remote}？`, { modal: true, detail: name(repo) }, '移除') !== '移除') return;
      await this.operations.each('移除远程', [repo], async repo => { await repo.removeRemote(remote); return `已移除 ${remote}`; });
    } else {
      const url = await vscode.window.showInputBox({ title: `${name(repo)} · ${remote} 的远程 URL`,
        value: picked.action === 'edit' ? (await this.git.run(repo, ['remote', 'get-url', '--', remote])).trim() : '',
        validateInput: value => value.trim() ? undefined : '请输入远程 URL。' });
      if (!url) return;
      await this.operations.each('保存远程', [repo], async repo => {
        if (picked.action === 'add') await repo.addRemote(remote.trim(), url.trim());
        else await this.git.run(repo, ['remote', 'set-url', '--', remote, url.trim()], undefined, false);
        return `已保存 ${remote}`;
      });
    }
    await this.hooks.refresh();
  }
}
