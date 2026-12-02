import * as vscode from 'vscode';

const languages = ['java', 'javascript', 'javascriptreact', 'typescript', 'typescriptreact'];
const command = 'ideaHabits.showDeclarationUsages';

function usesDeclarationLinks(document: vscode.TextDocument): boolean {
  const editor = vscode.workspace.getConfiguration('editor', document);
  return editor.get('gotoLocation.alternativeDefinitionCommand') === '' && editor.get('links') === true && !editor.get('definitionLinkOpensInPeek');
}

async function provideLinks(document: vscode.TextDocument, token: vscode.CancellationToken): Promise<vscode.DocumentLink[]> {
  if (!usesDeclarationLinks(document)) return [];
  const version = document.version;
  if (document.languageId === 'java') {
    const java = vscode.extensions.getExtension<{ serverReady(): Promise<boolean> }>('redhat.java');
    if (java) await (await java.activate()).serverReady();
  } else await vscode.extensions.getExtension('vscode.typescript-language-features')?.activate();
  if (token.isCancellationRequested || document.version !== version) return [];
  const [legend, tokens] = await Promise.all([
    vscode.commands.executeCommand<vscode.SemanticTokensLegend>('vscode.provideDocumentSemanticTokensLegend', document.uri),
    vscode.commands.executeCommand<vscode.SemanticTokens>('vscode.provideDocumentSemanticTokens', document.uri)
  ]);
  if (!legend || !tokens || token.isCancellationRequested || document.version !== version) return [];
  const mask = legend.tokenModifiers.reduce((bits, modifier, index) =>
    modifier === 'declaration' || modifier === 'definition' ? bits | (1 << index) : bits, 0);
  const links: vscode.DocumentLink[] = [];
  let line = 0, character = 0;
  for (let index = 0; index < tokens.data.length; index += 5) {
    const delta = tokens.data[index];
    line += delta;
    character = (delta ? 0 : character) + tokens.data[index + 1];
    if (!(tokens.data[index + 4] & mask)) continue;
    const range = new vscode.Range(line, character, line, character + tokens.data[index + 2]);
    if (!document.getWordRangeAtPosition(range.start)?.isEqual(range)) continue;
    const name = document.getText(range);
    const uri = vscode.Uri.from({ scheme: 'command', path: command, query: JSON.stringify([document.uri.toString(), line, character, name]) });
    const link = new vscode.DocumentLink(range, uri);
    link.tooltip = `显示 ${name} 的用法`;
    links.push(link);
  }
  return links;
}

export function registerDeclarationLinks(context: vscode.ExtensionContext, output: vscode.OutputChannel, show: (editor: vscode.TextEditor, position: vscode.Position) => Promise<void>): void {
  const selector = languages.flatMap(language => ['file', 'untitled', 'vscode-remote'].map(scheme => ({ language, scheme })));
  const register = () => vscode.languages.registerDocumentLinkProvider(selector, { provideDocumentLinks: provideLinks });
  let registration = register();
  context.subscriptions.push({ dispose: () => registration.dispose() }, vscode.workspace.onDidChangeConfiguration(event => {
    if (!['editor.gotoLocation.alternativeDefinitionCommand', 'editor.definitionLinkOpensInPeek', 'editor.links'].some(key => event.affectsConfiguration(key))) return;
    registration.dispose();
    registration = register();
  }), vscode.commands.registerCommand(command, (uri: string, line: number, character: number, name: string) => {
    const editor = vscode.window.activeTextEditor;
    output.appendLine(`显示用法 · 声明链接 · ${editor?.document.languageId ?? '无编辑器'} · ${line + 1}:${character + 1}`);
    if (!editor || editor.document.uri.toString() !== uri || !usesDeclarationLinks(editor.document)) return;
    if (!Number.isInteger(line) || line < 0 || line >= editor.document.lineCount || !Number.isInteger(character) || character < 0) return;
    const position = new vscode.Position(line, character);
    const range = editor.document.getWordRangeAtPosition(position);
    if (range && editor.document.getText(range) === name) return show(editor, position);
  }));
}

export async function chooseNavigation(): Promise<void> {
  const document = vscode.window.activeTextEditor?.document;
  const languageId = document && languages.includes(document.languageId) ? document.languageId : 'java';
  const config = vscode.workspace.getConfiguration('editor', { languageId, uri: document?.uri });
  const choice = await vscode.window.showQuickPick([
    { label: 'IDEA：点声明显示用法', description: '点引用仍转到定义', value: '' },
    { label: 'VS Code：使用原生引用预览', description: '关闭声明上的用法链接', value: 'editor.action.goToReferences' }
  ], { title: `IDEA Habits · ${languageId} 导航`, placeHolder: '为当前语言选择修饰键点击的行为' });
  if (!choice) return;
  await config.update('gotoLocation.alternativeDefinitionCommand', choice.value, vscode.ConfigurationTarget.Global, true);
  if (choice.value === '') {
    await config.update('definitionLinkOpensInPeek', false, vscode.ConfigurationTarget.Global, true);
    await config.update('links', true, vscode.ConfigurationTarget.Global, true);
  }
}
