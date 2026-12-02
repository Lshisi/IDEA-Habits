import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { GitClient, nul } from './git';
import { PartialFile, selectedContent } from './lineChanges';
import { Change, NativeRepository } from './types';

export async function commitSelection(git: GitClient, repo: NativeRepository, files: Change[], partials: Map<string, PartialFile>, message: string, amend: boolean): Promise<void> {
  const partial = files.filter(file => partials.has(file.id));
  if (!partial.length) return git.commit(repo, files, message, amend);
  const index = (await git.run(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trimEnd();
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (await fs.stat(path.join(path.dirname(index), marker)).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) {
      throw new Error('请先完成当前 Git 合并、拣选或还原操作，再提交部分改动。');
    }
  }
  const lock = `${index}.lock`;
  const work = await fs.mkdtemp(path.join(path.dirname(index), 'idea-habits-commit-'));
  const candidate = { GIT_INDEX_FILE: path.join(work, 'index') };
  const preserved = { GIT_INDEX_FILE: lock };
  let owned = false;
  let committed = false;
  try {
    const handle = await fs.open(lock, 'wx');
    owned = true;
    await handle.close();
    await fs.copyFile(index, lock);
    if (await git.run(repo, ['ls-files', '--unmerged', '-z'], undefined, true, preserved)) throw new Error('请先解决仓库中的合并冲突。');
    const head = (await git.run(repo, ['rev-parse', 'HEAD'])).trim();
    await git.run(repo, ['read-tree', head], undefined, false, candidate);
    const paths = (changes: Change[]) => [...new Set(changes.flatMap(file => file.oldPath && file.status === 'R' ? [file.oldPath, file.path] : [file.path]))];
    await git.run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], nul(paths(files)), false, candidate);
    for (const file of partial) {
      const selection = partials.get(file.id)!;
      const [before, after, entry, original] = await Promise.all([
        git.execRaw(repo, ['cat-file', 'blob', `${head}:${file.path}`]), git.execRaw(repo, ['cat-file', 'blob', `:${file.path}`], undefined, candidate),
        git.run(repo, ['ls-files', '--stage', '-z', '--', file.path], undefined, true, candidate), git.run(repo, ['ls-tree', '-z', head, '--', file.path])
      ]);
      const mode = original.split(' ')[0];
      if (!/^100(644|755)$/.test(mode) || !entry.startsWith(mode + ' ')) throw new Error(`「${file.path}」文件类型或权限有变化，请按整个文件提交。`);
      const encoding = selection.encoding === 'utf8bom' && !after.subarray(0, 3).equals(Buffer.from([239, 187, 191])) ? 'utf8' : selection.encoding;
      const decode = (bytes: Buffer) => vscode.workspace.decode(bytes, { encoding });
      const [oldText, newText] = await Promise.all([decode(before), decode(after)]);
      const result = selectedContent(selection, oldText, newText);
      const encode = async (value: string) => Buffer.from(await vscode.workspace.encode(value, { encoding }));
      if (!(await encode(oldText)).equals(before) || !(await encode(newText)).equals(after)) throw new Error(`「${file.path}」的编码发生变化，请按整个文件提交。`);
      const blob = (await git.run(repo, ['hash-object', '-w', '--stdin'], await encode(result), false)).trim();
      await git.run(repo, ['update-index', '--cacheinfo', `${mode},${blob},${file.path}`], undefined, false, candidate);
    }
    const tree = (await git.run(repo, ['write-tree'], undefined, false, candidate)).trim();
    const full = paths(files.filter(file => !partials.has(file.id)));
    if (full.length) await git.run(repo, ['reset', '-q', tree, '--pathspec-from-file=-', '--pathspec-file-nul'], nul(full), false, preserved);
    const patchArgs = ['diff', '--binary', '--full-index', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--no-ext-diff', '--no-textconv', '--no-renames'];
    const patch = await git.execRaw(repo, [...patchArgs, head, tree, '--', ...partial.map(file => file.path)]);
    try { await git.run(repo, ['apply', '--cached', '--3way', '--whitespace=nowarn', '-'], patch, false, preserved); }
    catch (error) { throw new Error(`所选片段与已有暂存内容冲突，请调整勾选或暂存后重试。\n${error}`); }
    if ((await git.run(repo, ['rev-parse', 'HEAD'])).trim() !== head) throw new Error('分支已变化，请重新选择要提交的片段。');
    await git.run(repo, ['commit', ...(amend ? ['--amend'] : []), '-m', message], undefined, false, candidate);
    committed = true;
    const finalTree = (await git.run(repo, ['rev-parse', 'HEAD^{tree}'])).trim();
    if (finalTree !== tree) {
      const hookChanges = await git.execRaw(repo, [...patchArgs, tree, finalTree, '--']);
      await git.run(repo, ['apply', '--cached', '--3way', '--whitespace=nowarn', '-'], hookChanges, false, preserved);
    }
    await fs.rename(lock, index);
    owned = false;
  } catch (error) {
    if (committed) throw new Error(`提交已完成，暂存区未能写回。恢复用的索引保存在 ${lock}。\n${error}`);
    throw error;
  } finally {
    if (owned && !committed) await fs.rm(lock, { force: true });
    await fs.rm(work, { recursive: true, force: true });
  }
  await repo.status();
}
