import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Use ESM path resolution APIs available on the declared Node 18 minimum.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const versionDefine = JSON.stringify(pkg.version);

fs.rmSync(dist, { recursive: true, force: true });

function collectTsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

// Recurse manually because readdirSync's recursive option is unavailable on Node 18.
function countFilesWithExtension(dir, extension) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countFilesWithExtension(full, extension);
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      count++;
    }
  }
  return count;
}

const entries = {
  index: 'src/index.ts',
  unicode: 'src/unicode/index.ts',
  fonts: 'src/fonts/index.ts',
  merge: 'src/merge/index.ts',
  inspect: 'src/inspect/index.ts',
  optimize: 'src/optimize/index.ts',
  puppeteer: 'src/puppeteer/index.ts',
  server: 'src/server/index.ts',
  mcp: 'src/mcp/index.ts',
};

const allTs = collectTsFiles(path.join(root, 'src'));
await build({
  bundle: false,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  sourcemap: false,
  logLevel: 'warning',
  entryPoints: allTs,
  outbase: path.join(root, 'src'),
  outdir: path.join(dist, 'esm'),
  define: { __ONEX_VERSION__: versionDefine },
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
    define: {
      'import.meta.url': '__filename',
      __ONEX_VERSION__: versionDefine,
    },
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
  define: {
    'import.meta.url': '__filename',
    __ONEX_VERSION__: versionDefine,
  },
  banner: { js: '#!/usr/bin/env node' },
});

execSync(`npx tsc -p "${path.join(root, 'tsconfig.json')}"`, { stdio: 'inherit', cwd: root });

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
const esmFiles = countFilesWithExtension(path.join(dist, 'esm'), '.js');
const cjsFiles = fs.readdirSync(path.join(dist, 'cjs')).length;
console.log(`esm modules: ${esmFiles}, cjs bundles: ${cjsFiles}, bundled fonts: ${fontCount}`);
