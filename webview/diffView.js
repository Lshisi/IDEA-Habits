import { compareLines, normalized, originalLines, peerLine } from '../src/lineChanges';
import { highlight, markWords, wordRanges } from './diffModel';

const vscode = acquireVsCodeApi();
const preferences = { sync: true, trim: false, words: true, ...vscode.getState() };
const byId = id => document.getElementById(id);
const names = ['left', 'right'];
const peer = name => name === 'left' ? 'right' : 'left';
const svgNamespace = 'http://www.w3.org/2000/svg';
const app = byId('app');
app.innerHTML = `<header class="diff-tools" aria-label="差异工具栏">
  <button id="previous" class="tool-button" title="上一个差异 (Shift+F7)" aria-label="上一个差异"><span class="codicon codicon-arrow-up"></span></button>
  <button id="next" class="tool-button" title="下一个差异 (F7)" aria-label="下一个差异"><span class="codicon codicon-arrow-down"></span></button>
  <button id="source" class="tool-button" title="跳转到源文件 (F4)" aria-label="跳转到源文件" aria-keyshortcuts="F4"><span class="codicon codicon-edit"></span></button>
  <span class="toolbar-separator"></span>
  <select id="viewer" aria-label="对比视图"><option value="side">并排对比</option><option value="native">在 VS Code 对比编辑器中打开</option></select>
  <select id="spaces" aria-label="空白处理"><option value="keep">保留空白</option><option value="trim">忽略行首尾空白</option></select>
  <select id="highlight" aria-label="差异高亮"><option value="words">按词高亮</option><option value="lines">按行高亮</option></select>
  <button id="sync" class="tool-button" title="同步滚动" aria-label="同步滚动"><span class="codicon codicon-link"></span></button>
  <span class="toolbar-spacer"></span><output id="count"></output></header>
  <div class="diff-labels"><div id="label-left"></div><div><label id="include" hidden title="包含整个文件"><input type="checkbox" id="include-file" aria-label="包含整个文件"></label><div id="label-right"></div></div></div>
  <div class="diff-body" id="body">
    <div class="diff-scroll" id="scroll-left" tabindex="0" aria-label="左侧版本"><div class="paper"><div class="lines"></div></div></div>
    <div class="numbers" id="numbers-left"><div></div></div>
    <svg id="divider" aria-hidden="true"></svg>
    <div class="numbers" id="numbers-right"><div></div></div>
    <div class="diff-scroll" id="scroll-right" tabindex="0" aria-label="右侧版本"><div class="paper"><div class="lines"></div></div></div>
    <div id="overview" role="group" aria-label="整份文件的差异"></div>
  </div><div class="diff-notice" id="notice" role="status">正在读取版本…</div>`;

const panes = Object.fromEntries(names.map(name => {
  const scroll = byId(`scroll-${name}`);
  return [name, { scroll, paper: scroll.firstElementChild, rows: scroll.querySelector('.lines'), numbers: byId(`numbers-${name}`).firstElementChild }];
}));
let version;
let revision;
let model;
let current = -1;
let lineHeight = 22;
let frame = 0;
let sourceSide = 'right';
let sourceLine = null;
let sourceColumn = 0;
let inclusion;
const post = (type, extra = {}) => vscode.postMessage({ type, revision, ...extra });
byId('spaces').value = preferences.trim ? 'trim' : 'keep';
byId('highlight').value = preferences.words ? 'words' : 'lines';
byId('sync').setAttribute('aria-pressed', String(preferences.sync));

function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (!model) return;
    names.forEach(renderPane);
    drawDivider();
  });
}

function lineClasses(pane, index) {
  const change = pane.changes[index];
  return (change === undefined ? '' : ` changed ${model.blocks[change].kind}`) + (pane.boundaries.has(index) ? ` boundary ${pane.boundaries.get(index)}` : '');
}

