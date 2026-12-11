import { Compartment, EditorState, StateEffect, Transaction } from '@codemirror/state';
import { Decoration, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightSpecialChars, keymap,
  rectangularSelection, ViewPlugin, WidgetType } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { normalized } from '../src/lineChanges';
import { autoMerge, baseLines, buildMerge, sideLines, tryAutoResolve } from '../src/mergeModel';

const vscode = acquireVsCodeApi();
const byId = id => document.getElementById(id);
const app = byId('app');
const nonce = app.dataset.nonce;
const applyKey = navigator.userAgentData.platform === 'macOS' ? '⌘↵' : 'Ctrl+Enter';
const names = ['left', 'center', 'right'];
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const post = (type, extra = {}) => vscode.postMessage({ type, ...extra });

/* IDEA's merge window: Yours | Merge Result | Theirs. The result starts as the base with every non-conflicting
 * change applied; each conflict keeps the base lines until one of its sides is accepted, appended or ignored. */
app.innerHTML = `<header class="merge-tools" aria-label="合并工具栏">
  <button id="previous" class="tool-button" data-tip="上一处更改" data-tip-key="⇧F7" aria-label="上一处更改"><span class="codicon codicon-arrow-up"></span></button>
  <button id="next" class="tool-button" data-tip="下一处更改" data-tip-key="F7" aria-label="下一处更改"><span class="codicon codicon-arrow-down"></span></button>
  <span class="toolbar-separator"></span>
  <button id="apply-nonconflicts" class="tool-button" data-tip="应用无冲突的更改" aria-label="应用无冲突的更改"><span class="codicon codicon-checklist"></span></button>
  <button id="resolve" class="tool-button" data-tip="自动解决冲突" aria-label="自动解决冲突"><span class="codicon codicon-sparkle"></span></button>
  <button id="revert" class="tool-button" data-tip="还原已解决的更改" aria-label="还原已解决的更改"><span class="codicon codicon-discard"></span></button>
  <span class="toolbar-spacer"></span><output id="status"></output></header>
  <div class="merge-labels"><div id="label-left"></div><div id="label-center"></div><div id="label-right"></div></div>
  <div class="merge-body" id="body">
    <div class="merge-pane"><div class="numbers" id="numbers-left"><div></div></div><div class="diff-editor merge-editor" id="editor-left"></div></div>
    <div class="merge-divider"></div>
    <div class="merge-pane center"><div class="numbers" id="numbers-center"><div></div></div><div class="diff-editor merge-editor" id="editor-center"></div></div>
    <div class="merge-divider"></div>
    <div class="merge-pane"><div class="numbers" id="numbers-right"><div></div></div><div class="diff-editor merge-editor" id="editor-right"></div></div>
    <div id="overview" role="group" aria-label="整份文件的更改"></div>
  </div>
  <div class="merge-notice" id="notice" role="status">正在读取版本…</div>
  <footer class="merge-footer">
    <div class="merge-footer-side"><button id="accept-left" class="secondary">接受左侧</button><button id="accept-right" class="secondary">接受右侧</button></div>
    <div class="merge-footer-main"><button id="cancel" class="secondary">取消</button><button id="apply" class="primary" aria-keyshortcuts="${applyKey}">应用</button></div>
  </footer>
  <div class="merge-dialog" id="dialog" hidden><div class="merge-dialog-box" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
    <h3 id="dialog-title"></h3><p id="dialog-text"></p>
    <div class="merge-dialog-actions"><button id="dialog-cancel" class="secondary"></button><button id="dialog-confirm" class="primary"></button></div>
  </div></div>`;

const presentation = StateEffect.define();
const panes = Object.fromEntries(names.map(name => [name, {
  host: byId(`editor-${name}`), numbers: byId(`numbers-${name}`).firstElementChild, access: new Compartment(),
  view: undefined, scroll: undefined, changes: [], starts: new Map(), from: undefined, to: undefined, length: 0, expected: null
}]));
let model;
let runtime = [];
let result;
let current = -1;
let lineHeight = 22;
let frame = 0;
let baseline = '';
let modified = false;
let loading = false;
let applying;
let pendingOut;
let dialogAction;
let sending = false;

function lineAt(doc, position) { return position >= doc.length ? doc.lines : doc.lineAt(position).number - 1; }

/* The position where a 0-based line index starts; an index at the end of the document is its end. */
function positionOf(doc, index) { return index >= doc.lines ? doc.length : doc.line(index + 1).from; }

