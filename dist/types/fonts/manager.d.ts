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
    fallback: string[];
}
export declare class FontManager {
    private fonts;
    private byFamily;
    private fallback;
    private cache;
    private buffers;
    register(input: string | Buffer, opts?: {
        family?: string;
        id?: string;
    }): Promise<RegisteredFont>;
    unregister(id: string): boolean;
    /** All registered fonts. */
    list(): RegisteredFont[];
    fontBytes(id: string): Buffer | undefined;
    get(id: string): RegisteredFont | undefined;
    findByFamily(family: string): RegisteredFont[];
    setFallback(families: string[]): void;
    getFallback(): string[];
    coverage(fontId: string, text: string): {
        covered: number;
        missing: number;
        missingCodePoints: number[];
    };
    report(fontId: string): FontCoverageReport;
    resolveFallback(primaryFamily: string, missingCps: number[]): {
        family: string;
        coveredBy: number;
    } | null;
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