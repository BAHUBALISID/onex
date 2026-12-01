import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright-core";
import { FontManager } from "./fonts/index.js";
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
const VERSION = "1.0.1";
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
function validateArgs(args) {
  for (const a of args) {
    const key = a.split("=")[0];
    if (FORBIDDEN_SWITCHES.has(key)) {
      throw new SecurityError(
        `Refusing to launch Chromium with ${key}: it disables browser security. ONEX never disables the sandbox by default (see SECURITY.md).`,
        "ONEX_UNSAFE_BROWSER_ARG"
      );
    }
  }
  return args;
}
async function findChromium(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.ONEX_CHROME_PATH) candidates.push(process.env.ONEX_CHROME_PATH);
  const { existsSync, readdirSync } = await import("node:fs");
  if (process.env.HOME) {
    try {
      const cacheDir = `${process.env.HOME}/.cache/ms-playwright`;
      if (existsSync(cacheDir)) {
        for (const entry of readdirSync(cacheDir)) {
          if (entry.startsWith("chromium")) {
            for (const sub of [
              "chrome-linux64/chrome",
              "chrome-linux/chrome",
              "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
              "chrome-win/chrome.exe"
            ]) {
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
  /** Set default page margins in points. */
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
  context = null;
  limiter;
  closed = false;
  fonts;
  security;
  backend;
  constructor(backend, security) {
    this.backend = backend;
    this.security = security;
    this.fonts = new FontManager();
    this.limiter = new Limiter(security.maxConcurrency);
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
    const safeArgs = validateArgs(opts.args ?? []);
    const defaultArgs = ["--disable-dev-shm-usage"];
    engine.browser = await chromium.launch({
      executablePath: exe,
      headless: opts.headless ?? true,
      args: [...defaultArgs, ...safeArgs]
    });
    engine.context = await engine.browser.newContext();
    engine.installResourcePolicy(engine.context, security);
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
    if (!this.context) throw new Error("Engine has no browser context");
    await this.limiter.acquire();
    let page = null;
    const timeout = this.security.timeoutMs;
    try {
      page = await this.context.newPage();
      page.setDefaultTimeout(timeout);
      const url = doc.getUrl();
      if (url) {
        await page.goto(url, { waitUntil: "load", timeout });
      } else {
        const html = doc.getHtml() ?? "";
        const lang = doc.getLanguage();
        const wrapped = ensureHtmlDoc(html, lang);
        await page.setContent(wrapped, { waitUntil: "load", timeout });
      }
      if (opts.injectFonts !== false) {
        const css = this.buildFontFaceCss();
        if (css) {
          await page.addStyleTag({ content: css });
        }
      }
      const meta = doc.getMetadata();
      if (meta.title) {
        await page.evaluate((title) => {
          document.title = title;
        }, meta.title);
      }
      const format = opts.format ?? "A4";
      const size = opts.size ?? PAGE_FORMATS[format];
      const landscape = opts.landscape ?? false;
      const margins = opts.margins ?? { top: 36, bottom: 36, left: 36, right: 36 };
      const pdfBuffer = await page.pdf({
        // Chromium accepts in/mm/px but rejects 'pt'; convert points → inches.
        width: `${(size.width / 72).toFixed(3)}in`,
        height: `${(size.height / 72).toFixed(3)}in`,
        landscape,
        margin: {
          top: `${(margins.top / 72).toFixed(3)}in`,
          bottom: `${(margins.bottom / 72).toFixed(3)}in`,
          left: `${(margins.left / 72).toFixed(3)}in`,
          right: `${(margins.right / 72).toFixed(3)}in`
        },
        printBackground: opts.printBackground ?? true,
        preferCSSPageSize: opts.preferCSSPageSize ?? true,
        displayHeaderFooter: Boolean(opts.headerTemplate || opts.footerTemplate),
        headerTemplate: opts.headerTemplate,
        footerTemplate: opts.footerTemplate,
        tagged: opts.tagged ?? false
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
      this.limiter.release();
    }
  }
  /** @font-face CSS for all registered fonts. */
  buildFontFaceCss() {
    const parts = [];
    for (const f of this.fonts.list()) {
      const buf = this.fonts.fontBytes(f.id);
      if (!buf) continue;
      const b64 = buf.toString("base64");
      const format = f.format === "otf" ? "opentype" : "truetype";
      parts.push(
        `@font-face { font-family: "${f.family}"; src: url(data:font/${format};base64,${b64}) format("${format}"); font-weight: ${f.weight}; font-style: ${f.italic ? "italic" : "normal"}; }`
      );
    }
    return parts.join("\n");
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
      await this.context?.close();
    } catch {
    }
    try {
      await this.browser?.close();
    } catch {
    }
    this.context = null;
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
