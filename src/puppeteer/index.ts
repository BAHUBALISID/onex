import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type {
  CDPSession,
  ElementHandle as PlaywrightElementHandle,
  Page as PlaywrightPage,
  Request as PlaywrightRequest,
} from 'playwright-core';
import {
  ONEX,
  ONEXEngine,
  ONEXDocument,
  PAGE_FORMATS,
  type FormatName,
  type LaunchOptions,
  type RenderOptions,
} from '../index.js';
import { isSubresourceUrlPermittedAsync } from '../security.js';
import {
  normalizeWaitUntil,
  type ClickOptions,
  type GotoOptions,
  type OnexWaitUntil,
  type PressOptions,
  type ScreenshotOptions,
  type SetViewportOptions,
  type TypeOptions,
  type WaitForFunctionOptions,
  type WaitSelectorOptions,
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

export interface PuppeteerInterceptedRequest {
  url: () => string;
  method: () => string;
  headers: () => Record<string, string>;
  resourceType: () => string;
  continue: (overrides?: { url?: string; method?: string; headers?: Record<string, string>; postData?: string }) => Promise<void>;
  abort: (errorCode?: string) => Promise<void>;
  respond: (res: { status?: number; contentType?: string; headers?: Record<string, string>; body?: string | Buffer }) => Promise<void>;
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

function normalizeFnDeclaration(fn: (...args: never[]) => unknown): string {
  const src = fn.toString().trim();
  if (/^(?:async\s+)?function\b/.test(src)) return src;
  if (/^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(src)) return src;
  if (src.startsWith('async ')) return `async function ${src.slice(6)}`;
  return `function ${src}`;
}

function encodeCdpArg(val: unknown): { value?: unknown; unserializableValue?: string } {
  if (val === undefined) return { unserializableValue: 'undefined' };
  if (typeof val === 'number') {
    if (Number.isNaN(val)) return { unserializableValue: 'NaN' };
    if (Object.is(val, -0)) return { unserializableValue: '-0' };
    if (val === Infinity) return { unserializableValue: 'Infinity' };
    if (val === -Infinity) return { unserializableValue: '-Infinity' };
  }
  if (typeof val === 'bigint') return { unserializableValue: `${val}n` };
  return { value: val };
}

async function withCdpContext<T>(
  rawPage: PlaywrightPage,
  runner: (cdp: CDPSession, globalObjId: string) => Promise<T>,
): Promise<T> {
  const cdp = await rawPage.context().newCDPSession(rawPage);
  try {
    const g = await cdp.send('Runtime.evaluate', { expression: 'globalThis' });
    const objId = g.result.objectId;
    if (!objId) throw new Error('Failed to acquire page execution context');
    return await runner(cdp, objId);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function invokeCdpCall<T>(
  cdp: CDPSession,
  contextObjId: string,
  fn: (...args: never[]) => unknown,
  args: Array<{ objectId?: string; value?: unknown; unserializableValue?: string }>,
): Promise<T> {
  const res = await cdp.send('Runtime.callFunctionOn', {
    objectId: contextObjId,
    functionDeclaration: normalizeFnDeclaration(fn),
    arguments: args,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    const msg =
      res.exceptionDetails.exception?.description ??
      res.exceptionDetails.text ??
      'Remote evaluation failed';
    throw new Error(msg);
  }
  return res.result.value as T;
}

export class PuppeteerElementHandle {
  constructor(
    private readonly handle: PlaywrightElementHandle<Element>,
    private readonly page?: PlaywrightPage,
  ) {}

  async click(opts: ClickOptions = {}): Promise<void> {
    await this.handle.click({ button: opts.button, clickCount: opts.clickCount, delay: opts.delay, timeout: opts.timeout });
  }

  async type(text: string, opts: TypeOptions = {}): Promise<void> {
    await this.handle.type(text, { delay: opts.delay, timeout: opts.timeout });
  }

  async focus(): Promise<void> {
    await this.handle.focus();
  }

  async hover(): Promise<void> {
    await this.handle.hover();
  }

  async boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null> {
    return this.handle.boundingBox();
  }

  async screenshot(opts: ScreenshotOptions = {}): Promise<Buffer> {
    const buf = await this.handle.screenshot({ type: opts.type, quality: opts.quality, omitBackground: opts.omitBackground });
    return Buffer.from(buf);
  }

  async evaluate<T = unknown>(fn: (el: Element, ...args: unknown[]) => T | Promise<T>, ...args: unknown[]): Promise<T> {
    if (args.length <= 1 || !this.page) {
      return this.handle.evaluate<T, unknown>(fn as (el: Element, arg: unknown) => T | Promise<T>, args[0]);
    }
    const key = randomUUID();
    await this.handle.evaluate((el, k) => {
      const sym = Symbol.for('onex.handleBox');
      const g = globalThis as Record<symbol, Record<string, Element> | undefined>;
      const box = (g[sym] ??= Object.create(null) as Record<string, Element>);
      box[k as string] = el;
    }, key);
    try {
      return await withCdpContext(this.page, async (cdp, globalObjId) => {
        const lookupRes = await cdp.send('Runtime.callFunctionOn', {
          objectId: globalObjId,
          functionDeclaration: 'function(k){ const b = globalThis[Symbol.for("onex.handleBox")]; return b ? b[k] : null; }',
          arguments: [{ value: key }],
          returnByValue: false,
        });
        if (!lookupRes.result.objectId) {
          throw new Error('Element handle could not be resolved for evaluation');
        }
        return invokeCdpCall<T>(cdp, globalObjId, fn as (...a: never[]) => unknown, [
          { objectId: lookupRes.result.objectId },
          ...args.map(encodeCdpArg),
        ]);
      });
    } finally {
      await this.page
        .evaluate((k) => {
          const box = (globalThis as Record<symbol, Record<string, Element> | undefined>)[Symbol.for('onex.handleBox')];
          if (box) delete box[k as string];
        }, key)
        .catch(() => undefined);
    }
  }

  async dispose(): Promise<void> {
    await this.handle.dispose();
  }
}

export class PuppeteerPage {
  private closed = false;
  private defaultTimeoutMs?: number;
  private interceptionEnabled = false;
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private attachedEvents = false;

  constructor(
    readonly doc: ONEXDocument,
    private readonly onClose: () => void,
  ) {}

  private async ensurePageEvents(): Promise<void> {
    if (this.attachedEvents) return;
    this.attachedEvents = true;
    const rawPage = await this.doc.getRawPage();
    rawPage.on('console', (msg) => this.emit('console', msg));
    rawPage.on('pageerror', (err) => this.emit('pageerror', err));
    rawPage.on('response', (res) => this.emit('response', res));
    rawPage.on('close', () => this.emit('close'));
  }

  private emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch {
      }
    }
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    void this.ensurePageEvents().catch(() => undefined);
    return this;
  }

  off(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  removeAllListeners(event?: string): this {
    if (event) this.listeners.delete(event);
    else this.listeners.clear();
    return this;
  }

  async setRequestInterception(enabled: boolean): Promise<void> {
    this.interceptionEnabled = enabled;
    const rawPage = await this.doc.getRawPage();
    await rawPage.unroute('**/*').catch(() => undefined);
    if (!enabled) return;

    const security = this.doc.getSecurity();
    await rawPage.route('**/*', async (route) => {
      const req: PlaywrightRequest = route.request();
      const permitted = await isSubresourceUrlPermittedAsync(req.url(), security);
      if (!permitted) {
        await route.abort('blockedbyclient');
        return;
      }

      const reqListeners = this.listeners.get('request');
      if (!reqListeners || reqListeners.size === 0 || !this.interceptionEnabled) {
        await route.fallback();
        return;
      }

      let handled = false;
      const wrapped: PuppeteerInterceptedRequest = {
        url: () => req.url(),
        method: () => req.method(),
        headers: () => req.headers(),
        resourceType: () => req.resourceType(),
        continue: async (overrides) => {
          if (handled) return;
          handled = true;
          if (overrides?.url && !(await isSubresourceUrlPermittedAsync(overrides.url, security))) {
            await route.abort('blockedbyclient');
            return;
          }
          await route.fallback(overrides);
        },
        abort: async (errorCode) => {
          if (handled) return;
          handled = true;
          await route.abort(errorCode);
        },
        respond: async (res) => {
          if (handled) return;
          handled = true;
          await route.fulfill({
            status: res.status ?? 200,
            contentType: res.contentType,
            headers: res.headers,
            body: res.body,
          });
        },
      };

      for (const fn of [...reqListeners]) {
        await Promise.resolve(fn(wrapped));
        if (handled) break;
      }
      if (!handled) {
        await route.fallback();
      }
    });
  }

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

  async setContent(
    html: string,
    opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {},
  ): Promise<this> {
    await this.doc.setContentLive(html, { waitUntil: normalizeWaitUntil(opts.waitUntil) });
    return this;
  }

  async reload(opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    await this.doc.reload({ waitUntil: normalizeWaitUntil(opts.waitUntil) });
    return this;
  }

  async goBack(opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    await this.doc.goBack({ waitUntil: normalizeWaitUntil(opts.waitUntil) });
    return this;
  }

  async goForward(opts: { waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<this> {
    await this.doc.goForward({ waitUntil: normalizeWaitUntil(opts.waitUntil) });
    return this;
  }

  async bringToFront(): Promise<void> {
    await this.doc.bringToFront();
  }

  async $(selector: string): Promise<PuppeteerElementHandle | null> {
    const rawPage = await this.doc.getRawPage();
    const h = await rawPage.$(selector);
    return h ? new PuppeteerElementHandle(h as PlaywrightElementHandle<Element>, rawPage) : null;
  }

  async $$(selector: string): Promise<PuppeteerElementHandle[]> {
    const rawPage = await this.doc.getRawPage();
    const hs = await rawPage.$$(selector);
    return hs.map((h) => new PuppeteerElementHandle(h as PlaywrightElementHandle<Element>, rawPage));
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

  async evaluate<T = unknown>(
    fn: string | ((...args: unknown[]) => T | Promise<T>),
    ...args: unknown[]
  ): Promise<T> {
    if (typeof fn === 'string' || args.length <= 1) {
      return this.doc.evaluate<T>(fn as string | ((arg: unknown) => T | Promise<T>), args[0]);
    }
    const rawPage = await this.doc.getRawPage();
    return withCdpContext(rawPage, (cdp, globalObjId) =>
      invokeCdpCall<T>(cdp, globalObjId, fn as (...a: never[]) => unknown, args.map(encodeCdpArg)),
    );
  }

  async $eval<T = unknown>(
    selector: string,
    fn: string | ((el: Element, ...args: unknown[]) => T),
    ...args: unknown[]
  ): Promise<T> {
    if (typeof fn === 'string' || args.length <= 1) {
      return this.doc.evalOnSelector<T>(selector, fn as string | ((el: Element, arg: unknown) => T), args[0]);
    }
    const rawPage = await this.doc.getRawPage();
    return withCdpContext(rawPage, async (cdp, globalObjId) => {
      const elRes = await cdp.send('Runtime.callFunctionOn', {
        objectId: globalObjId,
        functionDeclaration: 'function(sel){ return document.querySelector(sel); }',
        arguments: [{ value: selector }],
        returnByValue: false,
      });
      if (elRes.result.subtype === 'null' || elRes.result.type === 'undefined' || !elRes.result.objectId) {
        throw new Error(`Error: failed to find element matching selector "${selector}"`);
      }
      return invokeCdpCall<T>(cdp, globalObjId, fn as (...a: never[]) => unknown, [
        { objectId: elRes.result.objectId },
        ...args.map(encodeCdpArg),
      ]);
    });
  }

  async $$eval<T = unknown>(
    selector: string,
    fn: string | ((els: Element[], ...args: unknown[]) => T),
    ...args: unknown[]
  ): Promise<T> {
    if (typeof fn === 'string' || args.length <= 1) {
      return this.doc.evalOnSelectorAll<T>(selector, fn as string | ((els: Element[], arg: unknown) => T), args[0]);
    }
    const rawPage = await this.doc.getRawPage();
    return withCdpContext(rawPage, async (cdp, globalObjId) => {
      const elsRes = await cdp.send('Runtime.callFunctionOn', {
        objectId: globalObjId,
        functionDeclaration: 'function(sel){ return Array.from(document.querySelectorAll(sel)); }',
        arguments: [{ value: selector }],
        returnByValue: false,
      });
      if (!elsRes.result.objectId) {
        throw new Error(`Failed to resolve elements for selector "${selector}"`);
      }
      return invokeCdpCall<T>(cdp, globalObjId, fn as (...a: never[]) => unknown, [
        { objectId: elsRes.result.objectId },
        ...args.map(encodeCdpArg),
      ]);
    });
  }

  async waitForSelector(selector: string, opts: { visible?: boolean; hidden?: boolean; timeout?: number } = {}): Promise<void> {
    const state: WaitSelectorOptions['state'] = opts.hidden ? 'hidden' : opts.visible ? 'visible' : 'attached';
    await this.doc.waitForSelector(selector, { state, timeout: opts.timeout ?? this.defaultTimeoutMs });
  }

  async waitForFunction(
    fn: string | ((...args: unknown[]) => boolean | Promise<boolean>),
    opts: Omit<WaitForFunctionOptions, 'polling'> & { polling?: 'raf' | 'mutation' | number } = {},
    ...args: unknown[]
  ): Promise<void> {
    if (typeof fn === 'string' || args.length <= 1) {
      const normalizedPolling: WaitForFunctionOptions['polling'] =
        opts.polling === 'mutation' ? 25 : opts.polling;
      await this.doc.waitForFunction(
        fn as string | ((arg: unknown) => boolean | Promise<boolean>),
        { timeout: this.defaultTimeoutMs, ...opts, polling: normalizedPolling },
        args[0],
      );
      return;
    }
    const timeout = opts.timeout ?? this.defaultTimeoutMs ?? 30_000;
    const pollMs =
      typeof opts.polling === 'number' && opts.polling > 0
        ? opts.polling
        : opts.polling === 'mutation'
          ? 25
          : 16;
    const deadline = timeout === 0 ? Infinity : Date.now() + timeout;
    for (;;) {
      const matched = await this.evaluate<boolean>(fn, ...args);
      if (matched) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`waitForFunction timed out after ${timeout}ms`);
      }
      await this.waitForTimeout(Math.min(pollMs, remaining));
    }
  }

  async waitForTimeout(ms: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));
  }

  async waitForNetworkIdle(opts: { timeout?: number } = {}): Promise<void> {
    const rawPage = await this.doc.getRawPage();
    await rawPage.waitForLoadState('networkidle', { timeout: opts.timeout ?? this.defaultTimeoutMs });
  }

  async waitForNavigation(opts: { timeout?: number; waitUntil?: OnexWaitUntil | OnexWaitUntil[] } = {}): Promise<void> {
    await this.doc.waitForNavigation({
      timeout: opts.timeout ?? this.defaultTimeoutMs,
      waitUntil: normalizeWaitUntil(opts.waitUntil),
    });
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

  async deleteCookie(...cookies: { name: string; url?: string; domain?: string; path?: string }[]): Promise<void> {
    const existing = await this.doc.cookies();
    await this.doc.clearCookies();
    const shouldRemove = (c: (typeof existing)[number]): boolean =>
      cookies.some((target) => {
        if (target.name !== c.name) return false;
        if (target.url) {
          try {
            const u = new URL(target.url);
            if (c.domain && c.domain.replace(/^\./, '') !== u.hostname.replace(/^\./, '') && !u.hostname.endsWith(c.domain)) {
              return false;
            }
          } catch {
            return false;
          }
        }
        if (target.domain && c.domain !== target.domain) return false;
        if (target.path && c.path !== target.path) return false;
        return true;
      });
    const keep = existing.filter((c) => !shouldRemove(c));
    if (keep.length > 0) {
      await this.doc.setCookies(
        keep.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path })),
      );
    }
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
    this.listeners.clear();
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
