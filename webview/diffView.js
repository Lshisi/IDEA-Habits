import { ChangeSet, Compartment, EditorState, StateEffect, Transaction } from '@codemirror/state';
import { Decoration, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightSpecialChars, keymap, rectangularSelection, ViewPlugin } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from '@codemirror/collab';
import { compareLines, normalized, originalLines, peerLine } from '../src/lineChanges';
import { wordRanges } from './diffModel';

const vscode = acquireVsCodeApi();
const preferences = { sync: true, trim: false, words: true, ...vscode.getState() };
const byId = id => document.getElementById(id);
const names = ['left', 'right'];
const peer = name => name === 'left' ? 'right' : 'left';
const svgNamespace = 'http://www.w3.org/2000/svg';
const app = byId('app');
const nonce = app.dataset.nonce;
const saveKey = navigator.userAgentData.platform === 'macOS' ? '⌘S' : 'Ctrl+S';
app.innerHTML = `<header class="diff-tools" aria-label="差异工具栏">
  <button id="previous" class="tool-button" data-tip="上一个差异" data-tip-key="⇧F7" aria-label="上一个差异"><span class="codicon codicon-arrow-up"></span></button>
  <button id="next" class="tool-button" data-tip="下一个差异" data-tip-key="F7" aria-label="下一个差异"><span class="codicon codicon-arrow-down"></span></button>
  <button id="source" class="tool-button" data-tip="跳转到源文件" data-tip-key="F4" aria-label="跳转到源文件" aria-keyshortcuts="F4"><span class="codicon codicon-edit"></span></button>
  <button id="save" class="tool-button" data-tip="保存当前文件" data-tip-key="${saveKey}" aria-label="保存当前文件"><span class="codicon codicon-save"></span></button>
  <span class="toolbar-separator"></span>
  <select id="viewer" aria-label="对比视图"><option value="side">并排对比</option><option value="native">在 VS Code 对比编辑器中打开</option></select>
  <select id="spaces" aria-label="空白处理"><option value="keep">保留空白</option><option value="trim">忽略行首尾空白</option></select>
  <select id="highlight" aria-label="差异高亮"><option value="words">按词高亮</option><option value="lines">按行高亮</option></select>
  <button id="sync" class="tool-button" data-tip="同步滚动" aria-label="同步滚动"><span class="codicon codicon-link"></span></button>
  <span class="toolbar-spacer"></span><output id="count"></output></header>
  <div class="diff-labels"><div id="label-left"></div><div><label id="include" hidden data-tip="包含整个文件"><input type="checkbox" id="include-file" aria-label="包含整个文件"></label><div id="label-right"></div></div></div>
  <div class="diff-body" id="body">
    <div class="diff-editor" id="editor-left"></div><div class="numbers" id="numbers-left"><div></div></div>
    <svg id="divider" aria-hidden="true"></svg>
    <div class="numbers" id="numbers-right"><div></div></div><div class="diff-editor" id="editor-right"></div>
    <div id="overview" role="group" aria-label="整份文件的差异"></div>
  </div><div class="diff-notice" id="notice" role="status">正在读取版本…</div>
  <div class="edit-status" id="edit-status" role="status" hidden><span id="edit-message"></span><button id="retry-edit">重新同步</button></div>`;
/* Greyed-out toolbar buttons still explain themselves (tooltip.js); the handlers are attached further down. */
for (const id of ['previous', 'next', 'source', 'save', 'sync']) window.ideaTip.actionable(byId(id));

const presentation = StateEffect.define();
const panes = Object.fromEntries(names.map(name => {
  const colors = document.createElement('style'); colors.nonce = nonce; document.head.append(colors);
  return [name, { host: byId(`editor-${name}`), numbers: byId(`numbers-${name}`).firstElementChild,
    access: new Compartment(), colors, changes: [], boundaries: new Map(), starts: new Map() }];
}));
let version;
let revision;
let model;
let current = -1;
let lineHeight = 22;
let frame = 0;
let rebuilding = false;
let sourceSide = 'right';
let sourceLine = null;
let sourceColumn = 0;
let inclusion;
let editor;
let inFlight = 0;
let editSequence = 0;
let editError = '';
const synchronizedActions = [];
const post = (type, extra = {}) => vscode.postMessage({ type, revision, ...extra });
byId('spaces').value = preferences.trim ? 'trim' : 'keep';
byId('highlight').value = preferences.words ? 'words' : 'lines';
byId('sync').setAttribute('aria-pressed', String(preferences.sync));