function inlineRanges(name, index) {
  const block = model.blocks[panes[name].changes[index]];
  if (!preferences.words || block?.kind !== 'modify') return;
  const offset = index - block[name][0];
  if (offset >= block[peer(name)][1] - block[peer(name)][0]) return;
  block.words ??= new Map();
  if (!block.words.has(offset)) block.words.set(offset, wordRanges(model.left[block.left[0] + offset], model.right[block.right[0] + offset]));
  return block.words.get(offset)[name];
}

function renderPane(name) {
  const pane = panes[name];
  const first = Math.floor(pane.scroll.scrollTop / lineHeight);
  const last = Math.min(pane.length, first + Math.ceil(pane.scroll.clientHeight / lineHeight) + 1);
  if (pane.from === undefined || first < pane.from || last > pane.to) {
    pane.from = Math.max(0, first - 36);
    pane.to = Math.min(pane.length, last + 36);
    const rows = document.createDocumentFragment();
    const numbers = document.createDocumentFragment();
    for (let index = pane.from; index < pane.to; index++) {
      const row = document.createElement('div');
      const extra = lineClasses(pane, index);
      row.className = 'diff-line' + extra;
      row.dataset.line = index;
      highlight(row, (model[name][index] ?? '').replace(/\n$/, ''), pane.tokens?.lines[index], pane.tokens?.colors);
      markWords(row, inlineRanges(name, index));
      const number = document.createElement('div');
      number.className = 'line-number' + extra;
      number.dataset.line = index;
      number.classList.toggle('current-line', name === sourceSide && index === sourceLine);
      number.textContent = version[name].empty ? '' : String(index + 1);
      const hunk = pane.starts.get(index);
      if (hunk !== undefined && inclusion && (inclusion.chunks || version.blocks?.length === 1)) {
        const sourceIndex = model.blocks[hunk].sourceIndex ?? hunk;
        const checked = inclusion.included ? inclusion.included.includes(sourceIndex) : inclusion.selected;
        if (name === 'right') {
          const box = document.createElement('input');
          box.type = 'checkbox'; box.checked = checked; box.disabled = !inclusion.enabled;
          box.title = `包含第 ${hunk + 1} 处改动`; box.setAttribute('aria-label', box.title);
          box.onchange = () => inclusion.chunks ? post('includeHunk', { index: sourceIndex, checked: box.checked }) : post('includeFile', { selected: box.checked });
          number.append(box);
        } else if (inclusion.chunks && !version.right.empty) {
          const restore = document.createElement('button');
          restore.className = 'restore-hunk'; restore.title = '用左侧版本还原此处'; restore.setAttribute('aria-label', restore.title);
          restore.disabled = !inclusion.enabled; restore.onclick = () => post('revertHunk', { index: sourceIndex }); number.prepend(restore);
        }
      }
      rows.append(row);
      numbers.append(number);
    }
    pane.rows.replaceChildren(rows);
    pane.numbers.replaceChildren(numbers);
    pane.rows.style.top = `${pane.from * lineHeight}px`;
  }
  pane.numbers.style.transform = `translateY(${pane.from * lineHeight - pane.scroll.scrollTop}px)`;
}

function drawDivider() {
  const svg = byId('divider');
  const width = svg.clientWidth;
  const height = svg.clientHeight;
  const fragment = document.createDocumentFragment();
  const curve = (left, right) => `C${width * 0.55},${left} ${width * 0.45},${right} ${width},${right}`;
  for (const block of model.blocks) {
    const [leftTop, leftBottom] = block.left.map(line => line * lineHeight - panes.left.scroll.scrollTop);
    const [rightTop, rightBottom] = block.right.map(line => line * lineHeight - panes.right.scroll.scrollTop);
    if (Math.max(leftBottom, rightBottom) < 0) continue;
    if (Math.min(leftTop, rightTop) > height) break;
    const ribbon = document.createElementNS(svgNamespace, 'path');
    ribbon.setAttribute('class', `ribbon ${block.kind}`);
    ribbon.setAttribute('d', `M0,${leftTop} ${curve(leftTop, rightTop)} V${rightBottom} C${width * 0.45},${rightBottom} ${width * 0.55},${leftBottom} 0,${leftBottom} Z`);
    fragment.append(ribbon);
    const edges = document.createElementNS(svgNamespace, 'path');
    edges.setAttribute('class', `ribbon-edge ${block.kind}`);
    edges.setAttribute('d', `M0,${leftTop} ${curve(leftTop, rightTop)} M0,${leftBottom} ${curve(leftBottom, rightBottom)}`);
    fragment.append(edges);
  }
  svg.replaceChildren(fragment);
}

