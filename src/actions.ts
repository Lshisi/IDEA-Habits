import * as vscode from 'vscode';
import * as path from 'node:path';
import { errorText, GitClient } from './git';
import { Branch, Commit, NativeRepository } from './types';
import { GitOperations } from './gitOperations';

export interface RefRepo {
  repo: NativeRepository;
  branch: Branch;
}

export type BranchAction = 'checkout' | 'newBranch' | 'checkoutRebase' | 'compare' | 'rebaseCurrent' | 'merge' |
  'update' | 'push' | 'rename' | 'delete' | 'workingTree' | 'setUpstream' | 'unsetUpstream';

const name = (repo: NativeRepository) => path.basename(repo.rootUri.fsPath);

/* IDEA's branch context menu (Git log → branch tree), applied to every repository holding the branch. */
export class GitActions {
  constructor(private readonly git: GitClient, private readonly log: (text: string) => void,
    private readonly operations: GitOperations, private readonly push: (refs: RefRepo[]) => Promise<void>,
    /* IDEA's "Recent" branches: every local branch the user ends up on is remembered for its repository. */
    private readonly remember: (repo: NativeRepository, branch: string) => void) {}

  private async confirm(message: string, repos: NativeRepository[], action: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(message, {
      modal: true, detail: `${repos.length} 个仓库：\n${repos.map(name).join('\n')}`
    }, action);
    return choice === action;
  }

  private async newName(title: string, current: string, repos: NativeRepository[]): Promise<string | undefined> {
    const value = await vscode.window.showInputBox({
      title, prompt: '输入新的分支名称', value: current, ignoreFocusOut: true,
      validateInput: async value => {
        const candidate = value.trim();
        if (!candidate) return '请输入分支名称。';
        try { await this.git.validBranchName(repos[0], candidate); }
        catch (error) { return error instanceof Error ? error.message : String(error); }
        if (candidate !== current) {
          for (const repo of repos) if (await this.git.branchExists(repo, candidate)) return `${name(repo)} 已存在同名分支。`;
        }
        return undefined;
      }
    });
    return value?.trim();
  }

  private async execute(repo: NativeRepository, args: string[]): Promise<void> {
    this.log(`${name(repo)} · git ${args.join(' ')}`);
    await this.git.run(repo, args, undefined, false, { LC_ALL: 'C', GIT_EDITOR: 'true' });
  }

  /* Returns the local branch the repository ends up on: a tag detaches HEAD, a remote branch creates or reuses a local one. */
  private async checkout(repo: NativeRepository, branch: Branch): Promise<string | undefined> {
    if (branch.kind === 'tag') {
      await this.operations.smartCheckout(repo, () => this.execute(repo, ['checkout', '--detach', branch.ref])); return undefined;
    }
    if (branch.kind === 'local') {
      await this.operations.smartCheckout(repo, () => this.execute(repo, ['checkout', branch.name])); return branch.name;
    }
    const remote = repo.state.remotes.map(item => item.name).sort((a, b) => b.length - a.length)
      .find(remote => branch.ref.startsWith(`refs/remotes/${remote}/`));
    if (!remote) throw new Error('远程分支所属的远端已不存在。');
    let local = branch.ref.slice(`refs/remotes/${remote}/`.length);
    const existing = (await this.git.branches(repo, `refs/heads/${local}`))[0];
    let rebase = false;
    if (existing && existing.upstream?.ref !== branch.ref) {
      const option = await vscode.window.showQuickPick([
        { label: `检出已有本地分支 ${local}`, description: existing.upstream?.ref ?? '未配置上游', action: 'local' },
        { label: `检出并变基到 ${branch.name}`, description: '保留本地提交，并将所选远程分支设为上游', action: 'rebase' },
        { label: '使用其他本地分支名称…', action: 'new' }
      ], { title: `${name(repo)} · 已存在同名本地分支`, placeHolder: '该本地分支没有跟踪所选远程分支，请选择处理方式' });
      if (!option) throw new Error('已取消检出。');
      if (option.action === 'new') {
        const created = await this.newName(`从 ${branch.name} 新建本地分支`, '', [repo]);
        if (!created) throw new Error('已取消检出。');
        local = created;
      } else rebase = option.action === 'rebase';
    }
    const exists = await this.git.branchExists(repo, local);
    await this.operations.smartCheckout(repo, () => this.execute(repo, exists ? ['checkout', local] : ['checkout', '-b', local, '--track', branch.ref]));
    if (rebase) {
      await this.execute(repo, ['branch', `--set-upstream-to=${branch.ref}`, '--', local]);
      await this.operations.preserve(repo, '检出并变基', () => this.execute(repo, ['rebase', branch.ref]));
    }
    return local;
  }

