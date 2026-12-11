import * as vscode from 'vscode';
import * as path from 'node:path';

/* Minimal XML reader for pom.xml: elements, attributes, text. Comments, CDATA and processing
 * instructions are handled; namespaces are ignored (POMs use one default namespace). */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<\/([^>]+)>|<([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = token.exec(source))) {
    const [, cdata, closing, opening, attributeText, selfClosing, plain] = match;
    if (closing) { if (stack.length > 1) stack.pop(); continue; }
    if (opening) {
      const node: XmlNode = { name: opening, attrs: {}, children: [], text: '' };
      const attr = /([^\s=\/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let entry: RegExpExecArray | null;
      while ((entry = attr.exec(attributeText))) node.attrs[entry[1]] = entry[2] ?? entry[3] ?? '';
      stack[stack.length - 1].children.push(node);
      if (!selfClosing) stack.push(node);
      continue;
    }
    const chunk = cdata !== undefined ? cdata : plain;
    if (chunk) stack[stack.length - 1].text += chunk;
  }
  return root;
}

export const child = (node: XmlNode | undefined, name: string): XmlNode | undefined => node?.children.find(item => item.name === name);
export const children = (node: XmlNode | undefined, name: string): XmlNode[] => node?.children.filter(item => item.name === name) ?? [];
export const text = (node: XmlNode | undefined, name: string): string => child(node ?? { name: '', attrs: {}, children: [], text: '' }, name)?.text.trim() ?? '';

export interface PomProfile { id: string; activeByDefault: boolean; project: string; }
export interface PomPlugin { groupId: string; artifactId: string; version: string; }
export interface PomRepository { id: string; url: string; }

export interface PomProject {
  pomPath: string;
  groupId: string;
  artifactId: string;
  version: string;
  name: string;
  packaging: string;
  parentArtifactId?: string;
  modules: string[];
  profiles: PomProfile[];
  plugins: PomPlugin[];
  repositories: PomRepository[];
}

export const normalize = (file: string) => path.resolve(file).replace(/\\/g, '/');

export async function readPom(file: string): Promise<PomProject | undefined> {
  let source: string;
  try { source = await vscode.workspace.fs.readFile(vscode.Uri.file(file)).then(buffer => Buffer.from(buffer).toString('utf8')); }
  catch { return undefined; }
  const project = child(parseXml(source), 'project');
  if (!project) return undefined;
  const properties = new Map((child(project, 'properties')?.children ?? [])
    .map(entry => [entry.name, entry.text.trim()] as [string, string]));
  const base = {
    groupId: text(project, 'groupId') || text(child(project, 'parent'), 'groupId'),
    artifactId: text(project, 'artifactId'),
    version: text(project, 'version') || text(child(project, 'parent'), 'version')
  };
  /* POM placeholders such as ${project.artifactId} or ${revision} inside names, versions and URLs. */
  const resolve = (value: string, depth = 0): string => value.replace(/\$\{([^}]+)\}/g, (whole, key: string) => {
    const own: Record<string, string> = { 'project.groupId': base.groupId, 'project.artifactId': base.artifactId, 'project.version': base.version, 'pom.groupId': base.groupId, 'pom.artifactId': base.artifactId, 'pom.version': base.version };
    const found = own[key] ?? properties.get(key);
    return found === undefined || depth > 8 ? whole : resolve(found, depth + 1);
  });
  const plugins = (node: XmlNode | undefined): PomPlugin[] => children(child(node ?? project, 'plugins'), 'plugin').map(entry => ({
    groupId: resolve(text(entry, 'groupId')) || 'org.apache.maven.plugins', artifactId: resolve(text(entry, 'artifactId')), version: resolve(text(entry, 'version'))
  })).filter(entry => entry.artifactId);
  const repositories = (container: string): PomRepository[] => children(child(project, container), 'repository').map(entry => ({
    id: resolve(text(entry, 'id')), url: resolve(text(entry, 'url'))
  })).filter(entry => entry.id || entry.url);
  return {
    pomPath: normalize(file),
    groupId: resolve(base.groupId),
    artifactId: resolve(base.artifactId),
    version: resolve(base.version),
    name: resolve(text(project, 'name')),
    packaging: text(project, 'packaging') || 'jar',
    parentArtifactId: text(child(project, 'parent'), 'artifactId') || undefined,
    modules: children(child(project, 'modules'), 'module').map(entry => entry.text.trim()).filter(Boolean),
    profiles: children(child(project, 'profiles'), 'profile').map(entry => ({
      id: text(entry, 'id'), activeByDefault: text(child(entry, 'activation'), 'activeByDefault') === 'true', project: ''
    })).filter(entry => entry.id),
    plugins: [...plugins(child(child(project, 'build'), 'pluginManagement')), ...plugins(child(project, 'build'))],
    repositories: [...repositories('repositories'), ...repositories('pluginRepositories')]
  };
}

