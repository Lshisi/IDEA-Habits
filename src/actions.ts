import * as vscode from 'vscode';
import * as path from 'node:path';
import { errorText, GitClient } from './git';
import { Branch, BranchPushTarget, Commit, NativeRepository } from './types';

export interface RefRepo {
  repo: NativeRepository;
  branch: Branch;
}

export type BranchAction = 'checkout' | 'newBranch' | 'checkoutRebase' | 'compare' | 'rebaseCurrent' | 'merge' |
  'update' | 'push' | 'rename' | 'delete' | 'workingTree';

const name = (repo: NativeRepository) => path.basename(repo.rootUri.fsPath);

/* IDEA's branch context menu (Git log → branch tree), applied to every repository holding the branch. */
export class GitActions {
  constructor(private readonly git: GitClient, private readonly log: (text: string) => void) {}

  private async confirm(message: string, repos: NativeRepository[], action: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(message, {
      modal: true, detail: `${repos.length} 个仓库：\n${repos.map(name).join('\n')}`
    }, action);
    return choice === action;
  }

  private async newName(title: string, current: string, repos: NativeRepository[]): Promise<string | undefined> {
    return vscode.window.showInputBox({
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
  }

  private async execute(repo: NativeRepository, args: string[]): Promise<void> {
    this.log(`${name(repo)} · git ${args.join(' ')}`);
    await this.git.run(repo, args, undefined, false);
  }

  private async pushBranch(refs: RefRepo[]): Promise<string> {
    const targets: { repo: NativeRepository; branch: Branch; target: BranchPushTarget }[] = [];
    for (const { repo, branch } of refs) {
      const target = await this.git.branchPushTarget(repo, branch.ref);
      if (!target.remote) {
        const remotes = await this.git.remotes(repo);
        if (!remotes.length) throw new Error(`${name(repo)} 没有配置远端。`);
        const remote = await vscode.window.showQuickPick(remotes, { title: `${name(repo)}：选择 ${branch.name} 的推送远端` });
        if (!remote) return '已取消。';
        target.remote = remote;
      }
      targets.push({ repo, branch, target });
    }
    const details = targets.map(({ repo, branch, target }) => `${name(repo)}：${branch.name} → ${target.remote}/${target.destination.slice('refs/heads/'.length)}`);
    const choice = await vscode.window.showWarningMessage(`推送本地分支 ${refs[0].branch.name}？`, { modal: true, detail: details.join('\n') }, '推送');
    if (choice !== '推送') return '已取消。';
    const results: string[] = [];
    for (const { repo, branch, target } of targets) {
      try {
        const args = ['push', '--no-follow-tags'];
        if (target.setUpstream) args.push('--set-upstream');
        await this.execute(repo, [...args, '--', target.remote, `${branch.ref}:${target.destination}`]);
        results.push(`${name(repo)} · 已推送 ${branch.name}`);
      } catch (error) {
        const message = `${name(repo)} · 推送失败，${errorText(error)}`;
        this.log(message);
        results.push(message);
      }
    }
    return results.join('\n');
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
          for (const ref of targets) await this.execute(ref.repo, ['checkout', ref.branch.name]);
        } else if (branch.kind === 'remote') {
          const local = title.replace(/^[^/]+\//, '');
          if (!await this.confirm(`检出远程分支 ${title}，创建并跟踪本地分支 ${local}？`, repos, '检出')) return '已取消。';
          for (const ref of refs) {
            if (await this.git.branchExists(ref.repo, local)) await this.execute(ref.repo, ['checkout', local]);
            else await this.execute(ref.repo, ['checkout', '-b', local, '--track', ref.branch.name]);
          }
        } else {
          if (!await this.confirm(`检出标签 ${title}（分离 HEAD）？`, repos, '检出')) return '已取消。';
          for (const ref of refs) await this.execute(ref.repo, ['checkout', ref.branch.name]);
        }
        return `已检出 ${title}`;
      }
      case 'newBranch': {
        const created = await this.newName(`从 ${title} 新建分支`, '', repos);
        if (!created) return '已取消。';
        if (!await this.confirm(`从 ${title} 创建并检出分支 ${created}？`, repos, '创建')) return '已取消。';
        for (const ref of refs) await this.execute(ref.repo, ['checkout', '-b', created, ref.branch.name]);
        return `已创建分支 ${created}`;
      }
      case 'checkoutRebase': {
        if (!await this.confirm(`检出 ${title}，并把 ${title} 变基到当前分支之上？`, repos, '变基')) return '已取消。';
        for (const ref of refs) {
          const current = ref.repo.state.HEAD?.name;
          if (!current || current === ref.branch.name) continue;
          await this.execute(ref.repo, ['checkout', ref.branch.name]);
          await this.execute(ref.repo, ['rebase', current]);
        }
        return `已检出并变基 ${title}`;
      }
      case 'rebaseCurrent': {
        if (!await this.confirm(`将各仓库的当前分支变基到 ${title} 之上？`, repos, '变基')) return '已取消。';
        for (const ref of refs) await this.execute(ref.repo, ['rebase', ref.branch.name]);
        return `已变基到 ${title}`;
      }
      case 'merge': {
        if (!await this.confirm(`将 ${title} 合并到各仓库的当前分支？`, repos, '合并')) return '已取消。';
        for (const ref of refs) await this.execute(ref.repo, ['merge', '--no-edit', ref.branch.name]);
        return `已合并 ${title}`;
      }
      case 'update': {
        const results: string[] = [];
        for (const { repo, branch } of refs) {
          let result: string;
          try { result = await this.git.updateBranch(repo, branch.ref); }
          catch (error) { result = `更新失败，${errorText(error)}`; }
          const note = `${name(repo)} · ${result}`;
          this.log(note);
          results.push(note);
        }
        return results.join('\n');
      }
      case 'push': return this.pushBranch(refs);
      case 'rename': {
        const renamed = await this.newName(`重命名分支 ${title}`, title, repos);
        if (!renamed || renamed === title) return '已取消。';
        for (const ref of refs) await this.execute(ref.repo, ['branch', '-m', ref.branch.name, renamed]);
        return `已重命名为 ${renamed}`;
      }
      case 'delete': {
        const targets = branch.kind === 'local' ? refs.filter(ref => !ref.branch.current) : refs;
        const skipped = repos.length - targets.length;
        if (!targets.length) return `${title} 是当前分支，不能删除。`;
        if (!await this.confirm(branch.kind === 'local' ? `删除分支 ${title}？` : branch.kind === 'remote' ? `删除远程分支 ${title}？` : `删除标签 ${title}？`,
          targets.map(ref => ref.repo), '删除')) return '已取消。';
        for (const ref of targets) {
          if (branch.kind === 'local') {
            try { await this.execute(ref.repo, ['branch', '-d', ref.branch.name]); }
            catch (error) {
              const force = await vscode.window.showWarningMessage(`${name(ref.repo)}：${title} 没有完全合并，仍要强制删除？`, {
                modal: true, detail: error instanceof Error ? error.message : String(error)
              }, '强制删除');
              if (force !== '强制删除') continue;
              await this.execute(ref.repo, ['branch', '-D', ref.branch.name]);
            }
          } else if (branch.kind === 'remote') {
            const [remote, ...rest] = ref.branch.name.split('/');
            await this.execute(ref.repo, ['push', remote, '--delete', rest.join('/')]);
          } else {
            await this.execute(ref.repo, ['tag', '-d', ref.branch.name]);
          }
        }
        return skipped ? `已删除 ${title}（${skipped} 个仓库中它是当前分支，已跳过）` : `已删除 ${title}`;
      }
      case 'workingTree':
      case 'compare':
        return undefined;
    }
  }

