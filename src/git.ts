import * as vscode from 'vscode';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { Branch, BranchPushTarget, Change, Commit, GitApi, GitOperation, HistoryDetail, HistoryFile, LogFilter, NativeRepository, RepoState, StashEntry } from './types';

export const ALL_BRANCHES = '*';
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/* Ends the six fields of a log record that is followed by its `--name-status` entries. */
const FOLLOW_END = '\x1e';
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const PATCH_ARGS = ['--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames'];

/* NUL-separated pathspec list consumed through --pathspec-from-file, immune to command-line length limits. */
export const nul = (paths: string[]): string => paths.join('\0') + '\0';

/* What "put these files back" means per file: HEAD version, removal of a file new to Git, or deletion of an untracked one. */
export interface RevertPlan { head: string[]; staged: string[]; untracked: string[] }

/* The three index stages of an unmerged path; a missing stage is a side that deleted the file. */
export interface MergeSides { base?: string; ours?: string; theirs?: string; binary: boolean }

function decodeBlob(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le').replace(/^\uFEFF/, '');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const text = Buffer.from(bytes.subarray(2));
    for (let index = 0; index + 1 < text.length; index += 2) {
      const swap = text[index];
      text[index] = text[index + 1];
      text[index + 1] = swap;
    }
    return text.toString('utf16le').replace(/^\uFEFF/, '');
  }
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

export function revertPlan(changes: Change[]): RevertPlan {
  const plan: RevertPlan = { head: [], staged: [], untracked: [] };
  for (const change of changes) {
    if (change.untracked) { plan.untracked.push(change.path); continue; }
    if (change.status === 'R' || change.status === 'C') {
      if (change.status === 'R' && change.oldPath) plan.head.push(change.oldPath);
      plan.staged.push(change.path);
      continue;
    }
    /* Staged additions, and conflict states where the file does not exist in HEAD, disappear on rollback. */
    if (change.index === 'A' || (change.conflict && change.working === 'A')) plan.staged.push(change.path);
    else plan.head.push(change.path);
  }
  return plan;
}

export class GitClient {
  constructor(readonly api: GitApi, readonly output: vscode.OutputChannel) {}

  private exec(repo: NativeRepository, args: string[], input: string | Buffer | undefined, readOnly: boolean,
    env: NodeJS.ProcessEnv = {}, okCodes: number[] = []): Promise<Buffer> {
    const start = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(this.api.git.path, ['--literal-pathspecs', ...args], {
        cwd: repo.rootUri.fsPath,
        shell: false,
        windowsHide: true,
        env: {
          ...process.env,
          ...(readOnly ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
          GIT_TERMINAL_PROMPT: '0',
          ...env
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
        if (code === null || (code !== 0 && !okCodes.includes(code))) {
          const message = Buffer.concat(stderr).toString('utf8').trim();
          return reject(new Error(redact(message || `git ${args[0]} 退出码 ${code}`)));
        }
        resolve(Buffer.concat(stdout));
      });
      child.stdin.end(input);
    });
  }

  /* okCodes: exit codes besides 0 that mean success (git diff --no-index / cat-file -e answer 1). */
  async run(repo: NativeRepository, args: string[], input?: string | Buffer, readOnly = true, env?: NodeJS.ProcessEnv,
    okCodes: number[] = []): Promise<string> {
    return (await this.exec(repo, args, input, readOnly, env, okCodes)).toString('utf8');
  }

  /* Raw bytes, for patch files whose contents must survive exactly. */
  execRaw(repo: NativeRepository, args: string[], input?: string, env?: NodeJS.ProcessEnv): Promise<Buffer> {
    return this.exec(repo, args, input, true, env);
  }

