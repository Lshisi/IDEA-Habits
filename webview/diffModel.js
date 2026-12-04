import { diffWordsWithSpace } from 'diff';

export function wordRanges(before, after) {
  const edits = diffWordsWithSpace(before, after, { timeout: 30 });
  const ranges = { left: [], right: [] };
  if (!edits) return ranges;
  let left = 0;
  let right = 0;
  for (const edit of edits) {
    const length = edit.value.length;
    if (edit.removed) ranges.left.push([left, left + length]);
    if (edit.added) ranges.right.push([right, right + length]);
    if (!edit.added) left += length;
    if (!edit.removed) right += length;
  }
  return ranges;
}
