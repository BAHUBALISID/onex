import { SCRIPT_LIST, SCRIPT_RANGES, SCRIPT_NAMES, type ScriptCode } from './script-data.js';

export { SCRIPT_NAMES };
export type { ScriptCode };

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

export function isRtlScript(script: ScriptCode): boolean {
  return RTL_SCRIPTS.has(script);
}

export function detectScript(cp: number): ScriptCode {
  if (cp < 0 || cp > 0x10ffff) return 'Unknown';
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
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    (cp >= 0x200c && cp <= 0x200d)
  ) {
    return 'Inherited';
  }
  return 'Common';
}

export interface ScriptRun {
  script: ScriptCode;
  start: number;
  end: number;
  direction: ScriptDirection;
}

export function splitIntoScriptRuns(text: string): ScriptRun[] {
  const cps = [...text].map((ch) => ch.codePointAt(0)!);
  const n = cps.length;
  if (n === 0) return [];

  const raw: ScriptCode[] = new Array(n);
  for (let i = 0; i < n; i++) raw[i] = detectScript(cps[i]);

  const resolved: ScriptCode[] = raw.slice();
  for (let i = 0; i < n; i++) {
    if (raw[i] !== 'Common' && raw[i] !== 'Inherited') continue;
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
  }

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

export function detectScripts(text: string): Map<ScriptCode, number> {
  const map = new Map<ScriptCode, number>();
  for (const ch of text) {
    const s = detectScript(ch.codePointAt(0)!);
    map.set(s, (map.get(s) ?? 0) + 1);
  }
  return map;
}
