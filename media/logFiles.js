(() => {
  'use strict';
  const { element, button, ideaIcon, fileIcon, statusClass } = window.ideaKit;
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  /* `activate` previews the file's diff; `menu(file, event)` opens the context menu on the row. Folders start
   * closed when the list covers a whole repository (`expanded` is false). */
  function tree(files, selected, activate, menu, expanded = true) {
    const root = { folders: new Map(), files: [], count: files.length };
    for (const file of files) {
      const parts = file.path.split('/');
      const name = parts.pop();
      let parent = root;
      for (const part of parts) {
        if (!parent.folders.has(part)) parent.folders.set(part, { folders: new Map(), files: [], count: 0 });
        parent = parent.folders.get(part);
        parent.count++;
      }
      parent.files.push({ name, file });
    }
    function render(folder) {
      const level = element('div', 'files-level');
      for (let [name, child] of [...folder.folders].sort(([left], [right]) => order.compare(left, right))) {
        while (child.folders.size === 1 && !child.files.length) {
          const [part, only] = child.folders.entries().next().value;
          name += '/' + part;
          child = only;
        }
        const group = element('details', 'file-group');
        group.open = expanded;
        const summary = element('summary');
        summary.append(ideaIcon('right'), ideaIcon('folder'), element('span', 'folder-name', name),
          element('span', 'folder-count', `${child.count} 个文件`));
        summary.dataset.tip = name;
        group.append(summary, render(child));
        level.append(group);
      }
      for (const { file, name } of folder.files.sort((left, right) => order.compare(left.name, right.name))) {
        const choose = () => {
          const list = level.closest('.detail-files');
          list.querySelector('.chosen')?.classList.remove('chosen');
          row.classList.add('chosen');
        };
        const row = button('', file.oldPath ? `${file.oldPath} → ${file.path}` : file.path, () => { choose(); activate(file.id); },
          'history-file' + (file.id === selected ? ' chosen' : ''));
        row.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); choose(); menu?.(file, event); });
        row.append(fileIcon(file.path), element('span', `history-file-path ${file.status ? statusClass(file.status) : ''}`, name));
        level.append(row);
      }
      return level;
    }
    return files.length ? render(root) : element('div', 'detail-empty', '没有文件改动');
  }
  window.ideaLogFiles = { tree };
})();
