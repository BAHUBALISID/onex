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
    runs: {
        script: ScriptCode;
        direction: 'ltr' | 'rtl';
        text: string;
    }[];
    /** True when both LTR and RTL scripts appear (bidi layout needed). */
    hasMixedDirection: boolean;
}
/** Full diagnostics for a text sample. */
export declare function analyzeText(text: string): TextDiagnostics;
//# sourceMappingURL=diagnostics.d.ts.map