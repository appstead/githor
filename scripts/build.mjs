// Builds the server (tsc → dist/src, dist/test), the page (esbuild → dist/ui) and the page's tests (→ dist/test/ui).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });

const tsc = spawnSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(root, 'tsconfig.json')], { stdio: 'inherit' });
if (tsc.status !== 0) process.exit(tsc.status ?? 1);

const ui = path.join(dist, 'ui');
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'ui', 'main.tsx')],
  bundle: true,
  minify: true,
  sourcemap: true,
  format: 'esm',
  target: ['chrome110', 'safari16', 'firefox115'],
  jsx: 'automatic',
  jsxImportSource: 'preact',
  outfile: path.join(ui, 'app.js'),
  logLevel: 'warning',
});
for (const f of ['index.html', 'styles.css']) fs.copyFileSync(path.join(root, 'src', 'ui', f), path.join(ui, f));
// The dashboard's typeface, so that the page reads as one with it; its Latin part and its Cyrillic one.
for (const set of ['latin', 'cyrillic']) fs.copyFileSync(path.join(root, 'node_modules', '@fontsource-variable', 'onest', 'files', `onest-${set}-wght-normal.woff2`), path.join(ui, `onest-${set}.woff2`));

// Each test is bundled with the page's code; packages stay outside, so Preact is one copy for the page and Testing
// Library. `./dom` stays a module of its own: imported first, it gives the others a DOM before they read it.
const uiTests = path.join(root, 'test', 'ui');
await esbuild.build({
  entryPoints: [path.join(uiTests, 'dom.ts'), ...fs.readdirSync(uiTests).filter((f) => /\.test\.tsx?$/.test(f)).map((f) => path.join(uiTests, f))],
  bundle: true,
  sourcemap: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  outdir: path.join(dist, 'test', 'ui'),
  logLevel: 'warning',
  plugins: [{ name: 'dom-first', setup: (b) => b.onResolve({ filter: /^\.\/dom$/ }, () => ({ path: './dom.js', external: true })) }],
});
