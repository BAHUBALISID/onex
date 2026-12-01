import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  ONEX,
  ONEXEngine,
  ONEXDocument,
  PAGE_FORMATS,
  type FormatName,
  type LaunchOptions,
  type RenderOptions,
} from '../index.js';
import type {
  GotoOptions,
  ClickOptions,
  TypeOptions,
  PressOptions,
  ScreenshotOptions,
  SetViewportOptions,
  WaitSelectorOptions,
  WaitForFunctionOptions,
} from '../engine/document-options.js';

export interface PuppeteerLaunchOptions extends LaunchOptions {
  defaultViewport?: SetViewportOptions | null;
}

export interface PuppeteerPDFOptions {
  path?: string;
  format?: string;
  width?: string | number;
  height?: string | number;
  landscape?: boolean;
  margin?: {
    top?: string | number;
    bottom?: string | number;
    left?: string | number;
    right?: string | number;
  };
  printBackground?: boolean;
  preferCSSPageSize?: boolean;
  displayHeaderFooter?: boolean;
  headerTemplate?: string;
  footerTemplate?: string;
  scale?: number;
  tagged?: boolean;
  optimize?: RenderOptions['optimize'];
  singlePage?: boolean;
  emulateMedia?: 'screen' | 'print';
  maxImageDpi?: number;
  imageQuality?: number;
  fallbackFonts?: boolean;
}

const FORMAT_ALIASES: Record<string, FormatName> = {
  a3: 'A3',
  a4: 'A4',
  a5: 'A5',
  letter: 'Letter',
  legal: 'Legal',
  tabloid: 'Tabloid',
  '80mm': '80mm',
  '58mm': '58mm',
};

const UNIT_TO_PT: Record<string, number> = {
  pt: 1,
  px: 0.75,
  in: 72,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  pc: 12,
};

function parseLengthToPt(val: string | number | undefined, fallbackPt: number): number {
  if (val === undefined || val === null) return fallbackPt;
  if (typeof val === 'number') return val * 0.75;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(pt|px|in|mm|cm|pc)?\s*$/.exec(val);
  if (!m) throw new Error(`Invalid PDF dimension: "${val}"`);
  return parseFloat(m[1]) * UNIT_TO_PT[m[2] ?? 'px'];
}

export class PuppeteerPage {
  private closed = false;
  private defaultTimeoutMs?: number;

  constructor(
    readonly doc: ONEXDocument,
    private readonly onClose: () => void,
  ) {}

  setDefaultTimeout(ms: number): void {
    this.defaultTimeoutMs = ms;
  }

  setDefaultNavigationTimeout(ms: number): void {
    this.defaultTimeoutMs = ms;
  }

  isClosed(): boolean {
    return this.closed;
  }

  url(): string {
    return this.doc.getUrl() ?? 'about:blank';
  }

  async goto(url: string, opts: GotoOptions = {}): Promise<this> {
    await this.doc.goto(url, { timeout: this.defaultTimeoutMs, ...opts });
    return this;
  }

  async setContent(html: string, opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    await this.doc.setContentLive(html, opts);
    return this;
  }

  async reload(opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    await this.doc.reload(opts);
    return this;
  }

  async goBack(opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    await this.doc.goBack(opts);
    return this;
  }

