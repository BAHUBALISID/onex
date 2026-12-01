<div align="center">
  <img src="https://raw.githubusercontent.com/BAHUBALISID/onex/main/assets/onex-logo.png" alt="ONEX" width="180" />

  <h1>ONEX — Universal Lightweight Multilingual PDF Engine</h1>

  <p>
    <strong>Universal text support. Minimal output size. Reliable rendering. Lightweight developer experience.</strong>
  </p>

  <p>
    <a href="https://www.npmjs.com/package/onex-pdf"><img src="https://img.shields.io/npm/v/onex-pdf?color=2563eb&label=npm" alt="npm version" /></a>
    <a href="https://github.com/BAHUBALISID/onex/pkgs/npm/onex-pdf"><img src="https://img.shields.io/badge/GitHub%20Packages-1.2.3-1f6feb" alt="GitHub Packages" /></a>
    <a href="https://github.com/BAHUBALISID/onex/actions/workflows/ci.yml"><img src="https://github.com/BAHUBALISID/onex/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0 License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen" alt="Node >= 18" />
  </p>

  <p>
    <a href="#installation">Installation</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#live-page-interactive-api">Live-Page API</a> ·
    <a href="#render--optimization-options">Options</a> ·
    <a href="./SECURITY.md">Security</a> ·
    <a href="./CHANGELOG.md">Changelog</a>
  </p>
</div>

---

**ONEX** renders **any language** — Hindi, Arabic, Urdu, Chinese, Japanese, Korean, Thai, Hebrew, emoji, and 160+ Unicode scripts — into small, valid, searchable PDFs, then shrinks and verifies them with its own pure-TypeScript PDF pipeline.

```text
"माँ — Invoice ₹१२,३४५.५० — مرحبا — こんにちは — 😀 👨‍👩‍👧‍👦 🇮🇳"
```

Renders with proper HarfBuzz shaping and extracts back **character-perfect**.

---

## Why ONEX?

| Concern | ONEX Approach |
| --- | --- |
| **Text shaping** | Chromium / HarfBuzz — Indic conjuncts, Arabic joining, and bidi rendered natively and verified |
| **Unicode 16 pipeline** | Tables generated from official Unicode 16.0 UCD (scripts, grapheme clusters, emoji properties) |
| **Smaller PDFs** | Custom optimizer: object-stream packing, stream deduplication, reachability pruning, and recompression (**~17–21% smaller**, text stays searchable) |
| **Zero browser bloat** | ~3 MB + bundled Noto fonts (~1.7 MB) with a single runtime dependency (`playwright-core`); uses your existing Chrome/Chromium |
| **Font-less server ready** | Bundles Noto Sans Devanagari (400/700) + Noto Sans (400/700) in `dist/fonts/` as automatic `unicode-range` fallbacks |
| **Fail-closed security** | `file://` off, private-network SSRF blocked, and unsafe Chromium flags refused by default |
| **Text verification** | Built-in `extractText()` checks what actually got embedded (`ToUnicode` + `/ActualText`) |

---

## Installation

```bash
npm install onex-pdf
```

Also available on GitHub Packages as `@bahubalisid/onex-pdf`:

```bash
npm install @bahubalisid/onex-pdf --registry=https://npm.pkg.github.com/
```

### Browser setup

**No browser is downloaded during `npm install`.** Point ONEX at any installed Chrome/Chromium:

```bash
export ONEX_CHROME_PATH=/path/to/chrome
# or install Playwright's Chromium binary once:
npx playwright install chromium
```

ONEX automatically checks `executablePath`, `ONEX_CHROME_PATH`, system Chrome/Chromium paths, `~/.cache/ms-playwright`, and `~/.cache/puppeteer`.

---

## Quick Start

```ts
import { ONEX } from "onex-pdf";

const engine = await ONEX.launch({ backend: "chromium" });
const doc = await engine.createDocument();

await doc.setContent(`
  <h1>माँ</h1>
  <p>Invoice ₹१२,३४५.५० — مرحبا — こんにちは — 😀</p>
