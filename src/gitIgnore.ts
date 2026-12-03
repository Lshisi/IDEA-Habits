import * as vscode from 'vscode';
import { NativeRepository } from './types';

function literalRule(file: string): string {
  if (/[\r\n]/.test(file)) throw new Error(`.gitignore 无法按单条规则表示含换行符的路径：${JSON.stringify(file)}`);
  return '/' + file.replace(/[\\*?[\] ]/g, '\\$&');
}

export async function addToGitignore(repo: NativeRepository, files: string[]): Promise<number> {
  const rules = new Set(files.map(literalRule));
  const uri = vscode.Uri.joinPath(repo.rootUri, '.gitignore');
  const stat = await vscode.workspace.fs.stat(uri).then(value => value, error => {
    if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') return undefined;
    throw error;
  });
  if (stat && stat.type !== vscode.FileType.File) throw new Error(`${uri.fsPath} 不是普通文件。`);

  let document = stat ? await vscode.workspace.openTextDocument(uri) : undefined;
  const text = document?.getText() ?? '';
  const lines = text.split(/\r?\n/);
  // A later negation can re-include a path matched by an earlier rule.
  for (let i = lines.length - 1; i >= 0 && !lines[i].startsWith('!'); i--) rules.delete(lines[i]);

  if (rules.size) {
    const eol = document?.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const prefix = text && !text.endsWith('\n') ? eol : '';
    const edit = new vscode.WorkspaceEdit();
    if (!document) edit.createFile(uri);
    edit.insert(uri, document?.positionAt(text.length) ?? new vscode.Position(0, 0), prefix + [...rules].join(eol) + eol);
    if (!await vscode.workspace.applyEdit(edit)) throw new Error(`无法更新 ${uri.fsPath}`);
    document ??= await vscode.workspace.openTextDocument(uri);
  }
  if (document?.isDirty && !await document.save()) throw new Error(`无法保存 ${uri.fsPath}`);
  return rules.size;
}
