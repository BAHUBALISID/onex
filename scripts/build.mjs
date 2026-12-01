import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });

const entries = {
  index: 'src/index.ts',
  unicode: 'src/unicode/index.ts',
  fonts: 'src/fonts/index.ts',
  merge: 'src/merge/index.ts',
  inspect: 'src/inspect/index.ts',
  optimize: 'src/optimize/index.ts',
};

const shared = {
  bundle: false,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  sourcemap: false,
  logLevel: 'warning',
};

const allTs = execSync(`find "${path.join(root, 'src')}" -name '*.ts'`, { encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter(Boolean);
await build({
  ...shared,
  entryPoints: allTs,
  outbase: path.join(root, 'src'),
  outdir: path.join(dist, 'esm'),
});

for (const name of Object.keys(entries)) {
  await build({
    entryPoints: [path.join(root, entries[name])],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    sourcemap: false,
    outfile: path.join(dist, 'cjs', name === 'index' ? 'index.cjs' : `${name}.cjs`),
    external: ['playwright-core'],
    define: { 'import.meta.url': '__filename' },
  });
}

await build({
  entryPoints: [path.join(root, 'src/cli.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: false,
  outfile: path.join(dist, 'cli.cjs'),
  external: ['playwright-core'],
  define: { 'import.meta.url': '__filename' },
  banner: { js: '#!/usr/bin/env node' },
});


execSync(`npx tsc -p "${root}/tsconfig.json"`, { stdio: 'inherit', cwd: root });


const fontsSrc = path.join(root, 'src', 'fonts', 'assets');
const fontsOut = path.join(dist, 'fonts');
fs.mkdirSync(fontsOut, { recursive: true });
let fontCount = 0;
for (const f of fs.readdirSync(fontsSrc)) {
  if (f.endsWith('.ttf') || f.endsWith('.otf')) {
    fs.copyFileSync(path.join(fontsSrc, f), path.join(fontsOut, f));
    fontCount++;
  }
}

console.log('\nbuild complete');
const esmFiles = fs.readdirSync(path.join(dist, 'esm'), { recursive: true }).filter((f) => String(f).endsWith('.js')).length;
const cjsFiles = fs.readdirSync(path.join(dist, 'cjs')).length;
console.log(`esm modules: ${esmFiles}, cjs bundles: ${cjsFiles}, bundled fonts: ${fontCount}`);
