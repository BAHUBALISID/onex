import { FontManager, type FontInspectionReport, type RegisteredFont } from './fonts/index.js';
import { SecurityError, type ResolvedSecurity, type SecurityOptions } from './security.js';
import { optimizePdf, type OptimizeReport, type OptimizationLevel } from './optimize/index.js';
import { inspectPdf, validatePdf, extractText, type PdfInspection, type ValidationResult } from './inspect/index.js';
import { analyzeText, type TextDiagnostics } from './unicode/index.js';
export declare const VERSION = "1.0.1";
export type Backend = 'chromium';
export interface LaunchOptions {
    backend?: Backend;
    /** Path to a Chromium/Chrome executable. Falls back to ONEX_CHROME_PATH, then system discovery. */
    executablePath?: string;
    /** Extra Chromium command-line switches (validated against a denylist). */
    args?: string[];
    /** Security policy for untrusted content. */
    security?: SecurityOptions;
    /** Headless mode; always headless in ONEX. */
    headless?: boolean;
}
export interface Capabilities {
    backend: Backend;
    chromiumVersion: string | null;
    features: Record<string, boolean>;
    notes: string[];
}
/** Page geometry. Units are PDF points at 72dpi. */
export interface PageSize {
    width: number;
    height: number;
}
export type FormatName = 'A3' | 'A4' | 'A5' | 'Letter' | 'Legal' | 'Tabloid';
export declare const PAGE_FORMATS: Record<FormatName, PageSize>;
export interface Margins {
    top: number;
    bottom: number;
    left: number;
    right: number;
}
export interface DocumentMetadata {
    title?: string;
    author?: string;
    subject?: string;
    keywords?: string;
    creator?: string;
    producer?: string;
}
export interface RenderOptions {
    format?: FormatName;
    /** Custom page size; overrides `format`. Points at 72dpi. */
    size?: PageSize;
    landscape?: boolean;
    margins?: Margins;
    optimize?: OptimizationLevel;
    printBackground?: boolean;
    /** HTML template for headers/footers ({pageNumber} {totalPages}). */
    headerTemplate?: string;
    footerTemplate?: string;
    /** Prefer CSS @page rules over the options here. Default true. */
    preferCSSPageSize?: boolean;
    /** Attach registered fonts into the page before rendering. Default true. */
    injectFonts?: boolean;
    /** Tagged PDF (accessibility structure). Default false (smaller output). */
    tagged?: boolean;
}
export interface DocumentReport {
    byteLength: number;
    pageCount: number;
    fonts: PdfInspection['fonts'];
    images: PdfInspection['images'];
    diagnostics: TextDiagnostics | null;
    optimization: OptimizeReport | null;
}
export declare class ONEXDocument {
    private readonly engine;
    private readonly security;
    private html;
    private url;
    private language;
    private metadata;
    private renderOptions;
    private contentSet;
    private rawBytes;
    private optimizedBytes;
    private optReport;
    private closed;
    constructor(engine: ONEXEngine, security: ResolvedSecurity);
    /** Provide full HTML content. */
    setContent(html: string): Promise<this>;
    /** Alias of setContent. */
    setHTML(html: string): Promise<this>;
    /** Render from a URL (subject to the security policy). */
    setURL(url: string): Promise<this>;
    /** Declare the document language (affects hyphenation/shaping defaults). */
    setLanguage(lang: string): Promise<this>;
    /** Set document metadata. */
    setMetadata(meta: DocumentMetadata): Promise<this>;
    /** Set default page margins in points. */
    setMargins(margins: Margins): Promise<this>;
    /** Set page size by named format or explicit dimensions. */
    setPageSize(size: FormatName | PageSize): Promise<this>;
    /** Configure render options in one call. */
    setOptions(opts: RenderOptions): Promise<this>;
    /** Render and return the optimized PDF bytes. */
    toBuffer(opts?: RenderOptions): Promise<Buffer>;
    /** Render and write the PDF to a file. */
    save(path: string, opts?: RenderOptions): Promise<this>;
    /** Diagnostics on the current content: scripts, emoji, fonts. */
    inspect(): Promise<DocumentReport>;
    /** Validate the rendered PDF structure. */
    validate(): Promise<ValidationResult>;
    /** Extract text (integrity verification). */
    extractText(): Promise<string[]>;
    /** Release per-document resources. */
    close(): Promise<void>;
    private assertOpen;
    private assertContent;
    getHtml(): string | null;
    getUrl(): string | null;
    getLanguage(): string | null;
    getMetadata(): DocumentMetadata;
}
export declare class ONEXEngine {
    private browser;
    private context;
    private limiter;
    private closed;
    readonly fonts: FontManager;
    readonly security: ResolvedSecurity;
    private readonly backend;
    private constructor();
    static launch(opts?: LaunchOptions): Promise<ONEXEngine>;
    /** Create a new document bound to this engine. */
    createDocument(): Promise<ONEXDocument>;
    /** Package version. */
    getVersion(): string;
    /** What this engine instance can do. */
    getCapabilities(): Promise<Capabilities>;
    /** Inspect a font file (engine convenience). */
    inspectFontFile(pathOrBuffer: string | Buffer): Promise<FontInspectionReport>;
    /** List fonts registered in the engine's font manager. */
    listFonts(): RegisteredFont[];
    /** Render a document (internal; called by ONEXDocument.toBuffer). */
    renderInternal(doc: ONEXDocument, opts: RenderOptions): Promise<Buffer>;
    /** @font-face CSS for all registered fonts. */
    private buildFontFaceCss;
    /** Block network requests per the security policy (defense in depth). */
    private installResourcePolicy;
    /** Close the browser and free resources. Idempotent. */
    close(): Promise<void>;
    private assertOpen;
}
/**
 * Convenience entry point mirroring the documented API shape.
 *   const engine = await ONEX.launch({ backend: 'chromium' });
 */
export declare const ONEX: {
    launch: typeof ONEXEngine.launch;
    version: string;
};
/** Standalone font inspection (no engine needed). */
export declare function inspectFont(pathOrBuffer: string | Buffer): Promise<FontInspectionReport>;
export { optimizePdf, inspectPdf, validatePdf, extractText };
export type { OptimizeReport, OptimizationLevel, PdfInspection, ValidationResult };
export { analyzeText };
export type { TextDiagnostics };
export { SecurityError };
export type { SecurityOptions, ResolvedSecurity };
export { mergePdfs } from './merge/index.js';
export { parsePdf } from './pdf/parser.js';
//# sourceMappingURL=index.d.ts.map