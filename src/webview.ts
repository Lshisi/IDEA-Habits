import * as vscode from 'vscode';
import { errorText } from './git';

/* Shared shell for every webview view: codicons, style.css and ui.js. The page picks its renderer
 * from <body data-view>; it talks back with { type, ... } objects handled by the caller. The message
 * listener is returned and added to `subscriptions`, the extension's by default; a panel that is
 * created per use passes its own. */
export function attachWebview(context: vscode.ExtensionContext, view: { webview: vscode.Webview }, kind: string,
  receive: (data: Record<string, unknown>) => Promise<void>, subscriptions: vscode.Disposable[] = context.subscriptions): vscode.Disposable {
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  view.webview.options = { enableScripts: true, localResourceRoots: [media] };
  const asset = (file: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, file)).toString();
  view.webview.html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; font-src ${view.webview.cspSource}; script-src ${view.webview.cspSource}; img-src ${view.webview.cspSource} data:;">
      <link rel="stylesheet" href="${asset('codicon.css')}">
      <link rel="stylesheet" href="${asset('style.css')}"></head>
      <body data-view="${kind}"><div id="app"></div><script src="${asset('ui.js')}"></script></body></html>`;
  return view.webview.onDidReceiveMessage(async (data: unknown) => {
    if (!data || typeof data !== 'object' || !('type' in data) || typeof data.type !== 'string') return;
    try { await receive(data as Record<string, unknown>); }
    catch (error) { await vscode.window.showErrorMessage(`IDEA Habits：${errorText(error)}`); }
  }, undefined, subscriptions);
}
