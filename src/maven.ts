import * as vscode from 'vscode';
import * as path from 'node:path';
import { discover, readPom } from './pom';
import { MavenGoal, MavenRunner } from './mavenRunner';

const MAVEN_EXTENSION = 'vscjava.vscode-maven';
const SKIP_TESTS_OPTION = '-Dmaven.test.skip=true';
const OFFLINE_OPTION = '-o';
const SKIP_TESTS_PATTERN = /^-D(maven\.test\.skip|skipTests)(=|$)/;
const RECENT_GOALS = 'mavenRecentGoals';
const COMMAND_HISTORY = 'mavenCommandHistory';
const RECENT_GOAL_LIMIT = 20;
export const MAVEN_PHASES = ['clean', 'validate', 'compile', 'test-compile', 'test', 'package', 'verify', 'install', 'site', 'deploy'];
type MavenOptions = string | string[];
type Flag = 'skipTests' | 'offline';

interface ProjectPick extends vscode.QuickPickItem {
  name: string;
  pomPath: string;
}

type GoalPick = vscode.QuickPickItem & { goal?: string; debug?: boolean };

interface MavenFavorite {
  alias: string;
  command: string;
  debug?: boolean;
}

export class MavenTools implements vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private recentGoals: string[];
  private history: MavenGoal[];
  readonly runner: MavenRunner;
  skipTests = false;
  offline = false;

  constructor(private readonly context: vscode.ExtensionContext, private readonly log: (text: string) => void) {
    this.recentGoals = context.workspaceState.get<string[]>(RECENT_GOALS, []);
    this.history = context.workspaceState.get<MavenGoal[]>(COMMAND_HISTORY, []);
    this.runner = new MavenRunner(log, goal => this.recordCommand(goal));
    this.subscriptions.push(
      ...Object.entries({
        'ideaHabits.maven.syncAll': () => this.syncAll(),
        'ideaHabits.maven.reloadAll': () => this.reloadAll(),
        'ideaHabits.maven.refresh': () => this.reload(),
        'ideaHabits.maven.addProject': () => this.addProject(),
        'ideaHabits.maven.unlinkProject': (argument: { pomPath?: string }) => this.unlinkProject(argument?.pomPath),
        'ideaHabits.maven.runGoal': () => this.projectGoal(),
        'ideaHabits.maven.runSelection': (selection: MavenGoal[]) => this.runner.run(selection),
        'ideaHabits.maven.executeGoal': () => this.executeGoal(),
        'ideaHabits.maven.history': () => this.runHistory(),
        'ideaHabits.maven.generateSources': () => this.onRoots(['generate-sources']),
        'ideaHabits.maven.downloadSources': () => this.downloadSources(),
        'ideaHabits.maven.showDependencies': (argument?: { pomPath?: string }) => this.showDependencies(argument?.pomPath),
        'ideaHabits.maven.skipTests': () => this.toggle('skipTests'),
        'ideaHabits.maven.skipTestsOff': () => this.toggle('skipTests'),
        'ideaHabits.maven.offline': () => this.toggle('offline'),
        'ideaHabits.maven.offlineOff': () => this.toggle('offline'),
        'ideaHabits.maven.settings': () => this.run('workbench.action.openSettings', '@ext:vscjava.vscode-maven'),
        'ideaHabits.maven.phase': (argument: { pomPath?: string; phase?: string }) => argument?.pomPath && argument.phase ?
          this.runner.run([{ pomPath: argument.pomPath, goal: argument.phase }]) : Promise.resolve(),
        'ideaHabits.maven.goal': (argument: { pomPath?: string; goal?: string }) => argument?.pomPath ?
          this.customGoal(argument.pomPath, argument.goal) : Promise.resolve(),
        'ideaHabits.maven.projectGoal': (argument: { pomPath?: string }) => this.projectGoal(argument?.pomPath),
        'ideaHabits.maven.openPom': (argument: { pomPath?: string }) => argument?.pomPath ?
          vscode.commands.executeCommand('vscode.open', vscode.Uri.file(argument.pomPath)) : Promise.resolve(),
        'ideaHabits.maven.effectivePom': (argument: { pomPath?: string }) => argument?.pomPath ?
          this.run('maven.project.effectivePom', { pomPath: argument.pomPath }) : Promise.resolve()
      }).map(([command, action]) => vscode.commands.registerCommand(command, async (argument: unknown) => {
        try { await (action as (value?: unknown) => unknown | Promise<unknown>)(argument); }
        catch (error) { await vscode.window.showErrorMessage(`IDEA Habits · Maven：${error instanceof Error ? error.message : String(error)}`); }
      })),
      vscode.commands.registerCommand('ideaHabits.maven.toggleProfile', async (argument: { id?: string }) => {
        if (!argument || typeof argument.id !== 'string') return;
        try { await this.setProfile(argument.id, !(await this.profileActive(argument.id))); await this.reload(); }
        catch (error) { await vscode.window.showErrorMessage(`IDEA Habits · Maven：${error instanceof Error ? error.message : String(error)}`); }
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('maven.executable.options')) void this.publishState();
      })
    );
    void this.publishState();
  }

  /* "Skip Tests" (IDEA ⊘) and "Offline" are flags of maven.executable.options. */
  options(): string[] {
    const value = vscode.workspace.getConfiguration('maven').get<MavenOptions | undefined>('executable.options');
    if (Array.isArray(value)) return [...value];
    return typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [];
  }

  /* Written where the workspace already defines the option (the .code-workspace file), keeping its shape. */
  private async writeOptions(next: string[]): Promise<void> {
    const config = vscode.workspace.getConfiguration('maven');
    const defined = config.inspect<MavenOptions | undefined>('executable.options');
    const value = Array.isArray(defined?.workspaceFolderValue ?? defined?.workspaceValue) ? next : next.join(' ');
    await config.update('executable.options', value, vscode.ConfigurationTarget.Workspace);
    await this.publishState();
  }

  private async toggle(flag: Flag): Promise<void> {
    const options = this.options();
    const index = flag === 'skipTests' ? options.findIndex(option => SKIP_TESTS_PATTERN.test(option)) : options.indexOf(OFFLINE_OPTION);
    if (index >= 0) options.splice(index, 1);
    else options.push(flag === 'skipTests' ? SKIP_TESTS_OPTION : OFFLINE_OPTION);
    await this.writeOptions(options);
    this.log(`maven · ${flag} ${index >= 0 ? 'off' : 'on'} · ${options.join(' ') || '(no options)'}`);
  }

  /* IDEA's "Profiles" node: checked profiles are passed as -P a,!b to every Maven run. */
  profiles(): { enabled: string[]; disabled: string[] } {
    const ids: string[] = [];
    this.options().forEach((option, index, all) => {
      if (option === '-P' && all[index + 1]) ids.push(...all[index + 1].split(','));
      else if (option.startsWith('-P') && option.length > 2) ids.push(...option.slice(2).split(','));
    });
    return { enabled: ids.filter(id => id && !id.startsWith('!')), disabled: ids.filter(id => id.startsWith('!')).map(id => id.slice(1)) };
  }

  /* Maven semantics: an explicitly enabled profile wins, an explicitly disabled one loses,
   * activeByDefault applies only while nothing is enabled explicitly. */
  async profileActive(id: string, activeByDefault = false): Promise<boolean> {
    const { enabled, disabled } = this.profiles();
    if (enabled.includes(id)) return true;
    if (disabled.includes(id)) return false;
    return activeByDefault && !enabled.length;
  }

  async setProfile(id: string, active: boolean): Promise<void> {
    const { enabled, disabled } = this.profiles();
    const nextEnabled = enabled.filter(item => item !== id);
    const nextDisabled = disabled.filter(item => item !== id);
    if (active) nextEnabled.push(id); else nextDisabled.push(id);
    const options = this.options().filter((option, index, all) => option !== '-P' && !option.startsWith('-P') &&
      !(index > 0 && all[index - 1] === '-P'));
    const selection = [...nextEnabled, ...nextDisabled.map(item => `!${item}`)];
    if (selection.length) options.push('-P', selection.join(','));
    this.log(`maven · profile ${id} ${active ? 'on' : 'off'} · ${options.join(' ')}`);
    await this.writeOptions(options);
  }

  private async publishState(): Promise<void> {
    const options = this.options();
    this.skipTests = options.some(option => SKIP_TESTS_PATTERN.test(option));
    this.offline = options.includes(OFFLINE_OPTION);
    await Promise.all([
      vscode.commands.executeCommand('setContext', 'ideaHabitsMavenSkipTests', this.skipTests),
      vscode.commands.executeCommand('setContext', 'ideaHabitsMavenOffline', this.offline)
    ]);
    this.log(`maven · options: ${options.join(' ') || '(none)'} · skipTests=${this.skipTests} offline=${this.offline}`);
    this.changed.fire();
  }

  private async run(command: string, ...args: unknown[]): Promise<void> {
    if (command !== 'workbench.action.openSettings' && !vscode.extensions.getExtension(MAVEN_EXTENSION)) {
      throw new Error('请先安装并启用 Maven for Java 扩展。');
    }
    this.log(`maven · ${command}`);
    await vscode.commands.executeCommand(command, ...args);
  }

  /* IDEA "Sync All": rescan every pom.xml here and in Maven for Java's own project list. */
  async syncAll(): Promise<void> {
    await this.run('maven.explorer.refresh');
    await this.reload();
  }

  /* IDEA "Reload All": re-import into the Java language server, then rescan here. */
  async reloadAll(): Promise<void> {
    await this.run('maven.java.projectConfiguration.update');
    await this.reload();
  }

  reload(): Thenable<unknown> {
    return vscode.commands.executeCommand('ideaHabits.mavenProjects.refresh');
  }

  private async projectPicks(): Promise<ProjectPick[]> {
    const workspace = await discover();
    return workspace.projects.map(project => {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.pomPath));
      return {
        label: `$(package) ${project.name || project.artifactId}`, name: project.name || project.artifactId,
        description: folder ? path.relative(folder.uri.fsPath, project.pomPath) : project.pomPath, pomPath: project.pomPath
      };
    }).sort((a, b) => (a.description || '').localeCompare(b.description || ''));
  }

  private async pickProject(placeHolder: string): Promise<ProjectPick | undefined> {
    const items = await this.projectPicks();
    if (!items.length) throw new Error('工作区里没有找到 pom.xml。');
    return vscode.window.showQuickPick(items, { title: 'Maven', placeHolder, matchOnDescription: true });
  }

  private async showDependencies(pomPath?: string): Promise<void> {
    const target = pomPath ?? (await this.pickProject('选择要查看依赖树的 Maven 项目'))?.pomPath;
    if (target) await this.run('maven.project.showDependencies', { pomPath: target });
  }

  private async projectGoal(pomPath?: string): Promise<void> {
    const target = pomPath ?? (await this.pickProject('选择要执行命令的 Maven 项目'))?.pomPath;
    if (!target) return;
    const favorites = vscode.workspace.getConfiguration('maven', vscode.Uri.file(target))
      .get<MavenFavorite[]>('terminal.favorites', []);
    const items: GoalPick[] = [
      { label: '自定义 Maven 命令…' },
      ...favorites.map(favorite => ({
        label: favorite.alias || favorite.command, description: favorite.command, goal: favorite.command, debug: favorite.debug
      })),
      ...MAVEN_PHASES.map(phase => ({ label: phase, goal: phase }))
    ];
    const picked = await vscode.window.showQuickPick(items, { title: 'Maven', placeHolder: '选择阶段或收藏命令', matchOnDescription: true });
    if (!picked) return;
    if (picked.debug && picked.goal) {
      if (!vscode.workspace.isTrusted) throw new Error('执行 Maven 需要信任当前工作区。');
      const project = await readPom(target);
      if (project) await this.run('maven.plugin.debug', { command: picked.goal, plugin: { project } });
      return;
    }
    await this.customGoal(target, picked.goal);
  }

  private async customGoal(pomPath: string, input?: string): Promise<void> {
    const goal = (input ?? await this.pickGoal())?.trim();
    if (goal) await this.runner.run([{ pomPath, goal }]);
  }

  private async recordCommand(entry: MavenGoal): Promise<void> {
    this.history = [entry, ...this.history.filter(item => item.pomPath !== entry.pomPath || item.goal !== entry.goal)]
      .slice(0, RECENT_GOAL_LIMIT);
    this.recentGoals = [entry.goal, ...this.recentGoals.filter(goal => goal !== entry.goal)].slice(0, RECENT_GOAL_LIMIT);
    await Promise.all([
      this.context.workspaceState.update(COMMAND_HISTORY, this.history),
      this.context.workspaceState.update(RECENT_GOALS, this.recentGoals)
    ]);
  }

  private async runHistory(): Promise<void> {
    const items = this.history.flatMap(entry => {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(entry.pomPath));
      return folder ? [{ label: entry.goal, description: `${folder.name} · ${path.relative(folder.uri.fsPath, entry.pomPath)}`, entry }] : [];
    });
    if (!items.length) {
      void vscode.window.showInformationMessage('当前工作区没有 IDEA Habits 的 Maven 执行记录。');
      return;
    }
    const picked = await vscode.window.showQuickPick(items, { title: 'Maven', placeHolder: '选择最近执行的命令', matchOnDescription: true });
    if (picked) await this.runner.run([picked.entry]);
  }

  private async executeGoal(): Promise<void> {
    const goal = await this.pickGoal();
    if (!goal) return;
    const project = await this.pickProject('选择要执行命令的 Maven 项目');
    if (!project) return;
    await this.customGoal(project.pomPath, goal);
  }

  /* The typed text becomes a "run this" entry above the recent commands that contain it. */
  private pickGoal(): Promise<string | undefined> {
    return new Promise(resolve => {
      const pick = vscode.window.createQuickPick<GoalPick>();
      pick.title = 'Maven';
      pick.placeholder = '输入 Maven 命令（目标与参数），或选择最近执行的命令';
      const render = () => {
        const typed = pick.value.trim();
        const recent = this.recentGoals.filter(goal => !typed || goal.includes(typed)).map((goal): GoalPick => ({ label: goal, description: '最近执行', goal }));
        pick.items = typed && !this.recentGoals.includes(typed) ? [{ label: `$(play) 运行 "${typed}"`, description: '新命令', goal: typed }, ...recent] : recent;
      };
      let chosen: string | undefined;
      pick.onDidChangeValue(render);
      pick.onDidAccept(() => { chosen = pick.selectedItems[0]?.goal; pick.hide(); });
      pick.onDidHide(() => { pick.dispose(); resolve(chosen); });
      render();
      pick.show();
    });
  }

  /* IDEA "Generate Sources and Update Folders for All Projects" and "Download Sources and/or Documentation":
   * the goals run on every root POM; aggregators bring their modules along. */
  private async onRoots(goals: string[]): Promise<void> {
    const workspace = await discover();
    if (!workspace.roots.length) throw new Error('工作区里没有找到 pom.xml。');
    await this.runner.run(workspace.roots.flatMap(root => goals.map(goal => ({ pomPath: root.pomPath, goal }))));
  }

  private async downloadSources(): Promise<void> {
    const choices: GoalPick[] = [
      { label: '$(file-code) 源代码', description: 'dependency:sources', picked: true, goal: 'dependency:sources' },
      { label: '$(book) 文档（Javadoc）', description: 'dependency:resolve -Dclassifier=javadoc', goal: 'dependency:resolve -Dclassifier=javadoc' }
    ];
    const picked = await vscode.window.showQuickPick(choices, { title: 'Maven', placeHolder: '下载源代码和/或文档：选择要下载的内容', canPickMany: true });
    const goals = picked?.flatMap(item => item.goal ? [item.goal] : []) ?? [];
    if (!goals.length) return;
    await this.onRoots(goals);
  }

  /* IDEA "Unlink Maven Projects": the project leaves the tool window and Maven for Java's list through
   * maven.excludedFolders of its workspace folder; "Add Maven Projects" takes it back. */
  private async unlinkProject(pomPath?: string): Promise<void> {
    const items = await this.projectPicks();
    if (!items.length) throw new Error('工作区里没有找到 pom.xml。');
    /* A row's context menu names the project; the toolbar button asks. */
    const project = items.find(item => item.pomPath === pomPath) ??
      await vscode.window.showQuickPick(items, { title: 'Maven', placeHolder: '取消链接 Maven 项目：从工具窗和 Maven for Java 中隐藏', matchOnDescription: true });
    if (!project) return;
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.pomPath));
    const relative = folder ? path.relative(folder.uri.fsPath, path.dirname(project.pomPath)).replace(/\\/g, '/') : undefined;
    if (!folder || relative === undefined) return;
    if (!relative) throw new Error(`${project.name} 就是工作区文件夹本身，不能取消链接；请改为移除该工作区文件夹。`);
    const config = vscode.workspace.getConfiguration('maven', folder.uri);
    const excluded = config.get<string[]>('excludedFolders', []);
    if (!excluded.includes(relative)) {
      await config.update('excludedFolders', [...excluded, relative], vscode.ConfigurationTarget.WorkspaceFolder);
      this.log(`maven · unlink ${project.pomPath} · excluded ${relative}`);
    }
    await this.syncAll();
  }

  /* "Add Maven Projects" also takes back a project hidden by "Unlink". */
  private async unexclude(pom: vscode.Uri): Promise<void> {
    const folder = vscode.workspace.getWorkspaceFolder(pom);
    if (!folder) return;
    const relative = path.relative(folder.uri.fsPath, path.dirname(pom.fsPath)).replace(/\\/g, '/');
    if (!relative) return;
    const config = vscode.workspace.getConfiguration('maven', folder.uri);
    const excluded = config.get<string[]>('excludedFolders', []);
    const kept = excluded.filter(entry => entry !== relative && entry !== `**/${relative}`);
    if (kept.length !== excluded.length) {
      await config.update('excludedFolders', kept, vscode.ConfigurationTarget.WorkspaceFolder);
      this.log(`maven · unexclude ${relative}`);
    }
  }

  /* IDEA "Add Maven Projects": pick pom.xml files; folders outside the workspace are linked to it. */
  private async addProject(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      title: '添加 Maven 项目（选择 pom.xml）', openLabel: '添加', canSelectMany: true,
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri, filters: { Maven: ['xml'] }
    });
    if (!picked?.length) return;
    for (const uri of picked) await this.unexclude(uri);
    const folders = vscode.workspace.workspaceFolders || [];
    const additions: vscode.Uri[] = [];
    for (const uri of picked) {
      const covered = folders.some(folder => {
        const relative = path.relative(folder.uri.fsPath, uri.fsPath);
        return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
      });
      if (!covered) additions.push(vscode.Uri.file(path.dirname(uri.fsPath)));
    }
    if (additions.length) await vscode.workspace.updateWorkspaceFolders(folders.length, 0, ...additions.map(uri => ({ uri })));
    this.log(`maven · add ${picked.length} project(s), ${additions.length} folder(s) linked`);
    await this.syncAll();
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.changed.dispose();
  }
}
