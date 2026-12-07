(() => {
  'use strict';
  const { app, element, button, checkbox, send, on, ready } = window.ideaKit;
  let state = { plans: [], busy: false };
  let active = null;
  /* IDEA "Push tags": the repositories whose every tag is pushed along; VS Code's git.allowForcePush decides
   * whether a rejected branch can be forced. */
  const tagsByRepo = new Set();
  let allowForce = false;
  app.innerHTML = '<main class="push-layout"><header class="toolbar"><strong>推送提交</strong><span class="toolbar-spacer"></span><button id="push-refresh" class="tool-button" data-tip="刷新待推送提交" aria-label="刷新待推送提交"><span class="codicon codicon-refresh"></span></button></header><p class="push-hint">检查本地分支、远端目标和待推送提交。提交列表基于最近获取的远端引用。</p><div class="push-content"><section id="push-repos"></section><aside id="push-detail">选择一条提交查看文件与差异</aside></div><footer class="push-footer"><span id="push-summary"></span><button id="push-submit" class="primary">推送</button></footer></main>';
  const byId = id => document.getElementById(id);
  window.ideaTip.actionable(byId('push-refresh'));
  byId('push-submit').onclick = () => send('push', { tags: [...tagsByRepo] });
  byId('push-refresh').onclick = () => send('refresh');
  function render() {
    const repos = byId('push-repos'); repos.replaceChildren();
    for (const plan of state.plans) {
      const section = element('section', 'push-repository');
      const heading = element('div', 'push-repo-heading');
      heading.append(checkbox(plan.selected, false, selected => { plan.selected = selected; send('pushSelect', { repoId: plan.repoId, selected }); update(); }, state.busy || plan.done),
        element('strong', '', plan.repoName),
        element('span', 'push-source', plan.through ? `${plan.branch.name} · 截至 ${plan.through.slice(0, 8)}` : plan.branch.name),
        element('span', '', '→'));
      const remote = element('select');
      for (const value of plan.remotes) remote.add(new Option(value, value));
      remote.value = plan.target.remote;
      const branch = element('input'); branch.value = plan.target.destination.slice(11); branch.setAttribute('aria-label', '远端分支');
      const tracking = checkbox(plan.target.setUpstream, false, () => target());
      const trackLabel = element('label', 'push-tracking'); trackLabel.append(tracking, document.createTextNode('设为上游'));
      const tags = checkbox(tagsByRepo.has(plan.repoId), false, () => {
        if (tags.checked) tagsByRepo.add(plan.repoId); else tagsByRepo.delete(plan.repoId);
      });
      const tagsLabel = element('label', 'push-tracking'); tagsLabel.dataset.tip = '推送这个仓库的全部标签';
      tagsLabel.append(tags, document.createTextNode('推送标签'));
      const target = () => send('pushTarget', { repoId: plan.repoId, remote: remote.value, branch: branch.value, setUpstream: tracking.checked });
      remote.onchange = branch.onchange = target;
      branch.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); target(); } };
      remote.disabled = branch.disabled = tracking.disabled = tags.disabled = state.busy || !!plan.done;
      heading.append(remote, branch);
      if (!plan.through) heading.append(trackLabel, tagsLabel);
      section.append(heading);
      if (plan.done) section.append(element('div', 'push-success', '已推送'));
      else {
        if (plan.error) {
          section.append(element('pre', 'push-error', plan.error));
          if (plan.rejected && !plan.through) {
            const retry = element('div', 'push-retry');
            if (plan.branch.current) {
              for (const [mode, label] of [['merge', '合并远端后重试'], ['rebase', '变基到远端后重试']]) {
                const node = button(label, '', () => send('retry', { repoId: plan.repoId, mode }), 'secondary'); node.disabled = state.busy; retry.append(node);
              }
            }
            if (allowForce) {
              const force = button('强制推送', '远端仍是上次获取时的提交时，用本地分支覆盖它', () => send('forcePush', { repoId: plan.repoId, tags: [...tagsByRepo] }), 'secondary push-force');
              force.disabled = state.busy; retry.append(force);
            }
            section.append(retry);
          }
        }
        section.append(element('div', 'push-count', `${plan.commits.length}${plan.hasMore ? '+' : ''} 个待推送提交`));
        for (const commit of plan.commits) {
          const row = button('', `${commit.author}\n${commit.hash}${commit.description ? `\n\n${commit.description}` : ''}`, () => {
            active = { repoId: plan.repoId, key: commit.key }; send('pushCommit', active);
          }, 'push-commit');
          row.append(element('code', 'muted', commit.hash.slice(0, 8)), element('span', '', commit.message), element('span', 'muted', commit.author));
          section.append(row);
        }
        if (plan.hasMore) section.append(button('加载更多提交', '', () => send('more'), 'secondary'));
      }
      repos.append(section);
    }
    update();
  }
  function update() {
    const plans = state.plans.filter(plan => plan.selected && !plan.done);
    byId('push-summary').textContent = state.busy ? '正在处理…' : `将推送 ${plans.length} 个仓库`;
    byId('push-submit').disabled = state.busy || !plans.length;
    byId('push-refresh').disabled = state.busy;
  }
  on('pushState', message => { state = message; allowForce = message.force !== false; render(); });
  on('pushDetail', message => {
    if (active?.repoId !== message.repoId || active?.key !== message.commit.key) return;
    const target = byId('push-detail'); target.replaceChildren(element('strong', '', message.commit.message));
    for (const file of message.detail.files) target.append(button(`${file.status}  ${file.path}`, '显示差异', () =>
      send('pushFile', { repoId: message.repoId, key: message.commit.key, fileId: file.id }), 'history-file'));
  });
  ready();
})();
