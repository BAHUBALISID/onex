/**
 * ONEX build script.
 *
 * Produces:
 *   dist/esm/       — ES modules (NodeNext, .js extensions preserved)
 *   dist/cjs/       — CommonJS (bundled per entry point to avoid extension churn)
 *   dist/types/     — .d.ts declarations
 *   dist/cli.cjs    — standalone CLI bundle (no runtime deps beyond playwright-core)
 *
 * ESM output keeps the source layout 1:1 so the package stays debuggable.
 */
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

// 1. ESM: compile the whole tree (NodeNext sources already import with .js specifiers).
// With bundle:false esbuild emits only entry points, so every .ts file must be listed.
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

// 2. CJS: bundle each entry (dependencies are just playwright-core, kept external).
// No banner: the source never uses import.meta or require(), so a CJS bundle
// needs no ESM shims — injecting them made the .cjs output un-parseable
// under require() (SyntaxError: Cannot use import statement outside a module).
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
  });
}

// 3. CLI: single-file CJS bundle. A bin script needs a shebang so the OS
// dispatches it to node when invoked through the .bin symlink.
await build({
  entryPoints: [path.join(root, 'src/cli.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: false,
  outfile: path.join(dist, 'cli.cjs'),
  external: ['playwright-core'],
  banner: { js: '#!/usr/bin/env node' },
});

// 4. Types: tsc --emitDeclarationOnly
execSync(`npx tsc -p "${root}/tsconfig.json"`, { stdio: 'inherit', cwd: root });

// 5. Fix types outdir layout: tsconfig emits src/** -> dist/types/**
// Move dist/types/{unicode,fonts,...} next to the root index.d.ts (they already are).
console.log('\nbuild complete');
const esmFiles = fs.readdirSync(path.join(dist, 'esm'), { recursive: true }).filter((f) => String(f).endsWith('.js')).length;
const cjsFiles = fs.readdirSync(path.join(dist, 'cjs')).length;
console.log(`esm modules: ${esmFiles}, cjs bundles: ${cjsFiles}`);