  async checkoutRevision(commit: Commit, repo: NativeRepository): Promise<string | undefined> {
    if (!await this.confirm(`检出修订版本 ${commit.hash.slice(0, 7)}（分离 HEAD）？`, [repo], '检出')) return '已取消。';
    await this.execute(repo, ['checkout', commit.hash]);
    return `已检出 ${commit.hash.slice(0, 7)}`;
  }

  /* IDEA log toolbar "New Branch": create from HEAD and check out, in every repository in scope. */
  async createBranch(repos: NativeRepository[]): Promise<string | undefined> {
    if (!repos.length) return '没有需要操作的仓库。';
    const created = await this.newName('新建分支', '', repos);
    if (!created) return '已取消。';
    if (!await this.confirm(`在当前提交上创建并检出分支 ${created}？`, repos, '创建')) return '已取消。';
    for (const repo of repos) await this.execute(repo, ['checkout', '-b', created]);
    return `已创建分支 ${created}`;
  }

  async resetTo(commit: Commit, repo: NativeRepository): Promise<string | undefined> {
    const mode = await vscode.window.showQuickPick([
      { label: 'Soft', description: '保留改动并暂存', args: '--soft' },
      { label: 'Mixed', description: '保留改动，不暂存', args: '--mixed' },
      { label: 'Hard', description: '丢弃所有改动！', args: '--hard' }
    ], { title: `将 ${name(repo)} 的当前分支重置到 ${commit.hash.slice(0, 7)}`, placeHolder: '选择重置方式' });
    if (!mode) return '已取消。';
    if (!await this.confirm(`以 ${mode.label} 方式重置 ${name(repo)} 的当前分支到 ${commit.hash.slice(0, 7)}？`, [repo], '重置')) return '已取消。';
    await this.execute(repo, ['reset', mode.args, commit.hash]);
    return `已重置到 ${commit.hash.slice(0, 7)}`;
  }
}
