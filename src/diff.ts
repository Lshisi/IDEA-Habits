import * as vscode from 'vscode';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { GitClient, errorText } from './git';
import { compareLines, HunkSnapshot, originalLines, PartialFile, peerLine } from './lineChanges';
import { DiffTheme } from './diffTheme';
import { DiffDocument } from './diffDocument';
import { Change, GitApi, NativeRepository } from './types';

export const EMPTY_SCHEME = 'idea-habits-empty';
export const emptyUri = (file: string) => vscode.Uri.from({ scheme: EMPTY_SCHEME, path: '/' + path.basename(file) });

export interface Comparison { left: vscode.Uri; right: vscode.Uri; source: vscode.Uri; title: string; changeId?: string }
interface Inclusion { selected: boolean; enabled: boolean; chunks: boolean; included?: number[] }
interface CommitSelection {
  get(id: string, snapshot?: HunkSnapshot): Inclusion | undefined;
  set(id: string, selected: boolean): void;
  partial(id: string, file: PartialFile): void;
}

export function workingDiff(api: GitApi, git: GitClient, repo: NativeRepository, change: Change): Comparison {
  const empty = emptyUri(change.path);
  const source = git.fileUri(repo, change.path);
  const added = change.untracked || (change.index === 'A' && !change.oldPath);
  const left = added ? empty : api.toGitUri(git.fileUri(repo, change.oldPath || change.path), 'HEAD');
  const right = change.status === 'D' ? empty : source;
  return { left, right, source, title: `提交: ${path.basename(change.path)}`, changeId: change.id };
}

