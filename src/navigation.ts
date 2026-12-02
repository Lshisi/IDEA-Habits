import * as vscode from 'vscode';
import { chooseNavigation, registerDeclarationLinks } from './declarationLinks';

type Scope = 'project' | 'all';
interface Usage { uri: vscode.Uri; range: vscode.Range; text: string; access?: vscode.DocumentHighlightKind; }
interface UsageFile { uri: vscode.Uri; name: string; path: string; project: boolean; usages: Usage[]; }
interface Symbol { name: string; qualified: string; label: string; icon: string; }
interface Search { symbol: Symbol; usages: Usage[]; declarations: { uri: vscode.Uri; range: vscode.Range }[]; }
type UsageItem = vscode.QuickPickItem & { usage?: Usage };
interface EditorState { uri: vscode.Uri; column?: vscode.ViewColumn; selections: readonly vscode.Selection[]; top?: vscode.Range; }

const MAX_USAGES = 2000;
const SNIPPET_WIDTH = 120;
const KINDS: Record<number, [string, string]> = {
  [vscode.SymbolKind.File]: ['文件', 'symbol-file'], [vscode.SymbolKind.Module]: ['模块', 'symbol-module'],
  [vscode.SymbolKind.Namespace]: ['命名空间', 'symbol-namespace'], [vscode.SymbolKind.Package]: ['包', 'symbol-package'],
  [vscode.SymbolKind.Class]: ['类', 'symbol-class'], [vscode.SymbolKind.Method]: ['方法', 'symbol-method'],
  [vscode.SymbolKind.Property]: ['属性', 'symbol-property'], [vscode.SymbolKind.Field]: ['字段', 'symbol-field'],
  [vscode.SymbolKind.Constructor]: ['构造方法', 'symbol-constructor'], [vscode.SymbolKind.Enum]: ['枚举', 'symbol-enum'],
  [vscode.SymbolKind.Interface]: ['接口', 'symbol-interface'], [vscode.SymbolKind.Function]: ['函数', 'symbol-function'],
  [vscode.SymbolKind.Variable]: ['变量', 'symbol-variable'], [vscode.SymbolKind.Constant]: ['常量', 'symbol-constant'],
  [vscode.SymbolKind.String]: ['字符串', 'symbol-string'], [vscode.SymbolKind.Number]: ['数字', 'symbol-number'],
  [vscode.SymbolKind.Boolean]: ['布尔', 'symbol-boolean'], [vscode.SymbolKind.Array]: ['数组', 'symbol-array'],
  [vscode.SymbolKind.Object]: ['对象', 'symbol-object'], [vscode.SymbolKind.Key]: ['键', 'symbol-key'],
  [vscode.SymbolKind.Null]: ['null', 'symbol-null'], [vscode.SymbolKind.EnumMember]: ['枚举常量', 'symbol-enum-member'],
  [vscode.SymbolKind.Struct]: ['结构', 'symbol-structure'], [vscode.SymbolKind.Event]: ['事件', 'symbol-event'],
  [vscode.SymbolKind.Operator]: ['运算符', 'symbol-operator'], [vscode.SymbolKind.TypeParameter]: ['类型参数', 'symbol-type-parameter']
};
let scope: Scope = 'project';

const usagesConfig = () => vscode.workspace.getConfiguration('ideaHabits.usages');
const sameUri = (a: vscode.Uri, b: vscode.Uri) => a.toString() === b.toString();
const tabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const snapshot = (editor: vscode.TextEditor): EditorState => ({
  uri: editor.document.uri, column: editor.viewColumn, selections: editor.selections, top: editor.visibleRanges[0]
});

export function registerNavigation(context: vscode.ExtensionContext, output: vscode.OutputChannel): void {
  registerDeclarationLinks(context, output, (editor, position) => showUsages(editor, output, position));
  context.subscriptions.push(
    vscode.commands.registerCommand('ideaHabits.showUsages', () => showUsages(vscode.window.activeTextEditor, output)),
    vscode.commands.registerCommand('ideaHabits.navigate', () => chooseNavigation())
  );
}

/* A caret right after an identifier is not inside it as far as the word regex goes; the identifier before it is. */
function target(document: vscode.TextDocument, position: vscode.Position): vscode.Position {
  const word = document.getWordRangeAtPosition(position) ??
    (position.character > 0 ? document.getWordRangeAtPosition(position.translate(0, -1)) : undefined);
  return word?.start ?? position;
}