function rangeOf(name, state) { return name === 'center' ? state.out : state.change[name]; }

function changeClass(name, state) {
  if (name !== 'center') return `merge-changed ${name}`;
  if (state.resolved) return 'merge-changed resolved';
  return state.change.type === 'conflict' ? 'merge-changed conflict' : `merge-changed ${state.change.type}`;
}

function rebuildIndexes() {
  for (const name of names) {
    const pane = panes[name];
    pane.length = pane.view ? pane.view.state.doc.lines : 0;
    pane.changes = [];
    pane.starts = new Map();
    pane.from = undefined;
    for (const state of runtime) {
      const active = name === 'left' ? state.change.type !== 'right' : name === 'right' ? state.change.type !== 'left' : true;
      if (!active) continue;
      const range = rangeOf(name, state);
      pane.starts.set(range[0], state);
      for (let line = range[0]; line < range[1]; line++) pane.changes[line] = state;
    }
  }
}

function canAuto(state) {
  if (state.modified) return false;
  if (state.auto === undefined) state.auto = state.change.type === 'conflict' ? tryAutoResolve(model, state.change) : undefined;
  return !!state.auto;
}

/* IDEA puts the accept, ignore and magic-wand actions in the merge result's gutter; a widget at the first line
 * of each change keeps them aligned with the text and out of the line numbers. */
class ActionsWidget extends WidgetType {
  constructor(state) {
    super();
    this.state = state;
    this.key = `${state.resolved}:${state.leftDone}:${state.rightDone}:${state.content}:${state.modified}`;
  }

  eq(other) { return other.state === this.state && other.key === this.key; }

  ignoreEvent() { return true; }

  toDOM() {
    const state = this.state;
    const span = element('span', 'merge-actions');
    const button = (icon, tip, handler, className) => {
      const node = element('button', `merge-action ${className}`);
      node.type = 'button';
      node.dataset.tip = tip;
      node.setAttribute('aria-label', tip);
      node.append(element('span', `codicon ${icon}`));
      node.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); handler(event); });
      return node;
    };
    if (state.resolved) {
      if (state.content === 'merged') span.append(button('codicon-discard', '还原此处的解决结果', () => resetChange(state), 'reset'));
    } else if (state.change.type === 'conflict') {
      const append = state.leftDone || state.rightDone;
      if (!state.leftDone) {
        span.append(button(append ? 'codicon-arrow-down' : 'codicon-arrow-left',
          append ? '追加左侧更改' : '接受左侧更改（按住 Ctrl 点击并解决）',
          event => acceptSide(state, 'left', event.metaKey || event.ctrlKey), 'left'));
      }
      if (!state.rightDone) {
        span.append(button(append ? 'codicon-arrow-down' : 'codicon-arrow-right',
          append ? '追加右侧更改' : '接受右侧更改（按住 Ctrl 点击并解决）',
          event => acceptSide(state, 'right', event.metaKey || event.ctrlKey), 'right'));
      }
      if (canAuto(state)) span.append(button('codicon-sparkle', '自动解决此处', () => autoResolveChange(state), 'auto'));
      span.append(button('codicon-close', '忽略两侧，保留基础版本', () => ignoreChange(state), 'ignore'));
    } else {
      const side = state.change.type;
      span.append(button(side === 'left' ? 'codicon-arrow-left' : 'codicon-arrow-right',
        side === 'left' ? '应用左侧更改' : '应用右侧更改', () => acceptSide(state, side), side));
    }
    return span;
  }
}

function decorations(name, view) {
  if (!model) return Decoration.none;
  const pane = panes[name];
  const ranges = [];
  for (const visible of view.visibleRanges) {
    let line = view.state.doc.lineAt(visible.from);
    while (line.from <= visible.to) {
      const index = line.number - 1;
      const state = pane.changes[index];
      if (state) {
        ranges.push(Decoration.line({ class: changeClass(name, state) }).range(line.from));
      }
      const starting = name === 'center' ? pane.starts.get(index) : undefined;
      if (starting && (!starting.resolved || starting.content === 'merged')) {
        ranges.push(Decoration.widget({ widget: new ActionsWidget(starting), side: -1 }).range(line.from));
      }
      if (line.number === view.state.doc.lines) break;
      line = view.state.doc.line(line.number + 1);
    }
  }
  return Decoration.set(ranges, true);
}

