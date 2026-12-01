/**
 * ONEX — public engine API.
 *
 * ONEX.launch() starts (or connects to) a rendering backend and returns an
 * ONEXEngine. Documents are created per-engine, rendered via the backend,
 * then optimized with ONEX's own PDF pipeline.
 *
 * The default backend is Chromium via playwright-core: the library never
 * downloads a browser; users point it at an executable (env ONEX_CHROME_PATH,
 * an explicit executablePath, or a system-installed Chrome/Chromium).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { chromium } from 'playwright-core';
import { FontManager, type FontInspectionReport, type RegisteredFont } from './fonts/index.js';
import { buildFontInjectionCss, buildFallbackStackScript, needsDevanagariFallback } from './fonts/runtime-fonts.js';
import { PagePool } from './engine/page-pool.js';
import type {
  OnexTarget,
  GotoOptions,
  ClickOptions,
  TypeOptions,
  PressOptions,
  WaitSelectorOptions,
  WaitForFunctionOptions,
  ScreenshotOptions,
  SetViewportOptions,
  ConsoleMessage,
  NetworkRequest,
  KeyInput,
} from './engine/document-options.js';
import {
  checkFilePath,
  checkInputSize,
  checkUrl,
  resolveSecurity,
  SecurityError,
  type ResolvedSecurity,
  type SecurityOptions,
} from './security.js';
import { optimizePdf, type OptimizeReport, type OptimizationLevel } from './optimize/index.js';
import { inspectPdf, validatePdf, extractText, type PdfInspection, type ValidationResult } from './inspect/index.js';
import { analyzeText, type TextDiagnostics } from './unicode/index.js';

export const VERSION = '1.2.1';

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

export const PAGE_FORMATS: Record<FormatName, PageSize> = {
  A3: { width: 842, height: 1191 },
  A4: { width: 595, height: 842 },
  A5: { width: 420, height: 595 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  Tabloid: { width: 792, height: 1224 },
};

/**
 * PDF spec caps any page dimension at 14400pt (200in); singlePage heights
 * are clamped to that so a runaway layout cannot emit an invalid PDF.
 */
const MAX_SINGLE_PAGE_HEIGHT_PT = 14400;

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
   * Render the whole document onto ONE page whose height grows to fit the
   * content (auto-height). Long bills/lists never split across pages, so
   * nothing gets sliced into "tukde". Width stays the format width.
   * Default false (paginated at the format height).
   */
  singlePage?: boolean;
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

/** Chromium switches that must never be passed (they disable sandboxing etc.). */
const FORBIDDEN_SWITCHES = new Set([
  '--no-sandbox',
  '--disable-web-security',
  '--allow-file-access-from-files',
  '--remote-debugging-port',
  '--remote-allow-origins',
  '--disable-site-isolation-trials',
  '--no-zygote',
]);

function validateArgs(args: string[], allowNoSandbox = false): string[] {
  for (const a of args) {
    const key = a.split('=')[0];
    if (FORBIDDEN_SWITCHES.has(key)) {
      if (allowNoSandbox && key === '--no-sandbox') continue; // explicit opt-in below
      throw new SecurityError(
        `Refusing to launch Chromium with ${key}: it disables browser security. ` +
          `ONEX never disables the sandbox by default (see SECURITY.md).`,
        'ONEX_UNSAFE_BROWSER_ARG',
      );
    }
  }
  return args;
}

/** True when the process runs as root (uid 0) — sandbox needs an explicit opt-in there. */
function isRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

/** Find a usable Chromium executable: explicit, env, or common system paths. */
async function findChromium(explicit?: string): Promise<string | null> {
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  if (process.env.ONEX_CHROME_PATH) candidates.push(process.env.ONEX_CHROME_PATH);
  const { existsSync, readdirSync } = await import('node:fs');
  if (process.env.HOME) {
    // Playwright cache layout: chromium-*/chrome-linux{,64}/chrome
    // Puppeteer cache layout: chrome/*/chrome-linux64/chrome
    try {
      for (const cacheDir of [`${process.env.HOME}/.cache/ms-playwright`, `${process.env.HOME}/.cache/puppeteer`]) {
        if (!existsSync(cacheDir)) continue;
        for (const entry of readdirSync(cacheDir)) {
          const isPw = entry.startsWith('chromium');
          const isPp = cacheDir.endsWith('puppeteer');
          if (isPw) {
            for (const sub of [
              'chrome-linux64/chrome',
              'chrome-linux/chrome',
              'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
              'chrome-win/chrome.exe',
            ]) {
              const p = `${cacheDir}/${entry}/${sub}`;
              if (existsSync(p)) candidates.push(p);
            }
          } else if (isPp) {
            for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
              const p = `${cacheDir}/${entry}/${sub}`;
              if (existsSync(p)) candidates.push(p);
            }
          }
        }
      }
    } catch {
      // ignore cache scan errors
    }
  }
  candidates.push(
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/local/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  );
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

/** Semaphore for concurrency-limited rendering. */
class Limiter {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>((res) => this.queue.push(res));
    this.active++;
  }
  release(): void {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }
}

export class ONEXDocument {
  private html: string | null = null;
  private url: string | null = null;
  private language: string | null = null;
  private metadata: DocumentMetadata = {};
  private renderOptions: RenderOptions = {};
  private contentSet = false;
  private rawBytes: Buffer | null = null;
  private optimizedBytes: Buffer | null = null;
  private optReport: OptimizeReport | null = null;
  private closed = false;

  constructor(
    private readonly engine: ONEXEngine,
    private readonly security: ResolvedSecurity,
  ) {}

  /** Provide full HTML content. */
  async setContent(html: string): Promise<this> {
    this.assertOpen();
    if (typeof html !== 'string') throw new TypeError('setContent expects an HTML string');
    checkInputSize(Buffer.byteLength(html, 'utf8'), this.security);
    this.html = html;
    this.url = null;
    this.contentSet = true;
    return this;
  }

  /** Alias of setContent. */
  async setHTML(html: string): Promise<this> {
    return this.setContent(html);
  }

  /** Render from a URL (subject to the security policy). */
  async setURL(url: string): Promise<this> {
    this.assertOpen();
    if (typeof url !== 'string') throw new TypeError('setURL expects a string');
    checkUrl(url, this.security, 'document');
    this.url = url;
    this.html = null;
    this.contentSet = true;
    return this;
  }

  /** Declare the document language (affects hyphenation/shaping defaults). */
  async setLanguage(lang: string): Promise<this> {
    this.assertOpen();
    this.language = lang;
    return this;
  }

  /** Set document metadata. */
  async setMetadata(meta: DocumentMetadata): Promise<this> {
    this.assertOpen();
    this.metadata = { ...this.metadata, ...meta };
    return this;
  }

  /** Set default page margins (CSS units or points; 0 = full-bleed). */
  async setMargins(margins: CssMargins): Promise<this> {
    this.assertOpen();
    this.renderOptions.margins = margins;
    return this;
  }