let searchRequest = 0;
async function showUsages(editor: vscode.TextEditor | undefined, output: vscode.OutputChannel, declaration?: vscode.Position): Promise<void> {
  if (!editor) { await vscode.window.showInformationMessage('请先把光标放在要查看用法的符号上。'); return; }
  const request = ++searchRequest;
  try {
    const search = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: '正在查找用法…' }, async () => {
      const found = await findUsages(editor.document, declaration ?? target(editor.document, editor.selection.active));
      output.appendLine(`显示用法 · ${found.usages.length} 个引用位置`);
      await loadTexts(found.usages);
      return found;
    });
    if (request !== searchRequest || vscode.window.activeTextEditor?.document !== editor.document) return;
    const declarations = usagesConfig().get('includeDeclarations', false);
    if (!group(search, editor.document, declarations, 'all').length) {
      await vscode.window.showInformationMessage(`未找到“${search.symbol.name}”的用法。`);
      return;
    }
    new UsageList(search, editor, scope);
  } catch (error) { await vscode.window.showErrorMessage(`IDEA Habits：${errorText(error)}`); }
}

/* `vscode.executeReferenceProvider` always asks for declarations too; VS Code's own peek shows them, IDEA does not. */
async function findUsages(document: vscode.TextDocument, position: vscode.Position): Promise<Search> {
  const [references, definitions] = await Promise.all([
    vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', document.uri, position),
    vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', document.uri, position)
  ]);
  const declarations = (definitions || []).map(item =>
    'targetUri' in item ? { uri: item.targetUri, range: item.targetSelectionRange ?? item.targetRange } : { uri: item.uri, range: item.range });
  const usages = new Map<string, Usage>();
  for (const { uri, range } of references || []) {
    usages.set(`${uri.toString()}#${range.start.line}:${range.start.character}`, { uri, range, text: '' });
  }
  return { symbol: await describeSymbol(declarations[0], document, position), usages: [...usages.values()], declarations };
}

/* IDEA's title is "<kind> <qualified name>", read from the declaration's own symbol tree. */
async function describeSymbol(declaration: { uri: vscode.Uri; range: vscode.Range } | undefined,
  document: vscode.TextDocument, position: vscode.Position): Promise<Symbol> {
  const word = document.getWordRangeAtPosition(position);
  const name = word ? document.getText(word) : '符号';
  if (!declaration) return { name, qualified: name, label: '符号', icon: 'symbol-misc' };
  const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', declaration.uri);
  const chain = locate((symbols || []).filter(symbol => symbol.range), declaration.range.start);
  if (!chain.length) return { name, qualified: name, label: '符号', icon: 'symbol-misc' };
  const [label, icon] = KINDS[chain[chain.length - 1].kind] ?? ['符号', 'symbol-misc'];
  let prefix = '';
  if (/\.java$/.test(declaration.uri.path)) {
    try {
      const pkg = (await vscode.workspace.openTextDocument(declaration.uri)).getText().match(/^\s*package\s+([\w.]+)\s*;/m)?.[1];
      if (pkg) prefix = pkg + '.';
    } catch { /* unreadable */ }
  }
  return { name, qualified: prefix + chain.map(symbol => symbol.name).join('.'), label, icon };
}

function locate(symbols: vscode.DocumentSymbol[], at: vscode.Position, chain: vscode.DocumentSymbol[] = []): vscode.DocumentSymbol[] {
  const hit = symbols.find(symbol => symbol.selectionRange.contains(at)) ?? symbols.find(symbol => symbol.range.contains(at));
  return hit ? locate(hit.children || [], at, [...chain, hit]) : chain;
}

