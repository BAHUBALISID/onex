/**
 * Generates src/unicode/script-data.ts from official Unicode UCD Scripts.txt.
 * Data source: https://www.unicode.org/Public/16.0.0/ucd/Scripts.txt (Unicode 16.0.0)
 *
 * The generator merges adjacent ranges with the same script into single
 * entries and emits a compact typed array so runtime lookup is a binary
 * search over flat numbers (no per-codepoint object allocation).
 *
 * Run: node scripts/gen-scripts.mjs   (requires /tmp/Scripts.txt)
 */
import fs from 'node:fs';

const src = fs.readFileSync('/tmp/Scripts.txt', 'utf8');

const ranges = [];
for (const line of src.split('\n')) {
  if (!line || line.startsWith('#')) continue;
  const m = line.match(/^([0-9A-F]+)(?:\.\.([0-9A-F]+))?\s*;\s*(\w+)/);
  if (!m) continue;
  const lo = parseInt(m[1], 16);
  const hi = m[2] ? parseInt(m[2], 16) : lo;
  const script = m[3];
  if (script === 'Unknown' || script === 'Common' || script === 'Inherited') continue; // handled by separate logic
  ranges.push({ lo, hi, script });
}
ranges.sort((a, b) => a.lo - b.lo);

// Merge adjacent/contiguous ranges of the same script
const merged = [];
for (const r of ranges) {
  const last = merged[merged.length - 1];
  if (last && last.script === r.script && r.lo <= last.hi + 1) {
    last.hi = Math.max(last.hi, r.hi);
  } else {
    merged.push({ ...r });
  }
}

// Flatten to [lo, hi, scriptIndex, ...]
const scripts = [...new Set(merged.map((r) => r.script))].sort();
const scriptIndex = new Map(scripts.map((s, i) => [s, i]));

const flat = [];
for (const r of merged) {
  flat.push(r.lo, r.hi, scriptIndex.get(r.script));
}

const scriptList = scripts.map((s) => `'${s}'`).join(' | ');
const out = `// AUTO-GENERATED from Unicode 16.0.0 UCD Scripts.txt — DO NOT EDIT BY HAND.
// Generator: scripts/gen-scripts.mjs. Regenerate when bumping the Unicode version.

export type ScriptCode =
  ${scriptList}
  | 'Common'
  | 'Inherited'
  | 'Unknown';

/** Human-readable names for diagnostics reports. */
export const SCRIPT_NAMES: Readonly<Record<ScriptCode, string>> = Object.freeze({
${scripts.map((s) => `  ${s}: '${s}',`).join('\n')}
  Common: 'Common (digits, punctuation, space)',
  Inherited: 'Inherited (combining marks, variation selectors)',
  Unknown: 'Unknown',
} as Record<ScriptCode, string>);

/** Flat range table: [lo, hi, scriptIndex] triplets, sorted by lo. */
export const SCRIPT_RANGES: readonly number[] = Object.freeze([${flat.join(', ')}]);

/** Index into SCRIPT_RANGES triplets -> ScriptCode. */
export const SCRIPT_LIST: readonly ScriptCode[] = Object.freeze([${scripts.map((s) => `'${s}'`).join(', ')}]);
`;

fs.mkdirSync('src/unicode', { recursive: true });
fs.writeFileSync('src/unicode/script-data.ts', out);
console.log(
  `scripts: ${scripts.length}, merged ranges: ${merged.length}, flat entries: ${flat.length}`,
);
console.log('Script list:', scripts.join(', '));
