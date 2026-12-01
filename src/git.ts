import * as vscode from 'vscode';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { Branch, Change, Commit, GitApi, HistoryDetail, HistoryFile, NativeRepository, RepoState } from './types';

export const ALL_BRANCHES = '*';

export class GitClient {
  constructor(readonly api: GitApi, private readonly output: vscode.OutputChannel) {}

  async run(repo: NativeRepository, args: string[], input?: string, readOnly = true): Promise<string> {
    const start = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(this.api.git.path, ['--literal-pathspecs', ...args], {
        cwd: repo.rootUri.fsPath,
        shell: false,
        windowsHide: true,
        env: {
          ...process.env,
          ...(readOnly ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
          GIT_TERMINAL_PROMPT: '0'
        }
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let bytes = 0;
      let oversized = false;
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 32 * 1024 * 1024) {
          oversized = true;
          child.kill();
        } else stdout.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.on('error', reject);
      child.stdin.on('error', () => { /* Process exit is reported through close. */ });
      child.on('close', (code) => {
        this.output.appendLine(`${path.basename(repo.rootUri.fsPath)} · git ${args[0]} · ${Date.now() - start} ms · ${code}`);
        if (oversized) return reject(new Error('Git 输出超过 32 MiB，请缩小查询范围。'));
        if (code !== 0) {
          const message = Buffer.concat(stderr).toString('utf8').trim();
          return reject(new Error(redact(message || `git ${args[0]} 退出码 ${code}`)));
        }
        resolve(Buffer.concat(stdout).toString('utf8'));
      });
      child.stdin.end(input);
    });
  }