function editorExtensions(name) {
  const editable = name === 'center';
  return [
    EditorView.cspNonce.of(nonce),
    panes[name].access.of(EditorState.readOnly.of(!editable)),
    EditorState.tabSize.of(4),
    indentUnit.of('    '),
    drawSelection(), dropCursor(), rectangularSelection(), highlightActiveLine(), highlightSpecialChars(),
    search({ top: false }), highlightSelectionMatches(),
    keymap.of([
      ...(editable ? [
        { key: 'Mod-s', run: () => { apply(); return true; } },
        { key: 'Mod-Enter', run: () => { apply(); return true; } }
      ] : []),
      ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab
    ]),
    EditorView.contentAttributes.of({
      'aria-label': editable ? '合并结果，可编辑' : name === 'left' ? '左侧版本，只读' : '右侧版本，只读',
      'aria-readonly': String(!editable)
    }),
    ...(editable ? [history()] : []),
    ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = decorations(name, view); }
      update(update) {
        if (update.docChanged || update.viewportChanged ||
            update.transactions.some(transaction => transaction.effects.some(effect => effect.is(presentation)))) {
          this.decorations = decorations(name, update.view);
        }
      }
    }, { decorations: value => value.decorations }),
    EditorView.updateListener.of(update => {
      if (name === 'center') {
        if (update.docChanged) {
          if (loading) return;
          if (!applying) modified = true;
          mapRanges(update);
          queueRefresh();
        }
        if (update.selectionSet || update.focusChanged) schedule();
      }
      if (update.geometryChanged) schedule();
    })
  ];
}

function installEditor(name, text, reset) {
  const pane = panes[name];
  const state = EditorState.create({ doc: normalized(text), extensions: editorExtensions(name) });
  if (!pane.view) {
    pane.view = new EditorView({ state, parent: pane.host });
    pane.scroll = pane.view.scrollDOM;
    pane.scroll.addEventListener('scroll', () => {
      if (!model) return;
      const expected = pane.expected;
      pane.expected = null;
      if (!(expected && expected[0] === pane.scroll.scrollTop && expected[1] === pane.scroll.scrollLeft)) syncFrom(name);
      schedule();
    });
  } else if (reset) pane.view.setState(state);
  else if (name !== 'center' && pane.view.state.doc.toString() !== normalized(text)) {
    pane.view.dispatch({ changes: { from: 0, to: pane.view.state.doc.length, insert: normalized(text) },
      annotations: Transaction.addToHistory.of(false) });
  }
}

function renderNumbers(name) {
  const pane = panes[name];
  if (!pane.view || !pane.scroll) return;
  const first = Math.floor(pane.scroll.scrollTop / lineHeight);
  const last = Math.min(pane.length, first + Math.ceil(pane.scroll.clientHeight / lineHeight) + 1);
  if (pane.from === undefined || first < pane.from || last > pane.to) {
    pane.from = Math.max(0, first - 36);
    pane.to = Math.min(pane.length, last + 36);
    const fragment = document.createDocumentFragment();
    for (let index = pane.from; index < pane.to; index++) {
      const number = element('div', 'line-number');
      const state = pane.changes[index];
      if (state) {
        number.classList.add(...changeClass(name, state).split(' '));
      }
      number.append(document.createTextNode(String(index + 1)));
      fragment.append(number);
    }
    pane.numbers.replaceChildren(fragment);
  }
  pane.numbers.style.transform = `translateY(${pane.from * lineHeight - pane.scroll.scrollTop}px)`;
}

function renderOverview() {
  const markers = document.createDocumentFragment();
  const length = panes.center.length || 1;
  for (const state of runtime) {
    const [start, end] = state.out;
    const marker = element('button', `overview-marker ${state.resolved ? 'resolved' : state.change.type}`);
    marker.type = 'button';
    marker.style.setProperty('--start', `${start / length * 100}%`);
    marker.style.height = `${Math.max(0.4, (end - start) / length * 100)}%`;
    marker.dataset.tip = `${state.change.type === 'conflict' ? '冲突' : state.change.type === 'left' ? '左侧更改' : '右侧更改'}，第 ${start + 1} 行${state.resolved ? '，已解决' : ''}`;
    marker.setAttribute('aria-label', marker.dataset.tip);
    marker.addEventListener('click', () => jump(runtime.indexOf(state)));
    markers.append(marker);
  }
  byId('overview').replaceChildren(markers);
}

