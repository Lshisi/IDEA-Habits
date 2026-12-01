import * as vscode from 'vscode';

/* IDEA "Show Usages" (Ctrl+Alt+F7 / ⌃⌥F7): a flat list of file · line · code instead of VS Code's peek widget. VS Code
 * has no floating list near the caret, so the list is a Quick Pick, which keeps what matters — ↑↓ + Enter, typing
 * filters, Esc puts the cursor back — and previews the highlighted usage in the editor behind it, like IDEA does.
 * The pre-filled symbol name is what makes VS Code bold the symbol on every row; it behaves like selected text. */
type Scope = 'project' | 'all';
interface Usage { uri: vscode.Uri; range: vscode.Range; text: string; }
interface UsageFile { uri: vscode.Uri; name: string; path: string; project: boolean; usages: Usage[]; }
interface Symbol { name: string; qualified: string; label: string; icon: string; }
interface Search { symbol: Symbol; usages: Usage[]; declarations: { uri: vscode.Uri; range: vscode.Range }[]; }
type UsageItem = vscode.QuickPickItem & { usage?: Usage; mode?: 'idea' | 'vscode'; };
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

export function registerNavigation(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('ideaHabits.showUsages', () => showUsages(context)),
    vscode.commands.registerCommand('ideaHabits.navigate', () => chooseNavigation())
  );
}

/* A caret right after an identifier is not inside it as far as the word regex goes; the identifier before it is. */
function target(document: vscode.TextDocument, position: vscode.Position): vscode.Position {
  const word = document.getWordRangeAtPosition(position) ??
    (position.character > 0 ? document.getWordRangeAtPosition(position.translate(0, -1)) : undefined);
  return word?.start ?? position;
}

