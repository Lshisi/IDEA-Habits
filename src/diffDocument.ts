import * as vscode from 'vscode';
import { ChangeSet, Text } from '@codemirror/state';
import { rebaseUpdates, Update } from '@codemirror/collab';
import { normalized } from './lineChanges';
import { errorText } from './git';

/** The VS Code document is the authority; editor transactions are rebased over source-editor changes. */
export class DiffDocument implements vscode.Disposable {
  private text: Text;
  private readonly updates: Update[] = [];
  private readonly listeners: vscode.Disposable[];
  private writing?: { before: Text; after: string; update: Update; accepted: () => void };
  private queue: Promise<void> = Promise.resolve();

  constructor(readonly document: vscode.TextDocument, readonly session: number,
    private readonly post: (message: unknown) => void) {
    this.text = Text.of(normalized(document.getText()).split('\n'));
    this.listeners = [vscode.workspace.onDidChangeTextDocument(event => {
      if (event.document !== this.document) return;
      if (event.contentChanges.length) {
        const before = this.text;
        const changes = ChangeSet.of(event.contentChanges.map(change => ({
          from: before.line(change.range.start.line + 1).from + change.range.start.character,
          to: before.line(change.range.end.line + 1).from + change.range.end.character,
          insert: normalized(change.text)
        })), before.length);
        const after = changes.apply(before);
        const own = this.writing?.before === before && this.writing.after === after.toString();
        const update = { changes, clientID: own ? this.writing!.update.clientID : 'workspace' };
        const version = this.updates.length;
        this.text = after;
        this.updates.push(update);
        this.post({ type: 'editorUpdates', session, version, updates: [{ changes: changes.toJSON(), clientID: update.clientID }], dirty: document.isDirty });
        if (own) this.writing!.accepted();
      } else this.postDirty();
    }), vscode.workspace.onDidSaveTextDocument(saved => { if (saved === document) this.postDirty(); })];
  }

  get snapshot() {
    const config = vscode.workspace.getConfiguration('editor', { uri: this.document.uri, languageId: this.document.languageId });
    return { session: this.session, version: this.updates.length, dirty: this.document.isDirty,
      tabSize: config.get<number>('tabSize', 4), insertSpaces: config.get<boolean>('insertSpaces', true) };
  }

  private postDirty(): void { this.post({ type: 'editorDirty', session: this.session, dirty: this.document.isDirty }); }

  receive(message: { version: number; request: number; updates: { changes: unknown; clientID: string }[] }): void {
    this.queue = this.queue.then(async () => {
      try {
        if (!Number.isInteger(message.version) || message.version < 0 || message.version > this.updates.length || !Array.isArray(message.updates)) {
          throw new Error('无效的差异编辑事务。');
        }
        let version = message.version;
        let pending: Update[] = message.updates.map(update => {
          if (update.clientID !== 'editor') throw new Error('无效的差异编辑来源。');
          return { changes: ChangeSet.fromJSON(update.changes), clientID: update.clientID };
        });
        while (pending.length) {
          pending = [...rebaseUpdates(pending, this.updates.slice(version))];
          if (!pending.length) break;
          version = this.updates.length;
          const update = pending.shift()!;
          const after = update.changes.apply(this.text);
          if (after.eq(this.text)) {
            this.updates.push(update);
            this.post({ type: 'editorUpdates', session: this.session, version,
              updates: [{ changes: update.changes.toJSON(), clientID: update.clientID }], dirty: this.document.isDirty });
            version++;
            continue;
          }
          const edit = new vscode.WorkspaceEdit();
          const position = (offset: number) => {
            const line = this.text.lineAt(offset);
            return new vscode.Position(line.number - 1, offset - line.from);
          };
          const eol = this.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
          update.changes.iterChanges((from, to, _fromB, _toB, insert) => {
            edit.replace(this.document.uri, new vscode.Range(position(from), position(to)), insert.toString().replace(/\n/g, eol));
          });
          let accepted!: () => void;
          const documentChanged = new Promise<void>(resolve => { accepted = resolve; });
          this.writing = { before: this.text, after: after.toString(), update, accepted };
          let applied: boolean;
          try {
            applied = await vscode.workspace.applyEdit(edit);
            if (applied) await documentChanged;
          }
          finally { this.writing = undefined; }
          // A concurrent document version change rejects the edit atomically. The client keeps it pending.
          if (!applied) {
            if (version === this.updates.length) throw new Error('无法修改源文件，请检查文件的只读状态。');
            break;
          }
          // Acknowledged transactions are sent by onDidChangeTextDocument before this reply.
          version++;
        }
        this.post({ type: 'editorAck', session: this.session, request: message.request });
      } catch (error) {
        this.post({ type: 'editorAck', session: this.session, request: message.request, error: errorText(error) });
      }
    });
  }

  async save(): Promise<void> {
    await this.queue;
    if (!await this.document.save()) throw new Error('文件尚未保存。');
  }

  dispose(): void { void this.queue.then(() => this.listeners.forEach(listener => listener.dispose())); }
}