function renderOverview() {
  const markers = document.createDocumentFragment();
  const side = model.right.length ? 'right' : 'left';
  const length = panes[side].length;
  const labels = { insert: '新增', modify: '修改', delete: '删除' };
  model.blocks.forEach((block, index) => {
    const [start, end] = block[side];
    const [first, last] = block.kind === 'delete' ? block.left : block.right;
    const lines = last === first + 1 ? `${last}` : `${first + 1}–${last}`;
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = `overview-marker ${block.kind}`;
    marker.style.setProperty('--start', `${start / length * 100}%`);
    marker.style.height = `${(end - start) / length * 100}%`;
    marker.title = `第 ${index + 1} 处差异，${labels[block.kind]}${block.kind === 'delete' ? '左侧' : '右侧'}第 ${lines} 行`;
    marker.setAttribute('aria-label', marker.title);
    marker.onclick = () => jump(index);
    markers.append(marker);
  });
  byId('overview').replaceChildren(markers);
}

function scrollTo(name, top, left = panes[name].scroll.scrollLeft) {
  const pane = panes[name];
  pane.scroll.scrollTo(left, top);
  pane.expected = [pane.scroll.scrollTop, pane.scroll.scrollLeft];
}

function syncFrom(name) {
  const scroll = panes[name].scroll;
  const other = peer(name);
  const atEnd = scroll.scrollTop > 0 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1;
  const offset = scroll.scrollTop === 0 ? 0 : peerLine(model.blocks, name, scroll.scrollTop / lineHeight) * lineHeight;
  scrollTo(other, atEnd ? panes[other].scroll.scrollHeight : offset, scroll.scrollLeft);
}

function controls() {
  const total = model?.blocks.length ?? 0;
  byId('previous').disabled = !total || current === 0;
  byId('next').disabled = !total || current === total - 1;
  byId('source').disabled = !model || !version || version.left.empty && version.right.empty;
  const included = inclusion?.included ? model?.blocks.filter((block, index) => inclusion.included.includes(block.sourceIndex ?? index)).length : inclusion?.selected ? total : 0;
  byId('count').textContent = !model ? '' : !total ? '内容相同' : inclusion ? `${total} 处差异，已包含 ${included} 处` : `${total} 处差异 · 只读`;
}

function jump(index) {
  if (!model?.blocks.length) return;
  current = Math.max(0, Math.min(index, model.blocks.length - 1));
  for (const name of names) scrollTo(name, model.blocks[current][name][0] * lineHeight - panes[name].scroll.clientHeight / 3);
  setSourceLocation(sourceSide, model.blocks[current][sourceSide][0]);
  controls();
  schedule();
}

function setSourceLocation(name, line, column = 0) {
  panes[sourceSide].numbers.querySelector('.current-line')?.classList.remove('current-line');
  sourceSide = name;
  sourceLine = line;
  sourceColumn = column;
  if (line !== null) panes[name].numbers.querySelector(`[data-line="${line}"]`)?.classList.add('current-line');
}

