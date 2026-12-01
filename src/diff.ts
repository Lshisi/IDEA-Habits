import * as vscode from 'vscode';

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