  private async checkoutMany(refs: RefRepo[]): Promise<string> {
    const completed: { repo: NativeRepository; previous: string; branch?: string }[] = [];
    try {
      return await this.operations.each('检出分支', refs.map(ref => ref.repo), async repo => {
        const branch = refs.find(ref => ref.repo === repo)!.branch;
        const before = repo.state.HEAD;
        const previous = before?.name ?? before?.commit;
        const checkedOut = await this.checkout(repo, branch);
        if (checkedOut) this.remember(repo, checkedOut);
        if (previous) completed.push({ repo, previous, branch: before?.name });
        return `已检出 ${branch.name}`;
      });
    } catch (error) {
      if (completed.length && await this.confirm('部分仓库未能检出，是否将已完成的仓库切回原分支？', completed.map(item => item.repo), '切回原分支')) {
        await this.operations.each('恢复原分支', completed.map(item => item.repo), async repo => {
          const done = completed.find(item => item.repo === repo)!;
          const previous = done.previous;
          await this.operations.smartCheckout(repo, () => this.execute(repo, ['checkout', previous]));
          if (done.branch) this.remember(repo, done.branch);
          return `已切回 ${previous}`;
        });
      }
      throw error;
    }
  }

  async branch(action: BranchAction, refs: RefRepo[]): Promise<string | undefined> {
    if (!refs.length) return '没有需要操作的仓库。';
    const repos = refs.map(ref => ref.repo);
    const branch = refs[0].branch;
    const title = branch.name;
    switch (action) {
      case 'checkout': {
        if (branch.kind === 'local') {
          const targets = refs.filter(ref => !ref.branch.current);
          if (!targets.length) return `${title} 已经是当前分支。`;
          if (!await this.confirm(`检出分支 ${title}？`, targets.map(ref => ref.repo), '检出')) return '已取消。';
          return this.checkoutMany(targets);
        } else if (branch.kind === 'remote') {
          if (!await this.confirm(`检出远程分支 ${title}？`, repos, '检出')) return '已取消。';
          return this.checkoutMany(refs);
        } else {
          if (!await this.confirm(`检出标签 ${title}（分离 HEAD）？`, repos, '检出')) return '已取消。';
          return this.checkoutMany(refs);
        }
      }
      case 'newBranch': {
        const created = await this.newName(`从 ${title} 新建分支`, '', repos);
        if (!created) return '已取消。';
        if (!await this.confirm(`从 ${title} 创建并检出分支 ${created}？`, repos, '创建')) return '已取消。';
        return this.operations.each('新建分支', repos, async repo => {
          const ref = refs.find(ref => ref.repo === repo)!;
          await this.operations.smartCheckout(repo, () => this.execute(repo, ['checkout', '-b', created, ref.branch.ref]));
          this.remember(repo, created);
          return `已创建分支 ${created}`;
        });
      }
      case 'checkoutRebase': {
        if (!await this.confirm(`检出 ${title}，并把 ${title} 变基到当前分支之上？`, repos, '变基')) return '已取消。';
        return this.operations.each('检出并变基', repos, async repo => {
          const current = repo.state.HEAD?.name;
          const selected = refs.find(ref => ref.repo === repo)!.branch;
          if (!current || current === selected.name) return '已是当前分支';
          await this.operations.preserve(repo, '检出并变基', async () => {
            await this.execute(repo, ['checkout', selected.name]); await this.execute(repo, ['rebase', current]);
          });
          this.remember(repo, selected.name);
          return `已检出并变基 ${title}`;
        });
      }
      case 'rebaseCurrent': {
        if (!await this.confirm(`将各仓库的当前分支变基到 ${title} 之上？`, repos, '变基')) return '已取消。';
        return this.operations.each('变基当前分支', repos, async repo => {
          await this.operations.preserve(repo, '变基', () => this.execute(repo, ['rebase', refs.find(ref => ref.repo === repo)!.branch.ref]));
          return `已变基到 ${title}`;
        });
      }
      case 'merge': {
        if (!await this.confirm(`将 ${title} 合并到各仓库的当前分支？`, repos, '合并')) return '已取消。';
        return this.operations.each('合并分支', repos, async repo => {
          await this.operations.preserve(repo, '合并', () => this.execute(repo, ['merge', '--no-edit', '--', refs.find(ref => ref.repo === repo)!.branch.ref]));
          return `已合并 ${title}`;
        });
      }
      case 'update': {
        return this.operations.each('更新所选分支', repos, async repo => {
          const selected = refs.find(ref => ref.repo === repo)!.branch;
          await this.operations.ready(repo);
          if (selected.current) return this.operations.updateOne(repo, this.operations.updateMode, this.operations.preserveChanges);
          return this.git.updateBranch(repo, selected.ref);
        });
      }
      case 'push': await this.push(refs); return undefined;
      case 'setUpstream': {
        const tracked = new Map<string, { name: string; repos: string[] }>();
        for (const repo of repos) {
          for (const item of (await this.git.branches(repo)).filter(item => item.kind === 'remote')) {
            const entry = tracked.get(item.ref) ?? { name: item.name, repos: [] };
            entry.repos.push(name(repo));
            tracked.set(item.ref, entry);
          }
        }
        if (!tracked.size) throw new Error(`${title} 所在的仓库没有远程分支，请先获取远端更新。`);
        const picked = await vscode.window.showQuickPick([...tracked].map(([ref, entry]) => ({
          label: entry.name, description: entry.repos.length === repos.length ? '' : `仅 ${entry.repos.join('、')} 中有`, ref
        })), { title: `${title} 的上游分支`, placeHolder: '选择要跟踪的远程分支', matchOnDescription: true });
        if (!picked) return '已取消。';
        return this.operations.each('设置上游', repos, async repo => {
          const selected = refs.find(ref => ref.repo === repo)!.branch;
          if (!(await this.git.branches(repo, picked.ref)).length) return `${name(repo)}：没有远程分支 ${picked.label}，已跳过`;
          await this.execute(repo, ['branch', `--set-upstream-to=${picked.ref}`, '--', selected.name]);
          return `已将 ${picked.label} 设为 ${selected.name} 的上游`;
        });
      }
      case 'unsetUpstream': {
        const tracked = refs.filter(ref => ref.branch.upstream);
        if (!tracked.length) return `${title} 没有上游分支。`;
        return this.operations.each('取消上游', tracked.map(ref => ref.repo), async repo => {
          const selected = refs.find(ref => ref.repo === repo)!.branch;
          await this.execute(repo, ['branch', '--unset-upstream', '--', selected.name]);
          return `已取消 ${selected.name} 的上游`;
        });
      }
      case 'rename': {
        const renamed = await this.newName(`重命名分支 ${title}`, title, repos);
        if (!renamed || renamed === title) return '已取消。';
        return this.operations.each('重命名分支', repos, async repo => {
          await this.operations.ready(repo);
          await this.execute(repo, ['branch', '-m', refs.find(ref => ref.repo === repo)!.branch.name, renamed]);
          return `已重命名为 ${renamed}`;
        });
      }
      case 'delete': {
        const targets = branch.kind === 'local' ? refs.filter(ref => !ref.branch.current) : refs;
        const skipped = repos.length - targets.length;
        if (!targets.length) return `${title} 是当前分支，不能删除。`;
        if (!await this.confirm(branch.kind === 'local' ? `删除分支 ${title}？` : branch.kind === 'remote' ? `删除远程分支 ${title}？` : `删除标签 ${title}？`,
          targets.map(ref => ref.repo), '删除')) return '已取消。';
        return this.operations.each('删除分支或标签', targets.map(ref => ref.repo), async repo => {
          const ref = targets.find(ref => ref.repo === repo)!;
          await this.operations.ready(repo);
          if (branch.kind === 'local') {
            try { await this.execute(ref.repo, ['branch', '-d', ref.branch.name]); }
            catch (error) {
              if (!/not fully merged/i.test(errorText(error))) throw error;
              const force = await vscode.window.showWarningMessage(`${name(ref.repo)}：${title} 没有完全合并，仍要强制删除？`, {
                modal: true, detail: error instanceof Error ? error.message : String(error)
              }, '强制删除');
              if (force !== '强制删除') return '已取消删除';
              await this.execute(ref.repo, ['branch', '-D', ref.branch.name]);
            }
          } else if (branch.kind === 'remote') {
            const remote = repo.state.remotes.map(item => item.name).sort((a, b) => b.length - a.length)
              .find(remote => ref.branch.ref.startsWith(`refs/remotes/${remote}/`));
            if (!remote) throw new Error('远端已不存在。');
            await repo.push(remote, `:refs/heads/${ref.branch.ref.slice(`refs/remotes/${remote}/`.length)}`);
          } else {
            await this.execute(ref.repo, ['tag', '-d', ref.branch.name]);
          }
          return skipped ? `已删除 ${title}（另有 ${skipped} 个仓库为当前分支，已跳过）` : `已删除 ${title}`;
        });
      }
      case 'workingTree':
      case 'compare':
        return undefined;
    }
  }