function openSource() {
  if (!model) return;
  const target = version.right.empty ? 'left' : 'right';
  const line = sourceLine ?? Math.ceil(panes[sourceSide].scroll.scrollTop / lineHeight);
  const mapped = sourceSide === target ? line : peerLine(model.blocks, sourceSide, line);
  post('source', { line: Math.floor(mapped), column: sourceColumn });
}

function notice(text) {
  model = undefined;
  byId('body').hidden = true;
  byId('notice').hidden = false;
  byId('notice').textContent = text;
  controls();
}

function rebuild(reset) {
  if (!version) return;
  if (version.left.binary || version.right.binary) { notice('二进制文件。可从视图菜单打开 VS Code 对比编辑器。'); return; }
  try {
    if (version.blocks) {
      const left = originalLines(normalized(version.left.text));
      const right = originalLines(normalized(version.right.text));
      const blocks = version.blocks.map((block, sourceIndex) => ({ ...block, sourceIndex }));
      model = { left, right, blocks: preferences.trim ? blocks.filter(block => {
        const before = left.slice(...block.left);
        const after = right.slice(...block.right);
        return before.length !== after.length || before.some((line, index) => line.trim() !== after[index].trim() || line.endsWith('\n') !== after[index].endsWith('\n'));
      }) : blocks };
    } else model = compareLines(version.left.text, version.right.text, preferences.trim);
  }
  catch (error) { notice(error.message); return; }
  byId('notice').hidden = true;
  byId('body').hidden = false;
  lineHeight = parseFloat(getComputedStyle(panes.left.rows).lineHeight);
  names.forEach(name => {
    const pane = panes[name];
    const side = version[name];
    const lines = model[name];
    pane.length = lines.length + (!lines.length || lines.at(-1).endsWith('\n') ? 1 : 0);
    pane.from = undefined;
    pane.changes = [];
    pane.boundaries = new Map();
    pane.starts = new Map();
    model.blocks.forEach((block, index) => {
      const [start, end] = block[name];
      pane.starts.set(start, index);
      if (start === end && start === pane.length) pane.length++;
      if (start === end) pane.boundaries.set(start, block.kind);
      for (let line = start; line < end; line++) pane.changes[line] = index;
    });
    const columns = lines.reduce((width, line) => Math.max(width, line.replace(/\t/g, '    ').length), 0);
    pane.paper.style.width = `max(100%, calc(${columns}ch + 16px))`;
    pane.paper.style.height = `${pane.length * lineHeight}px`;
    byId(`numbers-${name}`).style.width = `calc(${Math.max(2, String(pane.length).length)}ch + ${inclusion ? 36 : 18}px)`;
  });
  renderOverview();
  if (reset) {
    current = -1;
    setSourceLocation(version.right.empty ? 'left' : 'right', null);
    if (model.blocks.length) jump(0);
    else names.forEach(name => scrollTo(name, 0, 0));
  } else current = Math.min(current, model.blocks.length - 1);
  controls();
  schedule();
}

