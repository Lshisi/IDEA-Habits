import { build } from 'esbuild';
import { copyFile, rm } from 'node:fs/promises';

await rm(new URL('../dist/', import.meta.url), { recursive: true, force: true });
await build({ entryPoints: ['webview/diffView.js'], bundle: true, minify: true, target: 'es2022', outfile: 'dist/diffView.js' });
await build({ entryPoints: ['webview/mergeView.js'], bundle: true, minify: true, target: 'es2022', outfile: 'dist/mergeView.js' });
await build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  mainFields: ['module', 'main'],
  packages: 'bundle',
  external: ['vscode'],
  outfile: 'dist/extension.js'
});
await copyFile('node_modules/vscode-oniguruma/release/onig.wasm', 'dist/onig.wasm');
for (const [name, file] of [['diff', 'LICENSE'], ['jsonc-parser', 'LICENSE.md'], ['vscode-textmate', 'LICENSE.md'], ['vscode-textmate', 'ThirdPartyNotices.txt'], ['vscode-oniguruma', 'LICENSE.txt'], ['vscode-oniguruma', 'NOTICES.txt']]) {
  await copyFile(`node_modules/${name}/${file}`, `dist/${name}-${file === 'LICENSE' ? 'LICENSE.txt' : file}`);
}
for (const name of ['@codemirror/state', '@codemirror/view', '@codemirror/commands', '@codemirror/search', '@codemirror/language', '@codemirror/collab', '@codemirror/streamparser', '@lezer/common', '@lezer/highlight', '@lezer/lr', '@marijn/find-cluster-break', 'crelt', 'style-mod', 'w3c-keyname']) {
  await copyFile(`node_modules/${name}/LICENSE`, `dist/${name.replaceAll('/', '-')}-LICENSE.txt`);
}
