import * as vscode from 'vscode';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { realpath, stat } from 'node:fs/promises';

export interface MavenGoal {
  pomPath: string;
  goal: string;
}

export interface MavenRunOptions {
  /* Saves the command to the Maven history; off for builds the plugin starts on its own. */
  record?: boolean;
  /* Terminates the Maven process as soon as the token is cancelled. */
  token?: vscode.CancellationToken;
}

interface MavenEnvironmentVariable {
  environmentVariable: string;
  value: string;
}

const TASK_SOURCE = 'IDEA Habits · Maven';

function expandHome(file: string): string {
  return /^~[\\/]/.test(file) ? path.join(homedir(), file.slice(2)) : file;
}

function splitArguments(input: string): string[] {
  const args: string[] = [];
  let value = '';
  let quote = '';
  let hasArgument = false;
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    const next = input[index + 1];
    if (character === '\\' && next && (quote === '"' && /["\\]/.test(next) || !quote && /[\s"'\\]/.test(next))) {
      value += next;
      index++;
    } else if (quote) {
      if (character === quote) quote = '';
      else value += character;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (/\s/.test(character)) {
      if (hasArgument) args.push(value);
      value = '';
      hasArgument = false;
      continue;
    } else {
      value += character;
    }
    hasArgument = true;
  }
  if (quote) throw new Error('Maven 命令中的引号没有成对闭合。');
  if (hasArgument) args.push(value);
  return args;
}

export class MavenRunner {
  private readonly active = new Set<string>();
  private readonly allowedExecutables = new Set<string>();

  constructor(private readonly log: (text: string) => void, private readonly record: (entry: MavenGoal) => Promise<void>) {}

  busy(folderPath: string): boolean {
    return this.active.has(folderPath) || this.taskRunning(folderPath);
  }

  private taskRunning(folderPath: string): boolean {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folderPath));
    if (!folder) return false;
    return vscode.tasks.taskExecutions.some(({ task }) => {
      const execution = task.execution;
      if (!(execution instanceof vscode.ProcessExecution)) return false;
      const cwd = execution.options?.cwd;
      if (cwd !== folderPath && cwd !== `\${workspaceFolder:${folder.name}}`) return false;
      return /^(mvn|mvnw)(\.cmd|\.bat|\.exe)?$/i.test(path.basename(execution.process)) ||
        execution.process === '${config:maven.executable.path}';
    });
  }

  async run(selection: readonly MavenGoal[], { record = true, token }: MavenRunOptions = {}): Promise<boolean> {
    if (!vscode.workspace.isTrusted) throw new Error('执行 Maven 需要信任当前工作区。');
    const projects = new Map<string, Set<string>>();
    const folders = new Set<string>();
    for (const { pomPath, goal } of selection) {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(pomPath));
      if (!folder) throw new Error('该 Maven 项目不在当前工作区内。');
      folders.add(folder.uri.fsPath);
      const goals = projects.get(pomPath) ?? new Set<string>();
      goals.add(goal);
      projects.set(pomPath, goals);
    }
    if (folders.size === 0 || [...folders].some(folder => this.busy(folder))) return false;
    for (const folder of folders) this.active.add(folder);
    try {
      for (const [pomPath, goals] of projects) {
        if (token?.isCancellationRequested) return false;
        const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(pomPath));
        if (!folder) throw new Error('该 Maven 项目已移出工作区。');
        const completed = await this.execute(folder, pomPath, [...goals], record, token);
        if (!completed) return false;
      }
      return true;
    } finally {
      for (const folder of folders) this.active.delete(folder);
    }
  }

  private async executable(config: vscode.WorkspaceConfiguration, folder: vscode.WorkspaceFolder, pomPath: string): Promise<string | undefined> {
    const configured = expandHome(config.get<string>('executable.path', '').trim());
    if (configured) {
      const absolute = path.isAbsolute(configured);
      const resolved = absolute ? await realpath(configured) : configured;
      if (absolute && !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(resolved))) return configured;
      const approval = absolute ? resolved : `${folder.uri.fsPath}:${configured}`;
      if (!this.allowedExecutables.has(approval)) {
        const allow = '允许执行';
        const answer = await vscode.window.showWarningMessage(
          `配置的 Maven 可执行文件 ${configured} 使用相对路径或指向工作区。是否允许运行？`, { modal: true }, allow);
        if (answer !== allow) return;
        this.allowedExecutables.add(approval);
      }
      return configured;
    }
    if (config.get<boolean>('executable.preferMavenWrapper', true)) {
      const wrapper = process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw';
      for (let directory = path.dirname(pomPath); ; directory = path.dirname(directory)) {
        const candidate = path.join(directory, wrapper);
        try {
          if ((await stat(candidate)).isFile()) return candidate;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        if (path.relative(folder.uri.fsPath, directory) === '') break;
      }
    }
    return 'mvn';
  }

  private async execute(folder: vscode.WorkspaceFolder, pomPath: string, goals: readonly string[], record: boolean, token?: vscode.CancellationToken): Promise<boolean> {
    const config = vscode.workspace.getConfiguration('maven', vscode.Uri.file(pomPath));
    const executable = await this.executable(config, folder, pomPath);
    if (!executable) return false;
    const mavenOptions = config.get<string | string[]>('executable.options', '');
    const settingsFile = config.get<string | null>('settingsFile');
    const environment = config.get<MavenEnvironmentVariable[]>('terminal.customEnv', []);
    const args = [
      '-f', pomPath,
      ...(settingsFile ? ['-s', expandHome(settingsFile)] : []),
      ...goals.flatMap(splitArguments),
      ...(Array.isArray(mavenOptions) ? mavenOptions.flatMap(splitArguments) : splitArguments(mavenOptions))
    ];
    const options = {
      cwd: folder.uri.fsPath,
      env: Object.fromEntries(environment.map(entry => [entry.environmentVariable, entry.value]))
    };
    const execution = process.platform === 'win32'
      ? new vscode.ShellExecution(`$ErrorActionPreference = 'Stop'; & ${[executable, ...args].map(value => `'${value.replace(/'/g, "''")}'`).join(' ')}; exit $LASTEXITCODE`, {
        ...options, executable: 'powershell.exe', shellArgs: ['-NoProfile', '-Command']
      })
      : new vscode.ProcessExecution(executable, args, options);
    const goal = goals.join(' ');
    const label = `${path.relative(folder.uri.fsPath, pomPath)} · ${goal}`;
    const task = new vscode.Task({ type: 'ideaHabitsMaven', pomPath, goal }, folder, label, TASK_SOURCE, execution);
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated };
    this.log(`maven · ${pomPath} · ${goal}`);
    return this.runTask(task, folder, { pomPath, goal }, record, token);
  }

  private async runTask(task: vscode.Task, folder: vscode.WorkspaceFolder, entry: MavenGoal, record: boolean, token?: vscode.CancellationToken): Promise<boolean> {
    const matches = ({ execution }: vscode.TaskEndEvent) => execution.task.source === TASK_SOURCE &&
      execution.task.name === task.name && (execution.task.scope as vscode.WorkspaceFolder)?.uri?.fsPath === folder.uri.fsPath;
    let exitCode: number | undefined;
    const listeners: vscode.Disposable[] = [];
    const finished = new Promise<boolean>(resolve => {
      listeners.push(
        vscode.tasks.onDidEndTaskProcess(event => { if (matches(event)) exitCode = event.exitCode; }),
        vscode.tasks.onDidEndTask(event => { if (matches(event)) resolve(exitCode === 0); })
      );
    });
    try {
      const execution = await vscode.tasks.executeTask(task);
      if (token) listeners.push(token.onCancellationRequested(() => execution.terminate()));
      if (record) void this.record(entry).catch(error => this.log(`maven · 保存命令记录失败 · ${String(error)}`));
      return await finished;
    } finally {
      for (const listener of listeners) listener.dispose();
    }
  }
}
