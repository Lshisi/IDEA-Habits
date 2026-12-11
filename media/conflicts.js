/* IDEA's Conflicts dialog: the conflicted files with their Yours/Theirs buttons, the magic wand and Accept and
 * Finish. Loaded by ui.js for body[data-view="conflicts"]; helpers come from window.ideaKit. */
(() => {
  'use strict';
  const { app, send, on, element, byId, fileIcon, splitPath } = window.ideaKit;
  let state = { repoName: '', description: '', operation: '', files: [], busy: false };
  let selected = '';
  let autoText = '';

  function render() {
    byId('description').textContent = state.description;
    byId('auto').disabled = state.busy || !state.files.length;
    byId('manual').disabled = state.busy || !state.files.length;
    byId('finish').disabled = state.busy || !!state.files.length;
    byId('close').disabled = state.busy;
    byId('auto-status').textContent = autoText;
    const table = byId('table');
    table.replaceChildren();
    for (const file of state.files) {
      const row = element('div', 'conflict-row' + (file.path === selected ? ' active' : ''));
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(file.path === selected));
      row.dataset.path = file.path;
      const { name, directory } = splitPath(file.path);
      row.append(fileIcon(file.path), element('span', 'conflict-name', name), element('span', 'conflict-dir', directory));
      const yours = element('button', 'conflict-side', '您的版本');
      yours.type = 'button';
      yours.dataset.tip = '接受您的版本并标记为已解决';
      yours.addEventListener('click', event => { event.stopPropagation(); send('accept', { path: file.path, side: 'left' }); });
      const theirs = element('button', 'conflict-side', '他们的版本');
      theirs.type = 'button';
      theirs.dataset.tip = '接受他们的版本并标记为已解决';
      theirs.addEventListener('click', event => { event.stopPropagation(); send('accept', { path: file.path, side: 'right' }); });
      row.append(yours, theirs);
      row.addEventListener('click', () => { selected = file.path; render(); });
      row.addEventListener('dblclick', () => send('merge', { path: file.path }));
      table.append(row);
    }
    byId('empty').hidden = !!state.files.length;
    table.hidden = !state.files.length;
  }

  app.innerHTML = `<main class="conflicts-layout">
    <div class="conflicts-description" id="description"></div>
    <div class="conflicts-toolbar">
      <button id="auto" class="secondary"><span class="codicon codicon-sparkle"></span> 自动解决</button>
      <button id="manual" class="secondary">手动解决…</button>
      <span class="conflicts-auto-status" id="auto-status" role="status"></span>
      <span class="toolbar-spacer"></span>
    </div>
    <div class="conflicts-table" id="table" role="listbox" aria-label="冲突文件"></div>
    <div class="conflicts-empty" id="empty" hidden><span class="codicon codicon-check"></span> 所有冲突已解决</div>
    <footer class="conflicts-footer">
      <span class="muted">双击文件打开合并窗口</span>
      <span class="toolbar-spacer"></span>
      <button id="close" class="secondary">关闭</button>
      <button id="finish" class="primary">接受并完成</button>
    </footer>
  </main>`;

  byId('auto').onclick = () => { autoText = ''; byId('auto').disabled = true; send('auto'); };
  byId('manual').onclick = () => { if (selected) send('merge', { path: selected }); };
  byId('close').onclick = () => send('close');
  byId('finish').onclick = () => send('finish');

  function move(delta) {
    if (!state.files.length) return;
    const index = state.files.findIndex(file => file.path === selected);
    selected = state.files[Math.max(0, Math.min(state.files.length - 1, index + delta))].path;
    render();
    byId('table').querySelector('.conflict-row.active')?.scrollIntoView({ block: 'nearest' });
  }

  window.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
    else if (event.key === 'Enter' && selected) { event.preventDefault(); send('merge', { path: selected }); }
  });

  on('conflicts', message => {
    state = message;
    if (!state.files.some(file => file.path === selected)) selected = state.files[0]?.path ?? '';
    render();
  });
  on('autoResult', message => {
    autoText = message.text;
    render();
  });
  send('ready');
  render();
})();
