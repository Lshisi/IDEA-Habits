import * as vscode from 'vscode';
import * as path from 'node:path';
import { errorText, GitClient, nul } from './git';
import { GitOperationResult, NativeRepository, PendingLocalChanges, RepositoryOperation, UpdateMode } from './types';

const name = (repo: NativeRepository) => path.basename(repo.rootUri.fsPath);
const editorEnv = { GIT_EDITOR: 'true', LC_ALL: 'C' };

export class GitOperations {
  private readonly running = new Map<string, string>();
  private readonly states = new Map<string, RepositoryOperation>();
  /* Files marked resolved since the operation began, for IDEA's "Revert Resolved". */
  private readonly resolved = new Map<string, Set<string>>();
  private readonly pending: Record<string, PendingLocalChanges>;

  constructor(readonly git: GitClient, private readonly storage: vscode.Memento,
    private readonly changed: (repos: NativeRepository[]) => Promise<void>, private readonly localBusy: () => boolean) {
    this.pending = storage.get<Record<string, PendingLocalChanges>>('pendingLocalChanges', {});
  }

  get busy(): boolean { return this.localBusy() || this.running.size > 0; }
  get updateMode(): 'merge' | 'rebase' { return this.storage.get<UpdateMode>('gitUpdateMode', 'merge') === 'rebase' ? 'rebase' : 'merge'; }
  get preserveChanges(): boolean { return this.storage.get<boolean>('gitPreserveChanges', true); }
  hasPending(repoId: string): boolean { return !!this.pending[repoId]; }
  get snapshot(): RepositoryOperation[] {
    return [...this.states.values()].map(state => ({ ...state, running: this.running.get(state.repoId), pending: this.pending[state.repoId],
      resolved: this.resolved.get(state.repoId)?.size }));
  }

  async refreshState(repo: NativeRepository): Promise<void> {
    const repoId = repo.rootUri.toString();
    const operation = await this.git.operation(repo);
    const resolved = this.resolved.get(repoId);
    if (resolved) {
      for (const change of repo.state.mergeChanges) {
        resolved.delete(path.relative(repo.rootUri.fsPath, change.uri.fsPath).split(path.sep).join('/'));
      }
      if (!operation) resolved.clear();
      if (!resolved.size) this.resolved.delete(repoId);
    }
    this.states.set(repoId, { repoId, repoName: name(repo), operation, conflicts: repo.state.mergeChanges.length });
  }

  remove(repo: NativeRepository): void {
    this.states.delete(repo.rootUri.toString());
    this.resolved.delete(repo.rootUri.toString());
  }

