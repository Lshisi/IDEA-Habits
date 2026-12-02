import * as vscode from 'vscode';
import { parse } from 'jsonc-parser';
import { createOnigScanner, createOnigString, loadWASM } from 'vscode-oniguruma';
import { INITIAL, IRawTheme, parseRawGrammar, Registry } from 'vscode-textmate';

interface Grammar { scopeName: string; path: string; language?: string; injectTo?: string[] }
type IRawThemeSetting = IRawTheme['settings'][number];
interface Theme { label: string; id?: string; path: string }
interface ThemeFile { include?: string; tokenColors?: IRawThemeSetting[] | string }
type TokenStyle = string | IRawThemeSetting['settings'];
type Overrides = Record<string, unknown> & { textMateRules?: IRawThemeSetting[] };
const text = async (uri: vscode.Uri) => Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');

async function rules(uri: vscode.Uri): Promise<IRawThemeSetting[]> {
  if (/\.tmtheme$/i.test(uri.path)) return (parseRawGrammar(await text(uri), uri.path) as unknown as { settings: IRawThemeSetting[] }).settings;
  const theme: ThemeFile = parse(await text(uri));
  const sibling = (name: string) => vscode.Uri.joinPath(uri, '..', name);
  const inherited = theme.include ? await rules(sibling(theme.include)) : [];
  const own = typeof theme.tokenColors === 'string' ? await rules(sibling(theme.tokenColors)) : theme.tokenColors ?? [];
  return [...inherited, ...own];
}

function overrides(config: Overrides): IRawThemeSetting[] {
  const result: IRawThemeSetting[] = [];
  for (const [key, scope] of Object.entries({ comments: 'comment', strings: 'string', keywords: 'keyword', numbers: 'constant.numeric', variables: 'variable', types: 'entity.name.type', functions: 'entity.name.function' })) {
    const value = config[key] as TokenStyle | undefined;
    if (value) result.push({ scope, settings: typeof value === 'string' ? { foreground: value } : value });
  }
  return result.concat(config.textMateRules ?? []);
}

export class DiffTheme implements vscode.Disposable {
  private library?: Promise<{ createOnigScanner: typeof createOnigScanner; createOnigString: typeof createOnigString }>;
  private registry?: ReturnType<DiffTheme['load']>;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly extension: vscode.Uri) {
    const invalidate = () => { this.registry = undefined; this.changed.fire(); };
    this.subscriptions = [vscode.window.onDidChangeActiveColorTheme(invalidate), vscode.extensions.onDidChange(invalidate),
      vscode.workspace.onDidChangeConfiguration(change => {
        if (['workbench.colorTheme', 'workbench.preferredDarkColorTheme', 'workbench.preferredLightColorTheme', 'editor.tokenColorCustomizations'].some(key => change.affectsConfiguration(key))) invalidate();
      })];
  }

  private async load() {
    const kind = vscode.window.activeColorTheme.kind;
    const auto = vscode.workspace.getConfiguration('window').get<boolean>('autoDetectColorScheme');
    const name = vscode.workspace.getConfiguration('workbench').get<string>(auto ? (kind === vscode.ColorThemeKind.Light ? 'preferredLightColorTheme' : 'preferredDarkColorTheme') : 'colorTheme') ?? '';
    const grammars = new Map<string, vscode.Uri>();
    const languages = new Map<string, string>();
    const injections = new Map<string, string[]>();
    let theme: vscode.Uri | undefined;
    for (const installed of vscode.extensions.all) {
      const contributes = installed.packageJSON.contributes;
      for (const candidate of (contributes?.themes ?? []) as Theme[]) {
        if ((candidate.id ?? candidate.label) === name) theme = vscode.Uri.joinPath(installed.extensionUri, candidate.path);
      }
      for (const grammar of (contributes?.grammars ?? []) as Grammar[]) {
        grammars.set(grammar.scopeName, vscode.Uri.joinPath(installed.extensionUri, grammar.path));
        if (grammar.language) languages.set(grammar.language, grammar.scopeName);
        for (const target of grammar.injectTo ?? []) injections.set(target, [...injections.get(target) ?? [], grammar.scopeName]);
      }
    }
    const custom = vscode.workspace.getConfiguration('editor').get<Overrides>('tokenColorCustomizations') ?? {};
    const settings = theme ? await rules(theme) : [];
    settings.push(...overrides(custom));
    for (const [selector, value] of Object.entries(custom)) {
      if ([...selector.matchAll(/\[([^\]]+)\]/g)].some(match => match[1] === name || match[1] === '*')) settings.push(...overrides(value as Overrides));
    }
    this.library ??= Promise.resolve(vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.extension, 'dist', 'onig.wasm')))
      .then(bytes => loadWASM(bytes)).then(() => ({ createOnigScanner, createOnigString }));
    const registry = new Registry({ theme: { settings }, onigLib: this.library,
      loadGrammar: async scope => { const file = grammars.get(scope); return file ? parseRawGrammar(await text(file), file.path) : null; },
      getInjections: scope => injections.get(scope) ?? [] });
    return { registry, languages };
  }

  async tokenize(language: string, source: string, current: () => boolean) {
    const { registry, languages } = await (this.registry ??= this.load());
    const scope = languages.get(language);
    if (!scope || !current()) return;
    const grammar = await registry.loadGrammar(scope);
    if (!grammar) return;
    let state = INITIAL;
    const lines: number[][] = [];
    for (const line of source.split(/\r\n|\r|\n/)) {
      if (!current()) return;
      const result = grammar.tokenizeLine2(line, state, 20);
      state = result.ruleStack;
      lines.push(Array.from(result.tokens));
      if (lines.length % 128 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return { colors: registry.getColorMap(), lines };
  }

  dispose(): void { this.subscriptions.forEach(item => item.dispose()); this.changed.dispose(); }
}
