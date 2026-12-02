import { diffArrays } from 'diff';

export interface Hunk { left: [number, number]; right: [number, number]; kind: 'insert' | 'delete' | 'modify' }
export interface HunkSnapshot { before: string; after: string; blocks: Hunk[]; encoding: string }
export interface PartialFile extends HunkSnapshot { included: number[] }

export function peerLine(blocks: Hunk[], source: 'left' | 'right', position: number): number {
  const target = source === 'left' ? 'right' : 'left';
  let delta = 0;
  for (const block of blocks) {
    const [start, end] = block[source];
    if (position < start) break;
    const [otherStart, otherEnd] = block[target];
    if (position < end) return otherStart + (position - start) * (otherEnd - otherStart) / (end - start);
    delta = otherEnd - end;
  }
  return position + delta;
}

export const normalized = (text: string) => text.replace(/\r\n?/g, '\n');
export const originalLines = (text: string): string[] => text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];

export function compareLines(before: string, after: string, trim = false) {
  const left = originalLines(normalized(before));
  const right = originalLines(normalized(after));
  const comparable = (lines: string[]) => trim ? lines.map(line => line.trim() + (line.endsWith('\n') ? '\n' : '')) : lines;
  const edits = diffArrays(comparable(left), comparable(right), { timeout: 1500 });
  if (!edits) throw new Error('此文件的差异较大，可以在 VS Code 对比编辑器中查看。');
  let leftLine = 0;
  let rightLine = 0;
  let block: Hunk | undefined;
  const blocks: Hunk[] = [];
  for (const edit of edits) {
    if (edit.added || edit.removed) {
      if (!block) {
        block = { left: [leftLine, leftLine], right: [rightLine, rightLine], kind: 'modify' };
        blocks.push(block);
      }
      if (edit.added) block.right[1] = rightLine += edit.count;
      else block.left[1] = leftLine += edit.count;
      block.kind = block.left[0] === block.left[1] ? 'insert' : block.right[0] === block.right[1] ? 'delete' : 'modify';
    } else { leftLine += edit.count; rightLine += edit.count; block = undefined; }
  }
  return { left, right, blocks };
}

export function selectedContent(file: PartialFile, before: string, after: string): string {
  if (normalized(before) !== normalized(file.before) || normalized(after) !== normalized(file.after)) {
    throw new Error('文件内容或基准版本已经变化，请在差异窗口重新勾选改动。');
  }
  const original = originalLines(before);
  const current = originalLines(after);
  let cursor = 0;
  const parts: string[] = [];
  for (const index of file.included) {
    const block = file.blocks[index];
    parts.push(original.slice(cursor, block.left[0]).join(''), current.slice(...block.right).join(''));
    cursor = block.left[1];
  }
  return parts.join('') + original.slice(cursor).join('');
}
