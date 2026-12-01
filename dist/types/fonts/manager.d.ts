import { type FontInfo } from './parser.js';
import { type ScriptCode } from '../unicode/scripts.js';
export { parseFont, FontParseError } from './parser.js';
export type { FontInfo, CmapEntry } from './parser.js';
export interface RegisteredFont {
    id: string;
    family: string;
    subfamily: string;
    postScriptName: string;
    fullName: string;
    source: string;
    format: string;
    weight: number;
    italic: boolean;
    colorTables: string[];
    /** Sorted list of covered code points (binary-searchable). */
    codePoints: Uint32Array;
    /** Script -> covered/total ratio for quick diagnostics. */
    scriptCoverage: Map<ScriptCode, {
        covered: number;
        total: number;
    }>;
    info: FontInfo;
}
export interface FontCoverageReport {
    fontId: string;
    family: string;
    totalGlyphs: number;
    coveredCodePoints: number;
    supportedScripts: {
        script: ScriptCode;
        name: string;
        coverage: number;
    }[];
    colorSupport: string[];
}
export interface FallbackConfig {
    /** Ordered font family names to try when the primary font lacks a glyph. */
    fallback: string[];
}
export declare class FontManager {
    private fonts;
    private byFamily;
    private fallback;
    private cache;
    private buffers;
    /** Register a font from a file path or Buffer. */
    register(input: string | Buffer, opts?: {
        family?: string;
        id?: string;
    }): Promise<RegisteredFont>;
    /** Remove a font by id. Returns true when it was present. */
    unregister(id: string): boolean;
    /** All registered fonts. */
    list(): RegisteredFont[];
    /** Raw font file bytes for a registered font id (for @font-face injection). */
    fontBytes(id: string): Buffer | undefined;
    /** Look up a registered font by id. */
    get(id: string): RegisteredFont | undefined;
    /** Find fonts whose family name matches (case-insensitive, substring). */
    findByFamily(family: string): RegisteredFont[];
    /** Configure fallback priority (ordered family names). */
    setFallback(families: string[]): void;
    /** Current fallback chain. */
    getFallback(): string[];
    /**
     * Compute per-script coverage of a font against a text sample.
     */
    coverage(fontId: string, text: string): {
        covered: number;
        missing: number;
        missingCodePoints: number[];
    };
    /**
     * Build a coverage report for one registered font.
     */
    report(fontId: string): FontCoverageReport;
    /**
     * Resolve the fallback font for a script that the primary font cannot cover.
     * Tries the user's fallback chain (by family), then any registered font
     * whose cmap covers the missing code points.
     */
    resolveFallback(primaryFamily: string, missingCps: number[]): {
        family: string;
        coveredBy: number;
    } | null;
    /**
     * Inspect a font file without registering it (the `ONEX.inspectFont` API).
     */
    inspectFontFile(pathOrBuffer: string | Buffer): Promise<FontInspectionReport>;
    private buildInspectionReport;
}
export interface FontInspectionReport extends FontCoverageReport {
    subfamily: string;
    postScriptName: string;
    fullName: string;
    format: string;
    weight: number;
    italic: boolean;
    fixedPitch: boolean;
    unitsPerEm: number;
    source: string;
    tables: string[];
}
//# sourceMappingURL=manager.d.ts.map