function sideInfo(uri: vscode.Uri) {
  if (uri.scheme === EMPTY_SCHEME) return { label: '空版本', path: '', empty: true };
  if (uri.scheme === 'git') {
    const { ref, path: file } = JSON.parse(uri.query) as { ref: string; path: string };
    const label = /^[0-9a-f]{40,64}$/i.test(ref) ? ref.slice(0, 8) : ref.replace(/^refs\/(heads|tags|remotes)\//, '');
    return { label, path: vscode.workspace.asRelativePath(vscode.Uri.file(file)) };
  }
  if (uri.scheme === 'idea-habits-shelf') {
    return { label: JSON.parse(uri.query).side === 'before' ? '搁置前' : '搁置版本', path: path.basename(uri.path) };
  }
  return { label: '当前版本', path: vscode.workspace.asRelativePath(uri) };
}

interface DiffSide { label: string; path: string; empty?: boolean; binary?: boolean; language?: string; encoding?: string; text?: string; dirty?: boolean; editable?: boolean }

async function readSide(uri: vscode.Uri): Promise<DiffSide> {
  const info = sideInfo(uri);
  if (info.empty) return { ...info, text: '', language: 'plaintext', encoding: 'utf8' };
  let document: vscode.TextDocument;
  try { document = await vscode.workspace.openTextDocument(uri); }
  catch (error) {
    if (uri.scheme !== 'file' && uri.scheme !== 'git') throw error;
    const bytes = await vscode.workspace.fs.readFile(uri);
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0xfe && bytes[1] === 0xff;
    if (!utf16 && bytes.subarray(0, 8192).includes(0)) return { ...info, binary: true };
    throw error;
  }
  const text = document.getText();
  if (text.includes('\0')) return { ...info, binary: true };
  return { ...info, text, language: document.languageId, encoding: document.encoding, dirty: document.isDirty };
}

class DiffPanel {
  private ready = false;
  private revision = 0;
  private disposed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly listeners: vscode.Disposable[] = [];
  private snapshot?: HunkSnapshot;
  private displayedSource?: { text: string; comparison: Comparison; revision: number };
  private editor?: DiffDocument;
  private editorSequence = 0;
  private flushSequence = 0;
  private readonly flushRequests = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  readonly panel: vscode.WebviewPanel;

  constructor(extension: vscode.Uri, readonly type: string, private comparison: Comparison, private readonly selection: CommitSelection, private readonly theme: DiffTheme, onDispose: () => void) {
    const media = vscode.Uri.joinPath(extension, 'media');
    const dist = vscode.Uri.joinPath(extension, 'dist');
    const panel = this.panel = vscode.window.createWebviewPanel(type, comparison.title, vscode.ViewColumn.Active, {
      enableScripts: true, retainContextWhenHidden: true, enableFindWidget: true, localResourceRoots: [media, dist]
    });
    panel.iconPath = { light: vscode.Uri.joinPath(media, 'git-icons/diff.svg'), dark: vscode.Uri.joinPath(media, 'git-icons/diff_dark.svg') };
    panel.onDidDispose(() => {
      this.disposed = true;
      if (this.timer) clearTimeout(this.timer);
      this.editor?.dispose();
      for (const request of this.flushRequests.values()) request.reject(new Error('差异窗口已关闭。'));
      this.flushRequests.clear();
      this.listeners.forEach(listener => listener.dispose());
      onDispose();
    });
    panel.webview.onDidReceiveMessage(async message => {
      try {
        if (message?.type === 'ready') { this.ready = true; await this.refresh(); return; }
        if (message?.type === 'flushed') {
          const request = this.flushRequests.get(message.request);
          this.flushRequests.delete(message.request);
          if (message.error) request?.reject(new Error(message.error)); else request?.resolve();
          return;
        }
        const editor = this.editor;
        if (message?.type === 'edit') {
          if (editor && editor.session === message.session) editor.receive(message);
          else await this.panel.webview.postMessage({ type: 'editorAck', session: message.session, request: message.request, error: '源文件已关闭或当前版本已变为只读。' });
          return;
        }
        if (message?.type === 'save') {
          if (!editor || editor.session !== message.session) throw new Error('当前文件已不再可编辑，请先保留尚未同步的内容。');
          await editor.save(); return;
        }
        if (message?.type === 'source') {
          if (!Number.isInteger(message.line) || !Number.isInteger(message.column)) return;
          if (editor && editor.session === message.session && editor.document.uri.toString() === this.comparison.source.toString()) {
            await this.openSource(editor.document.getText(), message.line, message.column); return;
          }
          const source = this.displayedSource;
          if (source && source.revision === message.revision && source.comparison === this.comparison) {
            await this.openSource(source.text, message.line, message.column);
          }
          return;
        }
        if (message?.revision !== this.revision) return;
        if (message.type === 'includeFile' && typeof message.selected === 'boolean' && this.comparison.changeId) {
          if (this.selection.get(this.comparison.changeId)?.enabled) this.selection.set(this.comparison.changeId, message.selected);
        } else if (message.type === 'includeHunk' && this.comparison.changeId && typeof message.checked === 'boolean' && this.validHunk(message.index)) {
          const snapshot = this.snapshot!;
          const state = this.selection.get(this.comparison.changeId, snapshot);
          if (!state?.enabled || !state.chunks) return;
          const chosen = new Set(state.included ?? (state.selected ? snapshot.blocks.map((_, index) => index) : []));
          if (message.checked) chosen.add(message.index); else chosen.delete(message.index);
          const included = [...chosen].sort((left, right) => left - right);
          if (!included.length || included.length === snapshot.blocks.length) this.selection.set(this.comparison.changeId, !!included.length);
          else this.selection.partial(this.comparison.changeId, { ...snapshot, included });
        } else if (message.type === 'revertHunk' && this.validHunk(message.index)) {
          await this.revertHunk(message.index);
        } else if (message.type === 'native') {
          const { left, right, title } = this.comparison;
          await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: false });
        }
      } catch (error) { void vscode.window.showErrorMessage(errorText(error)); }
    }, undefined, this.listeners);
    vscode.workspace.onDidChangeTextDocument(event => {
      const source = event.document.uri.toString();
      if (source !== this.comparison.left.toString() && source !== this.comparison.right.toString()) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.refresh(), 180);
    }, undefined, this.listeners);
    vscode.workspace.onDidSaveTextDocument(document => {
      if (document.uri.toString() === this.comparison.right.toString()) void this.refresh();
    }, undefined, this.listeners);
    theme.onDidChange(() => void this.refresh(), undefined, this.listeners);
    const asset = (folder: vscode.Uri, name: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(folder, name));
    const origin = panel.webview.cspSource;
    const nonce = randomBytes(16).toString('base64');
    panel.webview.html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${origin} 'nonce-${nonce}'; font-src ${origin}; script-src ${origin}; img-src ${origin};">
      <link rel="stylesheet" href="${asset(media, 'style.css')}"><link rel="stylesheet" href="${asset(media, 'codicon.css')}">
      <link rel="stylesheet" href="${asset(media, 'diff.css')}"></head><body><main id="app" data-nonce="${nonce}"></main>
      <script src="${asset(media, 'tooltip.js')}"></script>
      <script src="${asset(dist, 'diffView.js')}"></script></body></html>`;
  }

  private validHunk(index: unknown): boolean {
    return typeof index === 'number' && Number.isInteger(index) && !!this.snapshot?.blocks[index];
  }

  private async openSource(reference: string, line: number, column: number): Promise<void> {
    const comparison = this.comparison;
    try { await vscode.workspace.fs.stat(comparison.source); }
    catch (error) {
      if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') throw error;
      void vscode.window.showInformationMessage(`当前工作区中找不到源文件 ${vscode.workspace.asRelativePath(comparison.source)}。`);
      return;
    }
    const document = await vscode.workspace.openTextDocument(comparison.source);
    if (this.disposed || !this.panel.active || this.comparison !== comparison) return;
    const text = document.getText();
    const mapped = reference === text ? line : peerLine(compareLines(reference, text).blocks, 'left', line);
    const position = document.validatePosition(new vscode.Position(Math.max(0, Math.floor(mapped)), Math.max(0, column)));
    await vscode.window.showTextDocument(document, { viewColumn: this.panel.viewColumn, preview: false, selection: new vscode.Range(position, position) });
  }

  requestSource(): void {
    if (this.displayedSource?.comparison === this.comparison) void this.panel.webview.postMessage({ type: 'requestSource', revision: this.displayedSource.revision });
  }

  requestSave(): void { if (this.editor) void this.panel.webview.postMessage({ type: 'requestSave' }); }

  private async revertHunk(index: number): Promise<void> {
    const { changeId, left, right } = this.comparison;
    const snapshot = this.snapshot;
    if (!changeId || !snapshot || right.scheme !== 'file' || !this.selection.get(changeId, snapshot)?.chunks) return;
    if ((await vscode.workspace.fs.stat(right)).type !== vscode.FileType.File) throw new Error('仅普通文本文件支持逐块还原。');
    const revision = this.revision;
    const confirmed = await vscode.window.showWarningMessage(`还原 ${path.basename(right.path)} 中的这个差异？`, { modal: true, detail: '这段改动将被左侧版本替换，可在编辑器中撤销。' }, '还原此处');
    if (!confirmed || this.revision !== revision || !this.selection.get(changeId)?.enabled) return;
    const before = await readSide(left);
    const document = await vscode.workspace.openTextDocument(right);
    if (revision !== this.revision || before.text !== snapshot.before || document.getText() !== snapshot.after) throw new Error('文件已变化，请重新选择差异。');
    const block = snapshot.blocks[index];
    const range = new vscode.Range(document.validatePosition(new vscode.Position(block.right[0], 0)), document.validatePosition(new vscode.Position(block.right[1], 0)));
    const edit = new vscode.WorkspaceEdit();
    edit.replace(right, range, originalLines(snapshot.before).slice(...block.left).join(''));
    if (!await vscode.workspace.applyEdit(edit)) throw new Error('文件已变化，请重新选择差异。');
  }

  async show(comparison: Comparison): Promise<void> {
    if (this.ready && this.editor) {
      const request = ++this.flushSequence;
      await new Promise<void>((resolve, reject) => {
        this.flushRequests.set(request, { resolve, reject });
        void this.panel.webview.postMessage({ type: 'flush', request });
      });
    }
    this.comparison = comparison;
    this.panel.title = comparison.title;
    this.panel.reveal(this.panel.viewColumn);
    await this.refresh();
  }

  updateSelection(): void {
    if (this.ready && !this.disposed && this.comparison.changeId) {
      void this.panel.webview.postMessage({ type: 'selection', revision: this.revision, inclusion: this.selection.get(this.comparison.changeId, this.snapshot) });
    }
  }

  private async refresh(): Promise<void> {
    if (!this.ready || this.disposed) return;
    const revision = ++this.revision;
    this.snapshot = undefined;
    const { left, right } = this.comparison;
    const identity = JSON.stringify([left.toString(), right.toString()]);
    try {
      const [before, after] = await Promise.all([readSide(left), readSide(right)]);
      if (this.disposed || revision !== this.revision) return;
      const writable = right.scheme === 'file' && !after.binary && vscode.workspace.fs.isWritableFileSystem(right.scheme) === true &&
        (await vscode.workspace.fs.stat(right)).permissions !== vscode.FilePermission.Readonly;
      if (this.disposed || revision !== this.revision) return;
      if (writable) {
        const document = await vscode.workspace.openTextDocument(right);
        if (this.disposed || revision !== this.revision) return;
        if (this.editor?.document !== document) {
          this.editor?.dispose();
          this.editor = new DiffDocument(document, ++this.editorSequence, message => { void this.panel.webview.postMessage(message); });
        }
        after.text = document.getText();
        after.dirty = document.isDirty;
        after.editable = true;
      } else { this.editor?.dispose(); this.editor = undefined; }
      if (!this.disposed && revision === this.revision) {
        const source = after.empty ? before : after;
        this.displayedSource = source.text === undefined ? undefined : { text: source.text, comparison: this.comparison, revision };
        const mode = this.comparison.changeId ? 'working' : 'preview';
        if (mode === 'working' && before.text !== undefined && after.text !== undefined) {
          this.snapshot = { before: before.text, after: after.text, encoding: after.encoding ?? 'utf8', blocks: compareLines(before.text, after.text).blocks };
        }
        const inclusion = this.comparison.changeId ? this.selection.get(this.comparison.changeId, this.snapshot) : undefined;
        await this.panel.webview.postMessage({ type: 'diff', mode, revision, identity, left: before, right: after, blocks: this.snapshot?.blocks, inclusion, editor: this.editor?.snapshot });
        const current = () => !this.disposed && revision === this.revision;
        for (const [side, document] of [['left', before], ['right', after]] as const) {
          if (document.text === undefined || !document.language || !current()) continue;
          void this.theme.tokenize(document.language, document.text, current).then(tokens => {
            if (tokens && current()) void this.panel.webview.postMessage({ type: 'tokens', revision, side, ...tokens });
          }).catch(error => console.error('Git Diff syntax highlighting', errorText(error)));
        }
      }
    } catch (error) {
      if (!this.disposed && revision === this.revision) await this.panel.webview.postMessage({ type: 'error', revision, message: errorText(error) });
    }
  }
}

export class SharedDiffEditor implements vscode.Disposable {
  private readonly panels = new Set<DiffPanel>();
  private shared?: DiffPanel;
  private sequence = 0;
  private readonly theme: DiffTheme;

  constructor(private readonly extension: vscode.Uri, private readonly selection: CommitSelection) { this.theme = new DiffTheme(extension); }

  async open(comparison: Comparison, newTab = false): Promise<void> {
    const shared = this.shared;
    if (shared && !newTab) {
      const pinned = vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.isPinned &&
        tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(shared.type)));
      if (!pinned) { await shared.show(comparison); return; }
    }
    const session = new DiffPanel(this.extension, `ideaHabits.diff.${++this.sequence}`, comparison, this.selection, this.theme, () => {
      this.panels.delete(session);
      if (this.shared === session) this.shared = undefined;
    });
    this.panels.add(session);
    if (!newTab) this.shared = session;
  }

  updateSelection(): void { for (const session of this.panels) session.updateSelection(); }

  goToSource(): void { for (const session of this.panels) if (session.panel.active) session.requestSource(); }

  save(): void { for (const session of this.panels) if (session.panel.active) session.requestSave(); }

  dispose(): void { for (const session of this.panels) session.panel.dispose(); this.theme.dispose(); }
}
