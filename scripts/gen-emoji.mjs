/**
 * Generates src/unicode/emoji-data.ts from official Unicode data:
 *  - emoji-data.txt (emoji properties: Emoji, Emoji_Presentation, ...)
 *  - GraphemeBreakProperty.txt (for grapheme cluster segmentation)
 *
 * Sources (Unicode 16.0.0):
 *   https://www.unicode.org/Public/16.0.0/ucd/emoji/emoji-data.txt
 *   https://www.unicode.org/Public/16.0.0/ucd/auxiliary/GraphemeBreakProperty.txt
 *
 * Run: node scripts/gen-emoji.mjs
 */
import fs from 'node:fs';

function parseRanges(path, wanted) {
  const out = [];
  for (const line of fs.readFileSync(path, 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([0-9A-F]+)(?:\.\.([0-9A-F]+))?\s*;\s*(\w+)/);
    if (!m) continue;
    const prop = m[3];
    if (!wanted.includes(prop)) continue;
    const lo = parseInt(m[1], 16);
    const hi = m[2] ? parseInt(m[2], 16) : lo;
    out.push({ lo, hi, prop });
  }
  return out;
}

const emojiProps = parseRanges('/tmp/emoji-data.txt', [
  'Emoji',
  'Emoji_Presentation',
  'Emoji_Modifier',
  'Emoji_Modifier_Base',
  'Emoji_Component',
  'Extended_Pictographic',
]);
const gbProps = parseRanges('/tmp/GraphemeBreakProperty.txt', [
  'CR',
  'LF',
  'Control',
  'Extend',
  'ZWJ',
  'Regional_Indicator',
  'Prepend',
  'SpacingMark',
  'L',
  'V',
  'T',
  'LV',
  'LVT',
  'ExtPict',
]);

function toFlatTable(ranges, propOrder) {
  // Merge adjacent ranges with the same prop, then flatten as [lo, hi, propIdx]
  const sorted = [...ranges].sort((a, b) => a.lo - b.lo);
  const merged = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && last.prop === r.prop && r.lo <= last.hi + 1) {
      last.hi = Math.max(last.hi, r.hi);
    } else {
      merged.push({ ...r });
    }
  }
  const idx = new Map(propOrder.map((p, i) => [p, i]));
  const flat = [];
  for (const r of merged) flat.push(r.lo, r.hi, idx.get(r.prop));
  return { flat, count: merged.length };
}

const emojiOrder = ['Emoji', 'Emoji_Presentation', 'Emoji_Modifier', 'Emoji_Modifier_Base', 'Emoji_Component', 'Extended_Pictographic'];
const gbOrder = ['CR', 'LF', 'Control', 'Extend', 'ZWJ', 'Regional_Indicator', 'Prepend', 'SpacingMark', 'L', 'V', 'T', 'LV', 'LVT', 'ExtPict'];

const emojiTable = toFlatTable(emojiProps, emojiOrder);
const gbTable = toFlatTable(gbProps, gbOrder);

const out = `// AUTO-GENERATED from Unicode 16.0.0 emoji-data.txt + GraphemeBreakProperty.txt — DO NOT EDIT.
// Generator: scripts/gen-emoji.mjs

/** Emoji property flags derived from emoji-data.txt. */
export const enum EmojiProperty {${emojiOrder.map((p) => `\n  ${p},`).join('')}
}

/** Grapheme cluster break property (subset used by the segmenter). */
export const enum GraphemeBreak {${gbOrder.map((p) => `\n  ${p},`).join('')}
  Any,
}

/** Flat table [lo, hi, EmojiProperty] triplets, sorted by lo. */
export const EMOJI_RANGES: readonly number[] = Object.freeze([${emojiTable.flat.join(', ')}]);

/** Flat table [lo, hi, GraphemeBreak] triplets, sorted by lo. */
export const GRAPHEME_RANGES: readonly number[] = Object.freeze([${gbTable.flat.join(', ')}]);
`;

fs.mkdirSync('src/unicode', { recursive: true });
fs.writeFileSync('src/unicode/emoji-data.ts', out);
console.log(`emoji ranges: ${emojiTable.count}, grapheme ranges: ${gbTable.count}`);
