import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Uri } from 'vscode';
import { Change, HistoryFile, NativeRepository, ShelvedChangeList } from './types';
import { GitClient, errorText, nul } from './git';
import { child, parseXml } from './pom';
import { patchFiles, repoPatch, ShelfPatchFile } from './shelfPatch';

const xmlEntities: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
const escapeXml = (value: string) => value.replace(/[&"'<>]/g, char => `&${Object.keys(xmlEntities).find(key => xmlEntities[key] === char)};`);
const unescapeXml = (value: string) => value.replace(/&(amp|quot|apos|lt|gt|#x[\da-fA-F]+|#\d+);/g,
  (_, key: string) => xmlEntities[key] ?? String.fromCodePoint(key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1))));
const inside = (relative: string) => !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;
const FILE_LIST_LIMIT = 16 * 1024 * 1024;
const DIFF_ARGS = ['-c', 'core.quotePath=false', 'diff', '--binary', '--no-ext-diff', '--no-textconv', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/'];
const summary = ({ id, path: file, oldPath, status }: HistoryFile): HistoryFile => ({ id, path: file, oldPath, status });

async function temporaryIndex<T>(action: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'idea-habits-shelf-'));
  try { return await action({ GIT_INDEX_FILE: path.join(dir, 'index') }); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

interface TargetPatch { source: ShelfPatchFile; repo: NativeRepository; from: string; to: string; patch: Buffer }

export class Shelf {
  constructor(private readonly git: GitClient, private readonly repositories: () => Iterable<NativeRepository>) {}

  private dir(repo: NativeRepository): string { return path.join(repo.rootUri.fsPath, '.idea', 'shelf'); }

  private async storage(repo: NativeRepository, create = false): Promise<string> {
    const dir = this.dir(repo);
    const root = await fs.realpath(repo.rootUri.fsPath);
    for (const relative of ['.idea', path.join('.idea', 'shelf')]) {
      const folder = path.join(root, relative);
      if (create) {
        try { await fs.mkdir(folder); } catch (error) { if (errorCode(error) !== 'EEXIST') throw error; }
      }
      if (await fs.realpath(folder) !== folder) throw new Error('搁置目录必须位于项目的 .idea/shelf 中。');
    }
    return dir;
  }

  private async localFile(dir: string, relative: string): Promise<string> {
    const target = path.resolve(dir, relative);
    if (!inside(path.relative(dir, target)) || await fs.realpath(target) !== path.join(await fs.realpath(dir), path.relative(dir, target))) {
      throw new Error('搁置文件必须位于本项目的搁置目录中。');
    }
    return target;
  }

  private async readList(repo: NativeRepository, dir: string, fileName: string): Promise<ShelvedChangeList> {
    const metadata = await this.localFile(dir, fileName);
    const entry = child(parseXml(await fs.readFile(metadata, 'utf8')), 'changelist');
    if (!entry) throw new Error('无效的 IDEA 搁置描述文件。');
    const option = (key: string) => unescapeXml(entry.children.find(item => item.name === 'option' && item.attrs.name === key)?.attrs.value ?? '');
    const location = option('PATH');
    const prefix = '$PROJECT_DIR$/.idea/shelf/';
    if (!location.startsWith(prefix) || !/^[^/\\]+\/shelved\.patch$/.test(location.slice(prefix.length))) throw new Error('无效的 IDEA 搁置补丁路径。');
    const patch = await this.localFile(dir, location.slice(prefix.length));
    const name = option('DESCRIPTION');
    const time = Number(entry.attrs.date);
    const recycled = entry.attrs.recycled === 'true' || entry.attrs.deleted === 'true';
    const binaryFiles = entry.children.some(item => item.name === 'binary');
    const repoId = repo.rootUri.toString();
    const id = JSON.stringify([repoId, fileName]);
    const large = (await fs.stat(patch)).size > FILE_LIST_LIMIT;
    const files = large ? [] : patchFiles(await fs.readFile(patch)).map(summary);
    return { id, repoId, repoName: path.basename(repo.rootUri.fsPath), fileName, name, path: patch, time, recycled, files, binaryFiles, large };
  }

  async list(repo: NativeRepository): Promise<ShelvedChangeList[]> {
    let dir: string;
    try { dir = await this.storage(repo); }
    catch (error) { if (errorCode(error) === 'ENOENT') return []; throw error; }
    const lists: ShelvedChangeList[] = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.xml')) continue;
      try { lists.push(await this.readList(repo, dir, entry.name)); }
      catch (error) { this.git.output.appendLine(`shelf · ${entry.name}：${errorText(error)}`); }
    }
    return lists;
  }

  async store(repo: NativeRepository, raw: Buffer, title: string): Promise<ShelvedChangeList> {
    const files = patchFiles(raw);
    if (!files.length) throw new Error('补丁中没有可搁置的 Git 文件改动。');
    const dir = await this.storage(repo, true);
    const stem = title.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 64) || 'Changes';
    for (let suffix = 0; ; suffix++) {
      const key = stem + (suffix || '');
      const folder = path.join(dir, key);
      try { await fs.mkdir(folder); }
      catch (error) { if (errorCode(error) === 'EEXIST') continue; throw error; }
      const fileName = `${key}.xml`;
      const time = Date.now();
      const patch = path.join(folder, 'shelved.patch');
      const metadata = `<changelist name="${key}" date="${time}" recycled="false">\n  <option name="PATH" value="$PROJECT_DIR$/.idea/shelf/${key}/shelved.patch" />\n  <option name="DESCRIPTION" value="${escapeXml(title)}" />\n</changelist>\n`;
      try {
        await fs.writeFile(patch, raw, { flag: 'wx' });
        await fs.writeFile(path.join(dir, fileName), metadata, { flag: 'wx' });
      } catch (error) {
        await fs.rm(folder, { recursive: true });
        if (errorCode(error) === 'EEXIST') continue;
        throw error;
      }
      const repoId = repo.rootUri.toString();
      return { id: JSON.stringify([repoId, fileName]), repoId, repoName: path.basename(repo.rootUri.fsPath), name: title,
        fileName, path: patch, time, recycled: false, files: files.map(summary), binaryFiles: false };
    }
  }

  private async snapshot(repo: NativeRepository, files: Change[], head: string): Promise<Buffer> {
    if (!files.length) return Buffer.alloc(0);
    const paths = [...new Set(files.flatMap(change => change.status === 'R' && change.oldPath ? [change.oldPath, change.path] : [change.path]))];
    return temporaryIndex(async env => {
      await this.git.run(repo, head ? ['read-tree', head] : ['read-tree', '--empty'], undefined, false, env);
      await this.git.run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(paths), false, env);
      return this.git.execRaw(repo, [...DIFF_ARGS, '--cached', ...(head ? [head] : []), '--'], undefined, env);
    });
  }

  async shelve(repo: NativeRepository, changes: Change[], title: string): Promise<ShelvedChangeList> {
    const ids = new Set(changes.map(change => change.id));
    const current = (await this.git.readState(repo)).changes.filter(change => ids.has(change.id));
    if (current.some(change => change.conflict)) throw new Error('请先解决所选文件的合并冲突。');
    const head = (await this.git.run(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], undefined, true, undefined, [1])).trim();
    const staged = current.filter(change => !change.untracked && change.working === ' ');
    const working = current.filter(change => change.untracked || change.index === ' ');
    const stagedPatch = await this.snapshot(repo, staged, head);
    const workingParts = [await this.snapshot(repo, working, head)];
    for (const change of current.filter(item => !item.untracked && item.index !== ' ' && item.working !== ' ')) {
      workingParts.push(await this.git.execRaw(repo, [...DIFF_ARGS, '--', change.path]));
    }
    const workingPatch = Buffer.concat(workingParts);
    if (!stagedPatch.length && !workingPatch.length) throw new Error('所选文件没有可搁置的改动。');
    const list = await this.store(repo, Buffer.concat([stagedPatch, workingPatch]), title);
    try {
      if (stagedPatch.length) await this.git.run(repo, ['apply', '--reverse', '--index', '--whitespace=nowarn', '-'], stagedPatch, false);
      if (workingPatch.length) await this.git.run(repo, ['apply', '--reverse', '--whitespace=nowarn', '-'], workingPatch, false);
      await repo.status();
    }
    catch (error) { throw new Error(`「${title}」的补丁已保存，工作区未完全还原。\n${errorText(error)}`); }
    return list;
  }

  private async sections(repo: NativeRepository, list: ShelvedChangeList, fileId?: string): Promise<ShelfPatchFile[]> {
    if (list.binaryFiles && fileId === undefined) throw new Error('该列表含 IDEA 单独存储的二进制文件。可选择文本文件操作，或在 IDEA 中处理整组。');
    const dir = await this.storage(repo);
    const target = await this.localFile(dir, path.relative(dir, list.path));
    const sections = patchFiles(await fs.readFile(target));
    const selected = fileId === undefined ? sections : sections.filter(file => file.id === fileId);
    if (!selected.length) throw new Error('搁置的文件已变化，请重新选择。');
    return selected;
  }

  async exportPatch(repo: NativeRepository, list: ShelvedChangeList, fileId?: string): Promise<Buffer> {
    const files = await this.sections(repo, list, fileId);
    return Buffer.concat(files.map(file => file.original));
  }

  private resolve(owner: NativeRepository, file: string): { repo: NativeRepository; relative: string } {
    if (path.isAbsolute(file) || file.includes('\0')) throw new Error('搁置文件需要使用仓库相对路径。');
    const absolute = path.resolve(owner.rootUri.fsPath, file);
    const matches = [...this.repositories()].filter(repo => inside(path.relative(repo.rootUri.fsPath, absolute)));
    const repo = matches.sort((left, right) => right.rootUri.fsPath.length - left.rootUri.fsPath.length)[0];
    if (!repo) throw new Error(`请先在工作区中打开「${file}」所属的 Git 仓库。`);
    const relative = path.relative(repo.rootUri.fsPath, absolute).split(path.sep).join('/');
    if (relative.split('/').some(part => /^\.git$/i.test(part))) throw new Error('搁置补丁不能修改 .git 目录。');
    return { repo, relative };
  }

  workingFile(owner: NativeRepository, file: HistoryFile): Uri {
    const { repo, relative } = this.resolve(owner, file.path);
    return this.git.fileUri(repo, relative);
  }

  private target(owner: NativeRepository, source: ShelfPatchFile): TargetPatch {
    const before = this.resolve(owner, source.oldPath ?? source.path);
    const after = this.resolve(owner, source.path);
    if (before.repo !== after.repo) throw new Error('不能跨仓库移动同一个搁置文件。');
    return { source, repo: after.repo, from: before.relative, to: after.relative, patch: repoPatch(source, before.relative, after.relative) };
  }

  async unshelve(owner: NativeRepository, list: ShelvedChangeList, fileId?: string): Promise<'applied' | 'conflicts'> {
    const groups = new Map<NativeRepository, TargetPatch[]>();
    for (const source of await this.sections(owner, list, fileId)) {
      const target = this.target(owner, source);
      const group = groups.get(target.repo) ?? [];
      group.push(target);
      groups.set(target.repo, group);
    }
    const applied: string[] = [];
    for (const [repo, group] of groups) {
      const raw = Buffer.concat(group.map(file => file.patch));
      const args = ['apply', '--whitespace=nowarn', '-'];
      try {
        if (group.every(file => file.source.baseBlob)) {
          try { await this.git.run(repo, ['apply', '--check', '--whitespace=nowarn', '-'], raw); }
          catch { args.splice(1, 0, '--3way'); }
        }
        await this.git.run(repo, args, raw, false);
      }
      catch (error) {
        if (/with conflicts?\./i.test(errorText(error))) { await repo.status(); return 'conflicts'; }
        throw new Error(`${applied.length ? `已应用到 ${applied.join('、')}。\n` : ''}${path.basename(repo.rootUri.fsPath)}：${errorText(error)}`);
      }
      await repo.status();
      applied.push(path.basename(repo.rootUri.fsPath));
    }
    return 'applied';
  }

  async versions(owner: NativeRepository, list: ShelvedChangeList, fileId: string): Promise<{ before: string; after: string }> {
    const [source] = await this.sections(owner, list, fileId);
    const { repo, from, to, patch } = this.target(owner, source);
    return temporaryIndex(async env => {
      const base = source.baseRevision ?? 'HEAD';
      let before = '';
      if (source.status !== 'A') {
        if (source.baseBlob) await this.git.run(repo, ['apply', `--build-fake-ancestor=${env.GIT_INDEX_FILE}`, '-'], patch, true, env);
        else await this.git.run(repo, ['read-tree', base], undefined, true, env);
        before = await this.git.run(repo, ['show', `:${from}`], undefined, true, env);
      }
      let after = '';
      if (source.status !== 'D') {
        await this.git.run(repo, ['apply', '--cached', '--whitespace=nowarn', '-'], patch, true, env);
        after = await this.git.run(repo, ['show', `:${to}`], undefined, true, env);
      }
      return { before, after };
    });
  }

  private async edit(repo: NativeRepository, list: ShelvedChangeList, title: string, recycled: boolean | undefined): Promise<void> {
    const dir = await this.storage(repo);
    const target = await this.localFile(dir, list.fileName);
    const source = await fs.readFile(target, 'utf8');
    let updated = source.replace(/<option\b[^>]*\bname="DESCRIPTION"[^>]*\/>/, () => `<option name="DESCRIPTION" value="${escapeXml(title)}" />`);
    if (recycled !== undefined) updated = updated.replace(/<changelist\b([^>]*)>/, (_, attributes: string) =>
      `<changelist${attributes.replace(/\s+(?:recycled|deleted)="[^"]*"/g, '')} recycled="${recycled}"${recycled ? ' deleted="true"' : ''}>`);
    const work = await fs.mkdtemp(path.join(dir, '.edit-'));
    try {
      const next = path.join(work, 'changelist.xml');
      await fs.writeFile(next, updated);
      await fs.rename(next, target);
    } finally { await fs.rm(work, { recursive: true, force: true }); }
  }

  rename(repo: NativeRepository, list: ShelvedChangeList, title: string): Promise<void> { return this.edit(repo, list, title, undefined); }
  recycle(repo: NativeRepository, list: ShelvedChangeList): Promise<void> { return this.edit(repo, list, list.name, true); }
  restore(repo: NativeRepository, list: ShelvedChangeList): Promise<void> { return this.edit(repo, list, list.name, false); }

  async purge(repo: NativeRepository, list: ShelvedChangeList): Promise<void> {
    if (!list.recycled) throw new Error('只能彻底删除已移入回收站的搁置。');
    if (list.binaryFiles) throw new Error('请在 IDEA 中彻底删除含二进制附件的搁置列表。');
    const dir = await this.storage(repo);
    const metadata = await this.localFile(dir, list.fileName);
    const patch = await this.localFile(dir, path.relative(dir, list.path));
    await fs.unlink(patch);
    await fs.unlink(metadata);
    try { await fs.rmdir(path.dirname(patch)); } catch (error) { if (errorCode(error) !== 'ENOTEMPTY') throw error; }
  }
}
