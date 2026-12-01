/** One bundled fallback font. */
export interface BundledFont {
    /** File name inside dist/fonts/. */
    file: string;
    /** CSS font family to register the fallback under. */
    family: string;
    weight: number;
    style: 'normal' | 'italic';
    /** unicode-range() expression; when set the @font-face is range-scoped. */
    unicodeRange?: string;
}
/**
 * Bundled fallback fonts. Devanagari is the highest-impact case (Hindi
 * invoices, bills, receipts); Noto Sans covers Latin + the ₹ symbol.
 */
export declare const BUNDLED_FONTS: BundledFont[];
/** Read a bundled font file (cached). Returns null when missing. */
export declare function readBundledFont(file: string): Buffer | null;
export interface FontInjectionOptions {
    /** Include the Devanagari unicode-range fallback rules. Default true. */
    devanagariFallback?: boolean;
    /** Families that already render the content and need no fallback. */
    skipFallback?: boolean;
}
/**
 * Build the @font-face CSS to inject before rendering:
 * registered fonts (explicit) + bundled unicode-range fallbacks.
 * Returns an empty string when there is nothing to inject.
 */
export declare function buildFontInjectionCss(registered: {
    family: string;
    weight: number;
    italic: boolean;
    bytes: Buffer;
    format: string;
}[], opts?: FontInjectionOptions): string;
/**
 * JavaScript source run via page.evaluate() after the @font-face rules are
 * injected: appends the fallback families to every computed font stack so
 * text asking for Arial/Inter/sans-serif still resolves Devanagari glyphs,
 * and watches for nodes added later (late invoice data).
 */
export declare function buildFallbackStackScript(): string;
/** True when the HTML contains Devanagari and needs the fallback fonts. */
export declare function needsDevanagariFallback(html: string): boolean;
//# sourceMappingURL=runtime-fonts.d.ts.map