  /** Set page size by named format or explicit dimensions. */
  async setPageSize(size: FormatName | PageSize): Promise<this> {
    this.assertOpen();
    if (typeof size === 'string') {
      const f = PAGE_FORMATS[size];
      if (!f) throw new Error(`Unknown page format: ${size}`);
      this.renderOptions.format = size;
      this.renderOptions.size = undefined;
    } else {
      this.renderOptions.size = size;
      this.renderOptions.format = undefined;
    }
    return this;
  }

  /** Configure render options in one call. */
  async setOptions(opts: RenderOptions): Promise<this> {
    this.assertOpen();
    this.renderOptions = { ...this.renderOptions, ...opts };
    return this;
  }

  /** Render and return the optimized PDF bytes. */
  async toBuffer(opts: RenderOptions = {}): Promise<Buffer> {
    this.assertOpen();
    this.assertContent();
    const merged: RenderOptions = { ...this.renderOptions, ...opts };
    const level: OptimizationLevel = merged.optimize ?? 'balanced';
    const bytes = await this.engine.renderInternal(this, merged);
    this.rawBytes = bytes;
    if (level === 'none') {
      this.optimizedBytes = bytes;
      this.optReport = null;
      return bytes;
    }
    const { bytes: optimized, report } = optimizePdf(bytes, { level });
    this.optimizedBytes = optimized;
    this.optReport = report;
    return optimized;
  }

  /** Render and write the PDF to a file. */
  async save(path: string, opts: RenderOptions = {}): Promise<this> {
    this.assertOpen();
    const buf = await this.toBuffer(opts);
    const abs = resolve(path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, buf);
    return this;
  }

  /** Diagnostics on the current content: scripts, emoji, fonts. */
  async inspect(): Promise<DocumentReport> {
    this.assertOpen();
    if (!this.optimizedBytes && !this.rawBytes) {
      const source = this.html ?? '';
      const diagnostics = source ? analyzeText(stripHtml(source)) : null;
      return {
        byteLength: 0,
        pageCount: 0,
        fonts: [],
        images: [],
        diagnostics,
        optimization: null,
      };
    }
    const bytes = this.optimizedBytes ?? this.rawBytes!;
    const insp = inspectPdf(bytes);
    const source = this.html ?? '';
    return {
      byteLength: bytes.length,
      pageCount: insp.pageCount,
      fonts: insp.fonts,
      images: insp.images,
      diagnostics: source ? analyzeText(stripHtml(source)) : null,
      optimization: this.optReport,
    };
  }

  /** Validate the rendered PDF structure. */
  async validate(): Promise<ValidationResult> {
    this.assertOpen();
    const bytes = this.optimizedBytes ?? this.rawBytes;
    if (!bytes) {
      throw new Error('Nothing rendered yet — call toBuffer()/save() first');
    }
    return validatePdf(bytes);
  }

  /** Extract text (integrity verification). */
  async extractText(): Promise<string[]> {
    this.assertOpen();
    const bytes = this.optimizedBytes ?? this.rawBytes;
    if (!bytes) throw new Error('Nothing rendered yet — call toBuffer()/save() first');
    return extractText(bytes);
  }

  /** Release per-document resources (including the live page, if any). */
  async close(): Promise<void> {
    this.closed = true;
    this.html = null;
    this.rawBytes = null;
    this.optimizedBytes = null;
    await this.engine.pagePool.release(this);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Document is closed');
  }

  private assertContent(): void {
    if (!this.contentSet) throw new Error('No content — call setContent()/setURL() first');
  }

  getHtml(): string | null {
    return this.html;
  }
  getUrl(): string | null {
    return this.url;
  }
  getLanguage(): string | null {
    return this.language;
  }
  getMetadata(): DocumentMetadata {
    return { ...this.metadata };
  }

  // ───────────────────────────────────────────────────────────────────────
  // Live-page API (Puppeteer parity). Each method acquires the document's
  // persistent page (creating or crash-recovering it as needed), applies
  // the operation, and keeps the page alive for the next call. toBuffer()
  // renders THIS page, so anything done here is what lands in the PDF.
  // ───────────────────────────────────────────────────────────────────────

  /** The live page handle backing this document (created on first use). */
  private async livePage() {
    if (this.closed) throw new Error('Document is closed');
    const { live, recovered } = await this.engine.pagePool.acquire(this);
    if (recovered) this.recoveredOnce = true;
    live.page.setDefaultTimeout(this.security.timeoutMs);
    return live;
  }
  private recoveredOnce = false;
  /** True when a browser crash was transparently recovered for this doc. */
  get wasRecovered(): boolean {
    return this.recoveredOnce;
  }

  /** Navigate the live page to a URL (Puppeteer page.goto). */
  async goto(url: string, opts: GotoOptions = {}): Promise<this> {
    this.assertOpen();
    if (typeof url !== 'string') throw new TypeError('goto expects a URL string');
    checkUrl(url, this.security, 'document');
    const live = await this.livePage();
    const extra = await this.applyHttpHeaders(live.page, opts.headers);
    await live.page.goto(url, {
      waitUntil: (opts.waitUntil ?? 'load') as 'load',
      timeout: opts.timeout ?? this.security.timeoutMs,
    });
    if (extra) await this.engine.pagePool.setOrigin(this, { kind: 'url', url, waitUntil: opts.waitUntil });
    this.url = url;
    this.html = null;
    this.contentSet = true;
    return this;
  }

  /** Replace the page content (Puppeteer page.setContent). */
  async setContentLive(html: string, opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    this.assertOpen();
    if (typeof html !== 'string') throw new TypeError('setContentLive expects an HTML string');
    checkInputSize(Buffer.byteLength(html, 'utf8'), this.security);
    const live = await this.livePage();
    await live.page.setContent(ensureHtmlDoc(html, this.language), {
      waitUntil: (opts.waitUntil ?? 'load') as 'load',
      timeout: this.security.timeoutMs,
    });
    this.engine.pagePool.setOrigin(this, { kind: 'html', html });
    this.html = html;
    this.url = null;
    this.contentSet = true;
    return this;
  }

  /** Click an element or point (Puppeteer page.click / page.mouse.click). */
  async click(selector: OnexTarget, opts: ClickOptions = {}): Promise<this> {
    const live = await this.livePage();
    if (typeof selector === 'string') {
      await live.page.click(selector, {
        button: opts.button,
        clickCount: opts.clickCount,
        delay: opts.delay,
        timeout: opts.timeout ?? this.security.timeoutMs,
      });
    } else {
      await live.page.mouse.click(selector.x, selector.y, {
        button: opts.button,
        clickCount: opts.clickCount,
        delay: opts.delay,
      });
    }
    return this;
  }

