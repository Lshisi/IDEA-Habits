import * as vscode from 'vscode';
import { errorText, GitClient, nul } from './git';
import { GitEditor } from './gitEditor';
import { GitOperations } from './gitOperations';
import { Branch, Commit, NativeRepository } from './types';

type Rewrite = 'editMessage' | 'drop' | 'interactiveRebase';
type Absorb = 'fixup' | 'squash';

const rewriteTitles: Record<Rewrite, string> = {
  editMessage: '编辑提交说明', drop: '丢弃提交', interactiveRebase: '交互式变基'
};
const rewriteResults: Record<Rewrite, string> = {
  editMessage: '提交说明已更新', drop: '已丢弃提交', interactiveRebase: '变基完成'
};
const absorbTitles: Record<Absorb, string> = { fixup: 'Fixup', squash: 'Squash Into' };
const noEditor = { GIT_EDITOR: 'true' };

/* IDEA's log actions that change the history of the checked-out branch. Each one names the branch the selected
 * commit is on and is confirmed before Git runs. */
export class CommitHistory {
  constructor(private readonly git: GitClient, private readonly operations: GitOperations, private readonly editor: GitEditor) {}

  /* The branch that is checked out, provided the commit is part of it. */
  async currentBranch(repo: NativeRepository, commit: Commit): Promise<Branch> {
    const branch = (await this.git.branches(repo)).find(item => item.current);
    if (!branch || !await this.git.isAncestor(repo, commit.hash, branch.commit)) throw new Error('请选择当前检出分支上的提交。');
    return branch;
  }

  /* The dialogs in between give other processes time to move the branch. */
  private async unchangedHead(repo: NativeRepository, branch: Branch): Promise<void> {
    const [current] = await this.git.branches(repo, branch.ref);
    if (!current?.current || current.commit !== branch.commit) throw new Error('当前分支在操作期间发生了变化，请重新选择提交。');
  }

  /* `git rebase -i` without `--rebase-merges` leaves merge commits out of the new history, so the automatic
   * actions refuse such a range; the interactive editor replays the merges. */
  private async requireLinearHistory(repo: NativeRepository, branch: Branch, parent: string): Promise<void> {
    const merges = await this.git.run(repo, ['rev-list', '--merges', '--max-count=1', ...(parent ? [`${parent}..${branch.commit}`] : [branch.commit])]);
    if (merges) throw new Error('所选提交之后有合并提交，请使用「从此处交互式变基」。');
  }

  /* IDEA warns before rewriting commits that a remote branch already has. */
  private async confirm(repo: NativeRepository, question: string, button: string, commit: Commit, branch: Branch, lines: string[]): Promise<boolean> {
    const published = await this.git.run(repo, ['for-each-ref', '--format=%(refname:short)', '--contains', commit.hash, 'refs/remotes']);
    const remotes = published.trim().split('\n').filter(Boolean);
    const choice = await vscode.window.showWarningMessage(question, { modal: true, detail: [
      `${commit.repoName} · ${branch.name}\n${commit.message}`, ...lines,
      ...(remotes.length ? [`远端分支 ${remotes.join('、')} 已包含这条提交，推送时需要强制推送。`] : [])
    ].join('\n\n') }, button);
    return choice === button;
  }

  /* IDEA "Edit Commit Message", "Drop Commit" and "Interactively Rebase from Here". */
  async rewrite(repo: NativeRepository, commit: Commit, action: Rewrite): Promise<string | undefined> {
    if (commit.merge) throw new Error('请选择普通提交。');
    await this.operations.ready(repo);
    const branch = await this.currentBranch(repo, commit);
    const detail = await this.git.detail(repo, commit);
    const id = commit.hash.slice(0, 7);
    const title = rewriteTitles[action];
    const base = detail.parent ? [detail.parent] : ['--root'];
    const newest = commit.hash === branch.commit;
    if (!newest && action !== 'interactiveRebase') await this.requireLinearHistory(repo, branch, detail.parent);
    let message = detail.message;
    if (action === 'editMessage') {
      const edited = await this.editor.edit('message', detail.message, `${title} · ${id}`);
      if (edited === undefined || edited.trim() === message) return;
      message = edited.trim();
    }
    const lines = action === 'drop' ? ['该提交会从当前分支移除。', ...(newest ? [] : ['之后的提交重新应用。'])]
      : action === 'interactiveRebase' ? ['编辑变基列表后开始，可改写说明、调整顺序或删除提交。']
      : newest ? [] : ['这条提交之后的提交会被改写。'];
    if (!await this.confirm(repo, `${title} ${id}？`, title, commit, branch, lines)) return;
    return this.operations.each(title, [repo], async repo => {
      /* IDEA rewords the newest commit in place; anything older is reached by rebasing. */
      if (newest && action === 'editMessage') {
        await this.operations.ready(repo);
        await this.unchangedHead(repo, branch);
        await this.git.run(repo, ['commit', '--amend', '--only', '-m', message], undefined, false, noEditor);
        return rewriteResults[action];
      }
      let completed = true;
      await this.operations.preserve(repo, title, async () => {
        await this.unchangedHead(repo, branch);
        const interactive = action === 'interactiveRebase';
        const args = ['rebase', '-i', '--no-autosquash', '--no-update-refs', interactive ? '--rebase-merges' : '--no-rebase-merges', ...base];
        try {
          completed = await this.editor.run(repo, args, async (kind, text) => {
            if (interactive) return this.editor.edit(kind, text, `${title} · ${branch.name}`);
            if (kind === 'message') return message;
            const mark = (line: string) => {
              const picked = /^pick\s+([0-9a-f]+)(?=\s|$)/.exec(line);
              return picked && commit.hash.startsWith(picked[1]) ? line.replace(/^pick/, action === 'drop' ? 'drop' : 'reword') : line;
            };
            const todo = text.split('\n').map(mark).join('\n');
            if (todo === text) throw new Error('变基列表中没有找到所选提交。');
            return todo;
          });
        } catch (error) {
          throw new Error(`变基未完成：${errorText(error)}\n如因冲突暂停，请在提交面板中解决后继续、跳过或中止。`);
        }
      });
      return completed ? rewriteResults[action] : '已取消。';
    });
  }

