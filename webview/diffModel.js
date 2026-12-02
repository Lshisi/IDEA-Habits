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

export function highlight(row, text, tokens, colors) {
  if (!tokens?.length) { row.textContent = text; return; }
  for (let index = 0; index < tokens.length; index += 2) {
    const metadata = tokens[index + 1];
    const color = (metadata >>> 15) & 511;
    const font = (metadata >>> 11) & 15;
    const value = text.slice(tokens[index], tokens[index + 2] ?? text.length);
    if (!font && color <= 1) { row.append(value); continue; }
    const span = document.createElement('span');
    span.textContent = value;
    if (color > 1 && colors[color]) span.style.color = colors[color];
    if (font & 1) span.style.fontStyle = 'italic';
    if (font & 2) span.style.fontWeight = 'bold';
    if (font & 12) span.style.textDecoration = [font & 4 ? 'underline' : '', font & 8 ? 'line-through' : ''].join(' ').trim();
    row.append(span);
  }
}

export function markWords(row, ranges) {
  if (!ranges?.length) return;
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let offset = 0;
  let range = 0;
  for (const node of nodes) {
    const value = node.data;
    const end = offset + value.length;
    let cursor = 0;
    const parts = document.createDocumentFragment();
    while (range < ranges.length && ranges[range][0] < end) {
      const [start, stop] = ranges[range];
      const from = Math.max(0, start - offset);
      const to = Math.min(value.length, stop - offset);
      if (from > cursor) parts.append(value.slice(cursor, from));
      const mark = document.createElement('mark');
      mark.textContent = value.slice(from, to);
      parts.append(mark);
      cursor = to;
      if (stop > end) break;
      range++;
    }
    if (cursor) { parts.append(value.slice(cursor)); node.replaceWith(parts); }
    offset = end;
  }
}