  /** Type text into a focused element (Puppeteer page.type). */
  async type(selector: string, text: string, opts: TypeOptions = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.type(selector, text, {
      delay: opts.delay,
      timeout: opts.timeout ?? this.security.timeoutMs,
    });
    return this;
  }

  /** Set an input's value directly (Puppeteer page.fill). */
  async fill(selector: string, value: string, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.fill(selector, value, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  /** Focus an element (Puppeteer page.focus). */
  async focus(selector: string, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.focus(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  /** Hover an element (Puppeteer page.hover). */
  async hover(selector: string, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.hover(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  /** Select option(s) in a <select> (Puppeteer page.select). */
  async select(selector: string, ...values: string[]): Promise<string[]> {
    const live = await this.livePage();
    return live.page.selectOption(selector, values.length === 1 ? values[0] : values);
  }

  /** Check / uncheck a checkbox or radio (Puppeteer page.check/uncheck). */
  async check(selector: string, checked = true, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    if (checked) await live.page.check(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    else await live.page.uncheck(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  /** Press a key or key combo, e.g. 'Enter', 'Control+A' (Puppeteer page.press). */
  async press(key: KeyInput, opts: PressOptions = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.keyboard.press(key, { delay: opts.delay });
    return this;
  }

  /** Press-and-hold, move, release (Puppeteer page.mouse API). */
  async mouseMove(x: number, y: number): Promise<this> {
    const live = await this.livePage();
    await live.page.mouse.move(x, y);
    return this;
  }
  async mouseDown(): Promise<this> {
    const live = await this.livePage();
    await live.page.mouse.down();
    return this;
  }
  async mouseUp(): Promise<this> {
    const live = await this.livePage();
    await live.page.mouse.up();
    return this;
  }
  async mouseWheel(deltaX: number, deltaY: number): Promise<this> {
    const live = await this.livePage();
    await live.page.mouse.wheel(deltaX, deltaY);
    return this;
  }

  /** Scroll the page (window.scrollBy). */
  async scrollBy(x: number, y: number): Promise<this> {
    const live = await this.livePage();
    await live.page.evaluate(([dx, dy]) => window.scrollBy(dx, dy), [x, y]);
    return this;
  }

  /** Run a function in the page (Puppeteer page.evaluate). */
  async evaluate<T = unknown>(fn: string | ((arg: unknown) => unknown | Promise<unknown>), arg?: unknown): Promise<T> {
    const live = await this.livePage();
    if (typeof fn === 'string') return live.page.evaluate<T>(fn as string);
    return live.page.evaluate<T, unknown>(fn as (arg: unknown) => T | Promise<T>, arg);
  }

  /** Evaluate inside an element's context (Puppeteer page.$eval). */
  async evalOnSelector<T = unknown>(selector: string, fn: string | ((el: Element, arg: unknown) => unknown), arg?: unknown): Promise<T> {
    const live = await this.livePage();
    if (typeof fn === 'string') return live.page.$eval<T>(selector, fn as string, arg);
    return live.page.$eval<T, unknown>(selector, fn as (el: Element, arg: unknown) => T, arg);
  }

  /** Wait for a selector to reach a state (Puppeteer page.waitForSelector). */
  async waitForSelector(selector: string, opts: WaitSelectorOptions = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.waitForSelector(selector, {
      state: opts.state,
      timeout: opts.timeout ?? this.security.timeoutMs,
    });
    return this;
  }

  /** Wait until the predicate is truthy in the page (Puppeteer page.waitForFunction). */
  async waitForFunction(
    fn: string | (() => boolean | Promise<boolean>) | ((arg: unknown) => boolean | Promise<boolean>),
    opts: WaitForFunctionOptions = {},
    arg?: unknown,
  ): Promise<this> {
    const live = await this.livePage();
    await live.page.waitForFunction(fn as () => boolean | Promise<boolean>, arg, {
      polling: opts.polling,
      timeout: opts.timeout ?? this.security.timeoutMs,
    });
    return this;
  }

  /** Wait for a navigation (Puppeteer page.waitForNavigation). */
  async waitForNavigation(opts: { timeout?: number; waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.waitForNavigation({
      timeout: opts.timeout ?? this.security.timeoutMs,
      waitUntil: (opts.waitUntil ?? 'load') as 'load',
    });
    return this;
  }

  /** Wait for a request matching a URL pattern (Puppeteer page.waitForRequest). */
  async waitForRequest(pattern: string | RegExp, opts: { timeout?: number } = {}): Promise<{ url: string; method: string }> {
    const live = await this.livePage();
    const req = await live.page.waitForRequest(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
    return { url: req.url(), method: req.method() };
  }

  /** Wait for a response matching a URL pattern (Puppeteer page.waitForResponse). */
  async waitForResponse(pattern: string | RegExp, opts: { timeout?: number } = {}): Promise<{ url: string; status: number; body: () => Promise<string> }> {
    const live = await this.livePage();
    const res = await live.page.waitForResponse(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
    return { url: res.url(), status: res.status(), body: () => res.body().then((b) => b.toString('utf8')) };
  }

  /** Take a screenshot of the live page (Puppeteer page.screenshot). */
  async screenshot(opts: ScreenshotOptions = {}): Promise<Buffer> {
    const live = await this.livePage();
    const buf = await live.page.screenshot({
      fullPage: opts.fullPage,
      type: opts.type,
      quality: opts.quality,
      clip: opts.clip,
      omitBackground: opts.omitBackground,
    });
    return Buffer.from(buf);
  }

  /** Current DOM serialization (Puppeteer page.content). */
  async content(): Promise<string> {
    const live = await this.livePage();
    return live.page.content();
  }

  /** Document title (Puppeteer page.title). */
  async title(): Promise<string> {
    const live = await this.livePage();
    return live.page.title();
  }

  /** Visible body text (Puppeteer-adjacent; handy for assertions). */
  async textContent(): Promise<string> {
    const live = await this.livePage();
    return live.page.evaluate(() => document.body?.innerText ?? '');
  }

  /** Inject a <style> tag (Puppeteer page.addStyleTag). */
  async addStyleTag(css: { content?: string; url?: string } | string): Promise<this> {
    const live = await this.livePage();
    const content = typeof css === 'string' ? css : css.content;
    const url = typeof css === 'string' ? undefined : css.url;
    if (content !== undefined) await live.page.addStyleTag({ content });
    else if (url) await live.page.addStyleTag({ url });
    return this;
  }

  /** Inject a <script> tag (Puppeteer page.addScriptTag). */
  async addScriptTag(js: { content?: string; url?: string } | string): Promise<this> {
    const live = await this.livePage();
    const content = typeof js === 'string' ? js : js.content;
    const url = typeof js === 'string' ? undefined : js.url;
    if (content !== undefined) await live.page.addScriptTag({ content });
    else if (url) await live.page.addScriptTag({ url });
    return this;
  }

  /** Set the viewport (Puppeteer page.setViewport). */
  async setViewport(viewport: SetViewportOptions): Promise<this> {
    const live = await this.livePage();
    await live.page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    return this;
  }

  /** Override the user agent (Puppeteer page.setUserAgent). */
  async setUserAgent(ua: string): Promise<this> {
    const live = await this.livePage();
    await live.page.setExtraHTTPHeaders({ 'user-agent': ua }).catch(() => undefined);
    await live.context.setExtraHTTPHeaders({ 'User-Agent': ua });
    return this;
  }

  /** Emulate a locale and timezone (Puppeteer page.emulate). */
  async emulate(options: { locale?: string; timezoneId?: string; media?: 'screen' | 'print' }): Promise<this> {
    const live = await this.livePage();
    if (options.locale) {
      await live.page.addInitScript(
        (locale) => {
          try { Object.defineProperty(navigator, 'language', { get: () => locale }); } catch { /* best-effort */ }
        },
        options.locale,
      ).catch(() => undefined);
    }
    if (options.timezoneId) {
      // Timezone can only be set at context creation in playwright-core; a
      // new context would lose page state, so this is best-effort via CDP.
      try {
        const cdp = await live.context.newCDPSession(live.page);
        await cdp.send('Emulation.setTimezoneOverride', { timezoneId: options.timezoneId });
        await cdp.detach();
      } catch {
        // best-effort: unsupported timezone or CDP blocked
      }
    }
    if (options.media) await live.page.emulateMedia({ media: options.media });
    return this;
  }

  /** Go offline / online (Puppeteer page.setOfflineMode). */
  async setOffline(offline: boolean): Promise<this> {
    const live = await this.livePage();
    await live.context.setOffline(offline);
    return this;
  }

  /** Set extra HTTP headers for every request (Puppeteer page.setExtraHTTPHeaders). */
  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<this> {
    const live = await this.livePage();
    await live.context.setExtraHTTPHeaders(headers);
    return this;
  }

  /** Apply headers to a single navigation when the pool page is fresh. */
  private async applyHttpHeaders(page: Page, headers?: Record<string, string>): Promise<boolean> {
    if (!headers) return false;
    await page.setExtraHTTPHeaders(headers);
    return true;
  }

  /** Cookies (Puppeteer page.cookies / page.setCookie). */
  async cookies(urls?: string | string[]): Promise<{ name: string; value: string; domain: string; path: string; expires?: number; httpOnly?: boolean; secure?: boolean; sameSite?: string }[]> {
    const live = await this.livePage();
    const cookies = await live.context.cookies(urls ? (Array.isArray(urls) ? urls : [urls]) : undefined);
    return cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      expires: c.expires,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite as string | undefined,
    }));
  }

  async setCookies(cookies: { name: string; value: string; url?: string; domain?: string; path?: string }[]): Promise<this> {
    const live = await this.livePage();
    await live.context.addCookies(
      cookies.map((c) => ({
        name: c.name,
        value: c.value,
        url: c.url,
        domain: c.domain,
        path: c.path,
      })),
    );
    return this;
  }

  async clearCookies(): Promise<this> {
    const live = await this.livePage();
    await live.context.clearCookies();
    return this;
  }

  /** HTTP basic authentication for the next navigation (Puppeteer page.authenticate). */
  async authenticate(credentials: { username: string; password: string } | null): Promise<this> {
    const live = await this.livePage();
    await live.context.setHTTPCredentials(credentials ?? null).catch(() => undefined);
    return this;
  }

  /** Block URL patterns at the network layer (ad/analytics/asset filtering). */
  async blockUrls(patterns: (string | RegExp)[]): Promise<this> {
    const live = await this.livePage();
    // Unregister any previous document-level route so re-routing stacks up.
    await live.page.unroute('**/*').catch(() => undefined);
    await live.page.route('**/*', (route) => {
      const url = route.request().url();
      const blocked = patterns.some((p) => (typeof p === 'string' ? url.includes(p) : p.test(url)));
      if (blocked) return route.abort();
      return route.continue();
    });
    return this;
  }

  /** Intercept and rewrite requests matching patterns (Puppeteer page.setRequestInterception). */
  async interceptRequests(
    patterns: (string | RegExp)[],
    handler: (url: string, method: string) => { body?: string; contentType?: string; status?: number } | null,
  ): Promise<this> {
    const live = await this.livePage();
    // Replace any previous document-level route (page-level routes must not
    // stack with the engine security policy — it stays on the context).
    await live.page.unroute('**/*').catch(() => undefined);
    await live.page.route('**/*', (route) => {
      const url = route.request().url();
      const matched = patterns.some((p) => (typeof p === 'string' ? url.includes(p) : p.test(url)));
      if (matched) {
        const result = handler(url, route.request().method());
        if (result) {
          return route.fulfill({
            status: result.status ?? 200,
            contentType: result.contentType ?? 'application/json',
            body: result.body ?? '',
          });
        }
      }
      return route.continue();
    });
    return this;
  }

  /** Captured console messages since listening started. */
  async startConsoleCapture(): Promise<this> {
    const live = await this.livePage();
    if (this.consoleCapture) return this;
    this.consoleCapture = { messages: [], requestLog: [] };
    live.page.on('console', (msg) => {
      this.consoleCapture?.messages.push({
        type: msg.type() as ConsoleMessage['type'],
        text: msg.text(),
        location: msg.location() as ConsoleMessage['location'],
      });
    });
    live.page.on('request', (req) => {
      this.consoleCapture?.requestLog.push({
        url: req.url(),
        method: req.method(),
        resourceType: req.resourceType(),
        status: null,
        failure: null,
      });
    });
    live.page.on('requestfailed', (req) => {
      const entry = this.consoleCapture?.requestLog.find((r) => r.url === req.url() && r.status === null);
      if (entry) entry.failure = req.failure()?.errorText ?? 'failed';
    });
    live.page.on('response', (res) => {
      const entry = this.consoleCapture?.requestLog.find((r) => r.url === res.url() && r.status === null);
      if (entry) entry.status = res.status();
    });
    return this;
  }

  /** Snapshot of captured console messages and network requests. */
  getConsoleCapture(): { messages: ConsoleMessage[]; requests: NetworkRequest[] } {
    if (!this.consoleCapture) return { messages: [], requests: [] };
    return { messages: [...this.consoleCapture.messages], requests: [...this.consoleCapture.requestLog] };
  }

  /** Expose a Node callback to the page as window[name] (Puppeteer page.exposeFunction). */
  async exposeFunction(name: string, callback: (...args: unknown[]) => unknown): Promise<this> {
    const live = await this.livePage();
    await live.page.exposeFunction(name, (...args: unknown[]) => callback(...args));
    return this;
  }

  /** Open a file chooser on the live page (Puppeteer page.waitForFileChooser). */
  async setInputFiles(selector: string, files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<this> {
    const live = await this.livePage();
    await live.page.setInputFiles(
      selector,
      files.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: f.buffer })),
    );
    return this;
  }

  /** Emulate print media before the next toBuffer() ( Puppeteer page.emulateMediaType('print')). */
  async emulateMediaType(media: 'screen' | 'print' | null): Promise<this> {
    const live = await this.livePage();
    await live.page.emulateMedia({ media: media ?? undefined });
    return this;
  }

  /** Current page URL after live navigation. */
  async currentUrl(): Promise<string> {
    const live = await this.livePage();
    return live.page.url();
  }

  /** Reload the live page (Puppeteer page.reload). */
  async reload(opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.reload({ waitUntil: (opts.waitUntil ?? 'load') as 'load' });
    return this;
  }

  /** Go back in history (Puppeteer page.goBack). */
  async goBack(opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.goBack({ waitUntil: (opts.waitUntil ?? 'load') as 'load' });
    return this;
  }

  /** Go forward in history (Puppeteer page.goForward). */
  async goForward(opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.goForward({ waitUntil: (opts.waitUntil ?? 'load') as 'load' });
    return this;
  }

  /** Bring the page to front (multi-document setups). */
  async bringToFront(): Promise<this> {
    const live = await this.livePage();
    await live.page.bringToFront();
    return this;
  }

  /** Puppeteer-style alias of toBuffer(). */
  async pdf(opts: RenderOptions = {}): Promise<Buffer> {
    return this.toBuffer(opts);
  }

  private consoleCapture: { messages: ConsoleMessage[]; requestLog: NetworkRequest[] } | null = null;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)));
}

export class ONEXEngine {
  private browser: Browser | null = null;
  private launching: Promise<void> | null = null;
  private limiter: Limiter;
  private closed = false;
  readonly fonts: FontManager;
  security: ResolvedSecurity;
  private readonly backend: Backend;
  /** Launch configuration, kept so the browser can be relaunched after a crash. */
  executablePath: string | null = null;
  launchArgs: string[] = [];
  headless = true;
  /** Count of crash-triggered relaunches (diagnostics). */
  relaunchCount = 0;
  /** Monotonic browser generation; bumped on every (re)launch. */
  private epochValue = 0;
  /** Live pages for documents using the interactive API. */
  readonly pagePool: PagePool;

  /**
   * Kill the browser process (test/diagnostic hook). The next render
   * relaunches it transparently via ensureBrowser().
   */
  async killBrowserForTest(): Promise<void> {
    try {
      await this.browser?.close();
    } catch {
      // already dead
    }
    this.browser = null;
  }

  private constructor(backend: Backend, security: ResolvedSecurity) {
    this.backend = backend;
    this.security = security;
    this.fonts = new FontManager();
    this.limiter = new Limiter(security.maxConcurrency);
    // The pool host stays live-bound to this engine: the epoch getter must
    // read the CURRENT generation, not the value at construction time.
    const engine = this;
    this.pagePool = new PagePool({
      get epoch() {
        return engine.epochValue;
      },
      ensureBrowser: () => engine.ensureBrowser(),
      newDocumentContext: () => engine.newDocumentContext(),
    });
  }

  /** Current browser generation (bumped on every relaunch). */
  get epoch(): number {
    return this.epochValue;
  }

  /** Fresh, isolated context for a document (resource policy installed). */
  async newDocumentContext(): Promise<BrowserContext> {
    await this.ensureBrowser();
    const context = await this.browser!.newContext();
    this.installResourcePolicy(context, this.security);
    return context;
  }

  /**
   * Start the browser if it is not running. Called at launch and again after
   * a crash: Chromium processes die in long-lived servers, and a render
   * should never fail permanently because one browser instance did.
   */
  private async ensureBrowser(): Promise<void> {
    if (this.browser?.isConnected()) return;
    if (!this.executablePath) throw new Error('Engine has no executable configured');
    if (this.launching) return this.launching;
    this.launching = (async () => {
      const hadCrash = this.browser !== null;
      this.browser = await chromium.launch({
        executablePath: this.executablePath ?? undefined,
        headless: this.headless,
        args: this.launchArgs,
      });
      // New generation: pooled pages from the dead browser are stale now.
      this.epochValue++;
      // A disconnected browser is transparently replaced on the next render.
      this.browser.on('disconnected', () => {
        if (!this.closed) this.relaunchCount++;
      });
      if (hadCrash) this.relaunchCount++;
    })();
    try {
      await this.launching;
    } finally {
      this.launching = null;
    }
  }

  static async launch(opts: LaunchOptions = {}): Promise<ONEXEngine> {
    const backend: Backend = opts.backend ?? 'chromium';
    if (backend !== 'chromium') {
      throw new Error(`Unknown backend '${backend}'. ONEX currently supports: chromium.`);
    }
    const security = resolveSecurity(opts.security);
    const engine = new ONEXEngine(backend, security);

    const exe = await findChromium(opts.executablePath);
    if (!exe) {
      throw new Error(
        'No Chromium executable found. Install one and either pass executablePath, ' +
          'set ONEX_CHROME_PATH, or install a system Chrome/Chromium. ' +
          'ONEX deliberately does not download browsers on install.',
      );
    }
    // Root + AppArmor-restricted user namespaces make the Chromium sandbox
    // crash at launch on many servers. Only an explicit opt-in allows
    // --no-sandbox, and only for root processes (see SECURITY.md).
    const rootNoSandbox = opts.allowInsecureSandboxForRoot === true && isRoot();
    if (opts.allowInsecureSandboxForRoot === true && !isRoot()) {
      throw new SecurityError(
        'allowInsecureSandboxForRoot was set but the process is not running as root. ' +
          'Run the service as a non-root user instead (see SECURITY.md).',
        'ONEX_INSECURE_SANDBOX_MISUSE',
      );
    }
    const safeArgs = validateArgs(opts.args ?? [], rootNoSandbox);
    const defaultArgs = ['--disable-dev-shm-usage'];
    if (rootNoSandbox) safeArgs.push('--no-sandbox');
    engine.executablePath = exe;
    engine.launchArgs = [...defaultArgs, ...safeArgs];
    engine.headless = opts.headless ?? true;
    engine.security = security;
    await engine.ensureBrowser();
    return engine;
  }

  /** Create a new document bound to this engine. */
  async createDocument(): Promise<ONEXDocument> {
    this.assertOpen();
    return new ONEXDocument(this, this.security);
  }

  /** Package version. */
  getVersion(): string {
    return VERSION;
  }

  /** What this engine instance can do. */
  async getCapabilities(): Promise<Capabilities> {
    this.assertOpen();
    return {
      backend: this.backend,
      chromiumVersion: this.browser?.version() ?? null,
      features: {
        html5: true,
        css3: true,
        flexbox: true,
        grid: true,
        printBackground: true,
        pageBreakCSS: true,
        taggedPDF: true,
        fontSubsetting: true,
        colorEmoji: true,
        rightToLeft: true,
        verticalWriting: true,
      },
      notes: [
        'Chromium shapes text with HarfBuzz: Indic conjuncts, Arabic joining and emoji ZWJ sequences render natively.',
        'Color emoji (CBDT/COLR) are embedded as Type3 glyphs by Chromium; extraction keeps the original Unicode via ActualText.',
        'HTML/CSS support is exactly Chromium print rendering; unsupported features are Chromium bugs, not ONEX ones.',
      ],
    };
  }

  /** Inspect a font file (engine convenience). */
  async inspectFontFile(pathOrBuffer: string | Buffer): Promise<FontInspectionReport> {
    this.assertOpen();
    let input: string | Buffer = pathOrBuffer;
    if (typeof pathOrBuffer === 'string') {
      input = checkFilePath(pathOrBuffer, this.security, process.cwd());
    }
    return this.fonts.inspectFontFile(input);
  }

  /** List fonts registered in the engine's font manager. */
  listFonts(): RegisteredFont[] {
    return this.fonts.list();
  }

  /** Render a document (internal; called by ONEXDocument.toBuffer). */
  async renderInternal(doc: ONEXDocument, opts: RenderOptions): Promise<Buffer> {
    this.assertOpen();
    await this.limiter.acquire();
    let ownedContext: BrowserContext | null = null;
    let reusedLive = false;
    let renderPage: Page | null = null;
    const timeout = this.security.timeoutMs;
    try {
      // Live-page documents (goto/click/… already used) render THEIR page;
      // one-shot documents (setContent/setURL only) get a scratch page that
      // is torn down after the render, as before.
      const pooled = this.pagePool.peek(doc);
      let page: Page;
      if (pooled && pooled.epoch === this.epochValue) {
        page = pooled.page;
        reusedLive = true;
      } else {
        // Crash recovery: relaunch the browser if the previous instance died.
        await this.ensureBrowser();
        // A fresh context per render keeps documents isolated (storage,
        // cookies) while the warm browser itself is reused across renders.
        ownedContext = await this.browser!.newContext();
        this.installResourcePolicy(ownedContext, this.security);
        page = await ownedContext.newPage();
        page.setDefaultTimeout(timeout);
      }
      renderPage = page;

      const url = doc.getUrl();
      const waitUntil = (opts.waitUntil ?? 'load') as 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
      if (reusedLive) {
        // The live page is already where the user put it; nothing to load.
        // Only a URL document that was never navigated (setURL without goto)
        // needs its initial navigation here.
        if (url && page.url() === 'about:blank') {
          await page.goto(url, { waitUntil, timeout });
        }
      } else if (url) {
        await page.goto(url, { waitUntil, timeout });
      } else {
        const html = doc.getHtml() ?? '';
        const lang = doc.getLanguage();
        const wrapped = ensureHtmlDoc(html, lang);
        await page.setContent(wrapped, { waitUntil, timeout });
      }

      // Media emulation must be set before layout settles. Screen-first
      // layouts (bills styled for displays) keep their @media screen CSS.
      if (opts.emulateMedia) {
        await page.emulateMedia({ media: opts.emulateMedia });
      }

      // Wait for pages that fetch data after load (spinner -> ready marker)
      // BEFORE font injection: the fallback stack must alias the *final*
      // DOM, not the loading placeholder.
      if (opts.waitForSelector) {
        await page.waitForSelector(opts.waitForSelector, { timeout });
      }

      // Inject fonts after the DOM settled: font parsing is async, and the
      // computed-stack aliasing pass needs the real content in place.
      // For setURL() documents the source HTML is unknown — decide from the
      // LIVE DOM text so JS-fetched Hindi still triggers the fallback.
      const html = doc.getHtml() ?? '';
      let wantFallback =
        opts.fallbackFonts !== false &&
        (opts.injectFonts !== false) &&
        needsDevanagariFallback(html);
      if (!wantFallback && opts.fallbackFonts !== false && opts.injectFonts !== false) {
        const liveText = await page.evaluate(() => document.body?.innerText ?? '');
        wantFallback = needsDevanagariFallback(liveText);
      }
      if (opts.injectFonts !== false || wantFallback) {
        const registered = this.fonts.list().map((f) => ({
          family: f.family,
          weight: f.weight,
          italic: f.italic,
          bytes: this.fonts.fontBytes(f.id) as Buffer,
          format: f.format,
        })).filter((f) => f.bytes);
        const css = buildFontInjectionCss(registered, {
          devanagariFallback: wantFallback,
          skipFallback: !wantFallback,
        });
        if (css) {
          await page.addStyleTag({ content: css });
          // The aliasing script must run as an evaluation, not CSS.
          await page.evaluate(buildFallbackStackScript());
        }
      }

      const meta = doc.getMetadata();
      if (meta.title) {
        await page.evaluate((title) => {
          document.title = title;
        }, meta.title);
      }

      // Wait for all images (logos, signatures, QR codes) to finish loading.
      if (opts.waitForImages !== false) {
        await page.evaluate(async () => {
          const imgs = Array.from(document.images);
          await Promise.all(
            imgs.map((img) =>
              img.complete && img.naturalWidth > 0
                ? undefined
                : new Promise<void>((res) => {
                    img.addEventListener('load', () => res(), { once: true });
                    img.addEventListener('error', () => res(), { once: true });
                  }),
            ),
          );
        });
      }

      // Re-encode oversized raster images before the snapshot. Invoice photos
      // (storefront logos, signatures) are often 3000px camera JPEGs that
      // bloat the PDF; Chromium re-rasterizes them at page scale anyway.
      // Each image is re-encoded independently: cross-origin images without
      // CORS taint the canvas (toDataURL throws SecurityError) and are
      // skipped so one external QR cannot fail the whole render.
      const maxDpi = opts.maxImageDpi ?? 200;
      const quality = opts.imageQuality ?? 0.82;
      if (maxDpi > 0) {
        await page.evaluate(
          async ({ dpi, q }) => {
            const jobs: Promise<void>[] = [];
            for (const img of Array.from(document.images)) {
              const w = img.naturalWidth;
              const h = img.naturalHeight;
              if (!w || !h) continue;
              // Zero-area images (display:none sections, print-only tricks)
              // have no rendered size to target — leave them alone.
              const rect = img.getBoundingClientRect();
              if (rect.width < 1 || rect.height < 1) continue;
              // Rendered size in CSS px at 96dpi; cap the source resolution.
              const maxW = Math.ceil(rect.width * (dpi / 96) * 1.25);
              const maxH = Math.ceil(rect.height * (dpi / 96) * 1.25);
              if (w <= maxW && h <= maxH) continue;
              const scale = Math.min(maxW / w, maxH / h);
              jobs.push(
                (async () => {
                  try {
                    const c = document.createElement('canvas');
                    c.width = Math.max(1, Math.round(w * scale));
                    c.height = Math.max(1, Math.round(h * scale));
                    const ctx = c.getContext('2d', { willReadFrequently: true });
                    if (!ctx) return;
                    ctx.drawImage(img, 0, 0, c.width, c.height);
                    // Decide the format from the ACTUAL pixels, never from
                    // the URL/MIME: QR services like api.qrserver.com return
                    // transparent PNGs whose URL never mentions "png", and
                    // JPEG has no alpha channel — re-encoding such an image
                    // turns every transparent pixel into a black box.
                    let hasAlpha = false;
                    try {
                      const data = ctx.getImageData(0, 0, c.width, c.height).data;
                      for (let i = 3; i < data.length; i += 4) {
                        if (data[i] < 255) {
                          hasAlpha = true;
                          break;
                        }
                      }
                    } catch {
                      // Tainted canvas (cross-origin without CORS): reading
                      // pixels is forbidden, so leave the original untouched.
                      return;
                    }
                    // Transparent images stay PNG; fully opaque ones shrink
                    // further as JPEG with no visual difference.
                    const type = hasAlpha ? 'image/png' : 'image/jpeg';
                    const url = c.toDataURL(type, type === 'image/jpeg' ? q : undefined);
                    img.src = url;
                    // Wait until the swapped src is actually decoded so the
                    // PDF snapshot cannot capture a mid-swap blank frame.
                    if (typeof img.decode === 'function') {
                      await img.decode().catch(() => undefined);
                    }
                  } catch {
                    // Cross-origin (tainted canvas) or decode failure: keep
                    // the original image untouched.
                  }
                })(),
              );
            }
            await Promise.all(jobs);
          },
          { dpi: maxDpi, q: quality },
        );
      }

      // Late-arriving Devanagari (async fetch after fonts were injected for
      // a Latin-only DOM) still needs the fallback: re-check before the
      // snapshot and inject now if the live text grew Devanagari.
      if (!wantFallback && opts.fallbackFonts !== false && opts.injectFonts !== false) {
        const lateText = await page.evaluate(() => document.body?.innerText ?? '');
        if (needsDevanagariFallback(lateText)) {
          const css = buildFontInjectionCss([], { devanagariFallback: true });
          if (css) {
            await page.addStyleTag({ content: css });
            await page.evaluate(buildFallbackStackScript());
          }
        }
      }

      // Fonts parse asynchronously; the PDF snapshot must wait for them.
      await page.evaluate(() => (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready);

      if (opts.extraWaitMs && opts.extraWaitMs > 0) {
        await page.waitForTimeout(opts.extraWaitMs);
      }

      const format = opts.format ?? 'A4';
      const size = opts.size ?? PAGE_FORMATS[format];
      const landscape = opts.landscape ?? false;
      // Invoices/bills are designed full-bleed: default margins are 0.
      const margins = opts.margins ?? { top: 0, bottom: 0, left: 0, right: 0 };

      // singlePage: grow one page's height to fit ALL the content so long
      // bills never split into fragments. Chromium lays print content out at
      // the paper's content-box width in CSS px (1px = 0.75pt), times the
      // print scale, and landscape swaps the paper sides — so the height is
      // measured at exactly that width (not the screen viewport, where the
      // reflow would be different and the estimate wrong).
      let pdfHeightPt = size.height;
      if (opts.singlePage === true) {
        // A CSS `@page { size: A4 }` rule fixes the FRAGMENTATION box to
        // that sheet even when page.pdf() gets an explicit taller height:
        // the document still breaks at every 842pt. The auto-height page
        // must neutralize it so fragmentation follows the pdf() height.
        await page.addStyleTag({
          content:
            '@page { size: auto !important; margin: 0 !important; }',
        });
        const scale = opts.scale && opts.scale > 0 && opts.scale <= 2 ? opts.scale : 1;
        const marginTopPt = cssLengthToPt(margins.top, 0);
        const marginBottomPt = cssLengthToPt(margins.bottom, 0);
        const marginLeftPt = cssLengthToPt(margins.left, 0);
        const marginRightPt = cssLengthToPt(margins.right, 0);
        const paperWidthPt = landscape ? size.height : size.width;
        // Chromium's print scale shrinks the PAINT, so the CSS layout
        // viewport grows to (paper content width ÷ scale): at 0.5 scale a
        // 595pt-wide sheet lays out ~1587 CSS px of content.
        const layoutWidthPx = Math.max(
          1,
          Math.round((paperWidthPt - marginLeftPt - marginRightPt) / 0.75 / scale),
        );
        // Fresh scratch pages have no prior media emulation and are torn down
        // after the render, so pinning print media is free and matches what
        // page.pdf() uses anyway. A reused live page may carry a user-set
        // emulation (doc.emulateMediaType) — never clobber it; measuring at
        // the active media only ever over-estimates (screen styles usually
        // show more), which is the safe direction for a growing page.
        if (!reusedLive && opts.emulateMedia !== 'screen') {
          await page.emulateMedia({ media: 'print' });
        }
        const prevViewport = page.viewportSize();
        await page.setViewportSize({ ...(prevViewport ?? { width: 1280, height: 720 }), width: layoutWidthPx });
        // Let the reflow settle before reading scrollHeight.
        await page.evaluate(
          () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
        );
        const contentHeightPx = await page.evaluate(() => {
          const body = document.body;
          const html = document.documentElement;
          const bodyScroll = body ? Math.max(body.scrollHeight, body.offsetHeight) : 0;
          const htmlScroll = Math.max(html.scrollHeight, html.offsetHeight, html.clientHeight);
          return Math.max(bodyScroll, htmlScroll);
        });
        if (prevViewport) await page.setViewportSize(prevViewport);
        // The layout px are painted at `scale` onto paper: printed pt =
        // px × 0.75 × scale (scale 0.5 lays out ~1587px on a 595pt A4 and
        // paints them back to 595pt). Both CSS and Chromium round page
        // boxes to whole px; +2pt headroom keeps the last line from
        // spilling onto a phantom page 2.
        const neededPt = contentHeightPx * 0.75 * scale + marginTopPt + marginBottomPt;
        pdfHeightPt = Math.min(
          MAX_SINGLE_PAGE_HEIGHT_PT,
          Math.max(size.height, Math.ceil(neededPt) + 2),
        );
      }

      // singlePage needs one unbroken page. Chromium rounds page boxes and
      // line heights to whole CSS px, so a measured-exact height can still
      // spill one line onto a phantom page 2. If that happens, bump the
      // height and re-print — up to 3 attempts, each strictly growing.
      let pdfBuffer: Buffer;
      let attempt = 0;
      let heightPt = pdfHeightPt;
      for (;;) {
        pdfBuffer = Buffer.from(
          await page.pdf({
            // Chromium accepts in/mm/px but rejects 'pt'; convert points → inches.
            width: `${(size.width / 72).toFixed(3)}in`,
            height: `${(heightPt / 72).toFixed(3)}in`,
            landscape,
            margin: {
              top: toChromiumLength(margins.top, 0),
              bottom: toChromiumLength(margins.bottom, 0),
              left: toChromiumLength(margins.left, 0),
              right: toChromiumLength(margins.right, 0),
            },
            printBackground: opts.printBackground ?? true,
            // An @page rule would re-fix the size to the CSS sheet and defeat the
            // measured auto-height, so singlePage must win over CSS page size.
            preferCSSPageSize: opts.singlePage === true ? false : (opts.preferCSSPageSize ?? true),
            displayHeaderFooter: Boolean(opts.headerTemplate || opts.footerTemplate),
            headerTemplate: opts.headerTemplate,
            footerTemplate: opts.footerTemplate,
            tagged: opts.tagged ?? false,
            scale: opts.scale && opts.scale > 0 && opts.scale <= 2 ? opts.scale : 1,
          }),
        );
        if (opts.singlePage !== true) break;
        const pages = countPageObjects(pdfBuffer);
        if (pages <= 1 || attempt >= 2 || heightPt >= MAX_SINGLE_PAGE_HEIGHT_PT) break;
        // Spilled: add the missing page's worth of height (and a pad). The
        // second attempt doubles the pad because measurement can only be
        // off by rounding, never by a full page.
        heightPt = Math.min(
          MAX_SINGLE_PAGE_HEIGHT_PT,
          heightPt + (pages - 1) * size.height + 4,
        );
        attempt++;
      }

      const bytes = pdfBuffer;
      const pageMarkers = countPageObjects(bytes);
      if (pageMarkers > this.security.maxPages) {
        throw new SecurityError(
          `Document has ${pageMarkers} pages (limit ${this.security.maxPages})`,
          'ONEX_TOO_MANY_PAGES',
        );
      }
      return bytes;
    } finally {
      if (!reusedLive) {
        // One-shot scratch page: close it.
        if (renderPage) {
          try {
            await renderPage.close();
          } catch {
            // page already gone
          }
        }
        if (ownedContext) {
          try {
            await ownedContext.close();
          } catch {
            // context already gone
          }
        }
      }
      this.limiter.release();
    }
  }

  /** Block network requests per the security policy (defense in depth). */
  private installResourcePolicy(context: BrowserContext, security: ResolvedSecurity): void {
    void context.route('**/*', (route) => {
      const url = route.request().url();
      // Handlers must return the promise; a bare `void` would deadlock the route.
      const decide = (): 'continue' | 'abort' => {
        try {
          if (url.startsWith('about:') || url.startsWith('data:')) return 'continue';
          if (url.startsWith('file:')) return security.allowFileAccess ? 'continue' : 'abort';
          const parsed = new URL(url);
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return 'abort';
          const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
          if (security.blockedHosts.includes(h)) return 'abort';
          if (security.allowedHosts && !security.allowedHosts.includes(h)) return 'abort';
          if (security.blockPrivateNetwork) {
            if (
              h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' || h === '[::1]' || h === '::1' ||
              /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)
            ) {
              return 'abort';
            }
          }
          return 'continue';
        } catch {
          return 'abort';
        }
      };
      return decide() === 'continue' ? route.continue() : route.abort();
    });
  }

  /** Close the browser and free resources. Idempotent. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pagePool.releaseAll();
    try {
      await this.browser?.close();
    } catch {
      // browser may already be closed
    }
    this.browser = null;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Engine is closed');
  }
}

function ensureHtmlDoc(html: string, lang: string | null): string {
  if (/<html[\s>]/i.test(html)) {
    if (lang && !/<html[^>]*\slang=/i.test(html)) {
      return html.replace(/<html/i, `<html lang="${lang}"`);
    }
    return html;
  }
  return `<!DOCTYPE html><html${lang ? ` lang="${lang}"` : ''}><head><meta charset="utf-8"></head><body>${html}</body></html>`;
}

const LENGTH_UNITS: Record<string, number> = {
  pt: 1,
  px: 0.75, // 96 CSS px per inch
  in: 72,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  pc: 12,
};

/**
 * Convert a CSS length ("10mm", "36pt", "1in", "96px", or a bare number of
 * points) to a Chromium page.pdf() margin string. 0 maps to "0" (full-bleed).
 */
function toChromiumLength(v: CssLength | undefined, fallbackPt: number): string {
  if (v === undefined || v === null) return ptToInches(fallbackPt);
  if (typeof v === 'number') return ptToInches(v);
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(pt|px|in|mm|cm|pc)?\s*$/.exec(v);
  if (!m) throw new Error(`Invalid CSS length: "${v}" (use e.g. "10mm", "36pt", "1in", "96px" or a number)`);
  const n = parseFloat(m[1]);
  const unit = m[2] ?? 'pt';
  if (unit === 'px') return `${n}px`; // Chromium takes px directly
  return ptToInches(n * LENGTH_UNITS[unit]);
}

function ptToInches(pt: number): string {
  if (pt === 0) return '0';
  return `${(pt / 72).toFixed(3)}in`;
}

/**
 * Convert a CSS length to PDF points (number = pt). Unlike toChromiumLength
 * this yields a number, used for the singlePage height math.
 */
function cssLengthToPt(v: CssLength | undefined, fallbackPt: number): number {
  if (v === undefined || v === null) return fallbackPt;
  if (typeof v === 'number') return v;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(pt|px|in|mm|cm|pc)?\s*$/.exec(v);
  if (!m) throw new Error(`Invalid CSS length: "${v}" (use e.g. "10mm", "36pt", "1in", "96px" or a number)`);
  return parseFloat(m[1]) * LENGTH_UNITS[m[2] ?? 'pt'];
}

/** Count "/Type /Page" (not /Pages) objects in the PDF bytes. */
function countPageObjects(bytes: Buffer): number {
  const s = bytes.toString('latin1');
  const m = s.match(/\/Type\s*\/Page[^s]/g);
  return m ? m.length : 0;
}

/**
 * Convenience entry point mirroring the documented API shape.
 *   const engine = await ONEX.launch({ backend: 'chromium' });
 */
export const ONEX = {
  launch: ONEXEngine.launch,
  version: VERSION,
};

/** Standalone font inspection (no engine needed). */
export async function inspectFont(pathOrBuffer: string | Buffer): Promise<FontInspectionReport> {
  const fm = new FontManager();
  return fm.inspectFontFile(pathOrBuffer);
}

export { optimizePdf, inspectPdf, validatePdf, extractText };
export type { OptimizeReport, OptimizationLevel, PdfInspection, ValidationResult };
export { analyzeText };
export type { TextDiagnostics };
export { SecurityError };
export type { SecurityOptions, ResolvedSecurity };
export { mergePdfs } from './merge/index.js';
export { parsePdf } from './pdf/parser.js';
