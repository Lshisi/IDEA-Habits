import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Change, HistoryFile, NativeRepository, ShelvedChangeList } from './types';
import { GitClient, errorText, nul } from './git';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const RECYCLED = 'recycled_';
const PATCH = '.patch';

const stamp = () => {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
};

export function shelfFileName(title: string): string {
  const base = title.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  return `${base || '搁置的更改'}${PATCH}`;
}

/* File list of a `git diff` style patch, as IDEA's Shelf shows for a shelved changelist. */
export function parsePatchFiles(patch: string): HistoryFile[] {
  const files: HistoryFile[] = [];
  let current: HistoryFile | undefined;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git (?:"?a\/.*"?) (?:"?b\/(.*?)"?)$/.exec(line);
      current = { id: '', path: match ? match[1] : line.slice(11), status: 'M' };
      files.push(current);
    } else if (current) {
      if (line.startsWith('new file mode')) current.status = 'A';
      else if (line.startsWith('deleted file mode')) current.status = 'D';
      else if (line.startsWith('rename from ')) current.oldPath = line.slice(12);
      else if (line.startsWith('rename to ')) { current.path = line.slice(10); current.status = 'R'; }
      else if (line.startsWith('copy from ')) current.oldPath = line.slice(10);
      else if (line.startsWith('copy to ')) { current.path = line.slice(8); current.status = 'C'; }
    }
  }
  for (const file of files) file.id = JSON.stringify([file.path, file.status]);
  return files;
}

/**
 * IDEA's Shelf: shelved changes live as patch files in <repo>/.idea/shelf, which IDEA lists and can unshelve.
 * A patch is produced from a temporary index so untracked files are included; the working tree is then restored.
 */
export class Shelf {
  private readonly cache = new Map<string, Promise<Map<string, string>>>();

  constructor(private readonly git: GitClient) {}

  dir(repo: NativeRepository): string { return path.join(repo.rootUri.fsPath, '.idea', 'shelf'); }