function pendingEdits() { return editor && panes.right.view ? sendableUpdates(panes.right.view.state) : []; }
function snapshotCurrent() {
  return !pendingEdits().length && model && normalized(version.right.text) === panes.right.view.state.doc.toString();
}
function sendEdits() {
  if (!editor || inFlight || editError) return;
  const updates = pendingEdits();
  if (!updates.length) { runSynchronizedActions(); return; }
  inFlight = ++editSequence;
  post('edit', { session: editor.session, request: inFlight, version: getSyncedVersion(panes.right.view.state),
    updates: updates.map(update => ({ changes: update.changes.toJSON(), clientID: update.clientID })) });
}
function afterSynchronized(action, failed = () => {}) {
  if (editError) { failed(editError); return; }
  synchronizedActions.push({ action, failed }); sendEdits(); runSynchronizedActions();
}
function runSynchronizedActions() {
  if (inFlight || pendingEdits().length) return;
  for (const task of synchronizedActions.splice(0)) task.action();
}
function showEditError(message) {
  editError = message;
  byId('edit-message').textContent = `修改尚未同步到源文件：${message}。输入内容仍保留在右侧。`;
  byId('edit-status').hidden = false;
  for (const task of synchronizedActions.splice(0)) task.failed(message);
  controls();
}
function save() { if (editor) afterSynchronized(() => post('save', { session: editor.session })); }
function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; if (model) { names.forEach(renderNumbers); drawDivider(); } });
}
function scheduleRebuild() {
  if (rebuilding) return;
  rebuilding = true; queueMicrotask(() => { rebuilding = false; rebuild(false); });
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
function decorations(name, view) {
  const pane = panes[name]; const ranges = [];
  if (!model) return Decoration.none;
  for (const visible of view.visibleRanges) {
    let line = view.state.doc.lineAt(visible.from);
    while (line.from <= visible.to) {
      const index = line.number - 1; const classes = lineClasses(pane, index);
      if (classes) ranges.push(Decoration.line({ class: classes.trim() }).range(line.from));
      const tokens = pane.tokens?.lines[index];
      for (let i = 0; tokens && i < tokens.length; i += 2) {
        const from = Math.min(line.to, line.from + tokens[i]);
        const to = Math.min(line.to, line.from + (tokens[i + 2] ?? line.length));
        const metadata = tokens[i + 1]; const color = metadata >>> 15 & 511; const font = metadata >>> 11 & 15;
        if (to > from && (color > 1 || font)) ranges.push(Decoration.mark({ class: `tm-${name}-${color}${font & 1 ? ' tm-italic' : ''}${font & 2 ? ' tm-bold' : ''}${font & 4 ? ' tm-underline' : ''}${font & 8 ? ' tm-strike' : ''}` }).range(from, to));
      }
      for (const [start, end] of inlineRanges(name, index) ?? []) {
        const from = Math.min(line.to, line.from + start); const to = Math.min(line.to, line.from + end);
        if (to > from) ranges.push(Decoration.mark({ class: 'word-change' }).range(from, to));
      }
      if (line.number === view.state.doc.lines) break;
      line = view.state.doc.line(line.number + 1);
    }
  }
  return Decoration.set(ranges, true);
}
function installEditor(name, text, reset) {
  const pane = panes[name]; const writable = name === 'right' && !!editor;
  const state = () => EditorState.create({ doc: normalized(text), extensions: [
    EditorView.cspNonce.of(nonce), pane.access.of(EditorState.readOnly.of(!writable)),
    EditorState.tabSize.of(editor?.tabSize ?? 4), indentUnit.of(editor?.insertSpaces === false ? '\t' : ' '.repeat(editor?.tabSize ?? 4)),
    history(), drawSelection(), dropCursor(), rectangularSelection(), highlightActiveLine(), highlightSpecialChars(),
    search({ top: false }), highlightSelectionMatches(),
    keymap.of([{ key: 'Mod-s', run: () => { save(); return true; } }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    ...(writable ? [collab({ startVersion: editor.version, clientID: 'editor' })] : []),
    EditorView.contentAttributes.of({ 'aria-label': name === 'left' ? '左侧历史版本，只读' : writable ? '右侧当前版本，可编辑' : '右侧修订，只读', 'aria-readonly': String(!writable) }),
    ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = decorations(name, view); }
      update(update) {
        if (update.docChanged || update.viewportChanged || update.transactions.some(transaction => transaction.effects.some(effect => effect.is(presentation)))) this.decorations = decorations(name, update.view);
      }
    }, { decorations: value => value.decorations }),
    EditorView.updateListener.of(update => {
      if (update.docChanged) { pane.tokens = undefined; scheduleRebuild(); }
      if (update.selectionSet || update.focusChanged && update.view.hasFocus) {
        const head = update.state.selection.main.head; const line = update.state.doc.lineAt(head);
        setSourceLocation(name, line.number - 1, head - line.from);
      }
      if (name === 'right' && writable) { sendEdits(); controls(); }
      if (update.geometryChanged) schedule();
    })
  ] });
  if (!pane.view) {
    pane.view = new EditorView({ state: state(), parent: pane.host }); pane.scroll = pane.view.scrollDOM;
    pane.scroll.addEventListener('scroll', () => {
      if (!model) return;
      const expected = pane.expected; pane.expected = null;
      if (!(expected && expected[0] === pane.scroll.scrollTop && expected[1] === pane.scroll.scrollLeft) && preferences.sync) syncFrom(name);
      schedule();
    });
  } else if (reset) pane.view.setState(state());
  else if (!writable && pane.view.state.doc.toString() !== normalized(text)) {
    pane.view.dispatch({ changes: { from: 0, to: pane.view.state.doc.length, insert: normalized(text) }, annotations: Transaction.addToHistory.of(false) });
  }
  pane.view.dispatch({ effects: pane.access.reconfigure(EditorState.readOnly.of(!writable)) });
}
function renderNumbers(name) {
  const pane = panes[name]; const first = Math.floor(pane.scroll.scrollTop / lineHeight);
  const last = Math.min(pane.length, first + Math.ceil(pane.scroll.clientHeight / lineHeight) + 1);
  if (pane.from === undefined || first < pane.from || last > pane.to) {
    pane.from = Math.max(0, first - 36); pane.to = Math.min(pane.length, last + 36);
    const numbers = document.createDocumentFragment();
    for (let index = pane.from; index < pane.to; index++) {
      const number = document.createElement('div'); number.className = 'line-number' + lineClasses(pane, index); number.dataset.line = index;
      number.classList.toggle('current-line', name === sourceSide && index === sourceLine); number.append(version[name].empty ? '' : String(index + 1));
      const hunk = pane.starts.get(index);
      if (hunk !== undefined && inclusion && (inclusion.chunks || version.blocks?.length === 1)) {
        const sourceIndex = model.blocks[hunk].sourceIndex ?? hunk;
        const checked = inclusion.included ? inclusion.included.includes(sourceIndex) : inclusion.selected;
        if (name === 'right') {
          const box = document.createElement('input'); box.type = 'checkbox'; box.checked = checked; box.disabled = !inclusion.enabled || !snapshotCurrent();
          number.dataset.tip = `包含第 ${hunk + 1} 处改动`; box.setAttribute('aria-label', number.dataset.tip);
          box.onchange = () => inclusion.chunks ? post('includeHunk', { index: sourceIndex, checked: box.checked }) : post('includeFile', { selected: box.checked }); number.append(box);
        } else if (inclusion.chunks && !version.right.empty) {
          const restore = window.ideaTip.actionable(document.createElement('button')); restore.className = 'restore-hunk'; restore.dataset.tip = '用左侧版本还原此处'; restore.setAttribute('aria-label', restore.dataset.tip);
          restore.disabled = !inclusion.enabled || !snapshotCurrent(); restore.onclick = () => post('revertHunk', { index: sourceIndex }); number.prepend(restore);
        }
      }
      numbers.append(number);
    }
    pane.numbers.replaceChildren(numbers);
  }
  pane.numbers.style.transform = `translateY(${pane.from * lineHeight - pane.scroll.scrollTop}px)`;
}
function drawDivider() {
  const svg = byId('divider'); const width = svg.clientWidth; const height = svg.clientHeight;
  const fragment = document.createDocumentFragment(); const curve = (left, right) => `C${width * 0.55},${left} ${width * 0.45},${right} ${width},${right}`;
  for (const block of model.blocks) {
    const [leftTop, leftBottom] = block.left.map(line => line * lineHeight - panes.left.scroll.scrollTop);
    const [rightTop, rightBottom] = block.right.map(line => line * lineHeight - panes.right.scroll.scrollTop);
    if (Math.max(leftBottom, rightBottom) < 0) continue;
    if (Math.min(leftTop, rightTop) > height) break;
    const ribbon = document.createElementNS(svgNamespace, 'path'); ribbon.setAttribute('class', `ribbon ${block.kind}`);
    ribbon.setAttribute('d', `M0,${leftTop} ${curve(leftTop, rightTop)} V${rightBottom} C${width * 0.45},${rightBottom} ${width * 0.55},${leftBottom} 0,${leftBottom} Z`); fragment.append(ribbon);
    const edges = document.createElementNS(svgNamespace, 'path'); edges.setAttribute('class', `ribbon-edge ${block.kind}`);
    edges.setAttribute('d', `M0,${leftTop} ${curve(leftTop, rightTop)} M0,${leftBottom} ${curve(leftBottom, rightBottom)}`); fragment.append(edges);
  }
  svg.replaceChildren(fragment);
}
function renderOverview() {
  const markers = document.createDocumentFragment(); const side = model.right.length ? 'right' : 'left'; const length = panes[side].length;
  const labels = { insert: '新增', modify: '修改', delete: '删除' };
  model.blocks.forEach((block, index) => {
    const [start, end] = block[side]; const [first, last] = block.kind === 'delete' ? block.left : block.right;
    const lines = last === first + 1 ? `${last}` : `${first + 1}–${last}`;
    const marker = document.createElement('button'); marker.type = 'button'; marker.className = `overview-marker ${block.kind}`;
    marker.style.setProperty('--start', `${start / length * 100}%`); marker.style.height = `${(end - start) / length * 100}%`;
    marker.dataset.tip = `第 ${index + 1} 处差异，${labels[block.kind]}${block.kind === 'delete' ? '左侧' : '右侧'}第 ${lines} 行`;
    marker.setAttribute('aria-label', marker.dataset.tip); marker.onclick = () => jump(index); markers.append(marker);
  });
  byId('overview').replaceChildren(markers);
}
function scrollTo(name, top, left = panes[name].scroll.scrollLeft) {
  const pane = panes[name]; pane.scroll.scrollTo(left, top); pane.expected = [pane.scroll.scrollTop, pane.scroll.scrollLeft];
}
function syncFrom(name) {
  const scroll = panes[name].scroll; const other = peer(name);
  const atEnd = scroll.scrollTop > 0 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1;
  const offset = scroll.scrollTop === 0 ? 0 : peerLine(model.blocks, name, scroll.scrollTop / lineHeight) * lineHeight;
  scrollTo(other, atEnd ? panes[other].scroll.scrollHeight : offset, scroll.scrollLeft);
}
function labels() {
  if (!version) return;
  names.forEach(name => {
    const side = version[name]; const label = byId(`label-${name}`); const path = document.createElement('span'); path.textContent = side.path;
    const locked = name === 'left' || !editor; label.replaceChildren();
    if (locked) { const lock = document.createElement('i'); lock.className = 'codicon codicon-lock-small'; lock.dataset.tip = '只读修订'; label.append(lock); }
    const dirty = name === 'right' && (side.dirty || pendingEdits().length); label.append(side.label + (dirty ? ' ●' : ''));
    if (name === 'left' || !editor) label.append(path);
    label.dataset.tip = side.path + (locked ? ' · 只读' : ` · 可直接编辑，${saveKey} 保存`);
    if (side.text && !side.text.endsWith('\n')) { const eol = document.createElement('small'); eol.textContent = '末尾无换行'; label.append(eol); }
  });
}
function controls() {
  const total = model?.blocks.length ?? 0;
  byId('previous').disabled = !total || current === 0; byId('next').disabled = !total || current === total - 1;
  byId('source').disabled = !model || !version || version.left.empty && version.right.empty;
  byId('save').disabled = !editor || !version?.right.dirty && !pendingEdits().length;
  const included = inclusion?.included ? model?.blocks.filter((block, index) => inclusion.included.includes(block.sourceIndex ?? index)).length : inclusion?.selected ? total : 0;
  const suffix = editor ? pendingEdits().length ? ' · 同步修改中' : ' · 右侧可编辑' : ' · 只读';
  byId('count').textContent = !model ? '' : (!total ? '内容相同' : inclusion ? `${total} 处差异，已包含 ${included} 处` : `${total} 处差异`) + suffix;
  byId('include-file').disabled = !inclusion?.enabled; labels();
}
function jump(index) {
  if (!model?.blocks.length) return;
  current = Math.max(0, Math.min(index, model.blocks.length - 1));
  for (const name of names) scrollTo(name, model.blocks[current][name][0] * lineHeight - panes[name].scroll.clientHeight / 3);
  const view = panes[sourceSide].view; const line = view.state.doc.line(Math.min(view.state.doc.lines, model.blocks[current][sourceSide][0] + 1));
  view.dispatch({ selection: { anchor: line.from } }); setSourceLocation(sourceSide, line.number - 1); controls(); schedule();
}
function setSourceLocation(name, line, column = 0) {
  panes[sourceSide].numbers.querySelector('.current-line')?.classList.remove('current-line');
  sourceSide = name; sourceLine = line; sourceColumn = column;
  if (line !== null) panes[name].numbers.querySelector(`[data-line="${line}"]`)?.classList.add('current-line');
}
function openSource() {
  if (!model) return;
  afterSynchronized(() => {
    const target = version.right.empty ? 'left' : 'right'; const line = sourceLine ?? Math.ceil(panes[sourceSide].scroll.scrollTop / lineHeight);
    const mapped = sourceSide === target ? line : peerLine(model.blocks, sourceSide, line);
    post('source', { line: Math.floor(mapped), column: sourceColumn, session: editor?.session });
  });
}
function notice(text) {
  model = undefined; byId('body').hidden = true; byId('notice').hidden = false; byId('notice').textContent = text; controls();
}
function rebuild(reset) {
  if (!version) return;
  if (version.left.binary || version.right.binary) { notice('二进制文件。可从视图菜单打开 VS Code 对比编辑器。'); return; }
  if (!panes.left.view || !panes.right.view) return;
  try {
    const before = panes.left.view.state.doc.toString(); const after = panes.right.view.state.doc.toString();
    if (version.blocks && normalized(version.right.text) === after && normalized(version.left.text) === before) {
      const left = originalLines(before); const right = originalLines(after);
      const blocks = version.blocks.map((block, sourceIndex) => ({ ...block, sourceIndex }));
      model = { left, right, blocks: preferences.trim ? blocks.filter(block => {
        const old = left.slice(...block.left); const next = right.slice(...block.right);
        return old.length !== next.length || old.some((line, index) => line.trim() !== next[index].trim() || line.endsWith('\n') !== next[index].endsWith('\n'));
      }) : blocks };
    } else model = compareLines(before, after, preferences.trim);
  } catch (error) { notice(error.message); return; }
  byId('notice').hidden = true; byId('body').hidden = false;
  lineHeight = parseFloat(getComputedStyle(panes.left.view.contentDOM).lineHeight);
  names.forEach(name => {
    const pane = panes[name]; pane.length = pane.view.state.doc.lines; pane.from = undefined; pane.changes = []; pane.boundaries = new Map(); pane.starts = new Map();
    model.blocks.forEach((block, index) => {
      const [start, end] = block[name]; pane.starts.set(start, index);
      if (start === end) pane.boundaries.set(start, block.kind);
      for (let line = start; line < end; line++) pane.changes[line] = index;
    });
    byId(`numbers-${name}`).style.width = `calc(${Math.max(2, String(pane.length).length)}ch + ${inclusion ? 36 : 18}px)`;
    pane.view.dispatch({ effects: presentation.of(null) });
  });
  renderOverview();
  if (reset) {
    current = -1; setSourceLocation(version.right.empty ? 'left' : 'right', null);
    if (model.blocks.length) jump(0); else names.forEach(name => scrollTo(name, 0, 0));
  } else current = Math.min(current, model.blocks.length - 1);
  controls(); schedule();
}
function showInclusion(value) {
  inclusion = value; byId('include').hidden = !value; byId('include-file').checked = !!value?.selected && !value.included;
  byId('include-file').indeterminate = !!value?.included?.length;
  names.forEach(name => { panes[name].from = undefined; }); controls(); schedule();
}
for (const name of names) {
  const pane = panes[name];
  byId(`numbers-${name}`).addEventListener('click', event => {
    const row = event.target.closest('[data-line]');
    if (row && !event.target.closest('button, input')) {
      const line = pane.view.state.doc.line(Math.min(pane.view.state.doc.lines, Number(row.dataset.line) + 1));
      pane.view.dispatch({ selection: { anchor: line.from } }); pane.view.focus(); setSourceLocation(name, line.number - 1);
    }
  });
  byId(`numbers-${name}`).addEventListener('wheel', event => {
    if (!pane.scroll) return;
    event.preventDefault(); pane.scroll.scrollBy(0, event.deltaY * (event.deltaMode === 1 ? lineHeight : 1));
  }, { passive: false });
}
byId('previous').onclick = () => jump(current - 1); byId('next').onclick = () => jump(current + 1);
byId('source').onclick = openSource; byId('save').onclick = save;
byId('retry-edit').onclick = () => { editError = ''; byId('edit-status').hidden = true; sendEdits(); };
byId('include-file').onchange = event => post('includeFile', { selected: event.target.checked });
byId('viewer').onchange = event => { event.target.value = 'side'; afterSynchronized(() => post('native')); };
byId('spaces').onchange = event => { preferences.trim = event.target.value === 'trim'; vscode.setState(preferences); rebuild(false); };
byId('highlight').onchange = event => { preferences.words = event.target.value === 'words'; vscode.setState(preferences); rebuild(false); };
byId('sync').onclick = () => {
  preferences.sync = !preferences.sync; vscode.setState(preferences); byId('sync').setAttribute('aria-pressed', String(preferences.sync));
  if (preferences.sync && model) syncFrom(sourceSide);
};
window.addEventListener('keydown', event => { if (event.key === 'F7') { event.preventDefault(); jump(current + (event.shiftKey ? -1 : 1)); } });
new ResizeObserver(schedule).observe(byId('body'));
window.addEventListener('message', event => {
  const message = event.data;
  if (message?.type === 'flush') {
    if (editor) panes.right.view.dispatch({ effects: panes.right.access.reconfigure(EditorState.readOnly.of(true)) });
    afterSynchronized(() => post('flushed', { request: message.request }), error => {
      if (editor) panes.right.view.dispatch({ effects: panes.right.access.reconfigure(EditorState.readOnly.of(false)) });
      post('flushed', { request: message.request, error });
    }); return;
  }
  if (message?.type === 'requestSource') { openSource(); return; }
  if (message?.type === 'requestSave') { save(); return; }
  if (message?.session === editor?.session && editor) {
    if (message.type === 'editorUpdates') {
      const state = panes.right.view.state; const skip = getSyncedVersion(state) - message.version;
      if (skip < 0) { showEditError('文档更新顺序异常'); return; }
      const updates = message.updates.slice(skip).map(update => ({ ...update, changes: ChangeSet.fromJSON(update.changes) }));
      if (updates.length) panes.right.view.dispatch(receiveUpdates(state, updates));
      version.right.dirty = message.dirty; controls(); return;
    }
    if (message.type === 'editorAck' && message.request === inFlight) {
      inFlight = 0; if (message.error) showEditError(message.error); else sendEdits(); controls(); return;
    }
    if (message.type === 'editorDirty') { version.right.dirty = message.dirty; controls(); return; }
  }
  if (message?.type === 'tokens' && revision === message.revision && panes[message.side]?.view) {
    const pane = panes[message.side]; if (pane.view.state.doc.toString() !== normalized(version[message.side].text)) return;
    pane.tokens = message;
    pane.colors.textContent = message.colors.map((color, index) => /^#[0-9a-f]{6,8}$/i.test(color) ? `.tm-${message.side}-${index} { color: ${color}; }` : '').join('\n');
    pane.view.dispatch({ effects: presentation.of(null) }); return;
  }
  if (message?.type === 'selection' && revision === message.revision) { showInclusion(message.inclusion); return; }
  if (!['diff', 'error'].includes(message?.type)) return;
  revision = message.revision; names.forEach(name => { panes[name].tokens = undefined; });
  if (message.type === 'error') {
    if (pendingEdits().length) { showEditError(message.message); return; }
    version = undefined; editor = undefined; showInclusion(undefined);
    names.forEach(name => byId(`label-${name}`).replaceChildren()); notice(message.message); return;
  }
  if (pendingEdits().length && editor?.session !== message.editor?.session) {
    showEditError('源文件的编辑状态已经改变，请先保留右侧尚未同步的内容'); return;
  }
  const reset = version?.identity !== message.identity; const resetEditor = reset || editor?.session !== message.editor?.session;
  version = message; editor = message.editor;
  if (resetEditor) { inFlight = 0; editError = ''; byId('edit-status').hidden = true; }
  document.body.classList.toggle('working-diff', message.mode === 'working');
  byId('spaces').options[1].textContent = message.mode === 'working' ? '隐藏纯空白片段' : '忽略行首尾空白';
  if (!version.left.binary && !version.right.binary) { installEditor('left', version.left.text, reset); installEditor('right', version.right.text, resetEditor); }
  showInclusion(message.inclusion); rebuild(reset);
});
controls(); post('ready');
