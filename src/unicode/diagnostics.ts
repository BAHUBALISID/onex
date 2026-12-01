/**
 * ONEX — text diagnostics.
 *
 * Analyzes text before rendering: scripts present, emoji sequences,
 * missing glyph candidates, and per-script coverage against a font set.
 * This powers `document.inspect()` and the CLI `onex fonts` command.
 */
import { detectScripts, splitIntoScriptRuns, SCRIPT_NAMES } from './scripts.js';
import { findEmoji, segmentGraphemes } from './emoji.js';
import type { ScriptCode } from './scripts.js';

export interface ScriptStats {
  script: ScriptCode;
  name: string;
  charCount: number;
  direction: 'ltr' | 'rtl';
}

export interface EmojiStats {
  cluster: string;
  kind: string;
  codePoints: number[];
}

export interface TextDiagnostics {
  /** Total code points in the input. */
  codePoints: number;
  /** Total extended grapheme clusters (user-perceived characters). */
  graphemes: number;
  scripts: ScriptStats[];
  emoji: EmojiStats[];
  /** Script runs after Common/Inherited resolution. */
  runs: { script: ScriptCode; direction: 'ltr' | 'rtl'; text: string }[];
  /** True when both LTR and RTL scripts appear (bidi layout needed). */
  hasMixedDirection: boolean;
}

/** Full diagnostics for a text sample. */
export function analyzeText(text: string): TextDiagnostics {
  const scriptCounts = detectScripts(text);
  const emoji = findEmoji(text);
  const runs = splitIntoScriptRuns(text);
  const graphemes = emoji.length > 0 || /[^\x00-\x7f]/.test(text) ? countGraphemes(text) : [...text].length;

  const scripts: ScriptStats[] = [...scriptCounts.entries()]
    .filter(([s]) => s !== 'Common' && s !== 'Inherited' && s !== 'Unknown')
    .map(([script, charCount]) => ({
      script,
      name: SCRIPT_NAMES[script] ?? script,
      charCount,
      direction: runs.find((r) => r.script === script)?.direction ?? 'ltr',
    }))
    .sort((a, b) => b.charCount - a.charCount);

  const directions = new Set(runs.map((r) => r.direction));

  return {
    codePoints: [...text].length,
    graphemes,
    scripts,
    emoji: emoji.map((e) => ({ cluster: e.cluster, kind: e.kind, codePoints: e.codePoints })),
    runs: runs.map((r) => ({ script: r.script, direction: r.direction, text: text.slice(...indexRange(text, r.start, r.end)) })),
    hasMixedDirection: directions.has('ltr') && directions.has('rtl'),
  };
}

function countGraphemes(text: string): number {
  return segmentGraphemes(text).length;
}

function indexRange(text: string, cpStart: number, cpEnd: number): [number, number] {
  let start = 0;
  let i = 0;
  while (i < cpStart) {
    start += text.codePointAt(start)! > 0xffff ? 2 : 1;
    i++;
  }
  let end = start;
  while (i < cpEnd) {
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
    i++;
  }
  return [start, end];
}