  async goForward(opts: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<this> {
    await this.doc.goForward(opts);
    return this;
  }

  async bringToFront(): Promise<void> {
    await this.doc.bringToFront();
  }

  async click(selector: string, opts: ClickOptions = {}): Promise<void> {
    await this.doc.click(selector, { timeout: this.defaultTimeoutMs, ...opts });
  }

  async type(selector: string, text: string, opts: TypeOptions = {}): Promise<void> {
    await this.doc.type(selector, text, { timeout: this.defaultTimeoutMs, ...opts });
  }

  async fill(selector: string, value: string, opts: { timeout?: number } = {}): Promise<void> {
    await this.doc.fill(selector, value, { timeout: this.defaultTimeoutMs, ...opts });
  }

  async focus(selector: string): Promise<void> {
    await this.doc.focus(selector, { timeout: this.defaultTimeoutMs });
  }

  async hover(selector: string): Promise<void> {
    await this.doc.hover(selector, { timeout: this.defaultTimeoutMs });
  }

  async select(selector: string, ...values: string[]): Promise<string[]> {
    return this.doc.select(selector, ...values);
  }

  async evaluate<T = unknown>(fn: string | ((arg: unknown) => unknown | Promise<unknown>), arg?: unknown): Promise<T> {
    return this.doc.evaluate<T>(fn, arg);
  }

  async $eval<T = unknown>(selector: string, fn: string | ((el: Element, arg: unknown) => unknown), arg?: unknown): Promise<T> {
    return this.doc.evalOnSelector<T>(selector, fn, arg);
  }

  async $$eval<T = unknown>(selector: string, fn: string | ((els: Element[], arg: unknown) => T), arg?: unknown): Promise<T> {
    return this.doc.evalOnSelectorAll<T>(selector, fn, arg);
  }

  async waitForSelector(selector: string, opts: { visible?: boolean; hidden?: boolean; timeout?: number } = {}): Promise<void> {
    const state: WaitSelectorOptions['state'] = opts.hidden ? 'hidden' : opts.visible ? 'visible' : 'attached';
    await this.doc.waitForSelector(selector, { state, timeout: opts.timeout ?? this.defaultTimeoutMs });
  }

  async waitForFunction(
    fn: string | ((arg: unknown) => boolean | Promise<boolean>),
    opts: WaitForFunctionOptions = {},
    arg?: unknown,
  ): Promise<void> {
    await this.doc.waitForFunction(fn, { timeout: this.defaultTimeoutMs, ...opts }, arg);
  }

  async waitForNavigation(opts: { timeout?: number; waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' } = {}): Promise<void> {
    await this.doc.waitForNavigation({ timeout: this.defaultTimeoutMs, ...opts });
  }

  async waitForRequest(pattern: string | RegExp, opts: { timeout?: number } = {}): Promise<{ url: string; method: string }> {
    return this.doc.waitForRequest(pattern, { timeout: this.defaultTimeoutMs, ...opts });
  }

  async waitForResponse(
    pattern: string | RegExp,
    opts: { timeout?: number } = {},
  ): Promise<{ url: string; status: number; body: () => Promise<string> }> {
    return this.doc.waitForResponse(pattern, { timeout: this.defaultTimeoutMs, ...opts });
  }

  async screenshot(opts: ScreenshotOptions & { path?: string } = {}): Promise<Buffer> {
    const buf = await this.doc.screenshot(opts);
    if (opts.path) {
      const abs = resolve(opts.path);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, buf);
    }
    return buf;
  }

  async content(): Promise<string> {
    return this.doc.content();
  }

  async title(): Promise<string> {
    return this.doc.title();
  }

  async addStyleTag(opts: { content?: string; url?: string }): Promise<void> {
    await this.doc.addStyleTag(opts);
  }

  async addScriptTag(opts: { content?: string; url?: string }): Promise<void> {
    await this.doc.addScriptTag(opts);
  }

  async setViewport(viewport: SetViewportOptions): Promise<void> {
    await this.doc.setViewport(viewport);
  }

  async setUserAgent(ua: string): Promise<void> {
    await this.doc.setUserAgent(ua);
  }

  async emulateMediaType(media: 'screen' | 'print' | null): Promise<void> {
    await this.doc.emulateMediaType(media);
  }

  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    await this.doc.setExtraHTTPHeaders(headers);
  }

  async cookies(...urls: string[]): Promise<ReturnType<ONEXDocument['cookies']>> {
    return this.doc.cookies(urls.length > 0 ? urls : undefined);
  }

  async setCookie(...cookies: { name: string; value: string; url?: string; domain?: string; path?: string }[]): Promise<void> {
    await this.doc.setCookies(cookies);
  }

  async authenticate(credentials: { username: string; password: string } | null): Promise<void> {
    await this.doc.authenticate(credentials);
  }

  async exposeFunction(name: string, fn: (...args: unknown[]) => unknown): Promise<void> {
    await this.doc.exposeFunction(name, fn);
  }

