const repos = [
  { id: 'server', name: 'taskflow-server', branch: 'feature/weekly-report' },
  { id: 'web', name: 'taskflow-web', branch: 'test' }
];
const commits = [];
const start = new Date();
start.setHours(15, 52, 0, 0);
start.setDate(start.getDate() - 1);
function commit(repoId, hash, parents, author, message, refs = '') {
  commits.push({ key: JSON.stringify([repoId, hash]), repoId, repoName: repos.find(repo => repo.id === repoId).name,
    hash, parents, merge: parents.length > 1, author, message, refs, time: Math.floor(start.getTime() / 1000) - commits.length * 360 });
}
commit('server', 'e04aaef1', ['c207dcb1', '7a64f1de'], 'Alex', "Merge branch 'feature/weekly-report' into test", 'refs/heads/test, refs/remotes/origin/test');
commit('web', 'e135bb02', ['daf101ed', '6f2e00ac'], 'Priya', 'Merge weekly-report into test', 'HEAD -> refs/heads/test, refs/remotes/origin/test');
commit('server', '7a64f1de', ['41d77c90'], 'Fanbeauty', 'feat: 在周报人员排行中显示生图张数和平均积分', 'HEAD -> refs/heads/feature/weekly-report');
commit('web', '6f2e00ac', ['f59a60a1'], 'Priya', 'feat: 在周报视图展示成员排名', 'refs/remotes/origin/feature/report-ui');
commit('server', 'c207dcb1', ['884bb102', '73b111aa'], 'Chao', "Merge remote-tracking branch 'origin/master' into test");
commit('server', '41d77c90', ['73b111aa'], 'Fanbeauty', 'feat: 提供人员生图与积分统计接口', 'refs/remotes/origin/feature/weekly-report');
commit('web', 'daf101ed', ['f59a60a1'], 'Alex', 'fix: 保留上一次选择的时间范围');
commit('server', '884bb102', ['211cae54'], 'Chao', 'fix: 兼容空的周报数据');
commit('server', '73b111aa', ['211cae54'], 'Alex', 'feat: 汇总周报任务数据', 'refs/heads/master, refs/remotes/origin/master');
commit('web', 'f59a60a1', ['71d310a2'], 'Sam', 'refactor: 拆分统计表组件', 'refs/heads/master, refs/remotes/origin/master');
commit('server', '211cae54', ['d84c3c21'], 'Sam', 'docs: 增加数据口径说明', 'tag: refs/tags/v1.4.0');
commit('web', '71d310a2', [], 'Priya', 'feat: 新增周报面板');
commit('server', 'd84c3c21', [], 'Chao', 'chore: 初始化服务');

const branches = repos.flatMap(repo => [...new Set(['master', 'test', 'bug-fix/export', 'feature/weekly-report', 'feature/report-ui', 'feature/task-export', 'release'])].map(name => ({
  name, ref: `refs/heads/${name}`, current: repo.branch === name, kind: 'local', repoId: repo.id, repoName: repo.name,
  upstream: { ref: `refs/remotes/origin/${name}`, remote: 'origin', gone: false, behind: name === 'test' && repo.id === 'server' ? 4 : 0,
    ahead: name === 'feature/weekly-report' && repo.id === 'server' ? 1 : 0 }
})).concat([{ name: 'origin/test', ref: 'refs/remotes/origin/test', kind: 'remote', repoId: repo.id, repoName: repo.name }]));
const files = [
  ['src/main/java/report/config/RpcConfiguration.java', 'M'], ['src/main/java/report/dao/ReportDao.java', 'A'],
  ['src/main/java/report/service/weekly/WeeklyReportService.java', 'M'], ['src/main/java/report/service/weekly/impl/WeeklyReportServiceImpl.java', 'M'],
  ['src/main/resources/mapper/ReportMapper.xml', 'M'], ['pom.xml', 'M']
].map(([path, status]) => ({ id: path, path, status }));
const historyData = { type: 'history', repos, commits, branches, repoId: '', ref: 'refs/heads/test', path: '', favorites: [], authors: [...new Set(commits.map(commit => commit.author))], operations: [], operationBusy: false };
const deliver = data => window.dispatchEvent(new MessageEvent('message', { data }));
let state = {};
window.acquireVsCodeApi = () => ({ getState: () => state, setState: value => { state = value; }, postMessage(message) {
  if (message.type === 'ready') {
    deliver(historyData);
    document.querySelectorAll('#log-rows tr')[2].click();
    if (document.body.dataset.menu) {
      const branch = document.querySelector('.branch-node[data-ref="refs/heads/test"]');
      const bounds = branch.getBoundingClientRect();
      branch.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: bounds.left + 55, clientY: bounds.bottom }));
    }
  }
  if (message.type === 'selectCommit') {
    const selected = commits.find(item => item.key === message.key);
    deliver({ type: 'detail', detail: { key: selected.key, message: selected.message, files } });
  }
  if (message.type === 'historyScope') deliver({ ...historyData, ref: message.ref, repoId: message.repoId,
    commits: commits.filter(commit => !message.repoId || commit.repoId === message.repoId),
    branches: branches.filter(branch => !message.repoId || branch.repoId === message.repoId) });
} });
