import * as vscode from 'vscode';
import * as path from 'node:path';
import { GitClient } from './git';
import { Change, GitApi, NativeRepository } from './types';

export const EMPTY_SCHEME = 'idea-habits-empty';

/* The empty side of an addition or a deletion. */
export const emptyUri = (file: string): vscode.Uri => vscode.Uri.from({ scheme: EMPTY_SCHEME, path: '/' + path.basename(file) });

/* IDEA "Show Diff" of a local change: the HEAD version against the working file. */
export function workingDiff(api: GitApi, git: GitClient, repo: NativeRepository, change: Change):
  { left: vscode.Uri; right: vscode.Uri; title: string } {
  const file = path.basename(change.path);
  const empty = emptyUri(change.path);
  const newInIndex = change.index === 'A' && !change.oldPath;
  const left = change.untracked || newInIndex ? empty : api.toGitUri(git.fileUri(repo, change.oldPath || change.path), 'HEAD');
  const right = change.status === 'D' ? empty : git.fileUri(repo, change.path);
  return { left, right, title: `${file} · ${path.basename(repo.rootUri.fsPath)}（HEAD ↔ 当前文件）` };
}

/** A shared diff slot, independent of the user's setting for ordinary preview tabs. */
export class SharedDiffEditor {
  private tab?: vscode.Tab;
  private pending: Promise<void> = Promise.resolve();
  private request = 0;

  open(left: vscode.Uri, right: vscode.Uri, title: string): Promise<void> {
    const request = ++this.request;
    const task = this.pending.then(async () => {
      if (request !== this.request) return;
      await this.show(left, right, title);
    });
    this.pending = task.then(() => undefined, () => undefined);
    return task;
  }

  private async show(left: vscode.Uri, right: vscode.Uri, title: string): Promise<void> {
    const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs);
    const previous = this.tab && tabs.includes(this.tab) && !this.tab.isDirty && !this.tab.isPinned ? this.tab : undefined;
    const before = new Set(tabs);
    const viewColumn = previous?.group.viewColumn ?? vscode.window.tabGroups.activeTabGroup.viewColumn;

    await vscode.commands.executeCommand('vscode.diff', left, right, title, { viewColumn, preview: false });

    const currentTabs = vscode.window.tabGroups.all.flatMap(group => group.tabs);
    const current = currentTabs.find(tab => tab.group.viewColumn === viewColumn &&
      tab.input instanceof vscode.TabInputTextDiff && tab.input.original.toString() === left.toString() &&
      tab.input.modified.toString() === right.toString());
    // Existing tabs belong to the user. Only a tab created here can occupy our shared slot.
    this.tab = undefined;
    if (current && (current === previous || !before.has(current))) this.tab = current;
    if (previous && previous !== current && currentTabs.includes(previous) && !previous.isDirty && !previous.isPinned) {
      await vscode.window.tabGroups.close(previous, true);
    }
  }
}