  /* IDEA "Undo Commit": the newest commit is taken off the branch and its changes return to the Commit window. */
  async undo(repo: NativeRepository, commit: Commit, restore: (message: string) => Promise<void>): Promise<string | undefined> {
    const branch = await this.currentBranch(repo, commit);
    const detail = await this.git.detail(repo, commit);
    if (commit.hash !== branch.commit || commit.merge || !detail.parent) throw new Error('撤销提交只适用于当前分支最新的普通提交。');
    const id = commit.hash.slice(0, 7);
    if (!await this.confirm(repo, `撤销提交 ${id}？`, '撤销提交', commit, branch,
      ['提交会从分支上撤下，文件改动回到提交面板，提交说明一并恢复。'])) return;
    return this.operations.each('撤销提交', [repo], async repo => {
      await this.operations.ready(repo);
      await this.git.saveRepository(repo);
      await this.unchangedHead(repo, branch);
      await this.git.run(repo, ['reset', '--soft', detail.parent], undefined, false);
      await restore(detail.message);
      return `已撤销提交 ${id}，改动已回到提交面板`;
    });
  }

  /* IDEA "Fixup" / "Squash Into": the tracked local changes are committed onto the selected commit by one
   * automatic rebase. `git commit --fixup` makes the commit that `--autosquash` moves into it; for a squash
   * `--fixup=amend:` carries both messages, which replaces the selected commit's. */
  async absorb(repo: NativeRepository, commit: Commit, mode: Absorb): Promise<string | undefined> {
    if (commit.merge) throw new Error('请选择普通提交。');
    await this.operations.ready(repo);
    await this.git.saveRepository(repo);
    const branch = await this.currentBranch(repo, commit);
    const detail = await this.git.detail(repo, commit);
    const id = commit.hash.slice(0, 7);
    const title = absorbTitles[mode];
    const newest = commit.hash === branch.commit;
    if (!newest) await this.requireLinearHistory(repo, branch, detail.parent);
    const changes = (await this.git.readState(repo)).changes;
    const tracked = changes.filter(file => !file.untracked);
    if (!tracked.length) throw new Error('没有可并入的已跟踪文件改动。');
    const untracked = changes.length - tracked.length;
    let message = detail.message;
    if (mode === 'squash') {
      const added = await vscode.window.showInputBox({ title: `Squash Into ${id} · ${commit.repoName}`,
        prompt: '本地修改的提交说明，接在该提交的说明之后', ignoreFocusOut: true,
        validateInput: value => value.trim() ? undefined : '请输入提交说明。' });
      if (!added?.trim()) return;
      message = `${detail.message}\n\n${added.trim()}`;
    }
    if (!await this.confirm(repo, `将本地修改并入提交 ${id}？`, title, commit, branch, [
      '所有已跟踪文件的改动都会并入这条提交。', ...(newest ? [] : ['之后的提交重新应用。']),
      ...(untracked ? [`${untracked} 个未跟踪文件保持不变。`] : [])
    ])) return;
    return this.operations.each(`将改动并入 ${id}`, [repo], async repo => {
      await this.operations.ready(repo);
      await this.git.saveRepository(repo);
      await this.unchangedHead(repo, branch);
      const paths = [...new Set((await this.git.readState(repo)).changes.filter(file => !file.untracked)
        .flatMap(file => file.oldPath ? [file.oldPath, file.path] : [file.path]))];
      if (!paths.length) throw new Error('没有可并入的已跟踪文件改动。');
      await this.git.run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(paths), false);
      if (newest) {
        await this.git.run(repo, ['commit', '--amend', ...(mode === 'squash' ? ['-m', message] : ['--no-edit'])], undefined, false, noEditor);
        return `${id} 已包含本地修改`;
      }
      /* The rebase needs the paths of untracked files free where replayed commits add files: preserve stashes
       * those files for the rebase and brings them back. */
      let completed = true;
      await this.operations.preserve(repo, title, async () => {
        if (mode === 'fixup') await this.git.run(repo, ['commit', `--fixup=${commit.hash}`], undefined, false, noEditor);
        else completed = await this.editor.run(repo, ['commit', `--fixup=amend:${commit.hash}`],
          async (_kind, text) => `${text.split('\n')[0]}\n\n${message}`);
        if (!completed) return;
        try {
          await this.git.run(repo, ['rebase', '-i', '--autosquash', '--no-update-refs', '--no-rebase-merges', ...(detail.parent ? [detail.parent] : ['--root'])],
            undefined, false, { GIT_SEQUENCE_EDITOR: 'true', GIT_EDITOR: 'true' });
        } catch (error) {
          throw new Error(`变基未完成：${errorText(error)}\n如因冲突暂停，请在提交面板中解决后继续、跳过或中止。`);
        }
      });
      return completed ? `${id} 已包含本地修改` : '已取消。';
    });
  }
}
