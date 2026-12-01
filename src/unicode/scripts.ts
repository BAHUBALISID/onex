/**
 * ONEX — Unicode script detection.
 *
 * The range table is generated from the official Unicode UCD Scripts.txt
 * (see scripts/gen-scripts.mjs); lookup is a binary search over flat
 * number triplets so scanning a document is allocation-light.
 *
 * `Common` (digits, spaces, punctuation) and `Inherited` (combining marks,
 * variation selectors) are resolved contextually: a Common code point is
 * reported as the surrounding script when neighbours agree, otherwise as
 * Common. This mirrors how font fallback is decided in real renderers.
 */
import { SCRIPT_LIST, SCRIPT_RANGES, SCRIPT_NAMES, type ScriptCode } from './script-data.js';

export { SCRIPT_NAMES };
export type { ScriptCode };

/** Direction of a script run, used for bidi diagnostics. */
export type ScriptDirection = 'ltr' | 'rtl';

const RTL_SCRIPTS: ReadonlySet<string> = new Set(
  [
    'Arabic',
    'Hebrew',
    'Thaana',
    'Nko',
    'Samaritan',
    'Mandaic',
    'Syriac',
    'Phoenician',
    'Imperial_Aramaic',
    'Nabataean',
    'Palmyrene',
    'Manichaean',
    'Old_Hungarian',
    'Old_Italic',
    'Old_Turkic',
    'Old_North_Arabian',
    'Old_South_Arabian',
    'Cypriot',
    'Adlam',
    'Hanifi_Rohingya',
    'Yezidi',
    'Garay',
  ].filter((s) => SCRIPT_LIST.includes(s as ScriptCode)),
);

/** Returns true when the script is written right-to-left. */
export function isRtlScript(script: ScriptCode): boolean {
  return RTL_SCRIPTS.has(script);
}

/** Detect the script of a single code point (no context resolution). */
export function detectScript(cp: number): ScriptCode {
  if (cp < 0 || cp > 0x10ffff) return 'Unknown';
  // Fast path for ASCII letters — the most common case.
  if (cp >= 0x41 && cp <= 0x5a) return 'Latin';
  if (cp >= 0x61 && cp <= 0x7a) return 'Latin';
  if (cp >= 0x30 && cp <= 0x39) return 'Common';
  const t = SCRIPT_RANGES;
  let lo = 0;
  let hi = t.length / 3 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const base = mid * 3;
    if (cp < t[base]) hi = mid - 1;
    else if (cp > t[base + 1]) lo = mid + 1;
    else return SCRIPT_LIST[t[base + 2]];
  }
  // Inherited ranges are not in the main table; check known blocks.
  if (
    (cp >= 0x0300 && cp <= 0x036f) || // combining diacritical marks
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) || // variation selectors
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    (cp >= 0x200c && cp <= 0x200d) // ZWJ / ZWNJ
  ) {
    return 'Inherited';
  }
  return 'Common';
}

/** A run of consecutive code points sharing one script. */
export interface ScriptRun {
  script: ScriptCode;
  start: number;
  end: number; // exclusive
  /** Resolved direction of the run. */
  direction: ScriptDirection;
}

/**
 * Split text into script runs, resolving Common/Inherited code points to
 * the neighbouring script when the neighbours agree (e.g. the digits and
 * dashes inside a Devanagari sentence become part of the Devanagari run).
 */
export function splitIntoScriptRuns(text: string): ScriptRun[] {
  const cps = [...text].map((ch) => ch.codePointAt(0)!);
  const n = cps.length;
  if (n === 0) return [];

  // Pass 1: raw script per code point.
  const raw: ScriptCode[] = new Array(n);
  for (let i = 0; i < n; i++) raw[i] = detectScript(cps[i]);

  // Pass 2: resolve Common/Inherited using neighbouring scripts.
  const resolved: ScriptCode[] = raw.slice();
  for (let i = 0; i < n; i++) {
    if (raw[i] !== 'Common' && raw[i] !== 'Inherited') continue;
    // Find the nearest strong script before and after.
    let before: ScriptCode | undefined;
    for (let j = i - 1; j >= 0; j--) {
      if (raw[j] !== 'Common' && raw[j] !== 'Inherited' && raw[j] !== 'Unknown') {
        before = raw[j];
        break;
      }
    }
    let after: ScriptCode | undefined;
    for (let j = i + 1; j < n; j++) {
      if (raw[j] !== 'Common' && raw[j] !== 'Inherited' && raw[j] !== 'Unknown') {
        after = raw[j];
        break;
      }
    }
    if (before && before === after) resolved[i] = before;
    else if (before && !after) resolved[i] = before;
    else if (!before && after) resolved[i] = after;
    // else leave Common
  }

  // Pass 3: merge equal neighbours into runs.
  const runs: ScriptRun[] = [];
  let start = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || resolved[i] !== resolved[start]) {
      const script = resolved[start];
      runs.push({
        script,
        start,
        end: i,
        direction: isRtlScript(script) ? 'rtl' : 'ltr',
      });
      start = i;
    }
  }
  return runs;
}

/** All distinct scripts in a text, with per-script character counts. */
export function detectScripts(text: string): Map<ScriptCode, number> {
  const map = new Map<ScriptCode, number>();
  for (const ch of text) {
    const s = detectScript(ch.codePointAt(0)!);
    map.set(s, (map.get(s) ?? 0) + 1);
  }
  return map;
}