`);

const buffer = await doc.toBuffer({ format: "A4", optimize: "balanced" });
await doc.save("invoice.pdf");
await engine.close();
```

### Real-World Invoice (Async Data + Images + Hindi on a Font-less Server)

```ts
const engine = await ONEX.launch();
const doc = await engine.createDocument();

await doc.setContent(billHtml);

const buffer = await doc.toBuffer({
  format: "A4",
  optimize: "balanced",
  waitForSelector: "#invoice",
  waitForImages: true,
  margins: 0,
  emulateMedia: "screen",
  singlePage: true,
  maxImageDpi: 150,
});
```

> Hindi renders reliably even when `fc-list :lang=hi` is empty: ONEX injects bundled Noto Sans Devanagari + Noto Sans `unicode-range` `@font-face` fallbacks into computed font stacks automatically.

---

## Live-Page Interactive API

Every `ONEXDocument` owns a persistent, isolated browser page that you can drive programmatically before printing (`toBuffer()` / `pdf()`):

```ts
const doc = await engine.createDocument();

await doc.setContentLive(invoiceHtml); // or await doc.goto(url)
await doc.waitForSelector("#invoice");
await doc.fill("#customer-note", "धन्यवाद!");
await doc.click("#apply-discount");
await doc.waitForFunction(() => window.invoiceReady === true);

const pdfBuffer = await doc.toBuffer({ optimize: "balanced" });
const screenshot = await doc.screenshot({ type: "png", fullPage: true });
```

<details>
<summary><strong>Full Live-Page &amp; Core API Reference</strong></summary>

- **Engine**: `ONEX.launch()`, `engine.createDocument()`, `engine.getVersion()`, `engine.getCapabilities()`, `engine.fonts`, `ONEX.inspectFont()`, `engine.close()`
- **Document**: `setContent()`, `setHTML()`, `setURL()`, `setLanguage()`, `setMetadata()`, `setMargins()`, `setPageSize()`, `toBuffer()`, `pdf()`, `save()`, `inspect()`, `validate()`, `extractText()`, `close()`
- **Navigation**: `goto()`, `setContentLive()`, `reload()`, `goBack()`, `goForward()`, `currentUrl()`, `bringToFront()`
- **Input**: `click()`, `type()`, `fill()`, `focus()`, `hover()`, `select()`, `check()`, `uncheck()`, `press()`, `setInputFiles()`, `mouseMove()`, `mouseDown()`, `mouseUp()`, `mouseWheel()`, `scrollBy()`
- **Queries & Waits**: `evaluate()`, `evalOnSelector()`, `content()`, `title()`, `textContent()`, `waitForSelector()`, `waitForFunction()`, `waitForNavigation()`, `waitForRequest()`, `waitForResponse()`
- **Capture & Emulation**: `screenshot()`, `addStyleTag()`, `addScriptTag()`, `setViewport()`, `setUserAgent()`, `emulate()`, `emulateMediaType()`, `setOffline()`
- **Network & Diagnostics**: `setExtraHTTPHeaders()`, `setCookies()`, `cookies()`, `clearCookies()`, `authenticate()`, `blockUrls()`, `interceptRequests()`, `exposeFunction()`, `startConsoleCapture()`, `getConsoleCapture()`

</details>

**Crash-resilient sessions:** If Chromium exits unexpectedly mid-session, the next call transparently relaunches the browser and replays the document's last URL or HTML (`doc.wasRecovered` reports when recovery occurred).

---

## Render & Optimization Options

