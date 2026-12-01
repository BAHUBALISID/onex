/**
 * ONEX — OpenType font file parsing (read-only inspection).
 *
 * Parses the sfnt container (TTF/OTF/TTC) and the tables ONEX needs for
 * coverage analysis and fallback selection:
 *   - `cmap`  : character → glyph mappings (formats 4 and 12)
 *   - `OS/2`  : weight, style, Unicode ranges
 *   - `name`  : family and subfamily names (platform 3 / UTF-16BE)
 *   - `post`  : italic angle / fixed pitch
 *   - `head`  : units per em
 *   - `maxp`  : glyph count
 *   - `CBDT`/`CBLC`, `COLR`/`CPAL`, `SVG `: color glyph detection
 *
 * This is an inspection parser, not a shaping engine: shaping stays with
 * the rendering backend (Chromium/HarfBuzz). Keeping this dependency-free
 * keeps the ONEX core lightweight.
 */
export interface CmapEntry {
    unicode: number;
    glyphId: number;
}
export interface FontNameEntry {
    nameId: number;
    value: string;
}
export interface SfntTable {
    tag: string;
    offset: number;
    length: number;
    checksum: number;
}
export interface FontInfo {
    family: string;
    subfamily: string;
    postScriptName: string;
    fullName: string;
    version: string;
    /** Path or identifier the font was loaded from. */
    source: string;
    format: 'ttf' | 'otf' | 'ttc' | 'woff2' | 'woff' | 'unknown';
    unitsPerEm: number;
    glyphCount: number;
    weight: number;
    italic: boolean;
    fixedPitch: boolean;
    /** Color glyph tables present in the font. */
    colorTables: string[];
    /** cmap entries (unicode → glyphId), only non-zero glyphs. */
    cmap: CmapEntry[];
    tables: SfntTable[];
}
export declare class FontParseError extends Error {
}
/** Detect container format from magic bytes. */
export declare function detectFontFormat(buf: Buffer): FontInfo['format'];
/** Parse a font buffer into inspectable FontInfo. */
export declare function parseFont(buf: Buffer, source: string): FontInfo;
//# sourceMappingURL=parser.d.ts.map