export interface PomWorkspace {
  projects: PomProject[];
  byPath: Map<string, PomProject>;
  roots: PomProject[];
  modulesOf: Map<string, PomProject[]>;
}

/* IDEA's Maven tool window: aggregators with their modules nested, no workspace-folder layer. */
export function organize(projects: PomProject[]): PomWorkspace {
  const byPath = new Map(projects.map(project => [project.pomPath, project]));
  const modulesOf = new Map<string, PomProject[]>();
  const nested = new Set<string>();
  for (const project of projects) {
    const modules = project.modules.map(module => byPath.get(normalize(path.join(path.dirname(project.pomPath), module, 'pom.xml'))))
      .filter((module): module is PomProject => !!module);
    modulesOf.set(project.pomPath, modules);
    for (const module of modules) nested.add(module.pomPath);
  }
  const byName = (a: PomProject, b: PomProject) => (a.name || a.artifactId).localeCompare(b.name || b.artifactId);
  return { projects, byPath, modulesOf, roots: projects.filter(project => !nested.has(project.pomPath)).sort(byName) };
}

/* Every pom.xml under the given workspace folders, with the same exclusions as Maven for Java. */
export async function discover(folders: readonly vscode.WorkspaceFolder[] = vscode.workspace.workspaceFolders || []): Promise<PomWorkspace> {
  // maven.excludedFolders is resource-scoped: "Unlink" writes it per workspace folder, so read it the same way.
  const excluded = (scope?: vscode.Uri) => `{${vscode.workspace.getConfiguration('maven', scope).get<string[]>('excludedFolders', []).join(',')}}`;
  const uris = folders.length ?
    (await Promise.all(folders.map(folder => vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/pom.xml'), excluded(folder.uri))))).flat() :
    await vscode.workspace.findFiles('**/pom.xml', excluded());
  const projects = (await Promise.all(uris.map(uri => readPom(uri.fsPath)))).filter((project): project is PomProject => !!project);
  for (const project of projects) for (const profile of project.profiles) profile.project = project.name || project.artifactId;
  return organize(projects);
}

/* Plugin prefix and goals for the IDEA "Plugins" tree. Unknown plugins get a free-form goal prompt. */
const KNOWN_GOALS: Record<string, string[]> = {
  'spring-boot': ['run', 'build-image', 'build-info', 'repackage', 'help'],
  compiler: ['compile', 'testCompile'], surefire: ['test'], failsafe: ['integration-test', 'verify'],
  resources: ['resources', 'testResources', 'copy-resources'], jar: ['jar', 'test-jar'], war: ['war'], ear: ['ear'],
  install: ['install'], deploy: ['deploy'], clean: ['clean'], site: ['site', 'site-deploy'], verifier: ['verify'],
  dependency: ['tree', 'sources', 'resolve-sources', 'resolve', 'analyze', 'copy-dependencies', 'purge-local-repository'],
  assembly: ['single'], shade: ['shade'], source: ['jar', 'jar-no-fork', 'aggregate'], javadoc: ['jar', 'javadoc'],
  enforcer: ['enforce'], 'git-commit-id': ['revision'], frontend: ['install-node-and-npm', 'npm', 'pnpm', 'yarn'],
  jacoco: ['prepare-agent', 'report', 'check'], antrun: ['run'], exec: ['exec', 'java'],
  'build-helper': ['add-source', 'add-resource', 'parse-version'], flatten: ['flatten', 'clean'],
  docker: ['build', 'push', 'run'], dockerfile: ['build', 'push'], protobuf: ['compile', 'compile-custom'],
  versions: ['display-dependency-updates', 'display-plugin-updates', 'set'], help: ['effective-pom', 'effective-settings', 'describe', 'all-profiles'],
  'properties-maven': ['read-project-properties', 'write-project-properties'], 'maven-clean': ['clean']
};

export function pluginPrefix(plugin: PomPlugin): string {
  return plugin.artifactId.replace(/-maven-plugin$/, '').replace(/^maven-(.+)-plugin$/, '$1').replace(/-plugin$/, '');
}
export const knownGoals = (plugin: PomPlugin): string[] | undefined => KNOWN_GOALS[pluginPrefix(plugin)];