async function loadTexts(usages: Usage[]): Promise<void> {
  const groups = new Map<string, Usage[]>();
  for (const usage of usages) {
    const key = usage.uri.toString();
    const group = groups.get(key);
    if (group) group.push(usage); else groups.set(key, [usage]);
  }
  const queue = [...groups.values()];
  const worker = async (): Promise<void> => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      let document: vscode.TextDocument;
      try { document = await vscode.workspace.openTextDocument(file[0].uri); } catch { continue; }
      const highlights = await vscode.commands.executeCommand<vscode.DocumentHighlight[]>('vscode.executeDocumentHighlights', document.uri, file[0].range.start);
      const access = new Map((highlights ?? []).map(hit => [`${hit.range.start.line}:${hit.range.start.character}`, hit.kind]));
      for (const usage of file) {
        usage.text = snippet(document, usage.range);
        usage.access = access.get(`${usage.range.start.line}:${usage.range.start.character}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, worker));
}

/* The line trimmed like IDEA shows it, windowed around the usage when it is too long to fit. */
function snippet(document: vscode.TextDocument, range: vscode.Range): string {
  if (range.start.line >= document.lineCount) return '…';
  const line = document.lineAt(range.start.line);
  const text = line.text.slice(line.firstNonWhitespaceCharacterIndex).trimEnd();
  if (text.length <= SNIPPET_WIDTH) return text || '…';
  const symbol = Math.max(0, Math.min(range.start.character - line.firstNonWhitespaceCharacterIndex, text.length));
  const from = Math.max(0, Math.min(symbol - 40, text.length - SNIPPET_WIDTH));
  const to = Math.min(text.length, from + SNIPPET_WIDTH);
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}

function describeFile(uri: vscode.Uri): UsageFile {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const relative = folder ? `${folder.name}/${vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/')}` : uri.path.replace(/^\//, '');
  const parts = relative.split('/');
  return { uri, name: parts.pop() || uri.path, path: parts.join('/'), project: !!folder, usages: [] };
}

/* IDEA's order: the current file first, then the rest by path; usages by position inside a file. */
function group(search: Search, document: vscode.TextDocument, declarations: boolean, filter: Scope): UsageFile[] {
  const excluded = declarations ? [] : search.declarations;
  const files = new Map<string, UsageFile>();
  for (const usage of search.usages) {
    if (excluded.some(item => sameUri(item.uri, usage.uri) && item.range.intersection(usage.range))) continue;
    const key = usage.uri.toString();
    const file = files.get(key) ?? describeFile(usage.uri);
    file.usages.push(usage);
    files.set(key, file);
  }
  const current = document.uri.toString();
  let room = MAX_USAGES;
  return [...files.values()]
    .filter(file => filter === 'all' || file.project)
    .sort((a, b) => Number(b.uri.toString() === current) - Number(a.uri.toString() === current) || `${a.path}/${a.name}`.localeCompare(`${b.path}/${b.name}`))
    .map(file => ({ ...file, usages: file.usages.sort((x, y) => x.range.start.compareTo(y.range.start)) }))
    .filter(file => {
      if (room <= 0) return false;
      file.usages = file.usages.slice(0, room);
      room -= file.usages.length;
      return true;
    });
}

class UsageList implements vscode.Disposable {
  private readonly picker = vscode.window.createQuickPick<UsageItem>();
  private readonly touched = new Map<string, EditorState>();
  private readonly opened: vscode.Tab[] = [];
  private readonly origin: EditorState;
  private reads = true;
  private writes = true;
  private request = 0;
  private keep?: Usage;
  private referencesView = false;

  constructor(private readonly search: Search,
    private readonly editor: vscode.TextEditor, private scope: Scope) {
    this.origin = snapshot(editor);
    this.picker.matchOnDescription = true;
    this.picker.keepScrollPosition = true;
    this.picker.onDidTriggerButton(button => { void this.button(this.picker.buttons.indexOf(button)); });
    this.picker.onDidChangeActive(items => { const usage = items[0]?.usage; if (usage) void this.preview(usage); });
    this.picker.onDidAccept(() => { this.keep = this.picker.selectedItems[0]?.usage; this.picker.hide(); });
    this.picker.onDidHide(() => {
      void (this.keep ? this.open(this.keep) : this.restore()).catch(error => vscode.window.showErrorMessage(errorText(error)));
      this.dispose();
    });
    this.render();
    this.picker.show();
  }

  private render(): void {
    const config = usagesConfig();
    const declarations = config.get('includeDeclarations', false);
    const files = group(this.search, this.editor.document, declarations, this.scope).map(file => ({ ...file, usages: file.usages.filter(usage =>
      usage.access === vscode.DocumentHighlightKind.Read ? this.reads : usage.access === vscode.DocumentHighlightKind.Write ? this.writes : true) })).filter(file => file.usages.length);
    const multi = files.length > 1;
    const items = files.flatMap((file): UsageItem[] => [
      ...(multi ? [{ label: `${file.name}   ${file.path}`, kind: vscode.QuickPickItemKind.Separator }] : []),
      ...file.usages.map(usage => ({
        label: `${file.name}  ${usage.range.start.line + 1}`, resourceUri: file.uri, iconPath: vscode.ThemeIcon.File,
        description: `${usage.access === vscode.DocumentHighlightKind.Read ? '$(arrow-left) ' : usage.access === vscode.DocumentHighlightKind.Write ? '$(edit) ' : ''}${usage.text}`, usage
      }))
    ]);
    const count = files.reduce((sum, file) => sum + file.usages.length, 0);
    const active = this.picker.activeItems[0]?.usage;
    this.picker.title = `${this.search.symbol.label} ${this.search.symbol.qualified} · ${count} 个用法`;
    this.picker.placeholder = `${this.scope === 'project' ? '项目文件' : '所有位置'} · ${count ? '筛选文件、行号或代码' : '当前筛选下没有用法'}`;
    this.picker.buttons = [
      {
        iconPath: new vscode.ThemeIcon(this.scope === 'project' ? 'folder-opened' : 'globe'),
        tooltip: this.scope === 'project' ? '范围：项目文件。点击改为所有位置' : '范围：所有位置。点击只看项目文件'
      },
      { iconPath: new vscode.ThemeIcon(config.get('previewInEditor', true) ? 'eye' : 'eye-closed'), tooltip: '在编辑器中预览选中的用法：点击切换' },
      { iconPath: new vscode.ThemeIcon(declarations ? 'circle-filled' : 'circle-outline'), tooltip: '列表包含声明本身：点击切换' },
      { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: '在侧边栏的“引用”视图中打开' },
      { iconPath: new vscode.ThemeIcon('arrow-left'), tooltip: '显示读取用法', toggle: { checked: this.reads } },
      { iconPath: new vscode.ThemeIcon('edit'), tooltip: '显示写入用法', toggle: { checked: this.writes } }
    ];
    this.picker.items = items;
    const next = items.find(item => active && item.usage === active) ?? items.find(item => item.usage);
    if (next) this.picker.activeItems = [next];
  }

  private async button(index: number): Promise<void> {
    const config = usagesConfig();
    if (index === 0) { scope = this.scope = this.scope === 'project' ? 'all' : 'project'; this.render(); }
    else if (index === 1) { await config.update('previewInEditor', !config.get('previewInEditor', true), vscode.ConfigurationTarget.Global); this.render(); }
    else if (index === 2) { await config.update('includeDeclarations', !config.get('includeDeclarations', false), vscode.ConfigurationTarget.Global); this.render(); }
    else if (index === 3) {
      this.referencesView = true;
      this.picker.hide();
    }
    else if (index === 4) { this.reads = !this.reads; this.render(); }
    else if (index === 5) { this.writes = !this.writes; this.render(); }
  }

  /* IDEA previews the selected usage in the editor behind the popup: a preview tab keeps the user's tabs untouched. */
  private async preview(usage: Usage): Promise<void> {
    if (!usagesConfig().get('previewInEditor', true)) return;
    const request = ++this.request;
    const key = usage.uri.toString();
    const existing = this.visible(key);
    if (existing && !sameUri(existing.document.uri, this.origin.uri) && !this.touched.has(key)) this.touched.set(key, snapshot(existing));
    const before = new Set(tabs());
    try { await vscode.window.showTextDocument(usage.uri, {
      viewColumn: this.origin.column, preview: true, preserveFocus: true, selection: usage.range
    }); } catch { return; }
    if (request !== this.request) return;
    const editor = this.visible(key);
    if (!editor) return;
    editor.revealRange(usage.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    const tab = tabs().find(item => !before.has(item) && item.input instanceof vscode.TabInputText && sameUri(item.input.uri, usage.uri));
    if (tab) this.opened.push(tab);
  }

  private visible(key: string): vscode.TextEditor | undefined {
    return vscode.window.visibleTextEditors.find(editor =>
      editor.document.uri.toString() === key && (this.origin.column === undefined || editor.viewColumn === this.origin.column));
  }

  /* Esc: drop the preview tab and put the cursor and scroll position back. */
  private async restore(): Promise<void> {
    this.request++;
    for (const tab of this.opened) {
      if (tab.isPreview && !tab.isDirty && tabs().includes(tab)) await vscode.window.tabGroups.close(tab, true);
    }
    for (const state of [...this.touched.values(), this.origin]) {
      let editor = this.visible(state.uri.toString());
      if (!editor) {
        try { editor = await vscode.window.showTextDocument(state.uri, { viewColumn: state.column, preserveFocus: true }); } catch { continue; }
      }
      try {
        editor.selections = state.selections;
        if (state.top) editor.revealRange(state.top, vscode.TextEditorRevealType.AtTop);
      } catch { /* the document changed under us */ }
    }
    if (this.referencesView) {
      try { await vscode.commands.executeCommand('references-view.findReferences'); }
      catch (error) { await vscode.window.showErrorMessage(`IDEA Habits：无法打开引用视图：${errorText(error)}`); }
    }
  }

  /* Enter: the preview tab becomes a real tab; any other editor we moved the cursor in is put back. */
  private async open(usage: Usage): Promise<void> {
    this.request++;
    await vscode.window.showTextDocument(usage.uri, { viewColumn: this.origin.column, selection: usage.range, preview: false });
    try { await vscode.commands.executeCommand('workbench.action.keepEditor'); } catch { /* older builds */ }
    for (const tab of this.opened) {
      if (tab.isPreview && !tab.isDirty && tabs().includes(tab) &&
        !(tab.input instanceof vscode.TabInputText && sameUri(tab.input.uri, usage.uri))) {
        await vscode.window.tabGroups.close(tab, true);
      }
    }
    for (const state of this.touched.values()) {
      const editor = sameUri(state.uri, usage.uri) ? undefined : this.visible(state.uri.toString());
      if (editor) editor.selections = state.selections;
    }
  }

  dispose(): void { this.picker.dispose(); }
}
