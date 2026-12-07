import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitClient } from './git';
import { NativeRepository } from './types';
import { attachWebview } from './webview';

type EditorKind = 'todo' | 'message';
type Edit = (kind: EditorKind, text: string) => Promise<string | undefined>;
/* The todo commands that run through on their own. `edit`, `break` and `exec` stop for a shell or for commits
 * made outside the Commit window, which is busy during the rebase; `label`, `reset` and `merge` are the
 * instructions `--rebase-merges` writes for merge commits. */
const TODO_COMMANDS = /^(?:pick|p|reword|r|squash|s|fixup|f|drop|d|label|l|reset|merge|m|update-ref|u)(?:\s|$)/;

/* Git's editor during a rebase: the todo list ("todo") and commit messages ("message") are edited in a webview
 * panel; closing the panel abandons the edit and makes Git stop. */
export class GitEditor {
  constructor(private readonly context: vscode.ExtensionContext, private readonly git: GitClient) {}

  edit(kind: EditorKind, text: string, title: string): Promise<string | undefined> {
    return new Promise(resolve => {
      const panel = vscode.window.createWebviewPanel('ideaHabits.gitEditor', title, vscode.ViewColumn.Active, { enableScripts: true });
      const subscriptions: vscode.Disposable[] = [];
      subscriptions.push(attachWebview(this.context, panel, 'gitEditor', async data => {
        if (data.type === 'ready') {
          await panel.webview.postMessage({ type: 'edit', kind, text });
        } else if (data.type === 'cancel') {
          panel.dispose();
        } else if (data.type === 'save' && typeof data.text === 'string' && data.text.trim()) {
          const command = kind === 'todo' ? data.text.split('\n').map(line => line.trim())
            .find(line => line && !line.startsWith('#') && !TODO_COMMANDS.test(line)) : undefined;
          if (command) {
            throw new Error(`变基列表里不支持指令「${command.split(/\s+/)[0]}」。可用 pick、reword、squash、fixup、drop。`);
          }
          resolve(data.text);
          panel.dispose();
        }
      }, subscriptions), panel.onDidDispose(() => {
        subscriptions.forEach(subscription => subscription.dispose());
        resolve(undefined);
      }));
    });
  }

  /* Git invokes a small editor process and waits for its exit status. The editor sends the file
   * contents through a private, short-lived socket on the extension host. */
  async run(repo: NativeRepository, args: string[], edit: Edit): Promise<boolean> {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ih-'));
    const address = path.join(directory, 's');
    let cancelled = false;
    let editorError: unknown;
    const connections = new Set<net.Socket>();
    const server = net.createServer({ allowHalfOpen: true }, socket => {
      socket.setEncoding('utf8');
      let request = '';
      connections.add(socket);
      socket.on('close', () => connections.delete(socket));
      /* An editor that goes away makes Git fail by itself. */
      socket.on('error', () => {});
      socket.on('data', chunk => {
        request += chunk;
        if (request.length > 32 * 1024 * 1024) { editorError = new Error('Git 编辑内容过大。'); socket.destroy(); }
      });
      socket.on('end', async () => {
        try {
          const [kind, text]: [EditorKind, string] = JSON.parse(request);
          const result = await edit(kind, text);
          cancelled = result === undefined;
          socket.end(JSON.stringify({ text: result }));
        } catch (error) {
          editorError = error;
          socket.end('{}');
        }
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(address, resolve);
      });
      const command = 'ELECTRON_RUN_AS_NODE=1 "$IDEA_HABITS_EDITOR_NODE" "$IDEA_HABITS_EDITOR_SCRIPT"';
      await this.git.run(repo, args, undefined, false, {
        GIT_SEQUENCE_EDITOR: `${command} todo`,
        GIT_EDITOR: `${command} message`,
        IDEA_HABITS_EDITOR_NODE: process.execPath,
        IDEA_HABITS_EDITOR_SCRIPT: this.context.asAbsolutePath('media/gitEditorClient.cjs'),
        IDEA_HABITS_EDITOR_SOCKET: address,
        LC_ALL: 'C'
      });
      return true;
    } catch (error) {
      if (editorError) throw editorError;
      if (cancelled) return false;
      throw error;
    } finally {
      connections.forEach(socket => socket.destroy());
      await new Promise<void>(resolve => server.close(() => resolve()));
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}
