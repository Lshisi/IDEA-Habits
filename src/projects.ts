import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

type ProjectItem = vscode.QuickPickItem & { uri?: vscode.Uri; command?: string };

function decodeXml(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (encoded, entity: string) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x';
      const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return String.fromCodePoint(point);
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[entity.toLowerCase()] || encoded;
  });
}

function jetBrainsConfigRoot(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'JetBrains');
  if (process.platform === 'win32') return path.join(process.env.APPDATA!, 'JetBrains');
  return path.join(os.homedir(), '.config', 'JetBrains');
}

async function readJetBrainsRecentProjects(): Promise<string[]> {
  const root = jetBrainsConfigRoot();
  let products: string[];
  try { products = await fs.readdir(root); } catch { return []; }
  const configs = await Promise.all(products
    .filter(product => /^(IntelliJIdea|WebStorm|PyCharm|GoLand|CLion|RustRover|PhpStorm|Rider|DataGrip)\d+\.\d+$/.test(product))
    .map(async product => {
      try { return await fs.readFile(path.join(root, product, 'options', 'recentProjects.xml'), 'utf8'); }
      catch { return ''; }
    }));
  const projects = new Map<string, number>();
  for (const xml of configs) {
    for (const match of xml.matchAll(/<entry\b[^>]*\/>|<entry\b[^>]*\bkey="([^"]+)"[^>]*>([\s\S]*?)<\/entry>/g)) {
      const [, key, body] = match;
      if (!key || /\bhidden="true"/.test(body)) continue;
      const file = decodeXml(key).replaceAll('$USER_HOME$', os.homedir());
      if (!path.isAbsolute(file) || file.includes('$')) continue;
      const timestamp = Number(body.match(/name="activationTimestamp"\s+value="(\d+)"/)?.[1] || 0);
      const normalized = path.resolve(file);
      projects.set(normalized, Math.max(projects.get(normalized) || 0, timestamp));
    }
  }
  return [...projects].sort((a, b) => b[1] - a[1]).map(([file]) => file);
}

export function registerProjectSwitcher(context: vscode.ExtensionContext): void {
  const recentKey = 'recentProjectUris';
  const remember = async (uri: vscode.Uri): Promise<void> => {
    const value = uri.toString();
    const saved = context.globalState.get<string[]>(recentKey, []);
    await context.globalState.update(recentKey, [value, ...saved.filter(item => item !== value)].slice(0, 80));
  };
  const openProject = async (uri: vscode.Uri): Promise<void> => {
    const name = path.basename(uri.fsPath);
    const target = await vscode.window.showInformationMessage(`打开项目“${name}”`, {
      modal: true, detail: '要在当前窗口中打开，还是另开一个窗口？'
    }, '取消', '新窗口', '当前窗口');
    if (!target || target === '取消') return;
    await remember(uri);
    await vscode.commands.executeCommand('vscode.openFolder', uri, {
      forceNewWindow: target === '新窗口', forceReuseWindow: target === '当前窗口'
    });
  };
  const browse = async (): Promise<void> => {
    const selected = await vscode.window.showOpenDialog({
      title: '打开项目', openLabel: '打开', canSelectFiles: true, canSelectFolders: true, canSelectMany: false,
      filters: { 'VS Code 工作区': ['code-workspace'] }
    });
    if (selected?.[0]) await openProject(selected[0]);
  };
  const openRecent = async (): Promise<void> => {
    const saved = context.globalState.get<string[]>(recentKey, []);
    const current = vscode.workspace.workspaceFile || vscode.workspace.workspaceFolders?.[0]?.uri;
    const imported = (await readJetBrainsRecentProjects()).map(file => vscode.Uri.file(file).toString());
    const unique = [...new Set([...(current ? [current.toString()] : []), ...saved, ...imported])];
    const projects = await Promise.all(unique.map(async (value): Promise<ProjectItem | undefined> => {
      const uri = vscode.Uri.parse(value);
      let stat: vscode.FileStat;
      try { stat = await vscode.workspace.fs.stat(uri); } catch { return undefined; }
      const workspace = path.extname(uri.path) === '.code-workspace';
      if (!(stat.type & vscode.FileType.Directory) && !workspace) return undefined;
      const name = path.basename(uri.fsPath, workspace ? '.code-workspace' : '');
      return {
        label: `$(folder-opened) ${name}${workspace ? '（工作区）' : ''}`,
        description: uri.fsPath,
        detail: uri.toString() === current?.toString() ? '当前工作区' : undefined, uri
      };
    }));
    const items: ProjectItem[] = [
      { label: '$(folder-opened) 打开目录或工作区…', command: 'ideaHabits.openProject' },
      { label: '$(history) VS Code 最近打开…', command: 'workbench.action.openRecent' },
      { label: '最近项目（包含 IDEA 项目）', kind: vscode.QuickPickItemKind.Separator },
      ...projects.filter((item): item is ProjectItem => !!item).slice(0, 80)
    ];
    const project = await vscode.window.showQuickPick(items, {
      title: '最近项目', placeHolder: '选择项目，可按名称或路径查找', matchOnDescription: true
    });
    if (project?.command) await vscode.commands.executeCommand(project.command);
    else if (project?.uri) await openProject(project.uri);
  };

  const status = vscode.window.createStatusBarItem('ideaHabits.projectSwitcher', vscode.StatusBarAlignment.Left, 90);
  status.name = '最近项目';
  status.command = 'ideaHabits.openRecentProject';
  status.tooltip = '切换项目：最近项目 / 打开目录或工作区';
  const updateStatus = (): void => {
    const name = vscode.workspace.name || '项目';
    status.text = `$(folder-opened) ${name.length > 28 ? name.slice(0, 27) + '…' : name} $(chevron-down)`;
  };
  updateStatus();
  status.show();
  context.subscriptions.push(status, vscode.workspace.onDidChangeWorkspaceFolders(updateStatus),
    vscode.commands.registerCommand('ideaHabits.openRecentProject', openRecent),
    vscode.commands.registerCommand('ideaHabits.openProject', browse));
}