async function showUsages(context: vscode.ExtensionContext): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) { await vscode.window.showInformationMessage('请先把光标放在要查看用法的符号上。'); return; }
  try {
    const search = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: '正在查找用法…' }, async () => {
      const found = await findUsages(editor.document, target(editor.document, editor.selection.active));
      await loadTexts(found.usages);
      return found;
    });
    const declarations = usagesConfig().get('includeDeclarations', false);
    if (!group(search, editor.document, declarations, 'all').length) {
      await vscode.window.showInformationMessage(`未找到“${search.symbol.name}”的用法。`);
      return;
    }
    new UsageList(context, search, editor, scope);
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
  const queue = [...new Set(usages.map(usage => usage.uri.toString()))];
  const worker = async (): Promise<void> => {
    for (let key = queue.shift(); key; key = queue.shift()) {
      let document: vscode.TextDocument;
      try { document = await vscode.workspace.openTextDocument(vscode.Uri.parse(key)); } catch { continue; }
      for (const usage of usages) if (sameUri(usage.uri, document.uri)) usage.text = snippet(document, usage.range);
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
    .sort((a, b) => Number(b.uri.toString() === current) - Number(a.uri.toString() === current) || a.path.localeCompare(b.path))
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
  private prefilled = true;
  private request = 0;
  private keep?: Usage;
  private referencesView = false;

  constructor(private readonly context: vscode.ExtensionContext, private readonly search: Search,
    private readonly editor: vscode.TextEditor, private scope: Scope) {
    this.origin = snapshot(editor);
    this.picker.value = search.symbol.name;
    this.picker.matchOnDescription = true;
    this.picker.onDidTriggerButton(button => { void this.button(this.picker.buttons.indexOf(button)); });
    this.picker.onDidChangeValue(value => this.edited(value));
    this.picker.onDidChangeActive(items => { const usage = items[0]?.usage; if (usage) void this.preview(usage); });
    this.picker.onDidAccept(() => { this.keep = this.picker.selectedItems[0]?.usage; this.picker.hide(); });
    this.picker.onDidHide(() => {
      void (this.keep ? this.open(this.keep) : this.restore()).then(() => promptNavigation(this.context), () => undefined);
      this.dispose();
    });
    this.render();
    this.picker.show();
  }

  /* The pre-filled symbol name acts like selected text: typing replaces it, Backspace clears it. */
  private edited(value: string): void {
    if (!this.prefilled || value === this.search.symbol.name) return;
    this.prefilled = false;
    const name = this.search.symbol.name;
    if (value.startsWith(name) && value.length > name.length) this.picker.value = value.slice(name.length);
    else if (value === name.slice(0, -1)) this.picker.value = '';
  }

  private render(): void {
    const config = usagesConfig();
    const declarations = config.get('includeDeclarations', false);
    let files = group(this.search, this.editor.document, declarations, this.scope);
    if (!files.length && this.scope === 'project') { this.scope = 'all'; files = group(this.search, this.editor.document, declarations, 'all'); }
    const multi = files.length > 1;
    const items = files.flatMap((file): UsageItem[] => [
      ...(multi ? [{ label: `${file.name}   ${file.path}`, kind: vscode.QuickPickItemKind.Separator }] : []),
      ...file.usages.map(usage => ({
        label: usage.text, description: `${file.name}:${usage.range.start.line + 1}`,
        iconPath: new vscode.ThemeIcon(this.search.symbol.icon), usage
      }))
    ]);
    const count = files.reduce((sum, file) => sum + file.usages.length, 0);
    const active = this.picker.activeItems[0]?.usage;
    this.picker.title = `${this.search.symbol.label} ${this.search.symbol.qualified} · ${count} 个用法`;
    this.picker.placeholder = count ? '输入以筛选：代码、文件名或行号' : '只有声明本身，没有用法';
    this.picker.buttons = [
      {
        iconPath: new vscode.ThemeIcon(this.scope === 'project' ? 'folder-opened' : 'globe'),
        tooltip: this.scope === 'project' ? '范围：项目文件。点击改为所有位置' : '范围：所有位置。点击只看项目文件'
      },
      { iconPath: new vscode.ThemeIcon(config.get('previewInEditor', true) ? 'eye' : 'eye-closed'), tooltip: '在编辑器中预览选中的用法：点击切换' },
      { iconPath: new vscode.ThemeIcon(declarations ? 'circle-filled' : 'circle-outline'), tooltip: '列表包含声明本身：点击切换' },
      { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: '在侧边栏的“引用”视图中打开' }
    ];
    this.picker.items = items;
    const index = active ? items.findIndex(item => item.usage === active) : 0;
    if (items[index]) this.picker.activeItems = [items[index]];
  }

  private async button(index: number): Promise<void> {
    const config = usagesConfig();
    if (index === 0) { this.scope = this.scope === 'project' ? 'all' : 'project'; this.render(); }
    else if (index === 1) { await config.update('previewInEditor', !config.get('previewInEditor', true), vscode.ConfigurationTarget.Global); this.render(); }
    else if (index === 2) { await config.update('includeDeclarations', !config.get('includeDeclarations', false), vscode.ConfigurationTarget.Global); this.render(); }
    else if (index === 3) {
      this.referencesView = true;
      this.picker.hide();
    }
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

/* Ctrl+click is handled inside the editor and never reaches an extension, but its two peek widgets are settings:
 * on a declaration VS Code runs `alternativeDefinitionCommand` (Go to References, i.e. a peek), and with several
 * definitions `multipleDefinitions` opens a peek as well. IDEA does neither. */
async function chooseNavigation(): Promise<void> {
  const config = vscode.workspace.getConfiguration('editor.gotoLocation');
  const mode = navigationMode(config.get<string | null>('alternativeDefinitionCommand'), config.get<string>('multipleDefinitions'));
  const choice = await vscode.window.showQuickPick([
    {
      label: `${mode === 'idea' ? '$(check)' : '$(circle-outline)'} IDEA 式`, mode: 'idea' as const,
      description: '在声明处 Ctrl+点击不弹出引用窗口；有多个定义时直接转到第一个'
    },
    {
      label: `${mode === 'vscode' ? '$(check)' : '$(circle-outline)'} VS Code 默认`, mode: 'vscode' as const,
      description: '在声明处 Ctrl+点击显示引用窗口；有多个定义时显示定义窗口'
    }
  ], { title: 'IDEA Habits · 跳转设置（写入用户设置 editor.gotoLocation）', placeHolder: '选择 Ctrl+点击和“转到定义”的行为' });
  if (!choice) return;
  await applyNavigation(choice.mode);
  await vscode.window.showInformationMessage(choice.mode === 'idea' ?
    '已改为 IDEA 式跳转：声明处 Ctrl+点击不再弹出引用窗口。' : '已恢复 VS Code 默认的跳转行为。');
}

function navigationMode(alternative: string | null | undefined, multiple: string | undefined): 'idea' | 'vscode' | 'custom' {
  if (alternative === null && multiple === 'goto') return 'idea';
  if ((alternative === undefined || alternative === 'editor.action.goToReferences') && (multiple === undefined || multiple === 'peek')) return 'vscode';
  return 'custom';
}

async function applyNavigation(mode: 'idea' | 'vscode'): Promise<void> {
  const config = vscode.workspace.getConfiguration('editor.gotoLocation');
  await config.update('alternativeDefinitionCommand', mode === 'idea' ? null : undefined, vscode.ConfigurationTarget.Global);
  await config.update('multipleDefinitions', mode === 'idea' ? 'goto' : undefined, vscode.ConfigurationTarget.Global);
}

/* Asked once, right after the first Show Usages, because that is when the user has just compared the two. */
async function promptNavigation(context: vscode.ExtensionContext): Promise<void> {
  if (context.globalState.get('navigationPrompted')) return;
  await context.globalState.update('navigationPrompted', true);
  const config = vscode.workspace.getConfiguration('editor.gotoLocation');
  if (navigationMode(config.get<string | null>('alternativeDefinitionCommand'), config.get<string>('multipleDefinitions')) !== 'vscode') return;
  const choice = await vscode.window.showInformationMessage(
    'IDEA Habits：在声明处 Ctrl+点击时，VS Code 会弹出“引用”窗口。要改成 IDEA 的方式吗？', '改为 IDEA 式', '保持 VS Code');
  if (choice === '改为 IDEA 式') await applyNavigation('idea');
}
