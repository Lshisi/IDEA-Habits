import { createVSIX } from '@vscode/vsce';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const { name, version } = JSON.parse(await readFile('package.json', 'utf8'));
const tag = `v${version}`;
const directory = join('releases', tag);

await mkdir(directory, { recursive: true });
await copyFile(join('docs', 'releases', `${tag}.md`), join(directory, 'CHANGELOG.md'));
await createVSIX({ packagePath: join(directory, `${name}-${version}.vsix`), dependencies: false, allowMissingRepository: true });
