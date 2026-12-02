import * as path from 'node:path';
import { HistoryFile } from './types';

export interface ShelfPatchFile extends HistoryFile {
  original: Buffer;
  patch: Buffer;
  headerEnd: number;
  baseRevision?: string;
  baseBlob?: string;
}

function gitPath(value: string): string {
  if (!value.startsWith('"')) return value;
  const escapes: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\' };
  const bytes = value.slice(1, -1).replace(/\\([0-7]{3}|[abtnvfr"\\])/g, (_, escape: string) =>
    escapes[escape] ?? String.fromCharCode(parseInt(escape, 8)));
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

function headerPath(value: string): string {
  return JSON.stringify(value).replace(/\\u00([0-9a-f]{2})/g, (_, hex: string) => '\\' + parseInt(hex, 16).toString(8).padStart(3, '0'));
}

export function patchFiles(raw: Buffer): ShelfPatchFile[] {
  const source = raw.toString('latin1');
  const indices = [...source.matchAll(/^Index: |^diff --git /gm)];
  const files: ShelfPatchFile[] = [];
  for (const [index, match] of indices.entries()) {
    if (match[0] !== 'diff --git ') continue;
    const start = match.index!;
    const patch = raw.subarray(start, indices[index + 1]?.index ?? raw.length);
    const section = source.slice(start, start + patch.length);
    const body = /^(?:@@ |GIT binary patch\r?$|Binary files )/m.exec(section);
    const headerEnd = body?.index ?? section.length;
    const header = section.slice(0, headerEnd);
    const firstLine = /^diff --git ("a\/(?:\\.|[^"\\])*"|a\/.*?) ("b\/(?:\\.|[^"\\])*"|b\/[^\r\n]*)\r?$/m.exec(header);
    if (!firstLine) throw new Error('无法读取补丁中的文件路径。');
    const marker = (pattern: RegExp, prefix: string) => {
      const field = pattern.exec(header)?.[1];
      if (field === undefined || field === '/dev/null') return undefined;
      const decoded = field.startsWith('"') ? gitPath(field) : Buffer.from(field, 'latin1').toString('utf8');
      return prefix && decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
    };
    const decode = (field: string) => (field.startsWith('"') ? gitPath(field) : Buffer.from(field, 'latin1').toString('utf8')).slice(2);
    const from = marker(/^(?:rename|copy) from ([^\r\n]*)/m, '') ?? marker(/^--- ([^\t\r\n]+)/m, 'a/') ?? decode(firstLine[1]);
    const to = marker(/^(?:rename|copy) to ([^\r\n]*)/m, '') ?? marker(/^\+\+\+ ([^\t\r\n]+)/m, 'b/') ?? decode(firstLine[2]);
    const status = /^(?:new file mode |--- \/dev\/null(?:\s|$))/m.test(header) ? 'A' :
      /^(?:deleted file mode |\+\+\+ \/dev\/null(?:\s|$))/m.test(header) ? 'D' :
      /^copy from /m.test(header) ? 'C' : /^rename from /m.test(header) || from !== to ? 'R' : 'M';
    const file = status === 'D' ? from : to;
    const previous = indices[index - 1];
    const original = raw.subarray(previous?.[0] === 'Index: ' ? previous.index : start, start + patch.length);
    files.push({ id: JSON.stringify([file, status]), path: file, oldPath: from === to ? undefined : from, status,
      baseRevision: /^--- .*\t\(revision ([0-9a-f]+)\)/m.exec(header)?.[1],
      baseBlob: /^index ([0-9a-f]+)\.\./m.exec(header)?.[1], original, patch, headerEnd });
  }
  if (indices.some((match, index) => match[0] === 'Index: ' && indices[index + 1]?.[0] !== 'diff --git ')) {
    throw new Error('补丁包含无法用 Git 应用的文件。');
  }
  return files;
}

export function repoPatch(file: ShelfPatchFile, from: string, to: string): Buffer {
  const gitFrom = path.posix.join('a', from);
  const gitTo = path.posix.join('b', to);
  const header = file.patch.subarray(0, file.headerEnd).toString('utf8').replace(/^diff --git [^\n]*|^(?:---|\+\+\+|rename from|rename to|copy from|copy to) [^\n]*/gm, line => {
    if (line.startsWith('diff --git ')) return `diff --git ${headerPath(gitFrom)} ${headerPath(gitTo)}`;
    if (line.startsWith('--- ')) return `--- ${file.status === 'A' ? '/dev/null' : headerPath(gitFrom)}`;
    if (line.startsWith('+++ ')) return `+++ ${file.status === 'D' ? '/dev/null' : headerPath(gitTo)}`;
    const action = line.startsWith('rename') ? 'rename' : 'copy';
    return line.startsWith(`${action} from `) ? `${action} from ${headerPath(from)}` : `${action} to ${headerPath(to)}`;
  });
  return Buffer.concat([Buffer.from(header), file.patch.subarray(file.headerEnd)]);
}