function scrollTo(name, top, left = panes[name].scroll.scrollLeft) {
  const pane = panes[name];
  pane.scroll.scrollTo(left, top);
  pane.expected = [pane.scroll.scrollTop, pane.scroll.scrollLeft];
}

function mapLine(from, to, line) {
  let delta = 0;
  for (const state of runtime) {
    const source = rangeOf(from, state);
    const target = rangeOf(to, state);
    if (line < source[0]) break;
    if (line < source[1]) {
      const ratio = source[1] === source[0] ? 0 : (line - source[0]) / (source[1] - source[0]);
      return target[0] + ratio * (target[1] - target[0]);
    }
    delta = target[1] - source[1];
  }
  return line + delta;
}

function syncFrom(name) {
  const pane = panes[name];
  const line = pane.scroll.scrollTop / lineHeight;
  for (const other of names) {
    if (other === name) continue;
    scrollTo(other, mapLine(name, other, line) * lineHeight, pane.scroll.scrollLeft);
  }
}

function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; if (model) names.forEach(renderNumbers); });
}

function queueRefresh() {
  queueMicrotask(refresh);
}

function refresh() {
  if (!model || !result) return;
  rebuildIndexes();
  const unresolved = runtime.filter(state => !state.resolved);
  const conflicts = unresolved.filter(state => state.change.type === 'conflict').length;
  const status = byId('status');
  status.classList.remove('error');
  if (!sending) status.textContent = unresolved.length ? `${unresolved.length} 处更改，${conflicts} 个冲突。` : '所有更改已处理';
  status.classList.toggle('all-resolved', !unresolved.length);
  byId('apply').textContent = unresolved.length ? '应用并标记已解决' : '应用';
  if (!sending) byId('apply').disabled = false;
  byId('apply-nonconflicts').disabled = !runtime.some(state => !state.resolved && state.change.type !== 'conflict');
  byId('resolve').disabled = !runtime.some(state => !state.resolved && (state.change.type !== 'conflict' || canAuto(state)));
  byId('revert').disabled = !runtime.some(state => state.resolved);
  byId('previous').disabled = !runtime.length || current <= 0;
  byId('next').disabled = !runtime.length || current >= runtime.length - 1;
  modified = result.state.doc.toString() !== baseline;
  renderOverview();
  names.forEach(renderNumbers);
  for (const name of names) panes[name].view?.dispatch({ effects: presentation.of(null) });
}

function mapRanges(update) {
  const oldDoc = update.startState.doc;
  const newDoc = update.state.doc;
  for (const state of runtime) {
    if (state === applying) {
      state.out = pendingOut;
      continue;
    }
    const from = positionOf(oldDoc, state.out[0]);
    const to = positionOf(oldDoc, state.out[1]);
    if (!applying && update.changes.touchesRange(from, to)) state.modified = true;
    state.out = [lineAt(newDoc, update.changes.mapPos(from, 1)), lineAt(newDoc, update.changes.mapPos(to, -1))];
  }
}

function replaceOut(state, lines) {
  const doc = result.state.doc;
  const from = positionOf(doc, state.out[0]);
  const to = positionOf(doc, state.out[1]);
  const start = state.out[0];
  applying = state;
  pendingOut = [start, start + lines.length];
  result.dispatch({ changes: { from, to, insert: lines.join('') }, annotations: Transaction.addToHistory.of(true),
    userEvent: 'ideaHabits.merge' });
  applying = undefined;
  state.out = pendingOut;
}

function appendOut(state, lines) {
  const doc = result.state.doc;
  const at = positionOf(doc, state.out[1]);
  const newline = at === doc.length && doc.length > 0 && doc.toString()[doc.length - 1] !== '\n';
  applying = state;
  pendingOut = [state.out[0], state.out[1] + lines.length + (newline ? 1 : 0)];
  result.dispatch({ changes: { from: at, to: at, insert: (newline ? '\n' : '') + lines.join('') },
    annotations: Transaction.addToHistory.of(true), userEvent: 'ideaHabits.merge' });
  applying = undefined;
  state.out = pendingOut;
}

