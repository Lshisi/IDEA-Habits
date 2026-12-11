import * as vscode from 'vscode';
import * as path from 'node:path';
import { discover, normalize, PomProject, PomWorkspace } from './pom';
import { MavenTools } from './maven';

interface BuildDefinition extends vscode.TaskDefinition {
  mainClass?: unknown;
  projectName?: unknown;
}

interface JavaApi {
  serverMode: string;
  onDidServerModeChange(event: (mode: string) => unknown): vscode.Disposable;
}

export interface BuildStep {
  folder: vscode.WorkspaceFolder;
  root: PomProject;
  modules: PomProject[];
  /* The launch loads test output, so the tests of these modules have to compile too. */
  test: boolean;
  goal: string;
}

export interface BuildPlan {
  steps: BuildStep[];
  /* Classpath folders inside the workspace that do not belong to a Maven project. */
  skipped: string[];
}

const RESOLVE_CLASSPATH = 'vscode.java.resolveClasspath';
const SKIP_TEST_COMPILE = /^-Dmaven\.test\.skip(?:=true|=)?$/i;
const IDLE_TIMEOUT = 10 * 60 * 1000;

/* IDEA's "Before launch: Build". The Java debugger takes the runtime classpath of the main class from the language
 * server, where workspace projects appear as their output folders; the Maven modules behind those folders are the
 * ones the launch needs compiled. */
export function planBuild(entries: readonly string[], workspace: PomWorkspace): BuildPlan {
  /* The modules go into -pl in reactor order, whatever order the classpath has them in: configurations started
   * together spell the same goal for the same modules and so share the build. */
  const order = new Map<string, number>();
  const visit = (pomPath: string): void => {
    for (const module of workspace.modulesOf.get(pomPath) ?? []) {
      if (order.has(module.pomPath)) continue;
      order.set(module.pomPath, order.size);
      visit(module.pomPath);
    }
  };
  for (const root of workspace.roots) visit(root.pomPath);
  const byReactor = (a: PomProject, b: PomProject) => (order.get(a.pomPath) ?? 0) - (order.get(b.pomPath) ?? 0);
  const aggregators = new Map<string, PomProject>();
  for (const [pomPath, modules] of workspace.modulesOf) {
    const aggregator = workspace.byPath.get(pomPath);
    if (aggregator) for (const module of modules) aggregators.set(module.pomPath, aggregator);
  }
  const groups = new Map<string, { folder: vscode.WorkspaceFolder | undefined; root: PomProject; modules: PomProject[]; test: boolean }>();
  const skipped = new Set<string>();
  for (const entry of entries) {
    if (!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(entry))) continue;
    let module: PomProject | undefined;
    for (let directory = entry; !module; directory = path.dirname(directory)) {
      module = workspace.byPath.get(normalize(path.join(directory, 'pom.xml')));
      if (path.dirname(directory) === directory) break;
    }
    if (!module) { skipped.add(entry); continue; }
    /* The topmost aggregator is the reactor `mvn -pl` selects the module from. */
    const seen = new Set<string>();
    let root = module;
    for (let parent = aggregators.get(root.pomPath); parent && !seen.has(root.pomPath); parent = aggregators.get(root.pomPath)) {
      seen.add(root.pomPath);
      root = parent;
    }
    /* Maven runs in the folder of the root POM, so that is the folder builds of this reactor queue in. */
    const test = path.basename(entry) === 'test-classes';
    const group = groups.get(root.pomPath);
    if (group) {
      if (!group.modules.includes(module)) group.modules.push(module);
      group.test ||= test;
    } else groups.set(root.pomPath, { folder: vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root.pomPath)), root, modules: [module], test });
  }
  return {
    steps: [...groups.values()].map(({ folder, root, modules, test }) => ({
      folder, root, modules: modules.sort(byReactor), test,
      /* -am adds the reactor prerequisites that are not on the runtime classpath (an optional or test-scoped
       * sibling), which Maven needs to resolve the selected modules.
       * IDEA's compiler always writes debug information. A POM may switch it off for release builds, so a launch
       * switches it back on; an explicit maven.compiler.debug in maven.executable.options keeps the last word. */
      goal: `-pl ${modules.map(module => `:${module.artifactId}`).join(',')} -am ${test ? 'test-compile' : 'compile'} -Dmaven.compiler.debug=true`
    })).filter((step): step is BuildStep => !!step.folder),
    skipped: [...skipped]
  };
}

/* The workspace folders that can hold the reactor of a classpath folder: the one it is in and, for workspace folders
 * nested in others, the ones around that. */
function workspaceFoldersOf(entries: readonly string[]): vscode.WorkspaceFolder[] {
  const folders = new Map<string, vscode.WorkspaceFolder>();
  for (const entry of entries) {
    for (let folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(entry)); folder && !folders.has(folder.uri.fsPath);) {
      folders.set(folder.uri.fsPath, folder);
      folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(path.dirname(folder.uri.fsPath)));
    }
  }
  return [...folders.values()];
}

