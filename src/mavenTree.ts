import * as vscode from 'vscode';
import * as path from 'node:path';
import { discover, knownGoals, pluginPrefix, PomPlugin, PomProject, PomRepository, PomWorkspace } from './pom';
import { MavenTools } from './maven';

const MAVEN_VIEW = 'ideaHabits.mavenProjects';
const PHASES = ['clean', 'validate', 'compile', 'test', 'package', 'verify', 'install', 'site', 'deploy'];
const CENTRAL: PomRepository = { id: 'central', url: 'https://repo.maven.apache.org/maven2' };

type Node =
  | { kind: 'profiles' }
  | { kind: 'profile'; id: string; active: boolean; projects: string[] }
  | { kind: 'project'; project: PomProject }
  | { kind: 'menu'; title: 'Lifecycle' | 'Plugins' | 'Repositories'; project: PomProject }
  | { kind: 'phase'; project: PomProject; phase: string }
  | { kind: 'plugin'; project: PomProject; plugin: PomPlugin }
  | { kind: 'goal'; project: PomProject; plugin: PomPlugin; goal: string }
  | { kind: 'repository'; repository: PomRepository };

const theme = (id: string) => new vscode.ThemeIcon(id);
const icon = (context: vscode.ExtensionContext, dark: string, light: string) => ({
  dark: vscode.Uri.joinPath(context.extensionUri, 'media', dark), light: vscode.Uri.joinPath(context.extensionUri, 'media', light)
});
const label = (project: PomProject) => project.name || project.artifactId;

/* IDEA's Maven tool window: Profiles, then every root project with Lifecycle / Plugins / Repositories
 * and its modules nested. Phases and goals run through Maven for Java's commands and terminal. */