  async readState(repo: NativeRepository): Promise<RepoState> {
    const id = repo.rootUri.toString();
    const changes: Change[] = [];
    const parts = (await this.run(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0');
    for (let i = 0; i < parts.length; i++) {
      const record = parts[i];
      if (!record || record.length < 4) continue;
      const index = record[0];
      const working = record[1];
      const file = record.slice(3);
      const rename = index === 'R' || working === 'R';
      const copy = index === 'C' || working === 'C';
      const oldPath = rename || copy ? parts[++i] : undefined;
      const conflict = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(index + working);
      const status = conflict ? 'U' : index === '?' ? '?' : rename ? 'R' : copy ? 'C' :
        (index + working).includes('D') ? 'D' : (index + working).includes('A') ? 'A' : 'M';
      changes.push({
        id: JSON.stringify([id, file]), repoId: id, path: file, oldPath,
        index, working, status, conflict, untracked: index === '?'
      });
    }
    changes.sort((a, b) => a.path.localeCompare(b.path));
    const head = repo.state.HEAD;
    return {
      id, name: path.basename(repo.rootUri.fsPath),
      branch: head?.name || (head?.commit ? `分离 HEAD · ${head.commit.slice(0, 7)}` : '尚无提交'),
      head: head?.commit, changes
    };
  }

  async branches(repo: NativeRepository): Promise<Branch[]> {
    const output = await this.run(repo, ['for-each-ref', '--format=%(refname)%00%(HEAD)', 'refs/heads', 'refs/remotes', 'refs/tags']);
    const repoId = repo.rootUri.toString();
    const repoName = path.basename(repo.rootUri.fsPath);
    return output.trim().split('\n').filter(Boolean).map(line => {
      const [ref, current] = line.split('\0');
      const kind = ref.startsWith('refs/heads/') ? 'local' : ref.startsWith('refs/remotes/') ? 'remote' : 'tag';
      return { ref, name: ref.replace(/^refs\/(heads|remotes|tags)\//, ''), kind, current: current === '*', repoId, repoName };
    });
  }

  async log(repo: NativeRepository, scope: string, limit: number): Promise<Commit[]> {
    if (!repo.state.HEAD?.commit) return [];
    const args = ['log', '--date-order', `--max-count=${limit}`, '--decorate=short', '-z',
      '--format=%H%x00%P%x00%an%x00%at%x00%D%x00%s'];
    if (scope === ALL_BRANCHES) args.push('--all', '--');
    else if (scope) args.push('--end-of-options', scope, '--');
    else args.push('HEAD', '--');
    const chunks = (await this.run(repo, args)).split('\0');
    const commits: Commit[] = [];
    for (let i = 0; i + 5 < chunks.length; i += 6) {
      const [hash, parents, author, time, refs, message] = chunks.slice(i, i + 6);
      commits.push({
        key: JSON.stringify([repo.rootUri.toString(), hash]), repoId: repo.rootUri.toString(),
        repoName: path.basename(repo.rootUri.fsPath), hash,
        parents: parents ? parents.split(' ') : [], author, time: Number(time), refs, message
      });
    }
    return commits;
  }

  async detail(repo: NativeRepository, commit: Commit): Promise<HistoryDetail> {
    const args = commit.parents.length ?
      ['diff', '--name-status', '-z', '--find-renames', commit.parents[0], commit.hash, '--'] :
      ['diff-tree', '--root', '--no-commit-id', '--name-status', '-z', '-r', commit.hash, '--'];
    const [raw, message] = await Promise.all([
      this.run(repo, args), this.run(repo, ['show', '-s', '--format=%B', commit.hash, '--'])
    ]);
    return { key: commit.key, message: message.trim(), files: parseNameStatus(raw, commit.key) };
  }

  /* IDEA "Compare with current branch": what the target branch adds since it diverged from base. */
  async changesBetween(repo: NativeRepository, base: string, target: string): Promise<HistoryFile[]> {
    const raw = await this.run(repo, ['diff', '--name-status', '-z', '--find-renames', `${base}...${target}`, '--']);
    return parseNameStatus(raw, JSON.stringify([base, target]));
  }

  async branchExists(repo: NativeRepository, name: string): Promise<boolean> {
    return !!(await this.run(repo, ['branch', '--list', name])).trim();
  }

  async upstreamOf(repo: NativeRepository, branch: string): Promise<string | undefined> {
    try { return (await this.run(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`])).trim(); }
    catch { return undefined; }
  }

  async remotes(repo: NativeRepository): Promise<string[]> {
    return (await this.run(repo, ['remote'])).trim().split('\n').filter(Boolean);
  }

  validBranchName(repo: NativeRepository, name: string): Promise<void> {
    return this.run(repo, ['check-ref-format', '--branch', name]).then(() => undefined);
  }

  async commit(repo: NativeRepository, changes: Change[], message: string, amend: boolean): Promise<void> {
    const newlyTracked = changes.filter(file => file.untracked).map(file => file.path);
    const paths = [...new Set(changes.flatMap(file => file.status === 'R' && file.oldPath ? [file.oldPath, file.path] : [file.path]))];
    const pathspec = paths.join('\0') + '\0';
    if (newlyTracked.length) {
      await this.run(repo, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], newlyTracked.join('\0') + '\0', false);
    }
    try {
      const args = ['commit', '--only', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul'];
      if (amend) args.push('--amend');
      await this.run(repo, args, pathspec, false);
    } catch (error) {
      // Only paths that were untracked before this action are removed from the index.
      // Their working files are kept; pre-existing staged files are never reset.
      if (newlyTracked.length) {
        try {
          await this.run(repo, ['rm', '--cached', '-f', '--ignore-unmatch', '--pathspec-from-file=-', '--pathspec-file-nul'], newlyTracked.join('\0') + '\0', false);
        } catch (cleanupError) {
          throw new Error(`${errorText(error)}\n新增文件的暂存恢复失败：${errorText(cleanupError)}`);
        }
      }
      throw error;
    }
    await repo.status();
  }

  fileUri(repo: NativeRepository, file: string): vscode.Uri {
    const root = path.resolve(repo.rootUri.fsPath);
    const absolute = path.resolve(root, file);
    const relative = path.relative(root, absolute);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('文件路径不在所选仓库内。');
    }
    return vscode.Uri.file(absolute);
  }
}

function parseNameStatus(raw: string, key: string): HistoryFile[] {
  const chunks = raw.split('\0');
  const files: HistoryFile[] = [];
  for (let i = 0; i < chunks.length;) {
    const status = chunks[i++];
    if (!status) continue;
    const firstPath = chunks[i++];
    const rename = status[0] === 'R' || status[0] === 'C';
    const file = rename ? chunks[i++] : firstPath;
    files.push({ id: JSON.stringify([key, file]), path: file, oldPath: rename ? firstPath : undefined, status: status[0] });
  }
  return files;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function redact(text: string): string {
  return text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[已隐藏凭据]@');
}