for (const name of names) {
  const pane = panes[name];
  pane.scroll.addEventListener('scroll', () => {
    if (!model) return;
    const expected = pane.expected;
    pane.expected = null;
    if (!(expected && expected[0] === pane.scroll.scrollTop && expected[1] === pane.scroll.scrollLeft)) {
      if (sourceSide !== name || sourceLine === null || sourceLine < Math.floor(pane.scroll.scrollTop / lineHeight) ||
        sourceLine >= Math.ceil((pane.scroll.scrollTop + pane.scroll.clientHeight) / lineHeight)) setSourceLocation(name, null);
      if (preferences.sync) syncFrom(name);
    }
    schedule();
  });
  pane.scroll.addEventListener('click', event => {
    const row = event.target.closest('[data-line]');
    const caret = window.getSelection();
    let column = 0;
    if (row && caret?.focusNode && row.contains(caret.focusNode)) {
      const range = document.createRange();
      range.selectNodeContents(row);
      range.setEnd(caret.focusNode, caret.focusOffset);
      column = range.toString().length;
    }
    setSourceLocation(name, row ? Number(row.dataset.line) : null, column);
  });
  pane.scroll.addEventListener('dblclick', openSource);
  byId(`numbers-${name}`).addEventListener('click', event => {
    const row = event.target.closest('[data-line]');
    if (row && !event.target.closest('button, input')) setSourceLocation(name, Number(row.dataset.line));
  });
  byId(`numbers-${name}`).addEventListener('wheel', event => {
    event.preventDefault(); pane.scroll.scrollBy(0, event.deltaY * (event.deltaMode === 1 ? lineHeight : 1));
  }, { passive: false });
}
byId('previous').onclick = () => jump(current - 1);
byId('next').onclick = () => jump(current + 1);
byId('source').onclick = openSource;
byId('include-file').onchange = event => post('includeFile', { selected: event.target.checked });
byId('viewer').onchange = event => { event.target.value = 'side'; post('native'); };
byId('spaces').onchange = event => { preferences.trim = event.target.value === 'trim'; vscode.setState(preferences); rebuild(false); };
byId('highlight').onchange = event => {
  preferences.words = event.target.value === 'words'; vscode.setState(preferences);
  names.forEach(name => { panes[name].from = undefined; }); schedule();
};
byId('sync').onclick = () => {
  preferences.sync = !preferences.sync; vscode.setState(preferences);
  byId('sync').setAttribute('aria-pressed', String(preferences.sync));
  if (preferences.sync && model) syncFrom(sourceSide);
};
window.addEventListener('keydown', event => {
  if (event.key === 'F7') { event.preventDefault(); jump(current + (event.shiftKey ? -1 : 1)); }
});
new ResizeObserver(schedule).observe(byId('body'));
function showInclusion(value) {
  inclusion = value;
  byId('include').hidden = !value;
  byId('include-file').checked = !!value?.selected && !value.included;
  byId('include-file').indeterminate = !!value?.included?.length;
  byId('include-file').disabled = !value?.enabled;
  names.forEach(name => { panes[name].from = undefined; });
  controls(); schedule();
}
window.addEventListener('message', event => {
  const message = event.data;
  if (message?.type === 'requestSource' && revision === message.revision) { openSource(); return; }
  if (message?.type === 'tokens' && revision === message.revision) {
    const pane = panes[message.side]; pane.tokens = message; pane.from = undefined; schedule(); return;
  }
  if (message?.type === 'selection' && revision === message.revision) { showInclusion(message.inclusion); return; }
  if (!['diff', 'error'].includes(message?.type)) return;
  revision = message.revision;
  names.forEach(name => { panes[name].tokens = undefined; });
  if (message.type === 'error') {
    version = undefined;
    showInclusion(undefined);
    names.forEach(name => byId(`label-${name}`).replaceChildren());
    notice(message.message); return;
  }
  const reset = version?.identity !== message.identity;
  version = message;
  document.body.classList.toggle('working-diff', message.mode === 'working');
  byId('spaces').options[1].textContent = message.mode === 'working' ? '隐藏纯空白片段' : '忽略行首尾空白';
  showInclusion(message.inclusion);
  names.forEach(name => {
    const side = version[name];
    const label = byId(`label-${name}`);
    const path = document.createElement('span');
    path.textContent = side.path;
    const locked = message.mode !== 'working' || name === 'left';
    label.replaceChildren();
    if (locked) {
      const lock = document.createElement('i'); lock.className = 'codicon codicon-lock-small'; lock.title = '只读修订'; label.append(lock);
    }
    label.append(side.label + (side.dirty ? ' ●' : ''));
    if (name === 'left' || message.mode !== 'working') label.append(path);
    label.title = side.path;
    if (side.text && !side.text.endsWith('\n')) {
      const eol = document.createElement('small'); eol.textContent = '末尾无换行'; label.append(eol);
    }
  });
  rebuild(reset);
});
controls();
post('ready');
