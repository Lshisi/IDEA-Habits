import { diffArrays } from 'diff';
import { normalized, originalLines } from './lineChanges';

/* IDEA's three-way merge model: changes are ranges of the base revision that either side changed. A change is a
 * conflict when both sides changed overlapping lines; otherwise it belongs to one side and is applied on its own.
 * The result starts as the base and is built from the changes, exactly like IDEA's MergeConflictModel. */
export type MergeSide = 'left' | 'right';
export type MergeChangeType = 'left' | 'right' | 'conflict';

export interface MergeChange {
  index: number;
  type: MergeChangeType;
  base: [number, number];
  left: [number, number];
  right: [number, number];
}

export interface MergeModel {
  base: string[];
  left: string[];
  right: string[];
  changes: MergeChange[];
}

export interface MergedChange {
  /* The change's range in the merged result. */
  out: [number, number];
  resolved: boolean;
  content: 'base' | 'left' | 'right' | 'merged';
}

export interface MergeResult {
  lines: string[];
  changes: MergedChange[];
}

interface Hunk { base: [number, number]; side: [number, number]; sideName: MergeSide }

function diffHunks(base: string[], side: string[], sideName: MergeSide): Hunk[] {
  const edits = diffArrays(base, side, { timeout: 3000 });
  if (!edits) throw new Error('此文件的差异较大，无法计算合并结果。');
  const hunks: Hunk[] = [];
  let baseLine = 0;
  let sideLine = 0;
  let hunk: Hunk | undefined;
  for (const edit of edits) {
    if (edit.added || edit.removed) {
      if (!hunk) {
        hunk = { base: [baseLine, baseLine], side: [sideLine, sideLine], sideName };
        hunks.push(hunk);
      }
      if (edit.added) hunk.side[1] = sideLine += edit.count;
      else hunk.base[1] = baseLine += edit.count;
    } else {
      baseLine += edit.count;
      sideLine += edit.count;
      hunk = undefined;
    }
  }
  return hunks;
}

/* How far a base line moves in one side when that side did not change it. */
function offsetBefore(hunks: Hunk[], line: number): number {
  let delta = 0;
  for (const hunk of hunks) {
    if (hunk.base[1] > line) break;
    delta += (hunk.side[1] - hunk.side[0]) - (hunk.base[1] - hunk.base[0]);
  }
  return delta;
}

/* Changes overlap when their base ranges intersect. Two insertions at the same base line have empty ranges,
 * but they still compete for the same place, so they form one conflict. */
function connected(group: Hunk[], end: number, hunk: Hunk): boolean {
  if (hunk.base[0] < end) return true;
  return hunk.base[0] === end && hunk.base[0] === hunk.base[1] &&
    group.some(item => item.base[0] === item.base[1] && item.base[0] === hunk.base[0]);
}

function groupChanges(left: Hunk[], right: Hunk[]): Hunk[][] {
  const all = [...left, ...right].sort((a, b) => a.base[0] - b.base[0] || a.base[1] - b.base[1]);
  const groups: Hunk[][] = [];
  let group: Hunk[] = [];
  let end = -1;
  for (const hunk of all) {
    if (group.length && !connected(group, end, hunk)) {
      groups.push(group);
      group = [];
    }
    group.push(hunk);
    end = Math.max(end, hunk.base[1]);
  }
  if (group.length) groups.push(group);
  return groups;
}

export function buildMergeLines(base: string[], left: string[], right: string[]): MergeModel {
  const leftHunks = diffHunks(base, left, 'left');
  const rightHunks = diffHunks(base, right, 'right');
  const changes = groupChanges(leftHunks, rightHunks).map((group, index): MergeChange => {
    const baseStart = Math.min(...group.map(hunk => hunk.base[0]));
    const baseEnd = Math.max(...group.map(hunk => hunk.base[1]));
    const leftGroup = group.filter(hunk => hunk.sideName === 'left');
    const rightGroup = group.filter(hunk => hunk.sideName === 'right');
    const sideRange = (sideGroup: Hunk[], all: Hunk[]): [number, number] => sideGroup.length
      ? [Math.min(...sideGroup.map(hunk => hunk.side[0])), Math.max(...sideGroup.map(hunk => hunk.side[1]))]
      : [baseStart + offsetBefore(all, baseStart), baseEnd + offsetBefore(all, baseStart)];
    return {
      index,
      type: leftGroup.length && rightGroup.length ? 'conflict' : leftGroup.length ? 'left' : 'right',
      base: [baseStart, baseEnd],
      left: sideRange(leftGroup, leftHunks),
      right: sideRange(rightGroup, rightHunks)
    };
  });
  return { base, left, right, changes };
}

export function buildMerge(baseText: string, leftText: string, rightText: string): MergeModel {
  return buildMergeLines(originalLines(normalized(baseText)), originalLines(normalized(leftText)), originalLines(normalized(rightText)));
}

const same = (left: string[], right: string[]) => left.length === right.length && left.every((line, index) => line === right[index]);

export function sideLines(model: MergeModel, change: MergeChange, side: MergeSide): string[] {
  return side === 'left' ? model.left.slice(change.left[0], change.left[1]) : model.right.slice(change.right[0], change.right[1]);
}

export function baseLines(model: MergeModel, change: MergeChange): string[] {
  return model.base.slice(change.base[0], change.base[1]);
}

/* IDEA's magic wand: a conflict is simple when one side kept the base, both sides made the same change, or the
 * changes inside the conflicting range do not overlap themselves. */
export function tryAutoResolve(model: MergeModel, change: MergeChange): string[] | undefined {
  const base = baseLines(model, change);
  const left = sideLines(model, change, 'left');
  const right = sideLines(model, change, 'right');
  if (same(left, base)) return right;
  if (same(right, base)) return left;
  if (same(left, right)) return left;
  try {
    const nested = buildMergeLines(base, left, right);
    if (nested.changes.some(item => item.type === 'conflict')) return undefined;
    return autoMerge(nested, true).lines;
  } catch {
    return undefined;
  }
}

/* Applies every one-sided change, like IDEA's "Automatically apply non-conflicting changes", and with
 * `simpleConflicts` also every conflict the magic wand can resolve. The ranges of the remaining conflicts are
 * returned in the merged result's line numbers. */
export function autoMerge(model: MergeModel, simpleConflicts = false): MergeResult {
  const lines: string[] = [];
  const changes: MergedChange[] = [];
  let cursor = 0;
  for (const change of model.changes) {
    lines.push(...model.base.slice(cursor, change.base[0]));
    const start = lines.length;
    let content = baseLines(model, change);
    let kind: MergedChange['content'] = 'base';
    let resolved = false;
    if (change.type === 'left') {
      content = sideLines(model, change, 'left');
      kind = 'left';
      resolved = true;
    } else if (change.type === 'right') {
      content = sideLines(model, change, 'right');
      kind = 'right';
      resolved = true;
    } else if (simpleConflicts) {
      const merged = tryAutoResolve(model, change);
      if (merged) {
        content = merged;
        kind = 'merged';
        resolved = true;
      }
    }
    lines.push(...content);
    changes.push({ out: [start, lines.length], resolved, content: kind });
    cursor = change.base[1];
  }
  lines.push(...model.base.slice(cursor));
  return { lines, changes };
}
