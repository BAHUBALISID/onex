import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { chromium } from 'playwright-core';
import { FontManager, type FontInspectionReport, type RegisteredFont } from './fonts/index.js';
import { buildFontInjectionCss, buildFallbackStackScript, needsDevanagariFallback } from './fonts/runtime-fonts.js';
import { PagePool } from './engine/page-pool.js';
import { findChromium, runDoctor, type DoctorReport } from './doctor.js';
import {
  normalizeWaitUntil,
  type OnexTarget,
  type OnexWaitUntil,
  type GotoOptions,
  type ClickOptions,
  type TypeOptions,
  type PressOptions,
  type WaitSelectorOptions,
  type WaitForFunctionOptions,
  type ScreenshotOptions,
  type SetViewportOptions,
  type ConsoleMessage,
  type NetworkRequest,
  type KeyInput,
} from './engine/document-options.js';
import {
  checkFilePath,
  checkInputSize,
  checkUrlAsync,
  isSubresourceUrlPermittedAsync,
  resolveSecurity,
  SecurityError,
  type ResolvedSecurity,
  type SecurityOptions,
} from './security.js';
import { optimizePdf, type OptimizeReport, type OptimizationLevel } from './optimize/index.js';
import {
  inspectPdf,
  inspectScanQuality,
  validatePdf,
  extractText,
  extractPositionedText,
  extractTables,
  extractInvoiceData,
  isValidGstin,
  diffPdfs,
  buildRedlinePdf,
  type PdfInspection,
  type ValidationResult,
  type ScanQualityReport,
  type PositionedTextRun,
  type ExtractedTable,
  type TableExtractionOptions,
  type ExtractedInvoiceItem,
  type ExtractedInvoiceData,
  type DiffGranularity,
  type DiffPdfOptions,
  type PdfDiffChange,
  type PdfResourceDiffItem,
  type PdfPageTextDiff,
  type PdfDiffResult,
} from './inspect/index.js';
import {
  analyzeText,
  krutiDevToUnicode,
  chanakyaToUnicode,
  normalizeLegacyIndicHtml,
  type TextDiagnostics,
  type LegacyFontEncoding,
} from './unicode/index.js';
import {
  enforcePdfA,
  isSignedPdf,
  validatePdfA,
  verifyPdfSignatures,
  signPdf,
  attachEInvoice,
  buildCiiXml,
  generateQrSvg,
  generateQrDataUri,
  parseIndiaIrpQr,
  verifyRenderedOutput,
  embedRenderManifest,
  verifyIntegrity,
  type PdfALevel,
  type PdfAValidationResult,
  type EnforcePdfAOptions,
  type EnforcePdfAResult,
  type PdfSignatureVerificationResult,
  type VerifySignaturesOptions,
  type DocMdpLevel,
  type SignatureAppearanceOptions,
  type SignerInput,
  type SignPdfOptions,
  type AFRelationship,
  type CiiInvoiceParty,
  type CiiLineItem,
  type CiiInvoiceInput,
  type AttachEInvoiceOptions,
  type AttachEInvoiceResult,
  type IrpQrData,
  type RenderVerificationExpectations,
  type RenderVerificationCheck,
  type RenderAuditReport,
  type RenderManifest,
  type IntegrityVerificationResult,
} from './compliance/index.js';
import {
  redactPdf,
  type PiiCategory,
  type RedactionRegion,
  type RedactPdfOptions,
  type RedactMatchRecord,
  type RedactReport,
  type RedactPdfResult,
} from './redact/index.js';
import {
  mergePdfs,
  extractPages,
  splitPdf,
  watermarkPdf,
  type MergeOptions,
  type MergeResult,
  type ExtractPagesResult,
  type SplitOptions,
  type WatermarkOptions,
} from './merge/index.js';

declare const __ONEX_VERSION__: string | undefined;

function resolvePackageVersion(): string {
  if (typeof __ONEX_VERSION__ !== 'undefined') return __ONEX_VERSION__;
  try {
    const here = typeof __dirname !== 'undefined' ? __dirname : dirname(fileURLToPath(import.meta.url));
    for (const rel of ['..', '../..']) {
      const p = join(here, rel, 'package.json');
      if (existsSync(p)) {
        const parsed = JSON.parse(readFileSync(p, 'utf8')) as { version?: string };
        if (parsed.version) return parsed.version;
      }
    }
  } catch {
  }
  return '1.3.0';
}

export const VERSION = resolvePackageVersion();

export type Backend = 'chromium';

export interface RenderCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
}

export interface LaunchOptions {
  backend?: Backend;
  executablePath?: string;
  args?: string[];
  security?: SecurityOptions;
  headless?: boolean;
  allowInsecureSandboxForRoot?: boolean;
  maxQueueSize?: number;
  queueTimeoutMs?: number;
  cache?: boolean | RenderCacheOptions;
}

export interface Capabilities {
  backend: Backend;
  chromiumVersion: string | null;
  features: Record<string, boolean>;
  notes: string[];
}

export interface PageSize {
  width: number;
  height: number;
}

export type FormatName = 'A3' | 'A4' | 'A5' | 'Letter' | 'Legal' | 'Tabloid' | '80mm' | '58mm';

export const PAGE_FORMATS: Record<FormatName, PageSize> = {
  A3: { width: 842, height: 1191 },
  A4: { width: 595, height: 842 },
  A5: { width: 420, height: 595 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  Tabloid: { width: 792, height: 1224 },
  '80mm': { width: 227, height: 842 },
  '58mm': { width: 164, height: 842 },
};

export interface BatchRenderJob {
  html?: string;
  url?: string;
  options?: RenderOptions;
  language?: string;
  metadata?: DocumentMetadata;
}

export interface BatchRenderOptions {
  concurrency?: number;
  stopOnError?: boolean;
}

export interface BatchRenderResult {
  index: number;
  ok: boolean;
  bytes?: Buffer;
  error?: string;
}

const MAX_SINGLE_PAGE_HEIGHT_PT = 14400;

export type CssLength = string | number;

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

export type WaitUntil = OnexWaitUntil;

export interface PageNumbersOptions {
  format?: string;
  fontSize?: number;
  color?: string;
  align?: 'left' | 'center' | 'right';
}

export interface RenderOptions {
  format?: FormatName;
  size?: PageSize;
  landscape?: boolean;
  margins?: CssMargins;
  optimize?: OptimizationLevel;
  printBackground?: boolean;
  headerTemplate?: string;
  footerTemplate?: string;
  preferCSSPageSize?: boolean;
  injectFonts?: boolean;
  fallbackFonts?: boolean;
  waitUntil?: WaitUntil;
  waitForSelector?: string;
  waitForImages?: boolean;
  extraWaitMs?: number;
  emulateMedia?: 'screen' | 'print';
  scale?: number;
  singlePage?: boolean;
  maxImageDpi?: number;
  imageQuality?: number;
  grayscaleImages?: boolean;
  maxBytes?: number;
  reportMode?: boolean;
  avoidRowSplits?: boolean;
  pageNumbers?: boolean | PageNumbersOptions;
  pdfA?: PdfALevel;
  convertLegacyFonts?: LegacyFontEncoding | false;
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
      if (allowNoSandbox && key === '--no-sandbox') continue;
      throw new SecurityError(
        `Refusing to launch Chromium with ${key}: it disables browser security. ` +
          `ONEX never disables the sandbox by default (see SECURITY.md).`,
        'ONEX_UNSAFE_BROWSER_ARG',
      );
    }
  }
  return args;
}

