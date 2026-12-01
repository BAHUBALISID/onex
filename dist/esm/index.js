import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright-core";
import { FontManager } from "./fonts/index.js";
import { buildFontInjectionCss, buildFallbackStackScript, needsDevanagariFallback } from "./fonts/runtime-fonts.js";
import { PagePool } from "./engine/page-pool.js";
import {
  checkFilePath,
  checkInputSize,
  checkUrl,
  resolveSecurity,
  SecurityError
} from "./security.js";
import { optimizePdf } from "./optimize/index.js";
import { inspectPdf, validatePdf, extractText } from "./inspect/index.js";
import { analyzeText } from "./unicode/index.js";
const VERSION = "1.1.0";
const PAGE_FORMATS = {
  A3: { width: 842, height: 1191 },
  A4: { width: 595, height: 842 },
  A5: { width: 420, height: 595 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  Tabloid: { width: 792, height: 1224 }
};
const FORBIDDEN_SWITCHES = /* @__PURE__ */ new Set([
  "--no-sandbox",
  "--disable-web-security",
  "--allow-file-access-from-files",
  "--remote-debugging-port",
  "--remote-allow-origins",
  "--disable-site-isolation-trials",
  "--no-zygote"
]);
function validateArgs(args, allowNoSandbox = false) {
  for (const a of args) {
    const key = a.split("=")[0];
    if (FORBIDDEN_SWITCHES.has(key)) {
      if (allowNoSandbox && key === "--no-sandbox") continue;
      throw new SecurityError(
        `Refusing to launch Chromium with ${key}: it disables browser security. ONEX never disables the sandbox by default (see SECURITY.md).`,
        "ONEX_UNSAFE_BROWSER_ARG"
      );
    }
  }
  return args;
}
function isRoot() {
  return typeof process.getuid === "function" && process.getuid() === 0;
}
async function findChromium(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.ONEX_CHROME_PATH) candidates.push(process.env.ONEX_CHROME_PATH);
  const { existsSync, readdirSync } = await import("node:fs");
  if (process.env.HOME) {
    try {
      for (const cacheDir of [`${process.env.HOME}/.cache/ms-playwright`, `${process.env.HOME}/.cache/puppeteer`]) {
        if (!existsSync(cacheDir)) continue;
        for (const entry of readdirSync(cacheDir)) {
          const isPw = entry.startsWith("chromium");
          const isPp = cacheDir.endsWith("puppeteer");
          if (isPw) {
            for (const sub of [
              "chrome-linux64/chrome",
              "chrome-linux/chrome",
              "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
              "chrome-win/chrome.exe"
            ]) {
              const p = `${cacheDir}/${entry}/${sub}`;
              if (existsSync(p)) candidates.push(p);
            }
          } else if (isPp) {
            for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
              const p = `${cacheDir}/${entry}/${sub}`;
              if (existsSync(p)) candidates.push(p);
            }
          }
        }
      }
    } catch {
    }
  }
  candidates.push(
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/local/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  );
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}
class Limiter {
  constructor(max) {
    this.max = max;
  }
  active = 0;
  queue = [];
  async acquire() {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise((res) => this.queue.push(res));
    this.active++;
  }
  release() {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }
}
class ONEXDocument {
  constructor(engine, security) {
    this.engine = engine;
    this.security = security;
  }
  html = null;
  url = null;
  language = null;
  metadata = {};
  renderOptions = {};
  contentSet = false;
  rawBytes = null;
  optimizedBytes = null;
  optReport = null;
  closed = false;
  /** Provide full HTML content. */
  async setContent(html) {
    this.assertOpen();
    if (typeof html !== "string") throw new TypeError("setContent expects an HTML string");
    checkInputSize(Buffer.byteLength(html, "utf8"), this.security);
    this.html = html;
    this.url = null;
    this.contentSet = true;
    return this;
  }
  /** Alias of setContent. */
  async setHTML(html) {
    return this.setContent(html);
  }
  /** Render from a URL (subject to the security policy). */
  async setURL(url) {
    this.assertOpen();
    if (typeof url !== "string") throw new TypeError("setURL expects a string");
    checkUrl(url, this.security, "document");
    this.url = url;
    this.html = null;
    this.contentSet = true;
    return this;
  }
  /** Declare the document language (affects hyphenation/shaping defaults). */
  async setLanguage(lang) {
    this.assertOpen();
    this.language = lang;
    return this;
  }
  /** Set document metadata. */
  async setMetadata(meta) {
    this.assertOpen();
    this.metadata = { ...this.metadata, ...meta };
    return this;
  }
  /** Set default page margins (CSS units or points; 0 = full-bleed). */
  async setMargins(margins) {
    this.assertOpen();
    this.renderOptions.margins = margins;
    return this;
  }
  /** Set page size by named format or explicit dimensions. */
  async setPageSize(size) {
    this.assertOpen();
    if (typeof size === "string") {
      const f = PAGE_FORMATS[size];
      if (!f) throw new Error(`Unknown page format: ${size}`);
      this.renderOptions.format = size;
      this.renderOptions.size = void 0;
    } else {
      this.renderOptions.size = size;
      this.renderOptions.format = void 0;
    }
    return this;
  }
  /** Configure render options in one call. */
  async setOptions(opts) {
    this.assertOpen();
    this.renderOptions = { ...this.renderOptions, ...opts };
    return this;
  }
  /** Render and return the optimized PDF bytes. */
  async toBuffer(opts = {}) {
    this.assertOpen();
    this.assertContent();
    const merged = { ...this.renderOptions, ...opts };
    const level = merged.optimize ?? "balanced";
    const bytes = await this.engine.renderInternal(this, merged);
    this.rawBytes = bytes;
    if (level === "none") {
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
  async save(path, opts = {}) {
    this.assertOpen();
    const buf = await this.toBuffer(opts);
    const abs = resolve(path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, buf);
    return this;
  }
  /** Diagnostics on the current content: scripts, emoji, fonts. */
  async inspect() {
    this.assertOpen();
    if (!this.optimizedBytes && !this.rawBytes) {
      const source2 = this.html ?? "";
      const diagnostics = source2 ? analyzeText(stripHtml(source2)) : null;
      return {
        byteLength: 0,
        pageCount: 0,
        fonts: [],
        images: [],
        diagnostics,
        optimization: null
      };
    }
    const bytes = this.optimizedBytes ?? this.rawBytes;
    const insp = inspectPdf(bytes);
    const source = this.html ?? "";
    return {
      byteLength: bytes.length,
      pageCount: insp.pageCount,
      fonts: insp.fonts,
      images: insp.images,
      diagnostics: source ? analyzeText(stripHtml(source)) : null,
      optimization: this.optReport
    };
  }
  /** Validate the rendered PDF structure. */
  async validate() {
    this.assertOpen();
    const bytes = this.optimizedBytes ?? this.rawBytes;
    if (!bytes) {
      throw new Error("Nothing rendered yet \u2014 call toBuffer()/save() first");
    }
    return validatePdf(bytes);
  }
  /** Extract text (integrity verification). */
  async extractText() {
    this.assertOpen();
    const bytes = this.optimizedBytes ?? this.rawBytes;
    if (!bytes) throw new Error("Nothing rendered yet \u2014 call toBuffer()/save() first");
    return extractText(bytes);
  }
  /** Release per-document resources (including the live page, if any). */
  async close() {
    this.closed = true;
    this.html = null;
    this.rawBytes = null;
    this.optimizedBytes = null;
    await this.engine.pagePool.release(this);
  }
  assertOpen() {
    if (this.closed) throw new Error("Document is closed");
  }
  assertContent() {
    if (!this.contentSet) throw new Error("No content \u2014 call setContent()/setURL() first");
  }
  getHtml() {
    return this.html;
  }
  getUrl() {
    return this.url;
  }
  getLanguage() {
    return this.language;
  }
  getMetadata() {
    return { ...this.metadata };
  }
  // ───────────────────────────────────────────────────────────────────────
  // Live-page API (Puppeteer parity). Each method acquires the document's
  // persistent page (creating or crash-recovering it as needed), applies
  // the operation, and keeps the page alive for the next call. toBuffer()
  // renders THIS page, so anything done here is what lands in the PDF.
  // ───────────────────────────────────────────────────────────────────────
  /** The live page handle backing this document (created on first use). */
  async livePage() {
    if (this.closed) throw new Error("Document is closed");
    const { live, recovered } = await this.engine.pagePool.acquire(this);
    if (recovered) this.recoveredOnce = true;
    live.page.setDefaultTimeout(this.security.timeoutMs);
    return live;
  }
  recoveredOnce = false;
  /** True when a browser crash was transparently recovered for this doc. */
  get wasRecovered() {
    return this.recoveredOnce;
  }
  /** Navigate the live page to a URL (Puppeteer page.goto). */
  async goto(url, opts = {}) {
    this.assertOpen();
    if (typeof url !== "string") throw new TypeError("goto expects a URL string");
    checkUrl(url, this.security, "document");
    const live = await this.livePage();
    const extra = await this.applyHttpHeaders(live.page, opts.headers);
    await live.page.goto(url, {
      waitUntil: opts.waitUntil ?? "load",
      timeout: opts.timeout ?? this.security.timeoutMs
    });
    if (extra) await this.engine.pagePool.setOrigin(this, { kind: "url", url, waitUntil: opts.waitUntil });
    this.url = url;
    this.html = null;
    this.contentSet = true;
    return this;
  }
  /** Replace the page content (Puppeteer page.setContent). */
  async setContentLive(html, opts = {}) {
    this.assertOpen();
    if (typeof html !== "string") throw new TypeError("setContentLive expects an HTML string");
    checkInputSize(Buffer.byteLength(html, "utf8"), this.security);
    const live = await this.livePage();
    await live.page.setContent(ensureHtmlDoc(html, this.language), {
      waitUntil: opts.waitUntil ?? "load",
      timeout: this.security.timeoutMs
    });
    this.engine.pagePool.setOrigin(this, { kind: "html", html });
    this.html = html;
    this.url = null;
    this.contentSet = true;
    return this;
  }
  /** Click an element or point (Puppeteer page.click / page.mouse.click). */
  async click(selector, opts = {}) {
    const live = await this.livePage();
    if (typeof selector === "string") {
      await live.page.click(selector, {
        button: opts.button,
        clickCount: opts.clickCount,
        delay: opts.delay,
        timeout: opts.timeout ?? this.security.timeoutMs
      });
    } else {
      await live.page.mouse.click(selector.x, selector.y, {
        button: opts.button,
        clickCount: opts.clickCount,
        delay: opts.delay
      });
    }
    return this;
  }
  /** Type text into a focused element (Puppeteer page.type). */
  async type(selector, text, opts = {}) {
    const live = await this.livePage();
    await live.page.type(selector, text, {
      delay: opts.delay,
      timeout: opts.timeout ?? this.security.timeoutMs
    });
    return this;
  }
  /** Set an input's value directly (Puppeteer page.fill). */
  async fill(selector, value, opts = {}) {
    const live = await this.livePage();
    await live.page.fill(selector, value, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }
  /** Focus an element (Puppeteer page.focus). */
  async focus(selector, opts = {}) {
    const live = await this.livePage();
    await live.page.focus(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }
  /** Hover an element (Puppeteer page.hover). */
  async hover(selector, opts = {}) {
    const live = await this.livePage();
    await live.page.hover(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }
  /** Select option(s) in a <select> (Puppeteer page.select). */
  async select(selector, ...values) {
    const live = await this.livePage();
    return live.page.selectOption(selector, values.length === 1 ? values[0] : values);
  }
  /** Check / uncheck a checkbox or radio (Puppeteer page.check/uncheck). */
  async check(selector, checked = true, opts = {}) {
    const live = await this.livePage();
    if (checked) await live.page.check(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    else await live.page.uncheck(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
    return this;
  }
  /** Press a key or key combo, e.g. 'Enter', 'Control+A' (Puppeteer page.press). */
  async press(key, opts = {}) {
    const live = await this.livePage();
    await live.page.keyboard.press(key, { delay: opts.delay });
    return this;
  }
  /** Press-and-hold, move, release (Puppeteer page.mouse API). */
  async mouseMove(x, y) {
    const live = await this.livePage();
    await live.page.mouse.move(x, y);
    return this;
  }
  async mouseDown() {
    const live = await this.livePage();
    await live.page.mouse.down();
    return this;
  }
  async mouseUp() {
    const live = await this.livePage();
    await live.page.mouse.up();
    return this;
  }
  async mouseWheel(deltaX, deltaY) {
    const live = await this.livePage();
    await live.page.mouse.wheel(deltaX, deltaY);
    return this;
  }
  /** Scroll the page (window.scrollBy). */
  async scrollBy(x, y) {
    const live = await this.livePage();
    await live.page.evaluate(([dx, dy]) => window.scrollBy(dx, dy), [x, y]);
    return this;
  }
  /** Run a function in the page (Puppeteer page.evaluate). */
  async evaluate(fn, arg) {
    const live = await this.livePage();
    if (typeof fn === "string") return live.page.evaluate(fn);
    return live.page.evaluate(fn, arg);
  }
  /** Evaluate inside an element's context (Puppeteer page.$eval). */
  async evalOnSelector(selector, fn, arg) {
    const live = await this.livePage();
    if (typeof fn === "string") return live.page.$eval(selector, fn, arg);
    return live.page.$eval(selector, fn, arg);
  }
  /** Wait for a selector to reach a state (Puppeteer page.waitForSelector). */
  async waitForSelector(selector, opts = {}) {
    const live = await this.livePage();
    await live.page.waitForSelector(selector, {
      state: opts.state,
      timeout: opts.timeout ?? this.security.timeoutMs
    });
    return this;
  }
  /** Wait until the predicate is truthy in the page (Puppeteer page.waitForFunction). */
  async waitForFunction(fn, opts = {}, arg) {
    const live = await this.livePage();
    await live.page.waitForFunction(fn, arg, {
      polling: opts.polling,
      timeout: opts.timeout ?? this.security.timeoutMs
    });
    return this;
  }
  /** Wait for a navigation (Puppeteer page.waitForNavigation). */
  async waitForNavigation(opts = {}) {
    const live = await this.livePage();
    await live.page.waitForNavigation({
      timeout: opts.timeout ?? this.security.timeoutMs,
      waitUntil: opts.waitUntil ?? "load"
    });
    return this;
  }
  /** Wait for a request matching a URL pattern (Puppeteer page.waitForRequest). */
  async waitForRequest(pattern, opts = {}) {
    const live = await this.livePage();
    const req = await live.page.waitForRequest(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
    return { url: req.url(), method: req.method() };
  }
  /** Wait for a response matching a URL pattern (Puppeteer page.waitForResponse). */
  async waitForResponse(pattern, opts = {}) {
    const live = await this.livePage();
    const res = await live.page.waitForResponse(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
    return { url: res.url(), status: res.status(), body: () => res.body().then((b) => b.toString("utf8")) };
  }
  /** Take a screenshot of the live page (Puppeteer page.screenshot). */
  async screenshot(opts = {}) {
    const live = await this.livePage();
    const buf = await live.page.screenshot({
      fullPage: opts.fullPage,
      type: opts.type,
      quality: opts.quality,
      clip: opts.clip,
      omitBackground: opts.omitBackground
    });
    return Buffer.from(buf);
  }
  /** Current DOM serialization (Puppeteer page.content). */
  async content() {
    const live = await this.livePage();
    return live.page.content();
  }
  /** Document title (Puppeteer page.title). */
  async title() {
    const live = await this.livePage();
    return live.page.title();
  }
  /** Visible body text (Puppeteer-adjacent; handy for assertions). */
  async textContent() {
    const live = await this.livePage();
    return live.page.evaluate(() => document.body?.innerText ?? "");
  }
  /** Inject a <style> tag (Puppeteer page.addStyleTag). */
  async addStyleTag(css) {
    const live = await this.livePage();
    const content = typeof css === "string" ? css : css.content;
    const url = typeof css === "string" ? void 0 : css.url;
    if (content !== void 0) await live.page.addStyleTag({ content });
    else if (url) await live.page.addStyleTag({ url });
    return this;
  }
  /** Inject a <script> tag (Puppeteer page.addScriptTag). */
  async addScriptTag(js) {
    const live = await this.livePage();
    const content = typeof js === "string" ? js : js.content;
    const url = typeof js === "string" ? void 0 : js.url;
    if (content !== void 0) await live.page.addScriptTag({ content });
    else if (url) await live.page.addScriptTag({ url });
    return this;
  }
  /** Set the viewport (Puppeteer page.setViewport). */
  async setViewport(viewport) {
    const live = await this.livePage();
    await live.page.setViewportSize({
      width: viewport.width,
      height: viewport.height
    });
    return this;
  }
  /** Override the user agent (Puppeteer page.setUserAgent). */
  async setUserAgent(ua) {
    const live = await this.livePage();
    await live.page.setExtraHTTPHeaders({ "user-agent": ua }).catch(() => void 0);
    await live.context.setExtraHTTPHeaders({ "User-Agent": ua });
    return this;
  }
  /** Emulate a locale and timezone (Puppeteer page.emulate). */
  async emulate(options) {
    const live = await this.livePage();
    if (options.locale) {
      await live.page.addInitScript(
        (locale) => {
          try {
            Object.defineProperty(navigator, "language", { get: () => locale });
          } catch {
          }
        },
        options.locale
      ).catch(() => void 0);
    }
    if (options.timezoneId) {
      try {
        const cdp = await live.context.newCDPSession(live.page);
        await cdp.send("Emulation.setTimezoneOverride", { timezoneId: options.timezoneId });
        await cdp.detach();
      } catch {
      }
    }
    if (options.media) await live.page.emulateMedia({ media: options.media });
    return this;
  }
  /** Go offline / online (Puppeteer page.setOfflineMode). */
  async setOffline(offline) {
    const live = await this.livePage();
    await live.context.setOffline(offline);
    return this;
  }
  /** Set extra HTTP headers for every request (Puppeteer page.setExtraHTTPHeaders). */
  async setExtraHTTPHeaders(headers) {
    const live = await this.livePage();
    await live.context.setExtraHTTPHeaders(headers);
    return this;
  }
  /** Apply headers to a single navigation when the pool page is fresh. */
  async applyHttpHeaders(page, headers) {
    if (!headers) return false;
    await page.setExtraHTTPHeaders(headers);
    return true;
  }
  /** Cookies (Puppeteer page.cookies / page.setCookie). */
  async cookies(urls) {
    const live = await this.livePage();
    const cookies = await live.context.cookies(urls ? Array.isArray(urls) ? urls : [urls] : void 0);
    return cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      expires: c.expires,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite
    }));
  }
  async setCookies(cookies) {
    const live = await this.livePage();
    await live.context.addCookies(
      cookies.map((c) => ({
        name: c.name,
        value: c.value,
        url: c.url,
        domain: c.domain,
        path: c.path
      }))
    );
    return this;
  }
  async clearCookies() {
    const live = await this.livePage();
    await live.context.clearCookies();
    return this;
  }
  /** HTTP basic authentication for the next navigation (Puppeteer page.authenticate). */
  async authenticate(credentials) {
    const live = await this.livePage();
    await live.context.setHTTPCredentials(credentials ?? null).catch(() => void 0);
    return this;
  }
  /** Block URL patterns at the network layer (ad/analytics/asset filtering). */
  async blockUrls(patterns) {
    const live = await this.livePage();
    await live.page.unroute("**/*").catch(() => void 0);
    await live.page.route("**/*", (route) => {
      const url = route.request().url();
      const blocked = patterns.some((p) => typeof p === "string" ? url.includes(p) : p.test(url));
      if (blocked) return route.abort();
      return route.continue();
    });
    return this;
  }
  /** Intercept and rewrite requests matching patterns (Puppeteer page.setRequestInterception). */
  async interceptRequests(patterns, handler) {
    const live = await this.livePage();
    await live.page.unroute("**/*").catch(() => void 0);
    await live.page.route("**/*", (route) => {
      const url = route.request().url();
      const matched = patterns.some((p) => typeof p === "string" ? url.includes(p) : p.test(url));
      if (matched) {
        const result = handler(url, route.request().method());
        if (result) {
          return route.fulfill({
            status: result.status ?? 200,
            contentType: result.contentType ?? "application/json",
            body: result.body ?? ""
          });
        }
      }
      return route.continue();
    });
    return this;
  }
  /** Captured console messages since listening started. */
  async startConsoleCapture() {
    const live = await this.livePage();
    if (this.consoleCapture) return this;
    this.consoleCapture = { messages: [], requestLog: [] };
    live.page.on("console", (msg) => {
      this.consoleCapture?.messages.push({
        type: msg.type(),
        text: msg.text(),
        location: msg.location()
      });
    });
    live.page.on("request", (req) => {
      this.consoleCapture?.requestLog.push({
        url: req.url(),
        method: req.method(),
        resourceType: req.resourceType(),
        status: null,
        failure: null
      });
    });
    live.page.on("requestfailed", (req) => {
      const entry = this.consoleCapture?.requestLog.find((r) => r.url === req.url() && r.status === null);
      if (entry) entry.failure = req.failure()?.errorText ?? "failed";
    });
    live.page.on("response", (res) => {
      const entry = this.consoleCapture?.requestLog.find((r) => r.url === res.url() && r.status === null);
      if (entry) entry.status = res.status();
    });
    return this;
  }
  /** Snapshot of captured console messages and network requests. */
  getConsoleCapture() {
    if (!this.consoleCapture) return { messages: [], requests: [] };
    return { messages: [...this.consoleCapture.messages], requests: [...this.consoleCapture.requestLog] };
  }
  /** Expose a Node callback to the page as window[name] (Puppeteer page.exposeFunction). */
  async exposeFunction(name, callback) {
    const live = await this.livePage();
    await live.page.exposeFunction(name, (...args) => callback(...args));
    return this;
  }
  /** Open a file chooser on the live page (Puppeteer page.waitForFileChooser). */
  async setInputFiles(selector, files) {
    const live = await this.livePage();
    await live.page.setInputFiles(
      selector,
      files.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: f.buffer }))
    );
    return this;
  }
  /** Emulate print media before the next toBuffer() ( Puppeteer page.emulateMediaType('print')). */
  async emulateMediaType(media) {
    const live = await this.livePage();
    await live.page.emulateMedia({ media: media ?? void 0 });
    return this;
  }
  /** Current page URL after live navigation. */
  async currentUrl() {
    const live = await this.livePage();
    return live.page.url();
  }
  /** Reload the live page (Puppeteer page.reload). */
  async reload(opts = {}) {
    const live = await this.livePage();
    await live.page.reload({ waitUntil: opts.waitUntil ?? "load" });
    return this;
  }
  /** Go back in history (Puppeteer page.goBack). */
  async goBack(opts = {}) {
    const live = await this.livePage();
    await live.page.goBack({ waitUntil: opts.waitUntil ?? "load" });
    return this;
  }
  /** Go forward in history (Puppeteer page.goForward). */
  async goForward(opts = {}) {
    const live = await this.livePage();
    await live.page.goForward({ waitUntil: opts.waitUntil ?? "load" });
    return this;
  }
  /** Bring the page to front (multi-document setups). */
  async bringToFront() {
    const live = await this.livePage();
    await live.page.bringToFront();
    return this;
  }
  /** Puppeteer-style alias of toBuffer(). */
  async pdf(opts = {}) {
    return this.toBuffer(opts);
  }
  consoleCapture = null;
}
function stripHtml(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)));
}
class ONEXEngine {
  browser = null;
  launching = null;
  limiter;
  closed = false;
  fonts;
  security;
  backend;
  /** Launch configuration, kept so the browser can be relaunched after a crash. */
  executablePath = null;
  launchArgs = [];
  headless = true;
  /** Count of crash-triggered relaunches (diagnostics). */
  relaunchCount = 0;
  /** Monotonic browser generation; bumped on every (re)launch. */
  epochValue = 0;
  /** Live pages for documents using the interactive API. */
  pagePool;
  /**
   * Kill the browser process (test/diagnostic hook). The next render
   * relaunches it transparently via ensureBrowser().
   */
  async killBrowserForTest() {
    try {
      await this.browser?.close();
    } catch {
    }
    this.browser = null;
  }
  constructor(backend, security) {
    this.backend = backend;
    this.security = security;
    this.fonts = new FontManager();
    this.limiter = new Limiter(security.maxConcurrency);
    const engine = this;
    this.pagePool = new PagePool({
      get epoch() {
        return engine.epochValue;
      },
      ensureBrowser: () => engine.ensureBrowser(),
      newDocumentContext: () => engine.newDocumentContext()
    });
  }
  /** Current browser generation (bumped on every relaunch). */
  get epoch() {
    return this.epochValue;
  }
  /** Fresh, isolated context for a document (resource policy installed). */
  async newDocumentContext() {
    await this.ensureBrowser();
    const context = await this.browser.newContext();
    this.installResourcePolicy(context, this.security);
    return context;
  }
  /**
   * Start the browser if it is not running. Called at launch and again after
   * a crash: Chromium processes die in long-lived servers, and a render
   * should never fail permanently because one browser instance did.
   */
  async ensureBrowser() {
    if (this.browser?.isConnected()) return;
    if (!this.executablePath) throw new Error("Engine has no executable configured");
    if (this.launching) return this.launching;
    this.launching = (async () => {
      const hadCrash = this.browser !== null;
      this.browser = await chromium.launch({
        executablePath: this.executablePath ?? void 0,
        headless: this.headless,
        args: this.launchArgs
      });
      this.epochValue++;
      this.browser.on("disconnected", () => {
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
  static async launch(opts = {}) {
    const backend = opts.backend ?? "chromium";
    if (backend !== "chromium") {
      throw new Error(`Unknown backend '${backend}'. ONEX currently supports: chromium.`);
    }
    const security = resolveSecurity(opts.security);
    const engine = new ONEXEngine(backend, security);
    const exe = await findChromium(opts.executablePath);
    if (!exe) {
      throw new Error(
        "No Chromium executable found. Install one and either pass executablePath, set ONEX_CHROME_PATH, or install a system Chrome/Chromium. ONEX deliberately does not download browsers on install."
      );
    }
    const rootNoSandbox = opts.allowInsecureSandboxForRoot === true && isRoot();
    if (opts.allowInsecureSandboxForRoot === true && !isRoot()) {
      throw new SecurityError(
        "allowInsecureSandboxForRoot was set but the process is not running as root. Run the service as a non-root user instead (see SECURITY.md).",
        "ONEX_INSECURE_SANDBOX_MISUSE"
      );
    }
    const safeArgs = validateArgs(opts.args ?? [], rootNoSandbox);
    const defaultArgs = ["--disable-dev-shm-usage"];
    if (rootNoSandbox) safeArgs.push("--no-sandbox");
    engine.executablePath = exe;
    engine.launchArgs = [...defaultArgs, ...safeArgs];
    engine.headless = opts.headless ?? true;
    engine.security = security;
    await engine.ensureBrowser();
    return engine;
  }
  /** Create a new document bound to this engine. */
  async createDocument() {
    this.assertOpen();
    return new ONEXDocument(this, this.security);
  }
  /** Package version. */
  getVersion() {
    return VERSION;
  }
  /** What this engine instance can do. */
  async getCapabilities() {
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
        verticalWriting: true
      },
      notes: [
        "Chromium shapes text with HarfBuzz: Indic conjuncts, Arabic joining and emoji ZWJ sequences render natively.",
        "Color emoji (CBDT/COLR) are embedded as Type3 glyphs by Chromium; extraction keeps the original Unicode via ActualText.",
        "HTML/CSS support is exactly Chromium print rendering; unsupported features are Chromium bugs, not ONEX ones."
      ]
    };
  }
  /** Inspect a font file (engine convenience). */
  async inspectFontFile(pathOrBuffer) {
    this.assertOpen();
    let input = pathOrBuffer;
    if (typeof pathOrBuffer === "string") {
      input = checkFilePath(pathOrBuffer, this.security, process.cwd());
    }
    return this.fonts.inspectFontFile(input);
  }
  /** List fonts registered in the engine's font manager. */
  listFonts() {
    return this.fonts.list();
  }
  /** Render a document (internal; called by ONEXDocument.toBuffer). */
  async renderInternal(doc, opts) {
    this.assertOpen();
    await this.limiter.acquire();
    let ownedContext = null;
    let reusedLive = false;
    let renderPage = null;
    const timeout = this.security.timeoutMs;
    try {
      const pooled = this.pagePool.peek(doc);
      let page;
      if (pooled && pooled.epoch === this.epochValue) {
        page = pooled.page;
        reusedLive = true;
      } else {
        await this.ensureBrowser();
        ownedContext = await this.browser.newContext();
        this.installResourcePolicy(ownedContext, this.security);
        page = await ownedContext.newPage();
        page.setDefaultTimeout(timeout);
      }
      renderPage = page;
      const url = doc.getUrl();
      const waitUntil = opts.waitUntil ?? "load";
      if (reusedLive) {
        if (url && page.url() === "about:blank") {
          await page.goto(url, { waitUntil, timeout });
        }
      } else if (url) {
        await page.goto(url, { waitUntil, timeout });
      } else {
        const html2 = doc.getHtml() ?? "";
        const lang = doc.getLanguage();
        const wrapped = ensureHtmlDoc(html2, lang);
        await page.setContent(wrapped, { waitUntil, timeout });
      }
      if (opts.emulateMedia) {
        await page.emulateMedia({ media: opts.emulateMedia });
      }
      if (opts.waitForSelector) {
        await page.waitForSelector(opts.waitForSelector, { timeout });
      }
      const html = doc.getHtml() ?? "";
      let wantFallback = opts.fallbackFonts !== false && opts.injectFonts !== false && needsDevanagariFallback(html);
      if (!wantFallback && opts.fallbackFonts !== false && opts.injectFonts !== false) {
        const liveText = await page.evaluate(() => document.body?.innerText ?? "");
        wantFallback = needsDevanagariFallback(liveText);
      }
      if (opts.injectFonts !== false || wantFallback) {
        const registered = this.fonts.list().map((f) => ({
          family: f.family,
          weight: f.weight,
          italic: f.italic,
          bytes: this.fonts.fontBytes(f.id),
          format: f.format
        })).filter((f) => f.bytes);
        const css = buildFontInjectionCss(registered, {
          devanagariFallback: wantFallback,
          skipFallback: !wantFallback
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
            imgs.map(
              (img) => img.complete && img.naturalWidth > 0 ? void 0 : new Promise((res) => {
                img.addEventListener("load", () => res(), { once: true });
                img.addEventListener("error", () => res(), { once: true });
              })
            )
          );
        });
      }
      const maxDpi = opts.maxImageDpi ?? 200;
      const quality = opts.imageQuality ?? 0.82;
      if (maxDpi > 0) {
        await page.evaluate(
          async ({ dpi, q }) => {
            const jobs = [];
            for (const img of Array.from(document.images)) {
              const w = img.naturalWidth;
              const h = img.naturalHeight;
              if (!w || !h) continue;
              const rect = img.getBoundingClientRect();
              if (rect.width < 1 || rect.height < 1) continue;
              const maxW = Math.ceil(rect.width * (dpi / 96) * 1.25);
              const maxH = Math.ceil(rect.height * (dpi / 96) * 1.25);
              if (w <= maxW && h <= maxH) continue;
              const scale = Math.min(maxW / w, maxH / h);
              const isPng = (img.currentSrc || img.src || "").includes("image/png") || img.src.startsWith("data:image/png");
              jobs.push(
                (async () => {
                  try {
                    const c = document.createElement("canvas");
                    c.width = Math.max(1, Math.round(w * scale));
                    c.height = Math.max(1, Math.round(h * scale));
                    const ctx = c.getContext("2d");
                    if (!ctx) return;
                    ctx.drawImage(img, 0, 0, c.width, c.height);
                    const type = isPng ? "image/png" : "image/jpeg";
                    const url2 = c.toDataURL(type, type === "image/jpeg" ? q : void 0);
                    img.src = url2;
                    if (typeof img.decode === "function") {
                      await img.decode().catch(() => void 0);
                    }
                  } catch {
                  }
                })()
              );
            }
            await Promise.all(jobs);
          },
          { dpi: maxDpi, q: quality }
        );
      }
      if (!wantFallback && opts.fallbackFonts !== false && opts.injectFonts !== false) {
        const lateText = await page.evaluate(() => document.body?.innerText ?? "");
        if (needsDevanagariFallback(lateText)) {
          const css = buildFontInjectionCss([], { devanagariFallback: true });
          if (css) {
            await page.addStyleTag({ content: css });
            await page.evaluate(buildFallbackStackScript());
          }
        }
      }
      await page.evaluate(() => document.fonts?.ready);
      if (opts.extraWaitMs && opts.extraWaitMs > 0) {
        await page.waitForTimeout(opts.extraWaitMs);
      }
      const format = opts.format ?? "A4";
      const size = opts.size ?? PAGE_FORMATS[format];
      const landscape = opts.landscape ?? false;
      const margins = opts.margins ?? { top: 0, bottom: 0, left: 0, right: 0 };
      const pdfBuffer = await page.pdf({
        // Chromium accepts in/mm/px but rejects 'pt'; convert points → inches.
        width: `${(size.width / 72).toFixed(3)}in`,
        height: `${(size.height / 72).toFixed(3)}in`,
        landscape,
        margin: {
          top: toChromiumLength(margins.top, 0),
          bottom: toChromiumLength(margins.bottom, 0),
          left: toChromiumLength(margins.left, 0),
          right: toChromiumLength(margins.right, 0)
        },
        printBackground: opts.printBackground ?? true,
        preferCSSPageSize: opts.preferCSSPageSize ?? true,
        displayHeaderFooter: Boolean(opts.headerTemplate || opts.footerTemplate),
        headerTemplate: opts.headerTemplate,
        footerTemplate: opts.footerTemplate,
        tagged: opts.tagged ?? false,
        scale: opts.scale && opts.scale > 0 && opts.scale <= 2 ? opts.scale : 1
      });
      const bytes = Buffer.from(pdfBuffer);
      const pageMarkers = countPageObjects(bytes);
      if (pageMarkers > this.security.maxPages) {
        throw new SecurityError(
          `Document has ${pageMarkers} pages (limit ${this.security.maxPages})`,
          "ONEX_TOO_MANY_PAGES"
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
  /** Block network requests per the security policy (defense in depth). */
  installResourcePolicy(context, security) {
    void context.route("**/*", (route) => {
      const url = route.request().url();
      const decide = () => {
        try {
          if (url.startsWith("about:") || url.startsWith("data:")) return "continue";
          if (url.startsWith("file:")) return security.allowFileAccess ? "continue" : "abort";
          const parsed = new URL(url);
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "abort";
          const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
          if (security.blockedHosts.includes(h)) return "abort";
          if (security.allowedHosts && !security.allowedHosts.includes(h)) return "abort";
          if (security.blockPrivateNetwork) {
            if (h === "localhost" || h.endsWith(".localhost") || h === "0.0.0.0" || h === "[::1]" || h === "::1" || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)) {
              return "abort";
            }
          }
          return "continue";
        } catch {
          return "abort";
        }
      };
      return decide() === "continue" ? route.continue() : route.abort();
    });
  }
  /** Close the browser and free resources. Idempotent. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.pagePool.releaseAll();
    try {
      await this.browser?.close();
    } catch {
    }
    this.browser = null;
  }
  assertOpen() {
    if (this.closed) throw new Error("Engine is closed");
  }
}
function ensureHtmlDoc(html, lang) {
  if (/<html[\s>]/i.test(html)) {
    if (lang && !/<html[^>]*\slang=/i.test(html)) {
      return html.replace(/<html/i, `<html lang="${lang}"`);
    }
    return html;
  }
  return `<!DOCTYPE html><html${lang ? ` lang="${lang}"` : ""}><head><meta charset="utf-8"></head><body>${html}</body></html>`;
}
const LENGTH_UNITS = {
  pt: 1,
  px: 0.75,
  // 96 CSS px per inch
  in: 72,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  pc: 12
};
function toChromiumLength(v, fallbackPt) {
  if (v === void 0 || v === null) return ptToInches(fallbackPt);
  if (typeof v === "number") return ptToInches(v);
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(pt|px|in|mm|cm|pc)?\s*$/.exec(v);
  if (!m) throw new Error(`Invalid CSS length: "${v}" (use e.g. "10mm", "36pt", "1in", "96px" or a number)`);
  const n = parseFloat(m[1]);
  const unit = m[2] ?? "pt";
  if (unit === "px") return `${n}px`;
  return ptToInches(n * LENGTH_UNITS[unit]);
}
function ptToInches(pt) {
  if (pt === 0) return "0";
  return `${(pt / 72).toFixed(3)}in`;
}
function countPageObjects(bytes) {
  const s = bytes.toString("latin1");
  const m = s.match(/\/Type\s*\/Page[^s]/g);
  return m ? m.length : 0;
}
const ONEX = {
  launch: ONEXEngine.launch,
  version: VERSION
};
async function inspectFont(pathOrBuffer) {
  const fm = new FontManager();
  return fm.inspectFontFile(pathOrBuffer);
}
import { mergePdfs } from "./merge/index.js";
import { parsePdf } from "./pdf/parser.js";
export {
  ONEX,
  ONEXDocument,
  ONEXEngine,
  PAGE_FORMATS,
  SecurityError,
  VERSION,
  analyzeText,
  extractText,
  inspectFont,
  inspectPdf,
  mergePdfs,
  optimizePdf,
  parsePdf,
  validatePdf
};