function acceptSide(state, side, resolveNow = false) {
  if (state.resolved) return;
  const change = state.change;
  const other = side === 'left' ? 'right' : 'left';
  if (side === 'left' ? state.leftDone : state.rightDone) return;
  if (change.type !== 'conflict') {
    replaceOut(state, sideLines(model, change, side));
    state.leftDone = state.rightDone = true;
    state.resolved = true;
    state.content = side;
  } else if (state[other + 'Done']) {
    appendOut(state, sideLines(model, change, side));
    state[side + 'Done'] = true;
    state.resolved = true;
    state.content = 'merged';
  } else {
    replaceOut(state, sideLines(model, change, side));
    state[side + 'Done'] = true;
    state.content = side;
    const otherRange = other === 'left' ? change.left : change.right;
    if (resolveNow || otherRange[0] === otherRange[1]) {
      state[other + 'Done'] = true;
      state.resolved = true;
    }
  }
  refresh();
}

function ignoreChange(state) {
  if (state.resolved) return;
  if (state.change.type !== 'conflict') {
    acceptSide(state, state.change.type);
    return;
  }
  state.leftDone = state.rightDone = true;
  state.resolved = true;
  refresh();
}

function autoResolveChange(state) {
  if (state.resolved) return;
  const merged = state.auto ?? tryAutoResolve(model, state.change);
  if (!merged) return;
  replaceOut(state, merged);
  state.leftDone = state.rightDone = true;
  state.resolved = true;
  state.content = 'merged';
  refresh();
}

function resetChange(state) {
  if (!state.resolved) return;
  replaceOut(state, baseLines(model, state.change));
  state.leftDone = state.rightDone = false;
  state.resolved = false;
  state.content = 'base';
  state.modified = false;
  refresh();
}

function applyNonConflicts() {
  for (const state of [...runtime].reverse()) {
    if (!state.resolved && state.change.type !== 'conflict') acceptSide(state, state.change.type);
  }
}

function resolveAll() {
  for (const state of [...runtime].reverse()) {
    if (state.resolved) continue;
    if (state.change.type !== 'conflict') {
      acceptSide(state, state.change.type);
      continue;
    }
    const merged = state.auto ?? tryAutoResolve(model, state.change);
    if (!merged) continue;
    replaceOut(state, merged);
    state.leftDone = state.rightDone = true;
    state.resolved = true;
    state.content = 'merged';
  }
  refresh();
}

function revertAll() {
  for (const state of [...runtime].reverse()) if (state.resolved) resetChange(state);
  refresh();
}

function jump(index) {
  if (!runtime.length) return;
  current = Math.max(0, Math.min(index, runtime.length - 1));
  const state = runtime[current];
  for (const name of names) {
    const pane = panes[name];
    if (!pane.scroll) continue;
    const line = rangeOf(name, state)[0];
    scrollTo(name, Math.max(0, line * lineHeight - pane.scroll.clientHeight / 3));
  }
  const doc = result.state.doc;
  const line = doc.line(Math.min(doc.lines, state.out[0] + 1));
  result.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
  refresh();
  schedule();
}

function showDialog({ title, text, confirm, cancel, action, danger = false }) {
  dialogAction = action;
  byId('dialog-title').textContent = title;
  byId('dialog-text').textContent = text;
  byId('dialog-confirm').textContent = confirm;
  byId('dialog-confirm').classList.toggle('danger', danger);
  byId('dialog-cancel').textContent = cancel;
  byId('dialog').hidden = false;
  byId('dialog-cancel').focus();
}

function hideDialog() {
  byId('dialog').hidden = true;
  dialogAction = undefined;
}

function apply() {
  if (!result || sending) return;
  const unresolved = runtime.filter(state => !state.resolved);
  if (!unresolved.length) {
    postApply();
    return;
  }
  const conflicts = unresolved.filter(state => state.change.type === 'conflict').length;
  showDialog({
    title: '应用更改',
    text: `还有 ${unresolved.length} 处更改未处理${conflicts ? `，其中 ${conflicts} 个冲突` : ''}。仍要保存并标记为已解决吗？`,
    confirm: '应用并标记已解决', cancel: '继续合并', action: postApply
  });
}

function postApply() {
  hideDialog();
  sending = true;
  byId('apply').disabled = true;
  byId('status').textContent = '正在应用合并结果…';
  post('apply', { content: result.state.doc.toString() });
}

function acceptWhole(side) {
  if (sending) return;
  const label = side === 'left' ? '左侧' : '右侧';
  const go = () => { hideDialog(); post('accept', { side }); };
  if (!modified) {
    go();
    return;
  }
  showDialog({
    title: `接受${label}版本`,
    text: `合并结果中的修改将被丢弃，文件将使用${label}版本。`,
    confirm: `接受${label}版本`, cancel: '取消', action: go
  });
}