function isRoot(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

class Limiter {
  private active = 0;
  private queue: Array<{ wake: () => void; cancel: () => void }> = [];
  constructor(
    private readonly max: number,
    private readonly maxQueueSize = 100,
    private readonly queueTimeoutMs = 30_000,
  ) {}
  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    if (this.queue.length >= this.maxQueueSize) {
      throw new SecurityError(
        `Render queue is full (${this.queue.length}/${this.maxQueueSize}); retry shortly`,
        'ONEX_QUEUE_FULL',
      );
    }
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const entry = {
        wake: () => {
          if (timer) clearTimeout(timer);
          resolve();
        },
        cancel: () => {
          if (timer) clearTimeout(timer);
          reject(new SecurityError('Timed out waiting in render queue', 'ONEX_QUEUE_TIMEOUT'));
        },
      };
      this.queue.push(entry);
      if (this.queueTimeoutMs > 0) {
        timer = setTimeout(() => {
          const idx = this.queue.indexOf(entry);
          if (idx >= 0) {
            this.queue.splice(idx, 1);
            entry.cancel();
          }
        }, this.queueTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }
    });
    this.active++;
  }
  release(): void {
    this.active--;
    const next = this.queue.shift();
    if (next) next.wake();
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

  async setContent(html: string): Promise<this> {
    this.assertOpen();
    if (typeof html !== 'string') throw new TypeError('setContent expects an HTML string');
    checkInputSize(Buffer.byteLength(html, 'utf8'), this.security);
    this.html = html;
    this.url = null;
    this.contentSet = true;
    return this;
  }

  async setHTML(html: string): Promise<this> {
    return this.setContent(html);
  }

  async setURL(url: string): Promise<this> {
    this.assertOpen();
    if (typeof url !== 'string') throw new TypeError('setURL expects a string');
    await checkUrlAsync(url, this.security, 'document');
    this.url = url;
    this.html = null;
    this.contentSet = true;
    return this;
  }

  async setLanguage(lang: string): Promise<this> {
    this.assertOpen();
    this.language = lang;
    return this;
  }

  async setMetadata(meta: DocumentMetadata): Promise<this> {
    this.assertOpen();
    this.metadata = { ...this.metadata, ...meta };
    return this;
  }

  async setMargins(margins: CssMargins): Promise<this> {
    this.assertOpen();
    this.renderOptions.margins = margins;
    return this;
  }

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

  async setOptions(opts: RenderOptions): Promise<this> {
    this.assertOpen();
    this.renderOptions = { ...this.renderOptions, ...opts };
    return this;
  }

  async toBuffer(opts: RenderOptions = {}): Promise<Buffer> {
    this.assertOpen();
    this.assertContent();
    const merged: RenderOptions = { ...this.renderOptions, ...opts };
    const level: OptimizationLevel = merged.optimize ?? 'balanced';

    const cacheKey =
      !this.usedLiveContext && this.url === null && this.html !== null
        ? this.engine.computeRenderCacheKey(this.html, merged, this.language, this.metadata)
        : null;
    if (cacheKey) {
      const hit = this.engine.getCachedRender(cacheKey);
      if (hit) {
        this.optimizedBytes = hit;
        this.rawBytes = hit;
        return Buffer.from(hit);
      }
    }

    const applyOpt = (raw: Buffer, optLevel: OptimizationLevel, stripExtra = false): { bytes: Buffer; report: OptimizeReport | null } => {
      if (optLevel === 'none') return { bytes: raw, report: null };
      const res = optimizePdf(raw, {
        level: optLevel,
        stripMetadata: stripExtra ? true : undefined,
        stripInfo: stripExtra ? true : undefined,
      });
      return { bytes: res.bytes, report: res.report };
    };

    let bytes = await this.engine.renderInternal(this, merged);
    this.rawBytes = bytes;
    let { bytes: optimized, report } = applyOpt(bytes, level);

    const maxBytes = merged.maxBytes;
    if (
      maxBytes &&
      Number.isFinite(maxBytes) &&
      maxBytes > 0 &&
      optimized.length > maxBytes &&
      !this.usedLiveContext &&
      (this.html !== null || this.url !== null)
    ) {
      const passes: Array<{ maxImageDpi: number; imageQuality: number; grayscaleImages: boolean }> = [
        { maxImageDpi: 125, imageQuality: 0.7, grayscaleImages: merged.grayscaleImages ?? false },
        { maxImageDpi: 96, imageQuality: 0.54, grayscaleImages: merged.grayscaleImages ?? false },
        { maxImageDpi: 72, imageQuality: 0.36, grayscaleImages: true },
      ];
      for (const pass of passes) {
        const candidateRaw = await this.engine.renderInternal(this, {
          ...merged,
          maxImageDpi: pass.maxImageDpi,
          imageQuality: pass.imageQuality,
          grayscaleImages: pass.grayscaleImages,
        });
        const candidateOpt = applyOpt(candidateRaw, 'maximum', true);
        if (candidateOpt.bytes.length < optimized.length) {
          bytes = candidateRaw;
          optimized = candidateOpt.bytes;
          report = candidateOpt.report;
        }
        if (optimized.length <= maxBytes) break;
      }
    }

    if (merged.pdfA) {
      const pdfa = enforcePdfA(optimized, {
        level: merged.pdfA,
        title: this.metadata.title,
        author: this.metadata.author,
      });
      optimized = pdfa.bytes;
      if (
        maxBytes &&
        Number.isFinite(maxBytes) &&
        maxBytes > 0 &&
        optimized.length > maxBytes &&
        !this.usedLiveContext &&
        (this.html !== null || this.url !== null)
      ) {
        const tightRaw = await this.engine.renderInternal(this, {
          ...merged,
          maxImageDpi: 72,
          imageQuality: 0.34,
          grayscaleImages: true,
        });
        const tightOpt = applyOpt(tightRaw, 'maximum', true);
        const tightPdfA = enforcePdfA(tightOpt.bytes, {
          level: merged.pdfA,
          title: this.metadata.title,
          author: this.metadata.author,
        });
        if (tightPdfA.bytes.length < optimized.length) {
          bytes = tightRaw;
          optimized = tightPdfA.bytes;
          report = tightOpt.report;
        }
      }
    }

    this.rawBytes = bytes;
    this.optimizedBytes = optimized;
    this.optReport = report;
    if (cacheKey) {
      this.engine.setCachedRender(cacheKey, optimized);
    }
    return optimized;
  }

  async save(path: string, opts: RenderOptions = {}): Promise<this> {
    this.assertOpen();
    const buf = await this.toBuffer(opts);
    const abs = resolve(path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, buf);
    return this;
  }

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

  async validate(): Promise<ValidationResult> {
    this.assertOpen();
    const bytes = this.optimizedBytes ?? this.rawBytes;
    if (!bytes) {
      throw new Error('Nothing rendered yet — call toBuffer()/save() first');
    }
    return validatePdf(bytes);
  }

  async extractText(): Promise<string[]> {
    this.assertOpen();
    const bytes = this.optimizedBytes ?? this.rawBytes;
    if (!bytes) throw new Error('Nothing rendered yet — call toBuffer()/save() first');
    return extractText(bytes);
  }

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
  getSecurity(): ResolvedSecurity {
    return this.security;
  }

  private usedLiveContext = false;

  private async livePage() {
    if (this.closed) throw new Error('Document is closed');
    this.usedLiveContext = true;
    const { live, recovered } = await this.engine.pagePool.acquire(this);
    if (recovered) this.recoveredOnce = true;
    live.page.setDefaultTimeout(this.security.timeoutMs);
    return live;
  }
  async getRawPage(): Promise<Page> {
    const live = await this.livePage();
    return live.page;
  }
  private recoveredOnce = false;
  get wasRecovered(): boolean {
    return this.recoveredOnce;
  }

  async goto(url: string, opts: GotoOptions = {}): Promise<this> {
    this.assertOpen();
    if (typeof url !== 'string') throw new TypeError('goto expects a URL string');
    await checkUrlAsync(url, this.security, 'document');
    const live = await this.livePage();
    const extra = await this.applyHttpHeaders(live.page, opts.headers);
    const waitUntil = normalizeWaitUntil(opts.waitUntil);
    await live.page.goto(url, {
      waitUntil,
      timeout: opts.timeout ?? this.security.timeoutMs,
    });
    if (extra) await this.engine.pagePool.setOrigin(this, { kind: 'url', url, waitUntil });
    this.url = url;
    this.html = null;
    this.contentSet = true;
    return this;
  }

  async setContentLive(html: string, opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    this.assertOpen();
    if (typeof html !== 'string') throw new TypeError('setContentLive expects an HTML string');
    checkInputSize(Buffer.byteLength(html, 'utf8'), this.security);
    const live = await this.livePage();
    await live.page.setContent(ensureHtmlDoc(html, this.language), {
      waitUntil: normalizeWaitUntil(opts.waitUntil),
      timeout: this.security.timeoutMs,
    });
    this.engine.pagePool.setOrigin(this, { kind: 'html', html });
    this.html = html;
    this.url = null;
    this.contentSet = true;
    return this;
  }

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

  async type(selector: string, text: string, opts: TypeOptions = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.type(selector, text, {
      delay: opts.delay,
      timeout: opts.timeout ?? this.security.timeoutMs,
    });
    return this;
  }

  async fill(selector: string, value: string, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.fill(selector, value, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  async focus(selector: string, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.focus(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  async hover(selector: string, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.hover(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  async select(selector: string, ...values: string[]): Promise<string[]> {
    const live = await this.livePage();
    return live.page.selectOption(selector, values.length === 1 ? values[0] : values);
  }

  async check(selector: string, checked = true, opts: { timeout?: number } = {}): Promise<this> {
    const live = await this.livePage();
    if (checked) await live.page.check(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    else await live.page.uncheck(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }

  async press(key: KeyInput, opts: PressOptions = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.keyboard.press(key, { delay: opts.delay });
    return this;
  }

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

  async scrollBy(x: number, y: number): Promise<this> {
    const live = await this.livePage();
    await live.page.evaluate(([dx, dy]) => window.scrollBy(dx, dy), [x, y]);
    return this;
  }

  async evaluate<T = unknown>(fn: string | ((arg: unknown) => unknown | Promise<unknown>), arg?: unknown): Promise<T> {
    const live = await this.livePage();
    if (typeof fn === 'string') return live.page.evaluate<T>(fn as string);
    return live.page.evaluate<T, unknown>(fn as (arg: unknown) => T | Promise<T>, arg);
  }

  async evalOnSelector<T = unknown>(selector: string, fn: string | ((el: Element, arg: unknown) => unknown), arg?: unknown): Promise<T> {
    const live = await this.livePage();
    if (typeof fn === 'string') return live.page.$eval<T>(selector, fn as string, arg);
    return live.page.$eval<T, unknown>(selector, fn as (el: Element, arg: unknown) => T, arg);
  }

  async evalOnSelectorAll<T = unknown>(selector: string, fn: string | ((els: Element[], arg: unknown) => unknown), arg?: unknown): Promise<T> {
    const live = await this.livePage();
    if (typeof fn === 'string') return live.page.$$eval<T>(selector, fn as string, arg);
    return live.page.$$eval<T, unknown>(selector, fn as (els: Element[], arg: unknown) => T, arg);
  }

  async waitForSelector(selector: string, opts: WaitSelectorOptions = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.waitForSelector(selector, {
      state: opts.state,
      timeout: opts.timeout ?? this.security.timeoutMs,
    });
    return this;
  }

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

  async waitForNavigation(opts: { timeout?: number; waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.waitForNavigation({
      timeout: opts.timeout ?? this.security.timeoutMs,
      waitUntil: normalizeWaitUntil(opts.waitUntil),
    });
    return this;
  }

  async waitForRequest(pattern: string | RegExp, opts: { timeout?: number } = {}): Promise<{ url: string; method: string }> {
    const live = await this.livePage();
    const req = await live.page.waitForRequest(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
    return { url: req.url(), method: req.method() };
  }

  async waitForResponse(pattern: string | RegExp, opts: { timeout?: number } = {}): Promise<{ url: string; status: number; body: () => Promise<string> }> {
    const live = await this.livePage();
    const res = await live.page.waitForResponse(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
    return { url: res.url(), status: res.status(), body: () => res.body().then((b) => b.toString('utf8')) };
  }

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

  async content(): Promise<string> {
    const live = await this.livePage();
    return live.page.content();
  }

  async title(): Promise<string> {
    const live = await this.livePage();
    return live.page.title();
  }

  async textContent(): Promise<string> {
    const live = await this.livePage();
    return live.page.evaluate(() => document.body?.innerText ?? '');
  }

  async addStyleTag(css: { content?: string; url?: string } | string): Promise<this> {
    const live = await this.livePage();
    const content = typeof css === 'string' ? css : css.content;
    const url = typeof css === 'string' ? undefined : css.url;
    if (content !== undefined) await live.page.addStyleTag({ content });
    else if (url) await live.page.addStyleTag({ url });
    return this;
  }

  async addScriptTag(js: { content?: string; url?: string } | string): Promise<this> {
    const live = await this.livePage();
    const content = typeof js === 'string' ? js : js.content;
    const url = typeof js === 'string' ? undefined : js.url;
    if (content !== undefined) await live.page.addScriptTag({ content });
    else if (url) await live.page.addScriptTag({ url });
    return this;
  }

  async setViewport(viewport: SetViewportOptions): Promise<this> {
    const live = await this.livePage();
    await live.page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    return this;
  }

  async setUserAgent(ua: string): Promise<this> {
    const live = await this.livePage();
    await live.page.setExtraHTTPHeaders({ 'user-agent': ua }).catch(() => undefined);
    await live.context.setExtraHTTPHeaders({ 'User-Agent': ua });
    return this;
  }

  async emulate(options: { locale?: string; timezoneId?: string; media?: 'screen' | 'print' }): Promise<this> {
    const live = await this.livePage();
    if (options.locale) {
      await live.page.addInitScript(
        (locale) => {
          try { Object.defineProperty(navigator, 'language', { get: () => locale }); } catch { }
        },
        options.locale,
      ).catch(() => undefined);
    }
    if (options.timezoneId) {
      try {
        const cdp = await live.context.newCDPSession(live.page);
        await cdp.send('Emulation.setTimezoneOverride', { timezoneId: options.timezoneId });
        await cdp.detach();
      } catch {
      }
    }
    if (options.media) await live.page.emulateMedia({ media: options.media });
    return this;
  }

  async setOffline(offline: boolean): Promise<this> {
    const live = await this.livePage();
    await live.context.setOffline(offline);
    return this;
  }

  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<this> {
    const live = await this.livePage();
    await live.context.setExtraHTTPHeaders(headers);
    return this;
  }

  private async applyHttpHeaders(page: Page, headers?: Record<string, string>): Promise<boolean> {
    if (!headers) return false;
    await page.setExtraHTTPHeaders(headers);
    return true;
  }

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

  async authenticate(credentials: { username: string; password: string } | null): Promise<this> {
    const live = await this.livePage();
    await live.context.setHTTPCredentials(credentials ?? null).catch(() => undefined);
    return this;
  }

  async blockUrls(patterns: (string | RegExp)[]): Promise<this> {
    const live = await this.livePage();
    await live.page.unroute('**/*').catch(() => undefined);
    await live.page.route('**/*', (route) => {
      const url = route.request().url();
      const blocked = patterns.some((p) => (typeof p === 'string' ? url.includes(p) : p.test(url)));
      if (blocked) return route.abort();
      return route.fallback();
    });
    return this;
  }

  async interceptRequests(
    patterns: (string | RegExp)[],
    handler: (url: string, method: string) => { body?: string; contentType?: string; status?: number } | null,
  ): Promise<this> {
    const live = await this.livePage();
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
      return route.fallback();
    });
    return this;
  }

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

  getConsoleCapture(): { messages: ConsoleMessage[]; requests: NetworkRequest[] } {
    if (!this.consoleCapture) return { messages: [], requests: [] };
    return { messages: [...this.consoleCapture.messages], requests: [...this.consoleCapture.requestLog] };
  }

  async exposeFunction(name: string, callback: (...args: unknown[]) => unknown): Promise<this> {
    const live = await this.livePage();
    await live.page.exposeFunction(name, (...args: unknown[]) => callback(...args));
    return this;
  }

  async setInputFiles(selector: string, files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<this> {
    const live = await this.livePage();
    await live.page.setInputFiles(
      selector,
      files.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: f.buffer })),
    );
    return this;
  }

  async emulateMediaType(media: 'screen' | 'print' | null): Promise<this> {
    const live = await this.livePage();
    await live.page.emulateMedia({ media: media ?? undefined });
    return this;
  }

  async currentUrl(): Promise<string> {
    const live = await this.livePage();
    return live.page.url();
  }

  async reload(opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.reload({ waitUntil: normalizeWaitUntil(opts.waitUntil) });
    return this;
  }

  async goBack(opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.goBack({ waitUntil: normalizeWaitUntil(opts.waitUntil) });
    return this;
  }

  async goForward(opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    const live = await this.livePage();
    await live.page.goForward({ waitUntil: normalizeWaitUntil(opts.waitUntil) });
    return this;
  }

  async bringToFront(): Promise<this> {
    const live = await this.livePage();
    await live.page.bringToFront();
    return this;
  }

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
  executablePath: string | null = null;
  launchArgs: string[] = [];
  headless = true;
  relaunchCount = 0;
  private epochValue = 0;
  readonly pagePool: PagePool;

  async killBrowserForTest(): Promise<void> {
    try {
      await this.browser?.close();
    } catch {
    }
    this.browser = null;
  }

  private cacheConfig: { maxEntries: number; ttlMs: number } | null = null;
  private renderCache = new Map<string, { bytes: Buffer; expiresAt: number }>();

  private constructor(
    backend: Backend,
    security: ResolvedSecurity,
    maxQueueSize = 100,
    queueTimeoutMs = 30_000,
    cacheConfig: { maxEntries: number; ttlMs: number } | null = null,
  ) {
    this.backend = backend;
    this.security = security;
    this.fonts = new FontManager();
    this.limiter = new Limiter(security.maxConcurrency, maxQueueSize, queueTimeoutMs);
    this.cacheConfig = cacheConfig;
    const engine = this;
    this.pagePool = new PagePool({
      get epoch() {
        return engine.epochValue;
      },
      ensureBrowser: () => engine.ensureBrowser(),
      newDocumentContext: () => engine.newDocumentContext(),
    });
  }

  computeRenderCacheKey(
    html: string,
    opts: RenderOptions,
    language: string | null,
    metadata: DocumentMetadata,
  ): string | null {
    if (!this.cacheConfig) return null;
    const h = createHash('sha256');
    h.update(html);
    h.update('\0');
    h.update(JSON.stringify({ opts, language, metadata, fonts: this.fonts.list().map((f) => f.id) }));
    return h.digest('hex');
  }

  getCachedRender(key: string): Buffer | null {
    if (!this.cacheConfig) return null;
    const entry = this.renderCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.renderCache.delete(key);
      return null;
    }
    this.renderCache.delete(key);
    this.renderCache.set(key, entry);
    return entry.bytes;
  }

  setCachedRender(key: string, bytes: Buffer): void {
    if (!this.cacheConfig) return;
    if (this.renderCache.size >= this.cacheConfig.maxEntries) {
      const oldest = this.renderCache.keys().next().value;
      if (oldest !== undefined) this.renderCache.delete(oldest);
    }
    this.renderCache.set(key, {
      bytes: Buffer.from(bytes),
      expiresAt: Date.now() + this.cacheConfig.ttlMs,
    });
  }

  get epoch(): number {
    return this.epochValue;
  }

  async newDocumentContext(): Promise<BrowserContext> {
    await this.ensureBrowser();
    const context = await this.browser!.newContext();
    this.installResourcePolicy(context, this.security);
    return context;
  }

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
      this.epochValue++;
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
    const cacheCfg =
      opts.cache === true
        ? { maxEntries: 64, ttlMs: 60_000 }
        : opts.cache && typeof opts.cache === 'object'
          ? {
              maxEntries: Math.max(1, opts.cache.maxEntries ?? 64),
              ttlMs: Math.max(100, opts.cache.ttlMs ?? 60_000),
            }
          : null;
    const engine = new ONEXEngine(
      backend,
      security,
      opts.maxQueueSize ?? 100,
      opts.queueTimeoutMs ?? security.timeoutMs,
      cacheCfg,
    );

    const exe = await findChromium(opts.executablePath);
    if (!exe) {
      throw new Error(
        'No Chromium executable found. Install one and either pass executablePath, ' +
          'set ONEX_CHROME_PATH, or install a system Chrome/Chromium. ' +
          'ONEX deliberately does not download browsers on install.',
      );
    }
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

  async createDocument(): Promise<ONEXDocument> {
    this.assertOpen();
    return new ONEXDocument(this, this.security);
  }

  async renderBatch(jobs: BatchRenderJob[], batchOpts: BatchRenderOptions = {}): Promise<BatchRenderResult[]> {
    this.assertOpen();
    if (!Array.isArray(jobs)) throw new TypeError('renderBatch expects an array of jobs');
    if (jobs.length === 0) return [];
    const maxAllowed = Math.max(1, this.security.maxConcurrency);
    const requested = batchOpts.concurrency ?? maxAllowed;
    const workers = Math.max(1, Math.min(maxAllowed, Math.floor(requested), jobs.length));
    const results: BatchRenderResult[] = new Array(jobs.length);
    let cursor = 0;
    let aborted = false;

    const runWorker = async (): Promise<void> => {
      while (!aborted) {
        const idx = cursor++;
        if (idx >= jobs.length) return;
        const job = jobs[idx];
        const doc = await this.createDocument();
        try {
          if (job.language) await doc.setLanguage(job.language);
          if (job.metadata) await doc.setMetadata(job.metadata);
          if (job.url) await doc.setURL(job.url);
          else if (job.html !== undefined) await doc.setContent(job.html);
          else throw new Error(`Batch job ${idx} requires html or url`);
          const bytes = await doc.toBuffer(job.options ?? {});
          results[idx] = { index: idx, ok: true, bytes };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          results[idx] = { index: idx, ok: false, error: msg };
          if (batchOpts.stopOnError) {
            aborted = true;
            throw err;
          }
        } finally {
          await doc.close();
        }
      }
    };

    await Promise.all(Array.from({ length: workers }, () => runWorker()));
    return results;
  }

  async renderVerified(
    data: Record<string, unknown>,
    html: string,
    opts: RenderOptions & {
      expectations?: RenderVerificationExpectations;
      hmacSecret?: string | Buffer;
      language?: string;
      metadata?: DocumentMetadata;
    } = {},
  ): Promise<{ bytes: Buffer; verification: RenderAuditReport; manifest: RenderManifest }> {
    this.assertOpen();
    const attemptRender = async (extraOpts: Partial<RenderOptions> = {}): Promise<Buffer> => {
      const doc = await this.createDocument();
      try {
        if (opts.language) await doc.setLanguage(opts.language);
        if (opts.metadata) await doc.setMetadata(opts.metadata);
        await doc.setContent(html);
        return await doc.toBuffer({ ...opts, ...extraOpts });
      } finally {
        await doc.close();
      }
    };

    let bytes = await attemptRender();
    let verification = verifyRenderedOutput(bytes, data, opts.expectations);
    if (!verification.passed) {
      bytes = await attemptRender({
        fallbackFonts: true,
        extraWaitMs: Math.max(opts.extraWaitMs ?? 0, 250),
      });
      verification = verifyRenderedOutput(bytes, data, opts.expectations);
      if (!verification.passed) {
        throw new SecurityError(
          `Render self-audit failed: ${verification.failures.join('; ')}`,
          'ONEX_RENDER_VERIFICATION_FAILED',
        );
      }
    }

    const { bytes: manifestedBytes, manifest } = embedRenderManifest(bytes, data, {
      hmacSecret: opts.hmacSecret,
    });
    return { bytes: manifestedBytes, verification, manifest };
  }

  async renderEInvoice(
    invoiceData: CiiInvoiceInput,
    html: string,
    opts: RenderOptions & {
      cii?: { profile?: 'factur-x-minimum' | 'en16931'; filename?: string };
      indiaQr?: {
        irpPayload: string;
        publicKeyPem?: string | Buffer;
        verifySignature?: boolean;
        sizePx?: number;
      };
      language?: string;
      metadata?: DocumentMetadata;
    } = {},
  ): Promise<{
    bytes: Buffer;
    xml: string;
    validation: PdfAValidationResult;
    qrDecoded: IrpQrData | null;
    roundTrip: RenderAuditReport;
  }> {
    this.assertOpen();
    let qrDecoded: IrpQrData | null = null;
    let finalHtml = html;

    if (opts.indiaQr) {
      qrDecoded = parseIndiaIrpQr(opts.indiaQr.irpPayload, {
        publicKeyPem: opts.indiaQr.publicKeyPem,
      });
      if (opts.indiaQr.verifySignature && qrDecoded.signatureValid === false) {
        throw new SecurityError(
          'India IRP QR payload cryptographic signature verification failed',
          'ONEX_IRP_QR_SIGNATURE_INVALID',
        );
      }
      const qrSvg = generateQrSvg(opts.indiaQr.irpPayload, opts.indiaQr.sizePx ?? 130);
      if (finalHtml.includes('{{ONEX_QR}}')) {
        finalHtml = finalHtml.replace(/\{\{ONEX_QR\}\}/g, qrSvg);
      } else if (!finalHtml.includes('data:image/svg+xml')) {
        const badge = `<div style="margin-top:12px;">${qrSvg}</div>`;
        finalHtml = /<\/body>/i.test(finalHtml)
          ? finalHtml.replace(/<\/body>/i, `${badge}</body>`)
          : `${finalHtml}${badge}`;
      }
    }

    const xml = buildCiiXml(invoiceData, { profile: opts.cii?.profile ?? 'factur-x-minimum' });
    const doc = await this.createDocument();
    let renderedBytes: Buffer;
    try {
      if (opts.language) await doc.setLanguage(opts.language);
      await doc.setMetadata({
        title: opts.metadata?.title ?? `E-Invoice ${invoiceData.invoiceNumber}`,
        author: opts.metadata?.author ?? invoiceData.seller.name,
        ...opts.metadata,
      });
      await doc.setContent(finalHtml);
      renderedBytes = await doc.toBuffer({ ...opts, pdfA: undefined });
    } finally {
      await doc.close();
    }

    const attached = attachEInvoice(renderedBytes, xml, {
      filename: opts.cii?.filename ?? 'factur-x.xml',
      relationship: 'Data',
      enforcePdfA3: true,
      title: opts.metadata?.title ?? `E-Invoice ${invoiceData.invoiceNumber}`,
      author: opts.metadata?.author ?? invoiceData.seller.name,
    });

    const roundTrip = verifyRenderedOutput(attached.bytes, {}, {
      invoiceNumber: invoiceData.invoiceNumber,
      grandTotal: invoiceData.grandTotal,
      gstins: [
        ...(invoiceData.seller.gstinOrVat && isValidGstin(invoiceData.seller.gstinOrVat) ? [invoiceData.seller.gstinOrVat] : []),
        ...(invoiceData.buyer.gstinOrVat && isValidGstin(invoiceData.buyer.gstinOrVat) ? [invoiceData.buyer.gstinOrVat] : []),
      ],
    });

    return {
      bytes: attached.bytes,
      xml,
      validation: attached.validation,
      qrDecoded,
      roundTrip,
    };
  }

  getVersion(): string {
    return VERSION;
  }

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

  async inspectFontFile(pathOrBuffer: string | Buffer): Promise<FontInspectionReport> {
    this.assertOpen();
    let input: string | Buffer = pathOrBuffer;
    if (typeof pathOrBuffer === 'string') {
      input = checkFilePath(pathOrBuffer, this.security, process.cwd());
    }
    return this.fonts.inspectFontFile(input);
  }

  listFonts(): RegisteredFont[] {
    return this.fonts.list();
  }

  async renderInternal(doc: ONEXDocument, opts: RenderOptions): Promise<Buffer> {
    this.assertOpen();
    await this.limiter.acquire();
    let ownedContext: BrowserContext | null = null;
    let reusedLive = false;
    let renderPage: Page | null = null;
    const timeout = this.security.timeoutMs;
    try {
      const pooled = this.pagePool.peek(doc);
      let page: Page;
      if (pooled && pooled.epoch === this.epochValue) {
        page = pooled.page;
        reusedLive = true;
      } else {
        await this.ensureBrowser();
        ownedContext = await this.browser!.newContext();
        this.installResourcePolicy(ownedContext, this.security);
        page = await ownedContext.newPage();
        page.setDefaultTimeout(timeout);
      }
      renderPage = page;

      const url = doc.getUrl();
      if (url) {
        await checkUrlAsync(url, this.security, 'document');
      }
      const waitUntil = normalizeWaitUntil(opts.waitUntil);
      if (reusedLive) {
        if (url && page.url() === 'about:blank') {
          await page.goto(url, { waitUntil, timeout });
        }
      } else if (url) {
        await page.goto(url, { waitUntil, timeout });
      } else {
        const rawHtml = doc.getHtml() ?? '';
        const legacyMode = opts.convertLegacyFonts;
        const normalizedHtml =
          legacyMode === false
            ? rawHtml
            : normalizeLegacyIndicHtml(rawHtml, legacyMode ?? 'auto');
        const lang = doc.getLanguage();
        const wrapped = ensureHtmlDoc(normalizedHtml, lang);
        await page.setContent(wrapped, { waitUntil, timeout });
      }

      if (opts.reportMode || opts.avoidRowSplits) {
        await page.addStyleTag({
          content: [
            '@media print {',
            '  thead { display: table-header-group !important; }',
            '  tfoot { display: table-footer-group !important; }',
            '  tr, .avoid-break { break-inside: avoid !important; page-break-inside: avoid !important; }',
            '  h1, h2, h3, h4 { break-after: avoid !important; page-break-after: avoid !important; }',
            '}',
          ].join('\n'),
        });
      }

      if (opts.emulateMedia) {
        await page.emulateMedia({ media: opts.emulateMedia });
      }

      if (opts.waitForSelector) {
        await page.waitForSelector(opts.waitForSelector, { timeout });
      }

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
          await page.evaluate(buildFallbackStackScript());
        }
      }

      const meta = doc.getMetadata();
      if (meta.title) {
        await page.evaluate((title) => {
          document.title = title;
        }, meta.title);
      }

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

      const maxDpi = opts.maxImageDpi ?? 200;
      const quality = opts.imageQuality ?? 0.82;
      const grayscale = opts.grayscaleImages === true;
      if (maxDpi > 0 || grayscale) {
        await page.evaluate(
          async ({ dpi, q, gray }) => {
            const jobs: Promise<void>[] = [];
            for (const img of Array.from(document.images)) {
              const w = img.naturalWidth;
              const h = img.naturalHeight;
              if (!w || !h) continue;
              const rect = img.getBoundingClientRect();
              if (rect.width < 1 || rect.height < 1) continue;
              const maxW = dpi > 0 ? Math.ceil(rect.width * (dpi / 96) * 1.25) : w;
              const maxH = dpi > 0 ? Math.ceil(rect.height * (dpi / 96) * 1.25) : h;
              if (!gray && w <= maxW && h <= maxH) continue;
              const scale = Math.min(1, maxW / w, maxH / h);
              jobs.push(
                (async () => {
                  try {
                    const c = document.createElement('canvas');
                    c.width = Math.max(1, Math.round(w * scale));
                    c.height = Math.max(1, Math.round(h * scale));
                    const ctx = c.getContext('2d', { willReadFrequently: true });
                    if (!ctx) return;
                    if (gray && typeof ctx.filter === 'string') ctx.filter = 'grayscale(1)';
                    ctx.drawImage(img, 0, 0, c.width, c.height);
                    let hasAlpha = false;
                    try {
                      const imgData = ctx.getImageData(0, 0, c.width, c.height);
                      const data = imgData.data;
                      for (let i = 0; i < data.length; i += 4) {
                        if (gray) {
                          const y = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
                          data[i] = y;
                          data[i + 1] = y;
                          data[i + 2] = y;
                        }
                        if (data[i + 3] < 255) {
                          hasAlpha = true;
                        }
                      }
                      if (gray) ctx.putImageData(imgData, 0, 0);
                    } catch {
                      return;
                    }
                    const type = hasAlpha ? 'image/png' : 'image/jpeg';
                    const url = c.toDataURL(type, type === 'image/jpeg' ? q : undefined);
                    img.src = url;
                    if (typeof img.decode === 'function') {
                      await img.decode().catch(() => undefined);
                    }
                  } catch {
                  }
                })(),
              );
            }
            await Promise.all(jobs);
          },
          { dpi: maxDpi, q: quality, gray: grayscale },
        );
      }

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

      await page.evaluate(async () => {
        const fontSet = (document as Document & { fonts?: FontFaceSet }).fonts;
        if (!fontSet) return;
        const loads: Array<Promise<unknown>> = [];
        fontSet.forEach((face) => {
          loads.push(face.load().catch(() => undefined));
        });
        await Promise.all(loads);
        await fontSet.ready;
      });

      if (opts.extraWaitMs && opts.extraWaitMs > 0) {
        await page.waitForTimeout(opts.extraWaitMs);
      }

      const format = opts.format ?? 'A4';
      const size = opts.size ?? PAGE_FORMATS[format];
      if (!size) {
        throw new Error(`Unknown format: "${String(format)}"`);
      }
      const isThermal = !opts.size && (format === '80mm' || format === '58mm');
      const useSinglePage = opts.singlePage ?? isThermal;
      const landscape = opts.landscape ?? false;
      const wantPageNumbers = Boolean(opts.pageNumbers) || (Boolean(opts.reportMode) && opts.pageNumbers !== false);
      const rawMargins = opts.margins ?? {};
      const margins: CssMargins = {
        top: rawMargins.top ?? (opts.reportMode ? '12mm' : 0),
        bottom: rawMargins.bottom ?? (wantPageNumbers ? '14mm' : opts.reportMode ? '12mm' : 0),
        left: rawMargins.left ?? (opts.reportMode ? '10mm' : 0),
        right: rawMargins.right ?? (opts.reportMode ? '10mm' : 0),
      };
      const footerTemplate =
        opts.footerTemplate ??
        (wantPageNumbers
          ? buildPageNumberFooterTemplate(
              typeof opts.pageNumbers === 'object' && opts.pageNumbers !== null ? opts.pageNumbers : {},
            )
          : undefined);
      const headerTemplate = opts.headerTemplate ?? (wantPageNumbers ? '<span></span>' : undefined);

      let pdfHeightPt = isThermal ? 144 : size.height;
      if (useSinglePage) {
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
        const layoutWidthPx = Math.max(
          1,
          Math.round((paperWidthPt - marginLeftPt - marginRightPt) / 0.75 / scale),
        );
        if (!reusedLive && opts.emulateMedia !== 'screen') {
          await page.emulateMedia({ media: 'print' });
        }
        const prevViewport = page.viewportSize();
        await page.setViewportSize({ ...(prevViewport ?? { width: 1280, height: 720 }), width: layoutWidthPx });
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
        const neededPt = contentHeightPx * 0.75 * scale + marginTopPt + marginBottomPt;
        const minHeightPt = isThermal ? 144 : size.height;
        pdfHeightPt = Math.min(
          MAX_SINGLE_PAGE_HEIGHT_PT,
          Math.max(minHeightPt, Math.ceil(neededPt) + 2),
        );
      }

      let pdfBuffer: Buffer;
      let attempt = 0;
      let heightPt = pdfHeightPt;
      for (;;) {
        pdfBuffer = Buffer.from(
          await page.pdf({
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
            preferCSSPageSize: useSinglePage ? false : (opts.preferCSSPageSize ?? true),
            displayHeaderFooter: Boolean(headerTemplate || footerTemplate),
            headerTemplate,
            footerTemplate,
            tagged: opts.tagged ?? false,
            scale: opts.scale && opts.scale > 0 && opts.scale <= 2 ? opts.scale : 1,
          }),
        );
        if (!useSinglePage) break;
        const pages = countPageObjects(pdfBuffer);
        if (pages <= 1 || attempt >= 2 || heightPt >= MAX_SINGLE_PAGE_HEIGHT_PT) break;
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
        if (renderPage) {
          try {
            await renderPage.close();
          } catch {
          }
        }
        if (ownedContext) {
          try {
            await ownedContext.close();
          } catch {
          }
        }
      }
      this.limiter.release();
    }
  }

  private installResourcePolicy(context: BrowserContext, security: ResolvedSecurity): void {
    const enforceNetworkPolicy =
      security.blockPrivateNetwork || security.allowedHosts !== null || security.blockedHosts.length > 0;
    void context.route('**/*', async (route) => {
      const initialUrl = route.request().url();
      const permitted = await isSubresourceUrlPermittedAsync(initialUrl, security);
      if (!permitted) {
        return route.abort('blockedbyclient');
      }
      if (!enforceNetworkPolicy || (!initialUrl.startsWith('http://') && !initialUrl.startsWith('https://'))) {
        return route.continue();
      }
      let resp: Awaited<ReturnType<typeof route.fetch>> | null = null;
      try {
        let currentUrl = initialUrl;
        let currentMethod = route.request().method();
        resp = await route.fetch({ maxRedirects: 0 });
        let hops = 0;
        while (resp.status() >= 300 && resp.status() < 400) {
          const loc = resp.headers()['location'];
          if (!loc) break;
          if (hops >= 10) {
            return await route.abort('blockedbyclient');
          }
          hops++;
          let nextUrl: string;
          try {
            nextUrl = new URL(loc, currentUrl).href;
          } catch {
            return await route.abort('blockedbyclient');
          }
          if (!(await isSubresourceUrlPermittedAsync(nextUrl, security))) {
            return await route.abort('blockedbyclient');
          }
          const status = resp.status();
          const stale = resp;
          resp = null;
          await stale.dispose().catch(() => undefined);
          currentUrl = nextUrl;
          if (status !== 307 && status !== 308 && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
            currentMethod = 'GET';
          }
          resp = await route.fetch({ url: currentUrl, method: currentMethod, maxRedirects: 0 });
        }
        await route.fulfill({ response: resp });
      } catch {
        await route.abort('failed').catch(() => undefined);
      } finally {
        if (resp) {
          await resp.dispose().catch(() => undefined);
        }
      }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pagePool.releaseAll();
    try {
      await this.browser?.close();
    } catch {
    }
    this.browser = null;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('Engine is closed');
  }
}

function ensureHtmlDoc(html: string, lang: string | null): string {
  const safeLang = lang ? lang.replace(/[^A-Za-z0-9_-]/g, '') : '';
  if (/<html[\s>]/i.test(html)) {
    if (safeLang && !/<html[^>]*\slang=/i.test(html)) {
      return html.replace(/<html/i, `<html lang="${safeLang}"`);
    }
    return html;
  }
  return `<!DOCTYPE html><html${safeLang ? ` lang="${safeLang}"` : ''}><head><meta charset="utf-8"></head><body>${html}</body></html>`;
}

const LENGTH_UNITS: Record<string, number> = {
  pt: 1,
  px: 0.75,
  in: 72,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  pc: 12,
};

function toChromiumLength(v: CssLength | undefined, fallbackPt: number): string {
  if (v === undefined || v === null) return ptToInches(fallbackPt);
  if (typeof v === 'number') return ptToInches(v);
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(pt|px|in|mm|cm|pc)?\s*$/.exec(v);
  if (!m) throw new Error(`Invalid CSS length: "${v}" (use e.g. "10mm", "36pt", "1in", "96px" or a number)`);
  const n = parseFloat(m[1]);
  const unit = m[2] ?? 'pt';
  if (unit === 'px') return `${n}px`;
  return ptToInches(n * LENGTH_UNITS[unit]);
}

function ptToInches(pt: number): string {
  if (pt === 0) return '0';
  return `${(pt / 72).toFixed(3)}in`;
}

function cssLengthToPt(v: CssLength | undefined, fallbackPt: number): number {
  if (v === undefined || v === null) return fallbackPt;
  if (typeof v === 'number') return v;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(pt|px|in|mm|cm|pc)?\s*$/.exec(v);
  if (!m) throw new Error(`Invalid CSS length: "${v}" (use e.g. "10mm", "36pt", "1in", "96px" or a number)`);
  return parseFloat(m[1]) * LENGTH_UNITS[m[2] ?? 'pt'];
}

function countPageObjects(bytes: Buffer): number {
  const s = bytes.toString('latin1');
  const m = s.match(/\/Type\s*\/Page[^s]/g);
  return m ? m.length : 0;
}

export const ONEX = {
  launch: ONEXEngine.launch,
  doctor: (chromePath?: string) => runDoctor(VERSION, chromePath),
  version: VERSION,
};

export async function inspectFont(pathOrBuffer: string | Buffer): Promise<FontInspectionReport> {
  const fm = new FontManager();
  return fm.inspectFontFile(pathOrBuffer);
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildPageNumberFooterTemplate(opts: PageNumbersOptions): string {
  const fmt = escapeHtmlAttr(opts.format ?? 'Page {page} of {total}')
    .replace(/\{page\}/g, '<span class="pageNumber"></span>')
    .replace(/\{total\}/g, '<span class="totalPages"></span>');
  const size = Math.min(20, Math.max(7, opts.fontSize ?? 9));
  const color = (opts.color ?? '#555555').replace(/[^A-Za-z0-9#(),.\s%-]/g, '');
  const align = opts.align === 'left' || opts.align === 'center' ? opts.align : 'right';
  return `<div style="width:100%;font-family:system-ui,-apple-system,sans-serif;font-size:${size}px;color:${color};text-align:${align};padding:0 12mm;">${fmt}</div>`;
}

export {
  optimizePdf,
  inspectPdf,
  inspectScanQuality,
  validatePdf,
  extractText,
  extractPositionedText,
  extractTables,
  extractInvoiceData,
  isValidGstin,
  diffPdfs,
  buildRedlinePdf,
};
export type {
  OptimizeReport,
  OptimizationLevel,
  PdfInspection,
  ValidationResult,
  ScanQualityReport,
  PositionedTextRun,
  ExtractedTable,
  TableExtractionOptions,
  ExtractedInvoiceItem,
  ExtractedInvoiceData,
  DiffGranularity,
  DiffPdfOptions,
  PdfDiffChange,
  PdfResourceDiffItem,
  PdfPageTextDiff,
  PdfDiffResult,
};
export { analyzeText, krutiDevToUnicode, chanakyaToUnicode, normalizeLegacyIndicHtml };
export type { TextDiagnostics, LegacyFontEncoding };
export {
  verifyPdfSignatures,
  isSignedPdf,
  validatePdfA,
  enforcePdfA,
  signPdf,
  attachEInvoice,
  buildCiiXml,
  generateQrSvg,
  generateQrDataUri,
  parseIndiaIrpQr,
  verifyRenderedOutput,
  embedRenderManifest,
  verifyIntegrity,
};
export type {
  PdfALevel,
  PdfAValidationResult,
  EnforcePdfAOptions,
  EnforcePdfAResult,
  PdfSignatureVerificationResult,
  VerifySignaturesOptions,
  DocMdpLevel,
  SignatureAppearanceOptions,
  SignerInput,
  SignPdfOptions,
  AFRelationship,
  CiiInvoiceParty,
  CiiLineItem,
  CiiInvoiceInput,
  AttachEInvoiceOptions,
  AttachEInvoiceResult,
  IrpQrData,
  RenderVerificationExpectations,
  RenderVerificationCheck,
  RenderAuditReport,
  RenderManifest,
  IntegrityVerificationResult,
};
export { redactPdf };
export type {
  PiiCategory,
  RedactionRegion,
  RedactPdfOptions,
  RedactMatchRecord,
  RedactReport,
  RedactPdfResult,
};
export { SecurityError };
export type { SecurityOptions, ResolvedSecurity };
export { mergePdfs, extractPages, splitPdf, watermarkPdf };
export type { MergeOptions, MergeResult, ExtractPagesResult, SplitOptions, WatermarkOptions };
export { runDoctor, findChromium };
export type { DoctorReport };
export { parsePdf } from './pdf/parser.js';
