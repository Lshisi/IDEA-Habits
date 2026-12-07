(() => {
  'use strict';
  const { app, element, button, send, on, ready, mac } = window.ideaKit;
  const editor = element('textarea', 'git-editor-text');
  editor.spellcheck = false;
  editor.setAttribute('aria-label', 'Git 编辑内容');
  editor.disabled = true;
  const save = button('保存', '', () => send('save', { text: editor.value }), 'primary');
  save.disabled = true;
  const cancel = button('取消', '', () => send('cancel'), 'secondary');
  const hint = element('p', 'git-editor-hint');
  hint.hidden = true;
  const footer = element('footer', 'git-editor-actions');
  footer.append(cancel, save);
  app.classList.add('git-editor');
  app.append(hint, editor, footer);
  on('edit', message => {
    editor.value = message.text;
    editor.setAttribute('aria-label', message.kind === 'todo' ? '交互式变基指令' : '提交说明');
    save.textContent = message.kind === 'todo' ? '开始变基' : '保存说明';
    hint.textContent = '每行一条提交，从上到下依次应用：reword 改写说明，squash、fixup 并入上一条，drop 删除；调整顺序只需移动整行。';
    hint.hidden = message.kind !== 'todo';
    editor.disabled = false;
    save.disabled = !editor.value.trim();
    editor.focus();
    editor.setSelectionRange(0, 0);
  });
  editor.addEventListener('input', () => { save.disabled = !editor.value.trim(); });
  editor.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (mac ? event.metaKey : event.ctrlKey)) {
      event.preventDefault();
      save.click();
    }
  });
  ready();
})();