  async list(repo: NativeRepository): Promise<ShelvedChangeList[]> {
    const dir = this.dir(repo);
    let names: string[];
    try { names = await fs.readdir(dir); } catch { return []; }
    const repoId = repo.rootUri.toString();
    const repoName = path.basename(repo.rootUri.fsPath);
    const lists: ShelvedChangeList[] = [];
    for (const fileName of names.filter(name => name.endsWith(PATCH)).sort()) {
      const filePath = path.join(dir, fileName);
      try {
        const stat = await fs.stat(filePath);
        if (!stat.isFile()) continue;
        const recycled = fileName.startsWith(RECYCLED);
        const name = fileName.slice(recycled ? RECYCLED.length : 0, -PATCH.length).replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}_/, '');
        const files = stat.size <= 16 * 1024 * 1024 ? parsePatchFiles(await fs.readFile(filePath, 'utf8')) : [];
        lists.push({
          id: JSON.stringify([repoId, fileName]), repoId, repoName, name, fileName, path: filePath,
          time: stat.mtimeMs, recycled, files
        });
      } catch (error) {
        this.git.output.appendLine(`shelf · 无法读取 ${fileName}：${errorText(error)}`);
      }
    }
    return lists;
  }

  async shelve(repo: NativeRepository, changes: Change[], title: string): Promise<ShelvedChangeList> {
    const head = repo.state.HEAD?.commit;
    const index = path.join(os.tmpdir(), `idea-habits-${process.pid}-${Date.now()}.index`);
    const env = { GIT_INDEX_FILE: index };
    const paths = nul([...new Set(changes.flatMap(change =>
      change.oldPath && (change.status === 'R' || change.status === 'C') ? [change.oldPath, change.path] : [change.path]))]);
    try {
      await this.git.run(repo, head ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'], undefined, false, env);
      await this.git.run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], paths, false, env);
      const patch = await this.git.execRaw(repo, ['-c', 'core.quotePath=false', 'diff', '--binary', '--find-renames', '--cached',
        head ?? EMPTY_TREE, '--pathspec-from-file=-', '--pathspec-file-nul'], paths, env);
      if (!patch.length) throw new Error(`${path.basename(repo.rootUri.fsPath)} 没有可搁置的改动。`);
      const dir = this.dir(repo);
      await fs.mkdir(dir, { recursive: true });
      const fileName = await this.unique(dir, shelfFileName(title));
      const filePath = path.join(dir, fileName);
      /* The patch is on disk before the working tree is touched, so a failure below never loses changes. */
      await fs.writeFile(filePath, patch);
      await this.git.restore(repo, changes);
      const repoId = repo.rootUri.toString();
      return {
        id: JSON.stringify([repoId, fileName]), repoId, repoName: path.basename(repo.rootUri.fsPath),
        name: fileName.slice(0, -PATCH.length), fileName, path: filePath, time: Date.now(), recycled: false,
        files: parsePatchFiles(patch.toString('utf8'))
      };
    } finally {
      await fs.rm(index, { force: true });
    }
  }

  async unshelve(repo: NativeRepository, list: ShelvedChangeList): Promise<'applied' | 'conflicts'> {
    try {
      await this.git.run(repo, ['apply', '--3way', '--whitespace=nowarn', list.path], undefined, false);
    } catch (error) {
      const text = errorText(error);
      if (/with conflicts?\./i.test(text)) { await repo.status(); return 'conflicts'; }
      throw new Error(`${text}\n取消搁置要求涉及的文件没有未提交的改动；可先提交或贮藏本地改动。`);
    }
    await repo.status();
    return 'applied';
  }

  async rename(repo: NativeRepository, list: ShelvedChangeList, title: string): Promise<void> {
    const dir = this.dir(repo);
    const prefix = list.fileName.match(/^(recycled_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}_)/)?.[0] ?? '';
    const target = prefix + shelfFileName(title);
    if (target === list.fileName) return;
    const fileName = await this.unique(dir, target, list.fileName);
    await fs.rename(list.path, path.join(dir, fileName));
  }

  /* IDEA keeps deleted shelves as "recycled" files instead of erasing them. */
  async recycle(repo: NativeRepository, list: ShelvedChangeList): Promise<void> {
    if (list.recycled) return;
    await fs.rename(list.path, path.join(this.dir(repo), `${RECYCLED}${stamp()}_${list.fileName}`));
  }

  async restore(repo: NativeRepository, list: ShelvedChangeList): Promise<void> {
    await fs.rename(list.path, path.join(this.dir(repo), list.fileName.replace(/^recycled_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}_/, '')));
  }

  async purge(repo: NativeRepository, list: ShelvedChangeList): Promise<void> {
    await fs.rm(list.path, { force: true });
  }

  /* Post-shelve content of every file in a list, rebuilt in a temporary index so the working tree stays untouched. */
  contents(repo: NativeRepository, list: ShelvedChangeList): Promise<Map<string, string>> {
    const cached = this.cache.get(list.id);
    if (cached) return cached;
    const task = this.buildContents(repo, list).catch(() => new Map<string, string>());
    this.cache.set(list.id, task);
    return task;
  }

  invalidate(): void { this.cache.clear(); }

  private async buildContents(repo: NativeRepository, list: ShelvedChangeList): Promise<Map<string, string>> {
    const index = path.join(os.tmpdir(), `idea-habits-${process.pid}-${Date.now()}.index`);
    const env = { GIT_INDEX_FILE: index };
    const contents = new Map<string, string>();
    try {
      await this.git.run(repo, repo.state.HEAD?.commit ? ['read-tree', 'HEAD'] : ['read-tree', '--empty'], undefined, false, env);
      try {
        await this.git.run(repo, ['apply', '--cached', '--whitespace=nowarn', list.path], undefined, false, env);
      } catch {
        await this.git.run(repo, ['apply', '--cached', '--3way', '--whitespace=nowarn', list.path], undefined, false, env);
      }
      for (const file of list.files) {
        if (file.status === 'D') continue;
        try { contents.set(file.path, await this.git.run(repo, ['show', `:${file.path}`], undefined, true, env)); }
        catch { /* Binary or missing entries simply have no text to show. */ }
      }
    } finally {
      await fs.rm(index, { force: true });
    }
    return contents;
  }

  private async unique(dir: string, wanted: string, except?: string): Promise<string> {
    const stem = wanted.slice(0, -PATCH.length);
    for (let n = 2; ; n++) {
      try { await fs.access(path.join(dir, wanted)); } catch { return wanted; }
      if (wanted === except) return wanted;
      wanted = `${stem} (${n})${PATCH}`;
    }
  }
}
