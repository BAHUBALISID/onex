import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright-core";
import { FontManager } from "./fonts/index.js";
import { buildFontInjectionCss, buildFallbackStackScript, needsDevanagariFallback } from "./fonts/runtime-fonts.js";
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
  /** Release per-document resources. */
  async close() {
    this.closed = true;
    this.html = null;
    this.rawBytes = null;
    this.optimizedBytes = null;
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
    let page = null;
    let context = null;
    const timeout = this.security.timeoutMs;
    try {
      await this.ensureBrowser();
      context = await this.browser.newContext();
      this.installResourcePolicy(context, this.security);
      page = await context.newPage();
      page.setDefaultTimeout(timeout);
      const url = doc.getUrl();
      const waitUntil = opts.waitUntil ?? "load";
      if (url) {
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
      if (page) {
        try {
          await page.close();
        } catch {
        }
      }
      if (context) {
        try {
          await context.close();
        } catch {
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