function cancel() {
  if (sending) return;
  const go = () => { hideDialog(); post('cancel'); };
  if (!modified) {
    go();
    return;
  }
  showDialog({ title: '退出合并', text: '退出而不应用更改？', confirm: '退出', cancel: '取消', action: go, danger: true });
}

function notice(text) {
  model = undefined;
  runtime = [];
  byId('body').hidden = true;
  byId('notice').hidden = false;
  byId('notice').textContent = text;
  byId('status').textContent = '';
  byId('apply').disabled = true;
  byId('apply-nonconflicts').disabled = byId('resolve').disabled = byId('revert').disabled = true;
  byId('previous').disabled = byId('next').disabled = true;
}

function labels(message) {
  const left = byId('label-left');
  const center = byId('label-center');
  const right = byId('label-right');
  left.replaceChildren(element('span', '', message.left.label), element('span', 'merge-path', message.file));
  center.replaceChildren(element('span', '', '合并结果'), element('span', 'merge-path', message.file));
  right.replaceChildren(element('span', '', message.right.label), element('span', 'merge-path', message.file));
  left.dataset.tip = message.left.label;
  right.dataset.tip = message.right.label;
}

function load(message) {
  sending = false;
  labels(message);
  byId('notice').hidden = true;
  byId('body').hidden = false;
  if (message.binary) {
    notice('二进制文件，无法显示三路合并。请使用下方的“接受左侧”或“接受右侧”。');
    return;
  }
  try {
    model = buildMerge(message.base.text, message.left.text, message.right.text);
    const auto = autoMerge(model, false);
    runtime = model.changes.map((change, index) => {
      const merged = auto.changes[index];
      const conflict = change.type === 'conflict';
      return {
        change, out: merged.out, resolved: merged.resolved, content: merged.content,
        leftDone: !conflict || merged.resolved, rightDone: !conflict || merged.resolved, auto: undefined, modified: false
      };
    });
    baseline = auto.lines.join('');
    current = -1;
    loading = true;
    try {
      installEditor('left', message.left.text, true);
      installEditor('center', baseline, true);
      installEditor('right', message.right.text, true);
    } finally {
      loading = false;
    }
    result = panes.center.view;
    lineHeight = parseFloat(getComputedStyle(panes.center.view.contentDOM).lineHeight) || 22;
    refresh();
    if (runtime.length) {
      jump(0);
      result.focus();
    }
    else names.forEach(name => scrollTo(name, 0, 0));
  } catch (error) {
    notice(error.message);
  }
}

function showError(text) {
  sending = false;
  const status = byId('status');
  status.textContent = text;
  status.classList.add('error');
  byId('apply').disabled = false;
}

byId('previous').onclick = () => jump(current - 1);
byId('next').onclick = () => jump(current + 1);
byId('apply-nonconflicts').onclick = applyNonConflicts;
byId('resolve').onclick = resolveAll;
byId('revert').onclick = revertAll;
byId('accept-left').onclick = () => acceptWhole('left');
byId('accept-right').onclick = () => acceptWhole('right');
byId('cancel').onclick = cancel;
byId('apply').onclick = apply;
byId('dialog-confirm').onclick = () => { const action = dialogAction; hideDialog(); action?.(); };
byId('dialog-cancel').onclick = hideDialog;
byId('dialog').addEventListener('click', event => { if (event.target === byId('dialog')) hideDialog(); });
for (const id of ['previous', 'next', 'apply-nonconflicts', 'resolve', 'revert', 'accept-left', 'accept-right', 'cancel', 'apply']) {
  window.ideaTip.actionable(byId(id));
}

window.addEventListener('keydown', event => {
  if (event.key === 'F7') {
    event.preventDefault();
    jump(current + (event.shiftKey ? -1 : 1));
  } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    apply();
  } else if (event.key === 'Escape' && dialogAction) {
    event.preventDefault();
    hideDialog();
  }
});
new ResizeObserver(schedule).observe(byId('body'));
window.addEventListener('message', event => {
  const message = event.data;
  if (message?.type === 'merge') load(message);
  else if (message?.type === 'error') showError(message.message);
});
byId('apply').setAttribute('data-tip', `保存合并结果并标记为已解决（${applyKey}）`);
byId('apply').setAttribute('data-tip-key', applyKey);
post('ready');