export class MavenTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private workspace?: PomWorkspace;
  private pending?: Promise<PomWorkspace>;

  constructor(private readonly tools: MavenTools, private readonly context: vscode.ExtensionContext) {
    this.subscriptions.push(
      vscode.commands.registerCommand(`${MAVEN_VIEW}.refresh`, () => this.refresh()),
      vscode.workspace.createFileSystemWatcher('**/pom.xml').onDidCreate(() => this.refresh()),
      vscode.workspace.createFileSystemWatcher('**/pom.xml').onDidChange(() => this.refresh()),
      vscode.workspace.createFileSystemWatcher('**/pom.xml').onDidDelete(() => this.refresh()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('maven.excludedFolders')) this.refresh();
      }),
      tools.onDidChange(() => this.emitter.fire(undefined))
    );
  }

  refresh(): Promise<PomWorkspace> {
    this.pending = discover().then(workspace => {
      this.workspace = workspace;
      this.emitter.fire(undefined);
      return workspace;
    });
    return this.pending;
  }

  private async current(): Promise<PomWorkspace> {
    if (!this.workspace) await (this.pending ?? this.refresh());
    return this.workspace!;
  }

  /* Plugins visible to a module: its own plus those of aggregator parents inside the workspace. */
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

  async getChildren(node?: Node): Promise<Node[]> {
    const workspace = await this.current();
    if (!node) {
      const profiles = new Map<string, { projects: string[] }>();
      for (const project of workspace.projects) for (const profile of project.profiles) {
        const entry = profiles.get(profile.id) || { projects: [] };
        entry.projects.push(label(project));
        profiles.set(profile.id, entry);
      }
      const nodes: Node[] = [];
      if (profiles.size) {
        nodes.push({ kind: 'profiles' });
      }
      nodes.push(...workspace.roots.map(project => ({ kind: 'project', project }) as Node));
      return nodes;
    }
    switch (node.kind) {
      case 'profiles': {
        const aggregated = new Map<string, { projects: string[]; activeByDefault: boolean }>();
        for (const project of workspace.projects) for (const profile of project.profiles) {
          const entry = aggregated.get(profile.id) || { projects: [], activeByDefault: false };
          entry.projects.push(label(project));
          entry.activeByDefault = entry.activeByDefault || profile.activeByDefault;
          aggregated.set(profile.id, entry);
        }
        const nodes: Node[] = [];
        for (const [id, entry] of [...aggregated].sort((a, b) => a[0].localeCompare(b[0]))) {
          nodes.push({ kind: 'profile', id, active: await this.tools.profileActive(id, entry.activeByDefault), projects: entry.projects });
        }
        return nodes;
      }
      case 'project':
        return [
          { kind: 'menu', title: 'Lifecycle', project: node.project },
          { kind: 'menu', title: 'Plugins', project: node.project },
          { kind: 'menu', title: 'Repositories', project: node.project },
          ...(workspace.modulesOf.get(node.project.pomPath) || []).map(project => ({ kind: 'project', project }) as Node)
        ];
      case 'menu':
        if (node.title === 'Lifecycle') return PHASES.map(phase => ({ kind: 'phase', project: node.project, phase }));
        if (node.title === 'Plugins') return this.pluginsOf(node.project, workspace).map(plugin => ({ kind: 'plugin', project: node.project, plugin }));
        return [CENTRAL, ...node.project.repositories].filter((repository, index, all) =>
          all.findIndex(item => item.id === repository.id) === index).map(repository => ({ kind: 'repository', repository }));
      case 'plugin': {
        const goals = knownGoals(node.plugin);
        return goals ? goals.map(goal => ({ kind: 'goal', project: node.project, plugin: node.plugin, goal })) : [];
      }
      default:
        return [];
    }
  }

  async getTreeItem(node: Node): Promise<vscode.TreeItem> {
    const pomPath = (project: PomProject) => ({ pomPath: project.pomPath });
    switch (node.kind) {
      case 'profiles': {
        const item = new vscode.TreeItem('Profiles', vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = icon(this.context, 'maven-folder-m.svg', 'maven-folder-m-light.svg');
        item.tooltip = '来自各 pom.xml 的 Profile；点击切换启用 / 停用（写入 -P）';
        return item;
      }
      case 'profile': {
        const item = new vscode.TreeItem(`${node.active ? '$(check)' : '$(circle-outline)'} ${node.id}`, vscode.TreeItemCollapsibleState.None);
        item.description = `(${node.projects.join(', ')})`;
        item.tooltip = `${node.active ? '已启用' : '未启用'} · 来自 ${node.projects.join('、')} · 点击切换`;
        item.command = { command: 'ideaHabits.maven.toggleProfile', title: '切换 Profile', arguments: [{ id: node.id }] };
        return item;
      }
      case 'project': {
        const item = new vscode.TreeItem(label(node.project), vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = icon(this.context, 'maven-project.svg', 'maven-project-light.svg');
        item.tooltip = `${node.project.groupId}:${node.project.artifactId}:${node.project.version || '?'}\n${node.project.pomPath}`;
        item.contextValue = 'ideaHabitsMavenProject';
        return item;
      }
      case 'menu': {
        /* IDEA: Lifecycle / Plugins carry a gear badge, Repositories the Maven badge. */
        const item = new vscode.TreeItem(node.title, vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = node.title === 'Repositories' ? icon(this.context, 'maven-folder-m.svg', 'maven-folder-m-light.svg') :
          icon(this.context, 'maven-folder-gear.svg', 'maven-folder-gear-light.svg');
        return item;
      }
      case 'phase': {
        const item = new vscode.TreeItem(node.phase, vscode.TreeItemCollapsibleState.None);
        item.iconPath = theme('gear');
        const skipped = node.phase === 'test' && this.tools.skipTests;
        item.description = skipped ? '已跳过测试' : '';
        item.tooltip = skipped ? `${node.phase} · 当前为「跳过测试」模式（-Dmaven.test.skip=true）` : node.phase;
        item.command = { command: `maven.goal.${node.phase}`, title: node.phase, arguments: [pomPath(node.project)] };
        return item;
      }
      case 'plugin': {
        const item = new vscode.TreeItem(node.plugin.artifactId, vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = theme('extensions');
        item.description = node.plugin.version;
        item.tooltip = `${node.plugin.groupId}:${node.plugin.artifactId}${knownGoals(node.plugin) ? '' : '\n点击「运行目标…」输入要执行的插件目标'}`;
        if (!knownGoals(node.plugin)) {
          item.collapsibleState = vscode.TreeItemCollapsibleState.None;
          item.command = { command: 'maven.goal.custom', title: '运行目标', arguments: [node.project.pomPath] };
        }
        return item;
      }
      case 'goal': {
        const item = new vscode.TreeItem(node.goal, vscode.TreeItemCollapsibleState.None);
        item.iconPath = theme('symbol-method');
        item.tooltip = `${pluginPrefix(node.plugin)}:${node.goal}`;
        item.command = { command: 'maven.goal.custom', title: node.goal, arguments: [node.project.pomPath, `${pluginPrefix(node.plugin)}:${node.goal}`] };
        return item;
      }
      case 'repository': {
        const item = new vscode.TreeItem(node.repository.id, vscode.TreeItemCollapsibleState.None);
        item.iconPath = theme('cloud');
        item.description = node.repository.url;
        item.tooltip = node.repository.url;
        return item;
      }
    }
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.emitter.dispose();
  }
}
