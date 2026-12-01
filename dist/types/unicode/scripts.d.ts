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
import { SCRIPT_NAMES, type ScriptCode } from './script-data.js';
export { SCRIPT_NAMES };
export type { ScriptCode };
/** Direction of a script run, used for bidi diagnostics. */
export type ScriptDirection = 'ltr' | 'rtl';
/** Returns true when the script is written right-to-left. */
export declare function isRtlScript(script: ScriptCode): boolean;
/** Detect the script of a single code point (no context resolution). */
export declare function detectScript(cp: number): ScriptCode;
/** A run of consecutive code points sharing one script. */
export interface ScriptRun {
    script: ScriptCode;
    start: number;
    end: number;
    /** Resolved direction of the run. */
    direction: ScriptDirection;
}
/**
 * Split text into script runs, resolving Common/Inherited code points to
 * the neighbouring script when the neighbours agree (e.g. the digits and
 * dashes inside a Devanagari sentence become part of the Devanagari run).
 */
export declare function splitIntoScriptRuns(text: string): ScriptRun[];
/** All distinct scripts in a text, with per-script character counts. */
export declare function detectScripts(text: string): Map<ScriptCode, number>;
//# sourceMappingURL=scripts.d.ts.map