  async checkoutRevision(commit: Commit, repo: NativeRepository): Promise<string | undefined> {
    if (!await this.confirm(`检出修订版本 ${commit.hash.slice(0, 7)}（分离 HEAD）？`, [repo], '检出')) return '已取消。';
    return this.operations.each('检出修订', [repo], async repo => {
      await this.operations.smartCheckout(repo, () => this.execute(repo, ['checkout', '--detach', commit.hash]));
      return `已检出 ${commit.hash.slice(0, 7)}`;
    });
  }

  /* IDEA log toolbar "New Branch": create from HEAD and check out, in every repository in scope. */
  async createBranch(repos: NativeRepository[]): Promise<string | undefined> {
    if (!repos.length) return '没有需要操作的仓库。';
    const created = await this.newName('新建分支', '', repos);
    if (!created) return '已取消。';
    if (!await this.confirm(`在当前提交上创建并检出分支 ${created}？`, repos, '创建')) return '已取消。';
    return this.operations.each('新建分支', repos, async repo => {
      await this.operations.smartCheckout(repo, () => this.execute(repo, ['checkout', '-b', created]));
      this.remember(repo, created);
      return `已创建分支 ${created}`;
    });
  }

  async resetTo(commit: Commit, repo: NativeRepository): Promise<string | undefined> {
    const mode = await vscode.window.showQuickPick([
      { label: 'Soft', description: '保留改动并暂存', args: '--soft' },
      { label: 'Mixed', description: '保留改动，不暂存', args: '--mixed' },
      { label: 'Hard', description: '丢弃所有改动！', args: '--hard' }
    ], { title: `将 ${name(repo)} 的当前分支重置到 ${commit.hash.slice(0, 7)}`, placeHolder: '选择重置方式' });
    if (!mode) return '已取消。';
    if (!await this.confirm(`以 ${mode.label} 方式重置 ${name(repo)} 的当前分支到 ${commit.hash.slice(0, 7)}？`, [repo], '重置')) return '已取消。';
    return this.operations.each('重置当前分支', [repo], async repo => {
      await this.operations.ready(repo); await this.git.saveRepository(repo);
      await this.execute(repo, ['reset', mode.args, commit.hash]);
      return `已重置到 ${commit.hash.slice(0, 7)}`;
    });
  }
}