  async run<T>(title: string, repos: NativeRepository[], action: (progress: vscode.Progress<{message?: string}>, token: vscode.CancellationToken) => Promise<T>,
    cancellable = false): Promise<T> {
    if (this.busy) throw new Error('已有 Git 操作正在进行，请等待完成。');
    for (const repo of repos) this.running.set(repo.rootUri.toString(), title);
    try {
      await this.changed([]);
      return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable }, action);
    } finally {
      this.running.clear();
      const refreshed = await Promise.allSettled(repos.map(async repo => { await repo.status(); await this.refreshState(repo); }));
      refreshed.forEach((result, index) => {
        if (result.status === 'rejected') this.git.output.appendLine(`${name(repos[index])} · 刷新失败：${errorText(result.reason)}`);
      });
      await this.changed(repos);
    }
  }

  async each(title: string, repos: NativeRepository[], action: (repo: NativeRepository) => Promise<string>): Promise<string> {
    return this.run(title, repos, async progress => {
      const results: GitOperationResult[] = [];
      for (const repo of repos) {
        progress.report({ message: name(repo) });
        try { results.push({ repoName: name(repo), success: true, message: await action(repo) }); }
        catch (error) { results.push({ repoName: name(repo), success: false, message: errorText(error) }); }
      }
      return this.summarize(results);
    });
  }

  private summarize(results: GitOperationResult[]): string {
    const text = results.map(result => `${result.repoName}${result.remote ? ` / ${result.remote}` : ''} · ${result.message}`).join('\n');
    this.git.output.appendLine(text);
    if (results.some(result => !result.success)) throw new Error(text);
    return text;
  }

  async fetch(repos: NativeRepository[]): Promise<string> {
    return this.run('获取远端更新（取消将停止后续请求）', repos, async (progress, token) => {
      const results: GitOperationResult[] = [];
      for (const repo of repos) {
        const remotes = await this.git.remotes(repo);
        if (!remotes.length) results.push({ repoName: name(repo), success: true, message: '没有远端，已跳过' });
        for (const remote of remotes) {
          if (token.isCancellationRequested) {
            const summary = this.summarize(results);
            return `${summary}\n已取消剩余获取请求。`;
          }
          progress.report({ message: `${name(repo)} / ${remote}` });
          try {
            const before = new Map((await this.git.branches(repo)).filter(branch => branch.kind === 'tag' || branch.ref.startsWith(`refs/remotes/${remote}/`))
              .map(branch => [branch.ref, branch.commit]));
            await repo.fetch({ remote, prune: true });
            const after = new Map((await this.git.branches(repo)).filter(branch => branch.kind === 'tag' || branch.ref.startsWith(`refs/remotes/${remote}/`))
              .map(branch => [branch.ref, branch.commit]));
            const added = [...after.keys()].filter(ref => !before.has(ref));
            const updated = [...after.keys()].filter(ref => before.has(ref) && before.get(ref) !== after.get(ref));
            const deleted = [...before.keys()].filter(ref => !after.has(ref));
            this.git.output.appendLine([...added.map(ref => `新增 ${ref}`), ...updated.map(ref => `更新 ${ref}`), ...deleted.map(ref => `清理 ${ref}`)].join('\n'));
            results.push({ repoName: name(repo), remote, success: true,
              message: added.length + updated.length + deleted.length ? `新增 ${added.length}，更新 ${updated.length}，清理 ${deleted.length} 个引用` : '远端引用已是最新' });
          } catch (error) { results.push({ repoName: name(repo), remote, success: false, message: errorText(error) }); }
        }
      }
      return this.summarize(results);
    }, true);
  }

  async ready(repo: NativeRepository): Promise<void> {
    const operation = await this.git.operation(repo);
    if (operation || repo.state.mergeChanges.length) throw new Error('请先解决当前冲突，并使用提交面板中的“继续”或“中止”完成 Git 操作。');
    if (this.pending[repo.rootUri.toString()]) throw new Error('还有待恢复的本地修改，请先在提交面板中完成恢复。');
  }

  private savePending(): Thenable<void> { return this.storage.update('pendingLocalChanges', this.pending); }

  async preserve(repo: NativeRepository, title: string, action: () => Promise<void>): Promise<void> {
    await this.ready(repo);
    await this.git.saveRepository(repo);
    const id = repo.rootUri.toString();
    if ((await this.git.readState(repo)).changes.length) {
      await this.git.stashPush(repo, `IDEA Habits · ${title}前的本地修改`, true);
      this.pending[id] = { stash: (await this.git.run(repo, ['rev-parse', '--verify', 'refs/stash'])).trim(), phase: 'saved' };
      await this.savePending();
    }
    let failure: unknown;
    try { await action(); }
    catch (error) { failure = error; }
    if (!await this.git.operation(repo) && !(await this.git.readState(repo)).changes.some(file => file.conflict)) {
      try { await this.restoreLocal(repo); }
      catch (error) { failure = failure ? new Error(`${errorText(failure)}\n${errorText(error)}`) : error; }
    }
    if (failure) {
      const note = this.pending[id]?.phase === 'saved' ? '\n本地修改仍保存在贮藏中，完成或中止当前操作后可恢复。' : '';
      throw new Error(errorText(failure) + note);
    }
  }

  async restoreLocal(repo: NativeRepository): Promise<void> {
    const id = repo.rootUri.toString();
    const pending = this.pending[id];
    if (!pending) return;
    if (await this.git.operation(repo) || (await this.git.readState(repo)).changes.some(file => file.conflict)) {
      throw new Error('当前操作或冲突尚未完成，本地修改继续保存在贮藏中。');
    }
    if (pending.phase !== 'saved') {
      const choice = await vscode.window.showWarningMessage('结束本地修改恢复？', { modal: true,
        detail: '请确认已检查并解决应用贮藏时的冲突。原贮藏将继续保留，可在“贮藏”中查看。' }, '已检查，结束恢复');
      if (!choice) return;
      delete this.pending[id]; await this.savePending(); return;
    }
    pending.phase = 'restoring'; await this.savePending();
    try {
      await this.git.run(repo, ['stash', 'apply', '--index', pending.stash], undefined, false);
    } catch (error) {
      pending.phase = 'conflicts'; await this.savePending();
      throw new Error(`恢复本地修改未完成：${errorText(error)}\n原贮藏已保留，请检查冲突后点击“完成恢复”。`);
    }
    const entry = (await this.git.stashes(repo)).find(item => item.hash === pending.stash);
    if (entry) await this.git.stashDrop(repo, entry);
    delete this.pending[id]; await this.savePending();
  }

  async smartCheckout(repo: NativeRepository, action: () => Promise<void>): Promise<void> {
    await this.ready(repo);
    await this.git.saveRepository(repo);
    try { await action(); }
    catch (error) {
      if (!/would be overwritten|please commit your changes|local changes.*overwritten/i.test(errorText(error))) throw error;
      const choice = await vscode.window.showWarningMessage('本地修改阻挡了分支切换。', { modal: true,
        detail: `${name(repo)}\n${errorText(error)}\n智能检出会贮藏本地修改，切换后恢复；发生冲突时保留贮藏。` }, '智能检出');
      if (!choice) throw new Error('已取消检出，本地修改保持原样。');
      await this.preserve(repo, '切换分支', action);
    }
  }

  async chooseUpdate(repos: NativeRepository[]): Promise<string | undefined> {
    const previous = this.storage.get<UpdateMode>('gitUpdateMode', 'merge');
    const modes = [
      { label: '合并', description: '获取远端后合并上游分支', mode: 'merge' as const, picked: previous === 'merge' },
      { label: '变基', description: '获取远端后将本地提交变基到上游', mode: 'rebase' as const, picked: previous === 'rebase' },
      { label: '仅获取', description: '更新远端引用，不改动工作区', mode: 'fetch' as const, picked: previous === 'fetch' }
    ].sort((a, b) => Number(b.mode === previous) - Number(a.mode === previous));
    const mode = await vscode.window.showQuickPick(modes, { title: `更新项目 · ${repos.map(name).join('、')}`, placeHolder: '上次使用的方式排在第一项' });
    if (!mode) return;
    await this.storage.update('gitUpdateMode', mode.mode);
    if (mode.mode === 'fetch') return this.fetch(repos);
    const save = this.storage.get<boolean>('gitPreserveChanges', true);
    const policies = [
      { label: '贮藏并恢复本地修改', description: '包含未跟踪文件；冲突解决后再恢复', preserve: true, picked: save },
      { label: '保留本地修改直接更新', description: '由 Git 检查修改是否会被覆盖', preserve: false, picked: !save }
    ].sort((a, b) => Number(b.preserve === save) - Number(a.preserve === save));
    const policy = await vscode.window.showQuickPick(policies, { title: '更新项目 · 本地修改', placeHolder: '上次使用的处理方式排在第一项' });
    if (!policy) return;
    await this.storage.update('gitPreserveChanges', policy.preserve);
    return this.update(repos, mode.mode, policy.preserve);
  }

  async update(repos: NativeRepository[], mode: 'merge' | 'rebase', preserve = true, target?: string): Promise<string> {
    return this.each('更新项目', repos, repo => this.updateOne(repo, mode, preserve, target));
  }

  async updateOne(repo: NativeRepository, mode: 'merge' | 'rebase', preserve: boolean, target?: string): Promise<string> {
    await this.ready(repo); await this.git.saveRepository(repo); await repo.status();
    const current = repo.state.HEAD?.name;
    if (!current) throw new Error('分离 HEAD，无法更新当前分支。');
    const branches = await this.git.branches(repo);
    const branch = branches.find(item => item.ref === `refs/heads/${current}`);
    if (!branch) throw new Error('当前分支尚无提交，请先提交后再更新。');
    let ref = target ?? branch.upstream?.ref;
    if (!ref) {
      const picked = await vscode.window.showQuickPick(branches.filter(item => item.kind === 'remote').map(item => ({ label: item.name, ref: item.ref })),
        { title: `${name(repo)} · 为 ${current} 选择上游分支`, placeHolder: '选择后将设为该分支的上游' });
      if (!picked) throw new Error('未选择上游分支，已取消更新。');
      ref = picked.ref;
      await this.git.run(repo, ['branch', `--set-upstream-to=${ref}`, '--', current], undefined, false);
    }
    const remote = repo.state.remotes.map(item => item.name).sort((a, b) => b.length - a.length)
      .find(item => ref!.startsWith(`refs/remotes/${item}/`));
    if (remote) await repo.fetch({ remote, prune: true });
    const actual = (await this.git.run(repo, ['symbolic-ref', '--short', 'HEAD'])).trim();
    if (actual !== current) throw new Error('获取期间当前分支发生变化，已停止更新，请重新选择分支。');
    if (!(await this.git.branches(repo)).some(item => item.ref === ref)) throw new Error('上游分支已不存在，请重新选择上游。');
    const integrate = async () => {
      await this.git.run(repo, mode === 'rebase' ? ['rebase', ref!] : ['merge', '--no-edit', '--', ref!], undefined, false, editorEnv);
    };
    if (preserve) await this.preserve(repo, '更新项目', integrate);
    else await integrate();
    return `已${mode === 'rebase' ? '变基到' : '合并'} ${ref.replace(/^refs\/(remotes|heads)\//, '')}`;
  }

  async resume(repo: NativeRepository, action: 'continue' | 'skip' | 'abort' | 'restore'): Promise<string> {
    return this.each(action === 'restore' ? '恢复本地修改' : '处理 Git 操作', [repo], async repo => {
      await this.git.saveRepository(repo);
      if (action === 'restore') { await this.restoreLocal(repo); return '本地修改恢复已处理'; }
      const operation = await this.git.operation(repo);
      if (!operation) throw new Error('当前没有待继续的 Git 操作。');
      if (action === 'skip' && operation === 'merge') throw new Error('合并不支持跳过。');
      if (action === 'abort' || action === 'skip') {
        const choice = await vscode.window.showWarningMessage(`${action === 'abort' ? '中止' : '跳过当前提交并继续'} ${operation}？`,
          { modal: true, detail: `${name(repo)}\n${action === 'abort' ? '本次操作中的冲突解决修改可能被撤销；操作前贮藏的修改会保留并恢复。' : '当前提交的修改将被跳过。'}` }, action === 'abort' ? '中止' : '跳过');
        if (!choice) return '已取消';
      }
      if (action === 'continue' && (await this.git.readState(repo)).changes.some(file => file.conflict)) throw new Error('请先解决并标记所有冲突，再继续。');
      await this.git.run(repo, [operation, `--${action}`], undefined, false, editorEnv);
      if (!await this.git.operation(repo)) await this.restoreLocal(repo);
      return `已${action === 'abort' ? '中止' : action === 'skip' ? '跳过' : '继续'} ${operation}`;
    });
  }

  async markResolved(repo: NativeRepository, files: string[]): Promise<string> {
    return this.each('标记冲突已解决', [repo], async repo => {
      await this.git.saveChanges(repo, files.map(path => ({ path })));
      await this.git.run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(files), false);
      const id = repo.rootUri.toString();
      this.resolved.set(id, new Set([...this.resolved.get(id) ?? [], ...files]));
      return `已标记 ${files.length} 个文件为已解决`;
    });
  }

  /* IDEA's merge window "Apply": the merged result replaces the working file and is staged, which resolves it.
   * A file both sides deleted is removed instead of being written back empty. */
  async applyMerge(repo: NativeRepository, file: string, content: string, remove = false): Promise<void> {
    await this.git.saveChanges(repo, [{ path: file }]);
    if (remove) {
      await this.git.run(repo, ['rm', '-f', '--', file], undefined, false);
    } else {
      const uri = this.git.fileUri(repo, file);
      const document = await vscode.workspace.openTextDocument(uri);
      const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
        content.replace(/\r\n?/g, '\n').replace(/\n/g, eol));
      if (!await vscode.workspace.applyEdit(edit)) throw new Error(`无法写入合并结果：${file}`);
      if (!await document.save()) throw new Error(`无法保存文件：${file}`);
    }
    await this.markResolved(repo, [file]);
  }

  /* IDEA "Accept Yours" / "Accept Theirs": one side of each conflicted file, which is then resolved. Git calls the
   * commits being replayed "theirs" during a rebase, so there IDEA's sides are the other way round. */
  async accept(repo: NativeRepository, files: string[], side: 'ours' | 'theirs'): Promise<string> {
    const action = side === 'ours' ? '接受己方' : '接受对方';
    return this.each(action, [repo], async repo => {
      await this.git.saveChanges(repo, files.map(path => ({ path })));
      const rebase = (await this.git.operation(repo)) === 'rebase';
      const stage = (side === 'ours') !== rebase ? 2 : 3;
      const version = stage === 2 ? '--ours' : '--theirs';
      /* A deleted side has no stage: accepting it removes the file instead of checking it out. */
      const present: string[] = [];
      const missing: string[] = [];
      for (const file of files) {
        const stages = await this.git.conflictStages(repo, file);
        if (!stages.length) throw new Error(`${file} 已不再处于冲突状态。`);
        stages.includes(stage) ? present.push(file) : missing.push(file);
      }
      if (present.length) await this.git.run(repo, ['checkout', version, '--pathspec-from-file=-', '--pathspec-file-nul'], nul(present), false);
      if (missing.length) await this.git.run(repo, ['rm', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(missing), false);
      await this.git.run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(files), false);
      const id = repo.rootUri.toString();
      this.resolved.set(id, new Set([...this.resolved.get(id) ?? [], ...files]));
      return `已${action} ${files.length} 个文件`;
    });
  }

  /* IDEA "Revert Resolved": the files resolved since the operation began get their conflict markers back. */
  async revertResolved(repo: NativeRepository): Promise<string> {
    const files = [...this.resolved.get(repo.rootUri.toString()) ?? []];
    if (!files.length) throw new Error('没有可还原的已解决文件。');
    const choice = await vscode.window.showWarningMessage(`还原 ${files.length} 个已解决的文件为冲突状态？`, { modal: true,
      detail: `${name(repo)}\n${files.join('\n')}\n文件内容会被冲突标记替换。` }, '还原已解决');
    if (choice !== '还原已解决') return '已取消。';
    return this.each('还原已解决', [repo], async repo => {
      await this.git.saveRepository(repo);
      await this.git.run(repo, ['checkout', '-m', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(files), false);
      this.resolved.delete(repo.rootUri.toString());
      return `已还原 ${files.length} 个文件`;
    });
  }

  /* IDEA "Apply Patch": the patch onto the working tree, all of it or nothing (git apply). */
  async applyPatch(repos: NativeRepository[], patch: string): Promise<string> {
    return this.each('应用补丁', repos, async repo => {
      await this.ready(repo);
      await this.git.saveRepository(repo);
      await repo.apply(patch);
      return '已应用补丁';
    });
  }
}
