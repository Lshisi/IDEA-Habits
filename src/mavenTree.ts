import * as vscode from 'vscode';
import * as path from 'node:path';
import { attachWebview } from './webview';
import { discover, knownGoals, pluginPrefix, PomPlugin, PomProject, PomRepository, PomWorkspace } from './pom';
import { MavenTools } from './maven';

const MAVEN_VIEW = 'ideaHabits.mavenProjects';
// Set once the scan is done: the view's `when` and the layout step read it, so a workspace without
// any pom.xml gets no Maven entry in the activity bar.
export const MAVEN_CONTEXT_KEY = 'ideaHabitsMavenProjects';
const PHASES = ['clean', 'validate', 'compile', 'test', 'package', 'verify', 'install', 'site', 'deploy'];
const CENTRAL: PomRepository = { id: 'central', url: 'https://repo.maven.apache.org/maven2' };

// IDEA's node titles follow the IDE language; phases and goals keep their Maven names.
const TITLES = {
  zh: { profiles: '概要文件', lifecycle: '生存期', plugins: '插件', repositories: '仓库' },
  en: { profiles: 'Profiles', lifecycle: 'Lifecycle', plugins: 'Plugins', repositories: 'Repositories' }
};

type Icon = 'project' | 'folderGear' | 'folderMaven' | 'gear' | 'plugin' | 'goal' | 'cloud';
type Kind = 'profiles' | 'profile' | 'project' | 'lifecycle' | 'plugins' | 'repositories' | 'phase' | 'plugin' | 'goal' | 'repository';

// What the webview draws: the whole tree travels in one message, a workspace has at most a few hundred nodes.
export interface TreeNode {
  id: string;
  kind: Kind;
  icon: Icon;
  label: string;
  description?: string;
  tooltip?: string;
  children?: TreeNode[];
  pomPath?: string;
  phase?: string;
  goal?: string;
  profile?: string;
  checked?: boolean;
  // IDEA: with "Skip Tests" on, the test phase is struck through and still runnable.
  skipped?: boolean;
}

const label = (project: PomProject) => project.name || project.artifactId;