  async readState(repo: NativeRepository): Promise<RepoState> {
    const id = repo.rootUri.toString();
    const parts = (await this.run(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0');
    const changes = parseStatus(parts, id);
    changes.sort((a, b) => a.path.localeCompare(b.path));
    const head = repo.state.HEAD;
    return {
      id, name: path.basename(repo.rootUri.fsPath),
      branch: head?.name || (head?.commit ? `分离 HEAD · ${head.commit.slice(0, 7)}` : '尚无提交'),
      head: head?.commit, changes
    };
  }

  scmState(repo: NativeRepository): RepoState {
    const id = repo.rootUri.toString();
    const relative = (uri: vscode.Uri) => path.relative(repo.rootUri.fsPath, uri.fsPath).split(path.sep).join('/');
    const files = new Map<string, { index: string; working: string; oldPath?: string }>();
    const codes = ['M ', 'A ', 'D ', 'R ', 'C ', ' M', ' D', '??', '!!', ' A', ' R', ' T', 'AU', 'UA', 'DU', 'UD', 'AA', 'DD', 'UU'];
    for (const entry of [...repo.state.indexChanges, ...repo.state.workingTreeChanges, ...repo.state.untrackedChanges, ...repo.state.mergeChanges]) {
      const code = codes[entry.status];
      if (!code || code === '!!') continue;
      const file = relative(entry.uri);
      const previous = files.get(file);
      files.set(file, { index: code[0] !== ' ' ? code[0] : previous?.index ?? ' ', working: code[1] !== ' ' ? code[1] : previous?.working ?? ' ',
        oldPath: /[RC]/.test(code) ? relative(entry.originalUri) : previous?.oldPath });
    }
    const parts = [...files].flatMap(([name, file]) => [`${file.index}${file.working} ${name}`, ...(file.oldPath ? [file.oldPath] : [])]);
    const head = repo.state.HEAD;
    return { id, name: path.basename(repo.rootUri.fsPath), branch: head?.name || (head?.commit ? `分离 HEAD · ${head.commit.slice(0, 7)}` : '尚无提交'),
      head: head?.commit, changes: parseStatus(parts, id) };
  }

  /* The local change of one file (IDEA's file context menu in the Explorer); undefined when it is clean. */
  async changeAt(repo: NativeRepository, file: string): Promise<Change | undefined> {
    return parseStatus((await this.run(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', file])).split('\0'),
      repo.rootUri.toString())[0];
  }

  async inHead(repo: NativeRepository, file: string): Promise<boolean> {
    try { await this.run(repo, ['cat-file', '-e', `HEAD:${file}`]); return true; }
    catch { return false; }
  }

  async saveChanges(repo: NativeRepository, changes: Pick<Change, 'path'>[]): Promise<void> {
    const paths = new Set(changes.map(change => this.fileUri(repo, change.path).toString()));
    for (const document of vscode.workspace.textDocuments) {
      if (document.isDirty && paths.has(document.uri.toString()) && !await document.save()) throw new Error(`无法保存文件：${document.fileName}`);
    }
  }

  async saveRepository(repo: NativeRepository): Promise<void> {
    for (const document of vscode.workspace.textDocuments) {
      if (document.isDirty && this.api.getRepository(document.uri)?.rootUri.toString() === repo.rootUri.toString() && !await document.save()) {
        throw new Error(`无法保存文件：${document.fileName}`);
      }
    }
  }

  async operation(repo: NativeRepository): Promise<GitOperation | undefined> {
    const dir = (await this.run(repo, ['rev-parse', '--absolute-git-dir'])).trimEnd();
    for (const [marker, operation] of [['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'],
      ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const) {
      try { await fs.stat(path.join(dir, marker)); return operation; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    try {
      const todo = await fs.readFile(path.join(dir, 'sequencer', 'todo'), 'utf8');
      if (/^pick /m.test(todo)) return 'cherry-pick';
      if (/^revert /m.test(todo)) return 'revert';
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    return undefined;
  }

  /* IDEA "Create Patch from Local Changes" / "Copy as Patch to Clipboard": the files' changes against HEAD,
   * untracked files as additions. */
  async patch(repo: NativeRepository, changes: Change[]): Promise<string> {
    const tracked = changes.filter(change => !change.untracked);
    const parts: string[] = [];
    if (tracked.length) {
      const paths = [...new Set(tracked.flatMap(change =>
        change.oldPath && (change.status === 'R' || change.status === 'C') ? [change.oldPath, change.path] : [change.path]))];
      parts.push(await this.run(repo, ['diff', '--binary', repo.state.HEAD?.commit ?? EMPTY_TREE, '--', ...paths]));
    }
    for (const change of changes.filter(item => item.untracked)) {
      /* --no-index answers 1 when the two files differ, i.e. exactly when there is a patch. */
      parts.push(await this.run(repo, ['diff', '--no-index', '--binary', '--', '/dev/null', change.path], undefined, true, undefined, [1]));
    }
    return parts.join('');
  }

  async branches(repo: NativeRepository, selectedRef?: string): Promise<Branch[]> {
    const format = '%(refname)%00%(HEAD)%00%(symref)%00%(upstream)%00%(upstream:remotename)%00%(upstream:track,nobracket)%00%(objectname)';
    const refs = selectedRef ? [selectedRef] : ['refs/heads', 'refs/remotes', 'refs/tags'];
    const output = await this.run(repo, ['for-each-ref', `--format=${format}`, ...refs], undefined, true, { LC_ALL: 'C' });
    const repoId = repo.rootUri.toString();
    const repoName = path.basename(repo.rootUri.fsPath);
    return output.trimEnd().split('\n').filter(Boolean).flatMap((line): Branch[] => {
      const [ref, current, symbolic, trackingRef, remote, track, commit] = line.split('\0');
      if (symbolic || (selectedRef && selectedRef !== ref)) return [];
      const kind = ref.startsWith('refs/heads/') ? 'local' : ref.startsWith('refs/remotes/') ? 'remote' : 'tag';
      const upstream = trackingRef ? { ref: trackingRef, remote, gone: track === 'gone',
        ahead: Number(/\bahead (\d+)/.exec(track)?.[1] ?? 0), behind: Number(/\bbehind (\d+)/.exec(track)?.[1] ?? 0) } : undefined;
      return [{ ref, name: ref.replace(/^refs\/(heads|remotes|tags)\//, ''), kind, current: current === '*', repoId, repoName, upstream, commit }];
    });
  }

  async updateBranch(repo: NativeRepository, ref: string): Promise<string> {
    if (!ref.startsWith('refs/heads/')) throw new Error('请选择本地分支。');
    let [branch] = await this.branches(repo, ref);
    if (!branch) throw new Error('所选分支已不存在。');
    if (!branch.upstream) return '未配置上游分支，已跳过';
    if (branch.upstream.remote !== '.') {
      await repo.fetch({ remote: branch.upstream.remote, prune: true });
      [branch] = await this.branches(repo, ref);
    }
    if (!branch?.upstream || branch.upstream.gone) return '上游或所选分支已不存在，已跳过';
    const { ahead, behind } = branch.upstream;
    if (ahead && behind) return `分支已分叉（领先 ${ahead}，落后 ${behind}），无法快进`;
    if (!behind) return ahead ? `本地领先 ${ahead} 个提交` : '已是最新';
    if (branch.current) await this.run(repo, ['merge', '--ff-only', '--', branch.upstream.ref], undefined, false);
    else await this.run(repo, ['fetch', '--no-tags', '--no-prune', '--no-write-fetch-head', '--refmap=', '--', '.', `${branch.upstream.ref}:${ref}`], undefined, false);
    return `已快进 ${branch.name}`;
  }

  async branchPushTarget(repo: NativeRepository, ref: string): Promise<BranchPushTarget> {
    if (!ref.startsWith('refs/heads/')) throw new Error('请选择本地分支。');
    const format = '%(refname)%00%(push:remotename)%00%(push:remoteref)%00%(upstream:remotename)%00%(upstream:remoteref)';
    const output = await this.run(repo, ['for-each-ref', `--format=${format}`, ref]);
    const fields = output.trimEnd().split('\n').map(line => line.split('\0')).find(([name]) => name === ref);
    if (!fields) throw new Error('所选本地分支已不存在。');
    const [, pushRemote, pushRef, upstreamRemote, upstreamRef] = fields;
    const remote = pushRemote === '.' ? '' : pushRemote;
    const destination = pushRef || (remote && remote === upstreamRemote ? upstreamRef : '') || ref;
    if (!destination.startsWith('refs/heads/')) throw new Error(`配置的推送目标 ${destination} 不是分支。`);
    return { remote, destination, setUpstream: !upstreamRemote };
  }

  /* paths: IDEA "Show History" of one file; the log then lists only the commits touching them. `follow` keeps the
   * history of that one file across renames: git then also reports the file's change in every record
   * (`--name-status`), from which the name it had in the commit is read. */
  async log(repo: NativeRepository, scope: string, limit: number, paths?: string[], filter?: LogFilter,
    token?: vscode.CancellationToken, excludeRemote?: string, follow = false): Promise<Commit[]> {
    if (!repo.state.HEAD?.commit && !scope) return [];
    const track = follow && paths?.length === 1;
    /* The time of a record is its author time (%at), the date IDEA's log shows and a rebase keeps. */
    const args = ['log', '--date-order', '--parents', '--decorate=full', '--decorate-refs-exclude=refs/remotes/*/HEAD', '-z',
      `--format=%H%x00%P%x00%aN%x00%at%x00%D%x00%B${track ? '%x00' + FOLLOW_END : ''}`];
    if (track) args.push('--follow', '--name-status', '--find-renames');
    if (!filter?.text && !filter?.author && !filter?.since) args.push(`--max-count=${limit}`);
    const pathspec = ['--', ...(paths?.length ? paths : [])];
    if (excludeRemote) args.push('--not', `--remotes=${excludeRemote}`, '--not');
    if (scope === ALL_BRANCHES) args.push('--all');
    /* `--follow` only carries the history through a rename when the revision is named before `--end-of-options`
     * (`git log --follow HEAD -- path`); with `--end-of-options HEAD` git silently stops at the rename. */
    else if (track) args.push(scope || 'HEAD', '--end-of-options');
    else args.push('--end-of-options', scope || 'HEAD');
    args.push(...pathspec);
    if (token?.isCancellationRequested) throw new vscode.CancellationError();
    const needle = filter?.matchCase ? filter.text : filter?.text.toLocaleLowerCase();
    // Filter the stream before counting a page, so old matching commits do not depend on loaded UI rows.
    return new Promise((resolve, reject) => {
      const child = spawn(this.api.git.path, ['--literal-pathspecs', ...args], {
        cwd: repo.rootUri.fsPath, shell: false, windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
      });
      child.stdout.setEncoding('utf8');
      const commits: Commit[] = [];
      const errors: Buffer[] = [];
      let pending = '';
      let fields: string[] = [];
      let changes: { status: string; path: string; oldPath?: string }[] = [];
      let currentPath = track ? paths![0] : undefined;
      let expect: 'status' | 'path' | 'old' | 'new' = 'status';
      let status = '';
      let old = '';
      let complete = false;
      let resultBytes = 0;
      let readFailure: Error | undefined;
      const cancellation = token?.onCancellationRequested(() => child.kill());
      const add = (record: string[], changes: { path: string; oldPath?: string }[]) => {
        const [hash, parents, author, time, refs, body] = record;
        let followedPath: string | undefined;
        if (currentPath !== undefined) {
          /* A rename entry names the file after (path) and before (oldPath) the rename. */
          followedPath = changes[0]?.path ?? currentPath;
          currentPath = changes[0]?.oldPath ?? followedPath;
        }
        if (filter?.author && author !== filter.author || filter?.since && Number(time) < filter.since) return;
        const text = `${body} ${hash} ${author} ${refs}`;
        if (needle && !(filter?.matchCase ? text : text.toLocaleLowerCase()).includes(needle)) return;
        const message = body.split('\n')[0];
        const description = body.slice(message.length).trim();
        resultBytes += Buffer.byteLength(`${hash}${parents}${author}${refs}${body}`, 'utf8');
        if (resultBytes > 32 * 1024 * 1024) { readFailure = new Error('Git 日志结果超过 32 MiB，请缩小查询范围。'); child.kill(); return; }
        commits.push({ key: JSON.stringify([repo.rootUri.toString(), hash]), repoId: repo.rootUri.toString(),
          repoName: path.basename(repo.rootUri.fsPath), hash, parents: parents ? parents.split(' ') : [],
          merge: parents.includes(' '), author, time: Number(time), refs, message,
          ...(description ? { description } : {}), ...(followedPath ? { followedPath } : {}) });
        if (commits.length >= limit) { complete = true; child.kill(); }
      };
      child.stdout.on('data', (chunk: string) => {
        if (complete || readFailure) return;
        pending += chunk;
        if (Buffer.byteLength(pending, 'utf8') > 32 * 1024 * 1024) {
          readFailure = new Error('单条 Git 日志超过 32 MiB，无法读取。'); child.kill(); return;
        }
        let end: number;
        while (!complete && !readFailure && (end = pending.indexOf('\0')) >= 0) {
          const field = pending.slice(0, end); pending = pending.slice(end + 1);
          if (!track) {
            fields.push(field);
            if (fields.length === 6) { add(fields, []); fields = []; }
            continue;
          }
          /* Six fields, the marker, then the record's entries up to the next hash. */
          if (fields.length <= 6) { fields.push(field); continue; }
          const value = expect === 'status' ? field.replace(/^\n/, '') : field;
          if (HASH.test(value)) { add(fields, changes); fields = [value]; changes = []; expect = 'status'; continue; }
          if (expect === 'status') {
            if (value === '') continue;
            status = value; expect = /^[RC]/.test(value) ? 'old' : 'path';
          } else if (expect === 'old') { old = value; expect = 'new'; }
          else {
            changes.push(expect === 'new' ? { status, path: value, oldPath: old } : { status, path: value });
            expect = 'status';
          }
        }
      });
      child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
      child.on('error', error => { cancellation?.dispose(); reject(error); });
      child.on('close', code => {
        cancellation?.dispose();
        if (token?.isCancellationRequested) reject(new vscode.CancellationError());
        else if (readFailure) reject(readFailure);
        else if (!complete && code !== 0) reject(new Error(redact(Buffer.concat(errors).toString('utf8').trim() || '读取 Git 日志失败。')));
        else {
          /* The last record has no next hash to end it. */
          if (track && fields.length === 7 && !complete) add(fields, changes);
          resolve(commits);
        }
      });
      child.stdin.end();
    });
  }

  async authors(repo: NativeRepository, scope: string, paths?: string[]): Promise<string[]> {
    if (!repo.state.HEAD?.commit && !scope) return [];
    const args = ['shortlog', '-sn', ...(scope === ALL_BRANCHES ? ['--all'] : [scope || 'HEAD']), '--', ...(paths ?? [])];
    return (await this.run(repo, args)).split('\n').filter(Boolean).map(line => line.replace(/^\s*\d+\s+/, ''));
  }

  /* path: IDEA "Show History" of one file; only its change is listed, under the name it had in this commit. */
  async detail(repo: NativeRepository, commit: Commit, path?: string): Promise<HistoryDetail> {
    const metadata = await this.run(repo, ['show', '-s', '--format=%P%x00%B', commit.hash, '--']);
    const separator = metadata.indexOf('\0');
    const parent = metadata.slice(0, separator).split(' ')[0];
    const args = parent ?
      ['diff', '--name-status', '-z', '--find-renames', parent, commit.hash, '--'] :
      ['diff-tree', '--root', '--no-commit-id', '--name-status', '-z', '-r', commit.hash, '--'];
    const raw = await this.run(repo, args);
    return { key: commit.key, parent, message: metadata.slice(separator + 1).trim(),
      files: parseNameStatus(raw, commit.key).filter(file => !path || file.path === path) };
  }

  /* IDEA "Create Patch" and "Apply Selected Changes" from the log: the change of these files between two revisions. */
  between(repo: NativeRepository, base: string, right: string, files: Pick<HistoryFile, 'path' | 'oldPath'>[]): Promise<Buffer> {
    const paths = [...new Set(files.flatMap(file => file.oldPath ? [file.oldPath, file.path] : [file.path]))];
    return this.execRaw(repo, ['diff', ...PATCH_ARGS, base || EMPTY_TREE, right, '--', ...paths]);
  }

  /* IDEA "Get": one revision of a file, byte for byte. */
  content(repo: NativeRepository, revision: string, file: string): Promise<Buffer> {
    return this.execRaw(repo, ['show', `${revision}:${file}`]);
  }

  /* IDEA "Go To Hash/Branch/Tag": the commit an expression names, in this repository. */
  async resolveRevision(repo: NativeRepository, expression: string): Promise<string> {
    return (await this.run(repo, ['rev-parse', '--verify', '--end-of-options', `${expression}^{commit}`])).trim();
  }

  async isAncestor(repo: NativeRepository, ancestor: string, descendant: string): Promise<boolean> {
    return (await this.run(repo, ['merge-base', ancestor, descendant], undefined, true, undefined, [1])).trim() === ancestor;
  }

  /* IDEA "Show Repository at Revision": every file of the revision, marked by how it differs from the working
   * copy ('' when identical), for the log's changes browser. */
  async revisionFiles(repo: NativeRepository, hash: string, changed: HistoryFile[]): Promise<HistoryFile[]> {
    const key = JSON.stringify([repo.rootUri.toString(), hash, 'tree']);
    const statuses = new Map(changed.map(file => [file.oldPath ?? file.path, file.status]));
    const entries = await this.run(repo, ['ls-tree', '-r', '-z', '--full-tree', hash]);
    return entries.split('\0').flatMap(entry => {
      const [metadata, file] = entry.split('\t');
      return metadata?.split(' ')[1] === 'blob' ? [{ id: JSON.stringify([key, file]), path: file, status: statuses.get(file) ?? '' }] : [];
    });
  }

  /* IDEA "Amend commit": the message of the commit that will be replaced. */
  async headMessage(repo: NativeRepository): Promise<{ hash: string; message: string }> {
    const [hash, message] = (await this.run(repo, ['log', '-1', '--format=%H%x00%B'])).split('\0');
    return { hash, message: (message ?? '').trimEnd() };
  }

  /* IDEA "Compare with current branch": what the target branch adds since it diverged from base. */
  async changesBetween(repo: NativeRepository, base: string, target: string) {
    const right = (await this.run(repo, ['rev-parse', '--verify', `${target}^{commit}`])).trim();
    const left = (await this.run(repo, ['merge-base', base, right])).trim();
    const raw = await this.run(repo, ['diff', '--name-status', '-z', '--find-renames', left, right, '--']);
    return { left, right, files: parseNameStatus(raw, JSON.stringify([repo.rootUri.toString(), left, right])) };
  }

  async changesWithWorkingTree(repo: NativeRepository, ref: string): Promise<HistoryFile[]> {
    const raw = await this.run(repo, ['diff', '--name-status', '-z', '--find-renames', ref, '--']);
    const files = parseNameStatus(raw, JSON.stringify([repo.rootUri.toString(), ref, 'working']));
    const paths = new Set(files.map(file => file.path));
    for (const file of (await this.readState(repo)).changes) {
      if (!file.untracked) continue;
      const existing = files.find(item => item.path === file.path);
      if (existing?.status === 'D') existing.status = 'M';
      else if (!paths.has(file.path)) files.push({ id: JSON.stringify([repo.rootUri.toString(), ref, file.path]), path: file.path, status: 'A' });
    }
    return files;
  }

  async branchExists(repo: NativeRepository, name: string): Promise<boolean> {
    return !!(await this.run(repo, ['branch', '--list', name])).trim();
  }

  async tagExists(repo: NativeRepository, name: string): Promise<boolean> {
    return !!(await this.run(repo, ['tag', '--list', name])).trim();
  }

  /* IDEA "New Tag": annotated when a message is given, lightweight otherwise. */
  async createTag(repo: NativeRepository, name: string, message: string, revision = 'HEAD'): Promise<void> {
    await this.run(repo, ['tag', ...(message ? ['-a', '-m', message] : []), '--', name, revision], undefined, false);
    await repo.status();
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

  /* IDEA "Rollback" and the working-tree half of "Shelve": HEAD version back, files new to Git removed, untracked files deleted. */
  async restore(repo: NativeRepository, changes: Change[]): Promise<void> {
    const plan = revertPlan(changes);
    if (plan.head.length) {
      await this.run(repo, ['checkout', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(plan.head), false);
    }
    if (plan.staged.length) {
      await this.run(repo, ['rm', '-f', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(plan.staged), false);
    }
    for (const file of plan.untracked) await this.run(repo, ['clean', '-f', '--', file], undefined, false);
    await repo.status();
  }

  async add(repo: NativeRepository, changes: Pick<Change, 'path'>[]): Promise<number> {
    await this.saveChanges(repo, changes);
    const selected = new Set(changes.map(change => change.path));
    const pending = (await this.readState(repo)).changes.filter(file => selected.has(file.path) && file.working !== ' ');
    if (pending.some(file => file.conflict)) throw new Error('所选文件存在合并冲突，请先解决。');
    if (!pending.length) return 0;
    // A rename already in the index has no old path left to stage.
    const paths = pending.flatMap(file => file.working === 'R' && file.oldPath ? [file.oldPath, file.path] : [file.path]);
    await this.run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], nul([...new Set(paths)]), false);
    return pending.length;
  }

  async stashes(repo: NativeRepository): Promise<StashEntry[]> {
    const repoId = repo.rootUri.toString();
    const repoName = path.basename(repo.rootUri.fsPath);
    const output = await this.run(repo, ['stash', 'list', '--format=%H%x00%gd%x00%P%x00%ct%x00%gs']);
    return output.split('\n').filter(line => line.includes('\0')).map(line => {
      const [hash, ref, parents, time, message] = line.split('\0');
      return {
        id: JSON.stringify([repoId, ref]), repoId, repoName, ref, hash, message: message ?? '',
        time: Number(time) * 1000, untracked: parents.trim().split(/\s+/).filter(Boolean).length > 2
      };
    });
  }

  async stashPush(repo: NativeRepository, message: string, untracked: boolean, paths?: string[]): Promise<void> {
    const args = ['stash', 'push', '-m', message];
    if (untracked) args.push('--include-untracked');
    if (paths?.length) await this.run(repo, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], nul(paths), false);
    else await this.run(repo, args, undefined, false);
    await repo.status();
  }

  async stashApply(repo: NativeRepository, entry: StashEntry, pop: boolean): Promise<void> {
    try { await this.run(repo, ['stash', pop ? 'pop' : 'apply', entry.ref], undefined, false); }
    catch (error) {
      throw new Error(pop ? `${errorText(error)}\n贮藏 ${entry.ref} 已保留，解决冲突后可手动丢弃。` : errorText(error));
    }
    await repo.status();
  }

  async stashDrop(repo: NativeRepository, entry: StashEntry): Promise<void> {
    await this.run(repo, ['stash', 'drop', entry.ref], undefined, false);
  }

  async stashFiles(repo: NativeRepository, entry: StashEntry): Promise<HistoryFile[]> {
    const files = parseNameStatus(
      await this.run(repo, ['diff', '--name-status', '-z', '--find-renames', `${entry.ref}^`, entry.ref, '--']), entry.id);
    if (!entry.untracked) return files;
    const extra = parseNameStatus(
      await this.run(repo, ['diff-tree', '--root', '--no-commit-id', '--name-status', '-z', '-r', `${entry.ref}^3`, '--']), entry.id);
    return [...files, ...extra.map(file => ({ ...file, untracked: true }))];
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

  async mergeSides(repo: NativeRepository, file: string): Promise<MergeSides> {
    const listing = (await this.execRaw(repo, ['ls-files', '-u', '-z', '--', file])).toString('utf8');
    const stages = new Map<number, string>();
    for (const record of listing.split('\0')) {
      const match = /^(\d+) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(record);
      if (match) stages.set(Number(match[3]), match[2]);
    }
    let binary = false;
    const read = async (stage: number): Promise<string | undefined> => {
      const hash = stages.get(stage);
      if (!hash) return undefined;
      const bytes = await this.execRaw(repo, ['cat-file', 'blob', hash]);
      if (bytes.subarray(0, 8192).includes(0)) {
        binary = true;
        return undefined;
      }
      return decodeBlob(bytes);
    };
    const [base, ours, theirs] = await Promise.all([read(1), read(2), read(3)]);
    return { base, ours, theirs, binary };
  }

  async conflictStages(repo: NativeRepository, file: string): Promise<number[]> {
    const listing = (await this.run(repo, ['ls-files', '-u', '-z', '--', file])).split('\0');
    const stages = new Set<number>();
    for (const record of listing) {
      const match = /^(\d+) ([0-9a-f]+) (\d)\t/.exec(record);
      if (match) stages.add(Number(match[3]));
    }
    return [...stages];
  }
}

/* Records of `git status --porcelain=v1 -z --untracked-files=all` as Change objects. */
function parseStatus(parts: string[], id: string): Change[] {
  const changes: Change[] = [];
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
  return changes;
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
  if (!(error instanceof Error)) return redact(String(error));
  const stderr = (error as { stderr?: unknown }).stderr;
  return redact(typeof stderr === 'string' && stderr.trim() ? `${error.message}\n${stderr.trim()}` : error.message);
}

function redact(text: string): string {
  return text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[已隐藏凭据]@');
}
