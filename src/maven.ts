import * as vscode from 'vscode';
import * as path from 'node:path';
import { discover } from './pom';

const MAVEN_EXTENSION = 'vscjava.vscode-maven';
const SKIP_TESTS_OPTION = '-Dmaven.test.skip=true';
const OFFLINE_OPTION = '-o';
const SKIP_TESTS_PATTERN = /^-D(maven\.test\.skip|skipTests)(=|$)/;
type MavenOptions = string | string[];
type Flag = 'skipTests' | 'offline';

interface ProjectPick extends vscode.QuickPickItem {
  pomPath: string;
}

/* IDEA's Maven tool window, mapped onto the commands and settings of "Maven for Java".
 * Every execution goes through that extension's terminal (same mvn, settings.xml and options). */
export class MavenTools implements vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  skipTests = false;
  offline = false;

  constructor(private readonly log: (text: string) => void) {
    this.subscriptions.push(
      ...Object.entries({
        'ideaHabits.maven.syncAll': () => this.syncAll(),
        'ideaHabits.maven.reloadAll': () => this.reloadAll(),
        'ideaHabits.maven.refresh': () => this.reload(),
        'ideaHabits.maven.addProject': () => this.addProject(),
        'ideaHabits.maven.runGoal': () => this.run('maven.goal.execute'),
        'ideaHabits.maven.executeGoal': () => this.executeGoal(),
        'ideaHabits.maven.history': () => this.run('maven.history'),
        'ideaHabits.maven.skipTests': () => this.toggle('skipTests'),
        'ideaHabits.maven.skipTestsOff': () => this.toggle('skipTests'),
        'ideaHabits.maven.offline': () => this.toggle('offline'),
        'ideaHabits.maven.offlineOff': () => this.toggle('offline'),
        'ideaHabits.maven.settings': () => this.run('workbench.action.openSettings', '@ext:vscjava.vscode-maven'),
        'ideaHabits.maven.projectGoal': (argument: { pomPath?: string }) => argument?.pomPath ?
          this.run('maven.goal.execute', { uri: vscode.Uri.file(path.dirname(argument.pomPath)).toString() }) : Promise.resolve(),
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

  /* IDEA "Execute Maven Goal": pick a project, type the goals, Maven for Java runs them in its terminal. */
  private async executeGoal(): Promise<void> {
    const workspace = await discover();
    const items: ProjectPick[] = workspace.projects.map(project => {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.pomPath));
      return {
        label: `$(package) ${project.name || project.artifactId}`,
        description: folder ? path.relative(folder.uri.fsPath, project.pomPath) : project.pomPath,
        pomPath: project.pomPath
      };
    }).sort((a, b) => (a.description || '').localeCompare(b.description || ''));
    if (!items.length) throw new Error('工作区里没有找到 pom.xml。');
    const project = await vscode.window.showQuickPick(items, { title: 'Maven', placeHolder: '选择要执行命令的 Maven 项目', matchOnDescription: true });
    if (!project) return;
    this.log(`maven · custom goal · ${project.pomPath}`);
    await vscode.commands.executeCommand('maven.goal.custom', project.pomPath);
  }

  /* IDEA "Add Maven Projects": pick pom.xml files; folders outside the workspace are linked to it. */
  private async addProject(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      title: '添加 Maven 项目（选择 pom.xml）', openLabel: '添加', canSelectMany: true,
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri, filters: { Maven: ['xml'] }
    });
    if (!picked?.length) return;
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