| Option | Default | Description |
| --- | --- | --- |
| `format` | `"A4"` | `A3` \| `A4` \| `A5` \| `Letter` \| `Legal` \| `Tabloid` (or custom `size`) |
| `margins` | `0` | Per-side CSS lengths (`"10mm"`, `"36pt"`, `"1in"`, `"96px"`) or points |
| `singlePage` | `false` | Auto-height single page (clamped to PDF spec 14,400 pt) — long bills never split across pages |
| `optimize` | `"balanced"` | `none` · `fast` · `balanced` · `maximum` |
| `waitUntil` | `"load"` | `load` · `domcontentloaded` · `networkidle` · `commit` |
| `waitForSelector` | — | Wait for a DOM selector before rendering |
| `waitForImages` | `true` | Wait for all `<img>` elements to load |
| `extraWaitMs` | `0` | Extra delay (ms) after all waits complete |
| `emulateMedia` | `"print"` | `"screen"` preserves `@media screen` CSS |
| `scale` | `1` | CSS pixel scale factor (up to `2`) |
| `maxImageDpi` | `200` | Downscale oversized images (`0` disables); transparent PNGs stay PNG with alpha preserved |
| `imageQuality` | `0.82` | JPEG quality (`0`–`1`) for re-encoded opaque images |
| `fallbackFonts` | `true` | Auto-inject bundled Devanagari / Latin fallback fonts |

### Custom Fonts

```ts
await engine.fonts.register("./fonts/NotoSansArabic-Regular.ttf");
engine.fonts.setFallback(["Noto Sans Devanagari", "Noto Sans Arabic"]);
const report = await ONEX.inspectFont("./fonts/custom.ttf");
```

---

## Security & Server Deployment

ONEX defaults to a fail-closed security profile for untrusted HTML/URLs:

```ts
const engine = await ONEX.launch({
  security: {
    allowFileAccess: false,
    allowedHosts: ["cdn.example.com"],
    blockPrivateNetwork: true,
    maxPages: 200,
    timeoutMs: 15000,
    maxConcurrency: 8,
  },
});
```

- **Ubuntu 23.10+ running as `root` (e.g., PM2 `uid=0`)?** Kernel `apparmor_restrict_unprivileged_userns=1` blocks unprivileged Chromium sandboxes. Prefer a non-root service user; if unavoidable on trusted inputs only, pass `allowInsecureSandboxForRoot: true`. See [SECURITY.md](./SECURITY.md) for details.

---

## CLI

```bash
onex render invoice.html invoice.pdf --optimize balanced --format A4
onex render longbill.html one.pdf --single-page
onex inspect invoice.pdf
onex optimize big.pdf small.pdf --level maximum
onex validate invoice.pdf
onex fonts NotoSansTamil-Regular.ttf
onex version
```

---

## Subpath Modules

| Import | Purpose |
| --- | --- |
| `onex-pdf` | Core `ONEX` engine, `ONEXDocument`, live-page API, and PDF rendering |
| `onex-pdf/unicode` | Script detection, grapheme segmentation, and emoji analysis |
| `onex-pdf/fonts` | Font inspection, coverage reporting, and fallback resolution |
| `onex-pdf/optimize` | Stream recompression, deduplication, and object-stream packing |
| `onex-pdf/inspect` | PDF inspection, structural validation, and `extractText()` |
| `onex-pdf/merge` | Collision-free multi-PDF merging |

---

## Performance Benchmarks

Measured on a 2 vCPU sandbox:

| Document | Raw Chromium | ONEX (`balanced`) | Saved |
| --- | --- | --- | --- |
| Multilingual invoice (2 pages, 11 scripts) | 162 KB | 128 KB | **20.8%** |
| Multilingual one-pager | 65 KB | 53 KB | **19.4%** |

Cold browser render time is ~1 s per document; PDF parsing and optimization take ~10 ms.

---

## Honest Limitations

- **RTL extraction order:** PDF content streams store Arabic/Hebrew in visual order, so `extractText()` returns visual order (matching `pdftotext`). Use `normalizeForCompare()` for automated assertions.
- **Color emoji:** Chromium embeds color emoji as Type3 glyph procedures — visual rendering is faithful and Unicode is preserved via `/ActualText`, though emoji fonts are not re-subset by ONEX.
- **Single backend:** Currently Chromium via `playwright-core` (the backend interface is kept narrow for a future native renderer).

---

## License

[Apache-2.0](./LICENSE). Generated Unicode tables derive from the Unicode Character Database (Unicode License). Bundled and test fonts are Google Noto (SIL Open Font License).