// IDEA's Maven tool window as a webview view: toolbar, tree, strikethrough and selection are drawn
// by media/maven.js; every Maven run still goes through the commands of Maven for Java.
export class MavenView implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];
  private view?: vscode.WebviewView;
  private workspace?: PomWorkspace;
  private scanRequest = 0;
  private pushRequest = 0;

  constructor(private readonly tools: MavenTools, private readonly context: vscode.ExtensionContext,
    private readonly log: (text: string) => void) {
    const rescan = () => { void this.refresh().catch(() => undefined); };
    const pom = vscode.workspace.createFileSystemWatcher('**/pom.xml');
    this.subscriptions.push(
      vscode.commands.registerCommand(`${MAVEN_VIEW}.refresh`, () => this.refresh()),
      pom.onDidCreate(rescan),
      pom.onDidChange(rescan),
      pom.onDidDelete(rescan),
      vscode.workspace.onDidChangeWorkspaceFolders(rescan),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('maven.excludedFolders')) rescan();
      }),
      tools.onDidChange(() => void this.push())
    );
  }

  get projectCount(): number { return this.workspace?.projects.length ?? 0; }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.log(`webview resolve: maven visible=${view.visible}`);
    attachWebview(this.context, view, 'maven', data => this.receive(data));
    view.onDidChangeVisibility(() => { if (view.visible) void this.push(); }, undefined, this.subscriptions);
  }

  refresh(): Promise<PomWorkspace> {
    const request = ++this.scanRequest;
    return discover().then(async workspace => {
      if (request !== this.scanRequest) return workspace;
      this.workspace = workspace;
      await vscode.commands.executeCommand('setContext', MAVEN_CONTEXT_KEY, workspace.projects.length > 0);
      void this.push();
      return workspace;
    });
  }

  private async receive(data: Record<string, unknown>): Promise<void> {
    switch (data.type) {
      case 'ready': await this.push(); break;
      case 'rendered': this.log(`webview rendered: maven ${JSON.stringify(data)}`); break;
      case 'webviewError': this.log(`webview error: maven ${String(data.message)}`); break;
      case 'command': {
        // Only this extension's own commands are reachable from the page; they carry their own error handling.
        const command = data.command;
        if (typeof command !== 'string' || !command.startsWith('ideaHabits.maven.')) return;
        const args = Array.isArray(data.args) ? data.args as unknown[] : [];
        await vscode.commands.executeCommand(command, ...args);
        break;
      }
    }
  }

  private async push(): Promise<void> {
    if (!this.view) return;
    const request = ++this.pushRequest;
    const workspace = this.workspace;
    const flags = { skipTests: this.tools.skipTests, offline: this.tools.offline };
    if (!workspace) { this.post({ type: 'tree', loading: true, roots: [], ...flags }); return; }
    const roots = await this.tree(workspace);
    if (request === this.pushRequest) this.post({ type: 'tree', loading: false, roots, ...flags });
  }

  private post(data: unknown): void { void this.view?.webview.postMessage(data); }

  // Plugins visible to a module: its own plus those of aggregator parents inside the workspace.
  private pluginsOf(project: PomProject, workspace: PomWorkspace): PomPlugin[] {
    const merged = new Map<string, PomPlugin>();
    const visit = (current: PomProject) => {
      for (const plugin of current.plugins) if (!merged.has(`${plugin.groupId}:${plugin.artifactId}`)) merged.set(`${plugin.groupId}:${plugin.artifactId}`, plugin);
      const parent = workspace.projects.find(candidate => candidate.modules.some(module =>
        path.resolve(path.dirname(candidate.pomPath), module, 'pom.xml').replace(/\\/g, '/') === current.pomPath));
      if (parent) visit(parent);
    };
    visit(project);
    return [...merged.values()].sort((a, b) => a.artifactId.localeCompare(b.artifactId));
  }

  private async tree(workspace: PomWorkspace): Promise<TreeNode[]> {
    const titles = vscode.env.language.toLowerCase().startsWith('zh') ? TITLES.zh : TITLES.en;
    const skipTests = this.tools.skipTests;
    const projectNode = async (project: PomProject): Promise<TreeNode> => {
      const pomPath = project.pomPath;
      const key = `p:${pomPath}`;
      const owner = label(project);
      const menu = (kind: Kind, title: string, icon: Icon, children: TreeNode[]): TreeNode => ({
        id: `${key}:${kind}`, kind, icon, label: title, tooltip: `${title} · ${owner}`, pomPath, children
      });
      const phaseNode = (phase: string): TreeNode => ({
        id: `${key}:phase:${phase}`, kind: 'phase', icon: 'gear', label: phase, pomPath, phase,
        skipped: phase === 'test' && skipTests,
        tooltip: phase === 'test' && skipTests ? `${phase} · 当前为「跳过测试」模式（-Dmaven.test.skip=true）` : `${phase} · ${owner}`
      });
      const pluginNodes = this.pluginsOf(project, workspace).map((plugin): TreeNode => {
        const goals = knownGoals(plugin);
        const prefix = pluginPrefix(plugin);
        return {
          id: `${key}:plugin:${plugin.groupId}:${plugin.artifactId}`, kind: 'plugin', icon: 'plugin',
          label: plugin.artifactId, description: plugin.version, pomPath,
          tooltip: `${plugin.groupId}:${plugin.artifactId}${goals ? '' : '\n点击输入要执行的插件目标'}`,
          children: goals?.map((goal): TreeNode => ({
            id: `${key}:goal:${prefix}:${goal}`, kind: 'goal', icon: 'goal', label: goal, pomPath,
            goal: `${prefix}:${goal}`, tooltip: `${prefix}:${goal}`
          }))
        };
      });
      const repositories = [CENTRAL, ...project.repositories].filter((repository, index, all) =>
        all.findIndex(item => item.id === repository.id) === index).map((repository): TreeNode => ({
        id: `${key}:repository:${repository.id}`, kind: 'repository', icon: 'cloud', label: repository.id,
        description: repository.url, tooltip: repository.url, pomPath
      }));
      const modules = await Promise.all((workspace.modulesOf.get(pomPath) || []).map(module => projectNode(module)));
      return {
        id: key, kind: 'project', icon: 'project', label: owner, pomPath,
        tooltip: `${project.groupId}:${project.artifactId}:${project.version || '?'}\n${pomPath}`,
        children: [
          menu('lifecycle', titles.lifecycle, 'folderGear', PHASES.map(phaseNode)),
          menu('plugins', titles.plugins, 'folderGear', pluginNodes),
          menu('repositories', titles.repositories, 'folderMaven', repositories),
          ...modules
        ]
      };
    };
    // IDEA's "Profiles" node: every profile of every POM, checked ones go to every run as -P.
    const aggregated = new Map<string, { projects: string[]; activeByDefault: boolean }>();
    for (const project of workspace.projects) for (const profile of project.profiles) {
      const entry = aggregated.get(profile.id) || { projects: [], activeByDefault: false };
      entry.projects.push(label(project));
      entry.activeByDefault = entry.activeByDefault || profile.activeByDefault;
      aggregated.set(profile.id, entry);
    }
    const nodes: TreeNode[] = [];
    if (aggregated.size) {
      const profiles: TreeNode[] = [];
      for (const [id, entry] of [...aggregated].sort((a, b) => a[0].localeCompare(b[0]))) {
        const checked = await this.tools.profileActive(id, entry.activeByDefault);
        profiles.push({
          id: `profile:${id}`, kind: 'profile', icon: 'gear', label: id, profile: id, checked,
          description: `(${entry.projects.join(', ')})`,
          tooltip: `${checked ? '已启用' : '未启用'} · 来自 ${entry.projects.join('、')} · 点击切换`
        });
      }
      nodes.push({
        id: 'profiles', kind: 'profiles', icon: 'folderMaven', label: titles.profiles, children: profiles,
        tooltip: '来自各 pom.xml 的 Profile；勾选启用 / 取消停用（写入 -P）'
      });
    }
    nodes.push(...await Promise.all(workspace.roots.map(project => projectNode(project))));
    return nodes;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