export class MavenBuild implements vscode.TaskProvider {
  static readonly TYPE = 'ideaHabits.build';
  /* Workspace folder → the chain of build steps waiting or running there, across simultaneous launches. */
  private readonly queues = new Map<string, Promise<void>>();
  /* Step → when its Maven run started and whether it passed. */
  private readonly built = new Map<string, { started: number; ok: boolean }>();
  /* One counter orders every request and every Maven start, whatever the system clock does. */
  private clock = 0;

  constructor(private readonly maven: MavenTools, private readonly log: (text: string) => void) {}

  provideTasks(): vscode.Task[] { return []; }

  resolveTask(task: vscode.Task): vscode.Task | undefined {
    if (task.definition.type !== MavenBuild.TYPE) return undefined;
    /* VS Code resolves a task when it starts it, after the launch saved its files; the terminal that reports the build
     * opens a moment later. Configurations started together are resolved back to back, so each one dates before the
     * first build of any of them starts and can share it. */
    let requestedAt = ++this.clock;
    const resolved = new vscode.Task(task.definition, task.scope ?? vscode.TaskScope.Workspace, task.name, 'IDEA Habits',
      new vscode.CustomExecution(definition => {
        const request = requestedAt;
        /* Running the resolved task again (Tasks: Rerun Task) is a later request than its resolving. */
        requestedAt = ++this.clock;
        return Promise.resolve(this.terminal(definition, request));
      }));
    /* IDEA's Build tool window opens by itself only when the build fails. */
    resolved.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, panel: vscode.TaskPanelKind.Dedicated, echo: false, clear: true, showReuseMessage: false };
    return resolved;
  }

  private terminal(definition: BuildDefinition, requestedAt: number): vscode.Pseudoterminal {
    const written = new vscode.EventEmitter<string>();
    const closed = new vscode.EventEmitter<number>();
    const cancellation = new vscode.CancellationTokenSource();
    let ended = false;
    const print = (text: string): void => { if (!ended) written.fire(`${text}\r\n`); };
    const finish = (code: number, failure?: string): void => {
      if (!ended) {
        if (failure) print(`构建失败：${failure}`);
        ended = true;
        closed.fire(code);
      }
      written.dispose();
      closed.dispose();
    };
    return {
      onDidWrite: written.event,
      onDidClose: closed.event,
      open: () => {
        const mainClass = typeof definition.mainClass === 'string' ? definition.mainClass.trim() : '';
        void vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `IDEA Habits · 启动前构建 ${mainClass.slice(mainClass.lastIndexOf('.') + 1)}`, cancellable: true },
          async (progress, progressToken) => {
            progressToken.onCancellationRequested(() => cancellation.cancel());
            try {
              finish(await this.build(definition, requestedAt, print, progress, cancellation.token));
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              this.log(`maven · 启动前构建失败 · ${message}`);
              finish(1, message);
            }
          });
      },
      /* The task terminal was closed: the launch is already aborted, only the Maven process has to stop. */
      close: () => { ended = true; cancellation.cancel(); }
    };
  }

  private async build(definition: BuildDefinition, requestedAt: number, print: (text: string) => void, progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken): Promise<number> {
    const startedAt = Date.now();
    const mainClass = typeof definition.mainClass === 'string' ? definition.mainClass.trim() : '';
    const projectName = typeof definition.projectName === 'string' ? definition.projectName.trim() : '';
    if (!mainClass) throw new Error('任务缺少 mainClass（启动类的全限定名）。');
    print(`启动前构建 · ${mainClass}`);
    const entries = (await this.classpath(mainClass, projectName, progress)).filter(entry => vscode.workspace.getWorkspaceFolder(vscode.Uri.file(entry)));
    if (!entries.length) throw new Error('启动类路径上没有工作区内的工程。');
    const plan = planBuild(entries, await discover(workspaceFoldersOf(entries)));
    for (const entry of plan.skipped) print(`未构建（不属于 Maven 工程）：${entry}`);
    if (!plan.steps.length) throw new Error('启动类路径上没有需要构建的 Maven 工程。');
    if (plan.steps.some(step => step.test) && this.maven.options().some(option => SKIP_TEST_COMPILE.test(option))) {
      throw new Error('启动类位于测试源码，需要编译测试代码；Maven 选项里的 -Dmaven.test.skip=true 会跳过测试编译，请关掉 Maven 工具窗的「跳过测试」后再启动。');
    }
    this.log(`maven · 启动前构建 · ${mainClass} · ${plan.steps.map(step => step.goal).join(' | ')}`);
    /* Folders build in parallel; the steps of one folder take turns. */
    const folders = new Map<string, BuildStep[]>();
    for (const step of plan.steps) {
      const steps = folders.get(step.folder.uri.fsPath) ?? [];
      steps.push(step);
      folders.set(step.folder.uri.fsPath, steps);
    }
    const results = await Promise.all([...folders.values()].map(async steps => {
      for (const step of steps) if (!await this.buildStep(step, requestedAt, print, token)) return false;
      return true;
    }));
    if (token.isCancellationRequested) { print('已取消'); return 1; }
    if (results.includes(false)) throw new Error('Maven 构建失败，详见对应 Maven 终端的输出。');
    print(`构建完成 · ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`);
    return 0;
  }

  /* The request the Java debugger sends before it launches; the handler lives in its language server bundle. */
  private async classpath(mainClass: string, projectName: string, progress: vscode.Progress<{ message?: string }>): Promise<string[]> {
    const java = vscode.extensions.getExtension<JavaApi>('redhat.java');
    if (!java || !vscode.extensions.getExtension('vscjava.vscode-java-debug')) {
      throw new Error('启动类路径由 Java 语言服务和 Debugger for Java 解析，请先安装并启用 Extension Pack for Java。');
    }
    await this.imported(await java.activate(), progress);
    let resolved: unknown;
    try {
      resolved = await vscode.commands.executeCommand('java.execute.workspaceCommand', RESOLVE_CLASSPATH, mainClass, projectName);
    } catch (error) { throw new Error(`解析启动类路径失败：${error instanceof Error ? error.message : String(error)}`); }
    const groups = Array.isArray(resolved) ? resolved : [];
    if (groups.length !== 2 || !groups.every(group => Array.isArray(group) && group.every(entry => typeof entry === 'string'))) {
      throw new Error('Java 语言服务没有返回启动类路径。请确认 Debugger for Java 已启用，然后重新加载窗口。');
    }
    return groups.flat();
  }

  /* Until the projects are imported the language server cannot find the main class. The debugger waits for the same
   * mode change before a launch; in LightWeight mode it asks the user to load the projects first. */
  private async imported(api: JavaApi, progress: vscode.Progress<{ message?: string }>): Promise<void> {
    if (api.serverMode !== 'Hybrid' && api.serverMode !== 'LightWeight') return;
    progress.report({ message: '等待 Java 语言服务导入项目…' });
    let subscription: vscode.Disposable | undefined;
    const standard = new Promise<void>(resolve => {
      subscription = api.onDidServerModeChange(mode => {
        if (mode === 'Standard') { subscription?.dispose(); resolve(); }
      });
    });
    try {
      if (api.serverMode === 'LightWeight') {
        const load = '导入项目';
        if (await vscode.window.showInformationMessage('启动前构建需要 Java 语言服务导入项目并运行在 Standard 模式，现在导入吗？', load) !== load) {
          throw new Error('Java 语言服务运行在 LightWeight 模式，没有导入项目。');
        }
        await vscode.commands.executeCommand('java.server.mode.switch', 'Standard', true);
      }
      await standard;
    } finally {
      subscription?.dispose();
      progress.report({ message: undefined });
    }
  }

  private async buildStep(step: BuildStep, requestedAt: number, print: (text: string) => void, token: vscode.CancellationToken): Promise<boolean> {
    return this.exclusive(step.folder, async () => {
      await this.waitForIdle(step, print, token);
      if (token.isCancellationRequested) return false;
      /* A launch requested before another one started this very step finds its own sources in that result. */
      const built = this.built.get(buildKey(step));
      if (built && built.started >= requestedAt) {
        print(`${built.ok ? '跳过' : '失败'} ${step.folder.name}：同时启动的构建已执行 mvn ${step.goal}`);
        return built.ok;
      }
      const started = ++this.clock;
      print(`▸ ${step.folder.name} · mvn ${step.goal}`);
      const ok = await this.maven.runner.run([{ pomPath: step.root.pomPath, goal: step.goal }], { record: false, token });
      if (token.isCancellationRequested) { this.built.delete(buildKey(step)); return false; }
      this.built.set(buildKey(step), { started, ok });
      if (!ok) print(`✗ ${step.folder.name} · mvn ${step.goal}`);
      return ok;
    });
  }

  /* A manual Maven run in the folder goes first: two builds writing the same target folder would undo each other. */
  private async waitForIdle(step: BuildStep, print: (text: string) => void, token: vscode.CancellationToken): Promise<void> {
    const folder = step.folder.uri.fsPath;
    if (!this.maven.runner.busy(folder)) return;
    print(`等待 ${step.folder.name} 中正在运行的 Maven 构建…`);
    const deadline = Date.now() + IDLE_TIMEOUT;
    while (this.maven.runner.busy(folder)) {
      if (token.isCancellationRequested) return;
      if (Date.now() > deadline) throw new Error(`${step.folder.name} 中的 Maven 构建 ${IDLE_TIMEOUT / 60000} 分钟内没有结束，已放弃启动前构建。`);
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }

  private exclusive<T>(folder: vscode.WorkspaceFolder, action: () => Promise<T>): Promise<T> {
    const turn = (this.queues.get(folder.uri.fsPath) ?? Promise.resolve()).then(action);
    this.queues.set(folder.uri.fsPath, turn.then(() => undefined, () => undefined));
    return turn;
  }
}

const buildKey = (step: BuildStep) => `${step.folder.uri.fsPath}\n${step.goal}`;
