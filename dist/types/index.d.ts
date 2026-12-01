import { FontManager, type FontInspectionReport, type RegisteredFont } from './fonts/index.js';
import { SecurityError, type ResolvedSecurity, type SecurityOptions } from './security.js';
import { optimizePdf, type OptimizeReport, type OptimizationLevel } from './optimize/index.js';
import { inspectPdf, validatePdf, extractText, type PdfInspection, type ValidationResult } from './inspect/index.js';
import { analyzeText, type TextDiagnostics } from './unicode/index.js';
export declare const VERSION = "1.1.0";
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
    /**
     * Explicit opt-in for running without the Chromium sandbox when the process
     * runs as root on hosts that restrict unprivileged user namespaces
     * (kernel.apparmor_restrict_unprivileged_userns=1, common on Ubuntu 23.10+,
     * where root + AppArmor otherwise makes Chromium crash at launch).
     * NEVER enable this for untrusted content — the sandbox is a security
     * boundary (see SECURITY.md). Prefer running the service as a non-root user.
     */
    allowInsecureSandboxForRoot?: boolean;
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
/** A length with a unit, e.g. "10mm", "36pt", "1in", "96px", or a bare number (points). */
export type CssLength = string | number;
/** Page margins with CSS units; each accepts "10mm" / "36pt" / "1in" / "96px" or a number (pt). */
export interface CssMargins {
    top?: CssLength;
    bottom?: CssLength;
    left?: CssLength;
    right?: CssLength;
}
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
/** When to consider the page loaded before rendering. */
export type WaitUntil = 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
export interface RenderOptions {
    format?: FormatName;
    /** Custom page size; overrides `format`. Points at 72dpi. */
    size?: PageSize;
    landscape?: boolean;
    /** Page margins. Default: 0 on all sides (invoice layouts are designed full-bleed). */
    margins?: CssMargins;
    optimize?: OptimizationLevel;
    printBackground?: boolean;
    /** HTML template for headers/footers ({pageNumber} {totalPages}). */
    headerTemplate?: string;
    footerTemplate?: string;
    /** Prefer CSS @page rules over the options here. Default true. */
    preferCSSPageSize?: boolean;
    /** Attach registered fonts into the page before rendering. Default true. */
    injectFonts?: boolean;
    /**
     * Inject bundled fallback fonts (Noto Sans Devanagari 400/700, Noto Sans
     * 400/700) for text the page's own font stack cannot render. Default true
     * when the content contains Devanagari and the system has no Hindi font.
     */
    fallbackFonts?: boolean;
    /** Load event to wait for before rendering. Default 'load'. */
    waitUntil?: WaitUntil;
    /** Wait for this CSS selector to appear (e.g. '.invoice-ready') before rendering. */
    waitForSelector?: string;
    /** Wait for all <img> elements to finish loading. Default true. */
    waitForImages?: boolean;
    /** Extra fixed delay after all other waits, in milliseconds. Default 0. */
    extraWaitMs?: number;
    /** Media to emulate: 'screen' keeps @media screen CSS (screen-first layouts). Default 'print'. */
    emulateMedia?: 'screen' | 'print';
    /** Scale the rendered page (CSS pixel dimensions). Default 1. */
    scale?: number;
    /**
     * Re-encode oversized raster images (JPEG/PNG <img>) down to this DPI
     * before rendering, to shrink huge logo/signature photos. Default 200.
     */
    maxImageDpi?: number;
    /** JPEG quality (0–1) used when re-encoding oversized images. Default 0.82. */
    imageQuality?: number;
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
    /** Set default page margins (CSS units or points; 0 = full-bleed). */
    setMargins(margins: CssMargins): Promise<this>;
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
    private launching;
    private limiter;
    private closed;
    readonly fonts: FontManager;
    security: ResolvedSecurity;
    private readonly backend;
    /** Launch configuration, kept so the browser can be relaunched after a crash. */
    executablePath: string | null;
    launchArgs: string[];
    headless: boolean;
    /** Count of crash-triggered relaunches (diagnostics). */
    relaunchCount: number;
    /**
     * Kill the browser process (test/diagnostic hook). The next render
     * relaunches it transparently via ensureBrowser().
     */
    killBrowserForTest(): Promise<void>;
    private constructor();
    /**
     * Start the browser if it is not running. Called at launch and again after
     * a crash: Chromium processes die in long-lived servers, and a render
     * should never fail permanently because one browser instance did.
     */
    private ensureBrowser;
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