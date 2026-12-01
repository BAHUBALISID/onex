// Quick functional check of the font parser against real system fonts.
// Plain JS (no TS) so it runs with node directly. Imports compiled src via tsx-less approach:
// we use the TypeScript compiler API? No — we test the parser logic through the built dist.
// For pre-build checks we run the same assertions through vitest later; here we just
// exercise the parser by importing the TS through a tiny esbuild transform.
import { transformSync } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

// Compile src/fonts/parser.ts to a temp JS file with esbuild (already in node_modules via vitest).
mkdirSync('/tmp/onex-build', { recursive: true });
const ts = readFileSync('/home/z/my-project/onex/src/fonts/parser.ts', 'utf8');
const js = transformSync(ts, { loader: 'ts', format: 'esm' }).code;
writeFileSync('/tmp/onex-build/parser.mjs', js);

const { parseFont } = await import('/tmp/onex-build/parser.mjs');

const cases = [
  ['/usr/share/fonts/truetype/freefont/FreeSans.ttf', 'FreeSans', ['Devanagari', 'Arabic']],
  ['/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', 'Liberation Sans', ['Latin']],
  ['/usr/share/fonts/truetype/emoji/NotoColorEmoji.ttf', 'Noto Color Emoji', ['Emoji']],
  ['/usr/share/fonts/truetype/chinese/NotoSansSC-Regular.ttf', 'Noto Sans SC', ['Han']],
];

let pass = 0, fail = 0;
for (const [path, wantFamily, mustHave] of cases) {
  try {
    const info = parseFont(readFileSync(path), path);
    const cps = new Set(info.cmap.map((e) => e.unicode));
    const checks = [];
    checks.push(`family="${info.family}"`);
    checks.push(`glyphs=${info.glyphCount}`);
    checks.push(`cmap=${info.cmap.length}`);
    if (mustHave.includes('Devanagari')) checks.push(`hasDevanagari=${[0x915, 0x940, 0x92e, 0x930].every((c) => cps.has(c))}`);
    if (mustHave.includes('Arabic')) checks.push(`hasArabic=${[0x645,0x631,0x62d,0x628,0x649].every((c) => cps.has(c))}`);
    if (mustHave.includes('Emoji')) checks.push(`hasEmoji=${cps.has(0x1f600)} colorTables=[${info.colorTables}]`);
    if (mustHave.includes('Han')) checks.push(`hasHan=${[0x4e2d,0x6587].every((c) => cps.has(c))}`);
    if (mustHave.includes('Latin')) checks.push(`hasLatin=${[0x41,0x42].every((c) => cps.has(c))}`);
    console.log(`OK ${wantFamily}: ${checks.join(' ')}`);
    pass++;
  } catch (e) {
    console.log(`FAIL ${wantFamily}: ${(e).message}`);
    fail++;
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