  get keyboard(): { press: (key: string, opts?: PressOptions) => Promise<void> } {
    return {
      press: async (key: string, opts?: PressOptions) => {
        await this.doc.press(key, opts);
      },
    };
  }

  get mouse(): {
    move: (x: number, y: number) => Promise<void>;
    down: () => Promise<void>;
    up: () => Promise<void>;
    wheel: (opts: { deltaX?: number; deltaY?: number }) => Promise<void>;
  } {
    return {
      move: async (x: number, y: number) => { await this.doc.mouseMove(x, y); },
      down: async () => { await this.doc.mouseDown(); },
      up: async () => { await this.doc.mouseUp(); },
      wheel: async (opts: { deltaX?: number; deltaY?: number }) => {
        await this.doc.mouseWheel(opts.deltaX ?? 0, opts.deltaY ?? 0);
      },
    };
  }

  async pdf(opts: PuppeteerPDFOptions = {}): Promise<Buffer> {
    const normalizedFormat = opts.format ? FORMAT_ALIASES[opts.format.toLowerCase()] : undefined;
    if (opts.format && !normalizedFormat) {
      throw new Error(`Unsupported Puppeteer PDF format: "${opts.format}"`);
    }
    const baseSize = PAGE_FORMATS[normalizedFormat ?? 'A4'];
    const size =
      opts.width !== undefined || opts.height !== undefined
        ? {
            width: parseLengthToPt(opts.width, baseSize.width),
            height: parseLengthToPt(opts.height, baseSize.height),
          }
        : undefined;

    const renderOpts: RenderOptions = {
      format: normalizedFormat,
      size,
      landscape: opts.landscape,
      margins: opts.margin,
      printBackground: opts.printBackground,
      preferCSSPageSize: opts.preferCSSPageSize,
      headerTemplate: opts.displayHeaderFooter === false ? undefined : opts.headerTemplate,
      footerTemplate: opts.displayHeaderFooter === false ? undefined : opts.footerTemplate,
      scale: opts.scale,
      tagged: opts.tagged,
      optimize: opts.optimize ?? 'balanced',
      singlePage: opts.singlePage,
      emulateMedia: opts.emulateMedia,
      maxImageDpi: opts.maxImageDpi,
      imageQuality: opts.imageQuality,
      fallbackFonts: opts.fallbackFonts,
    };

    const buf = await this.doc.toBuffer(renderOpts);
    if (opts.path) {
      const abs = resolve(opts.path);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, buf);
    }
    return buf;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.doc.close();
    this.onClose();
  }
}

export class PuppeteerBrowser {
  private openPages = new Set<PuppeteerPage>();
  private closed = false;

  constructor(
    readonly engine: ONEXEngine,
    private readonly defaultViewport: SetViewportOptions | null,
  ) {}

  async newPage(): Promise<PuppeteerPage> {
    if (this.closed) throw new Error('Browser is closed');
    const doc = await this.engine.createDocument();
    if (this.defaultViewport) {
      await doc.setViewport(this.defaultViewport);
    }
    const page = new PuppeteerPage(doc, () => {
      this.openPages.delete(page);
    });
    this.openPages.add(page);
    return page;
  }

  async pages(): Promise<PuppeteerPage[]> {
    return [...this.openPages];
  }

  async version(): Promise<string> {
    const caps = await this.engine.getCapabilities();
    return caps.chromiumVersion ? `Chromium/${caps.chromiumVersion}` : `ONEX/${this.engine.getVersion()}`;
  }

  isConnected(): boolean {
    return !this.closed;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const p of [...this.openPages]) {
      await p.close().catch(() => undefined);
    }
    this.openPages.clear();
    await this.engine.close();
  }
}

export async function launch(options: PuppeteerLaunchOptions = {}): Promise<PuppeteerBrowser> {
  const { defaultViewport = { width: 800, height: 600 }, ...launchOpts } = options;
  const engine = await ONEX.launch(launchOpts);
  return new PuppeteerBrowser(engine, defaultViewport);
}

const puppeteer = {
  launch,
};

export default puppeteer;
