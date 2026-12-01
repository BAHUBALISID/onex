# ONEX — Universal Lightweight Multilingual PDF Engine

> Universal text support. Minimal output size. Reliable rendering. Lightweight developer experience.

ONEX renders **any language** — Hindi, Arabic, Urdu, Chinese, Japanese, Korean, Thai, Hebrew, emoji and 160+ more scripts — into small, valid, searchable PDFs, and optimizes them with its own PDF pipeline.

```
"माँ गायत्री ज्वेलर्स — Invoice ₹१२,३४५.५० — مرحبا — こんにちは — 😀 👨‍👩‍👧‍👦 🇮🇳"
```
renders with correct shaping, and extracts back **character-perfect**.

## Install

```bash
npm install onex-pdf
```

Also available on GitHub Packages as `@bahubalisid/onex-pdf`:

```bash
npm install @bahubalisid/onex-pdf --registry=https://npm.pkg.github.com/
```

**No browser is downloaded at install.** Point ONEX at any Chromium:

```bash
export ONEX_CHROME_PATH=/path/to/chrome        # or pass executablePath
npx playwright install chromium                 # one convenient way to get one
```

## Quick start

```ts
import { ONEX } from "onex-pdf";

const engine = await ONEX.launch({ backend: "chromium" });
const doc = await engine.createDocument();

await doc.setContent(`
  <h1>माँ गायत्री ज्वेलर्स</h1>
  <p>Invoice ₹१२,३४५.५० — مرحبا — こんにちは — 😀</p>
`);

const buffer = await doc.toBuffer({ format: "A4", optimize: "balanced" });
await doc.save("invoice.pdf");
await engine.close();
```

### Real-world invoice (async data + images + Hindi on a font-less server)

```ts
const engine = await ONEX.launch();
const doc = await engine.createDocument();

await doc.setContent(billHtml); // CSS asks for Inter/Arial; server has no Hindi fonts

const buffer = await doc.toBuffer({
  format: "A4",
  optimize: "balanced",
  waitForSelector: "#invoice",     // page fetches bill data after load
  waitForImages: true,             // logo, signature, UPI QR fully loaded
  margins: 0,                      // full-bleed bill layout (CSS units ok: "10mm")
  emulateMedia: "screen",          // keep @media screen CSS
  maxImageDpi: 150,                // re-encode oversized photos for WhatsApp
});
```

Hindi renders even when `fc-list :lang=hi` is empty: ONEX bundles Noto Sans
Devanagari (400/700) + Noto Sans (400/700) in `dist/fonts/` and injects them
as unicode-range fallbacks appended to every computed font stack.

## Why ONEX is different

| Concern | ONEX approach |
| --- | --- |
| Text shaping | Chromium/HarfBuzz: Indic conjuncts, Arabic joining, bidi — not reimplemented, verified |
| Unicode data | Generated from official Unicode 16.0 UCD (scripts, grapheme breaks, emoji properties) |
| Output size | Own optimizer: object-stream packing, duplicate-stream dedup, reachability pruning, recompression — **~17–21% smaller** than Chromium output, text stays searchable |
| Package size | ~3 MB + bundled Noto fonts (~1.7 MB) with one runtime dep (`playwright-core`); the browser stays out of the package |
| Security | Fail-closed: file access off, SSRF blocked, unsafe browser switches refused |
| Text integrity | `extractText()` verifies what actually got embedded (ToUnicode + /ActualText) |

## API surface

**Engine** — `launch() close() createDocument() getVersion() getCapabilities() fonts.inspectFontFile()`
**Document** — `setContent() setURL() setLanguage() setMetadata() toBuffer() save() inspect() validate() extractText() close()` + the full live-page API below (goto/click/type/wait/screenshot/…)
**FontManager** — `register() unregister() list() coverage() report() setFallback() resolveFallback()`

### Live-page API (Puppeteer parity)

Documents are interactive pages. Everything Puppeteer's `page` could do
before `page.pdf()` works here, and `toBuffer()` prints that exact state:

```ts
const doc = await engine.createDocument();

await doc.setContentLive(invoiceHtml);        // or goto(url)
await doc.waitForSelector("#invoice");        // async data fetched
await doc.fill("#customer-note", "धन्यवाद!");
await doc.click("#apply-discount");
await doc.waitForFunction(() => window.invoiceReady === true);

const buffer = await doc.toBuffer({ optimize: "balanced" });
const shot   = await doc.screenshot({ type: "png", fullPage: true });
```

| Group | Methods |
| --- | --- |
| Navigation | `goto` `setContentLive` `reload` `goBack` `goForward` `currentUrl` `bringToFront` |
| Input | `click` `type` `fill` `focus` `hover` `select` `check` `press` `setInputFiles` `mouseMove/Down/Up/Wheel` `scrollBy` |
| Query | `evaluate` `evalOnSelector` `content` `title` `textContent` |
| Wait | `waitForSelector` `waitForFunction` `waitForNavigation` `waitForRequest` `waitForResponse` |
| Capture | `screenshot` `addStyleTag` `addScriptTag` `startConsoleCapture` `getConsoleCapture` |
| Emulation | `setViewport` `setUserAgent` `emulate` `emulateMediaType` `setOffline` |
| Network | `setExtraHTTPHeaders` `setCookies` `cookies` `clearCookies` `authenticate` `blockUrls` `interceptRequests` |
| Bridge | `exposeFunction` (Node callbacks in the page) `pdf` (alias of toBuffer) |

Crash-resilient sessions: if the browser dies mid-session, the next
operation relaunches it and replays the document's last URL/HTML
transparently (`doc.wasRecovered` tells you it happened).

### Optimization levels

`none` (recompress only) · `fast` (+ObjStm packing, metadata strip) · `balanced` (+dedup; default) · `maximum` (best-of zlib levels)

### Font fallback

```ts
await engine.fonts.register("./fonts/NotoSansDevanagari-Regular.ttf");
engine.fonts.setFallback(["Noto Sans Devanagari", "Noto Sans Arabic"]);
const report = await ONEX.inspectFont("./fonts/custom.ttf");  // coverage inspection
```

Bundled runtime fallbacks (no registration needed): Noto Sans Devanagari
400/700 and Noto Sans 400/700 ship inside the package and are injected
automatically for Devanagari content (`fallbackFonts: false` to disable).

### Render options (Puppeteer/Playwright parity)

| Option | Default | Purpose |
| --- | --- | --- |
| `waitUntil` | `"load"` | `load` / `domcontentloaded` / `networkidle` / `commit` |
| `waitForSelector` | — | wait for a ready-marker element (async data fetch) |
| `waitForImages` | `true` | wait for all `<img>` loads (logo, QR, signature) |
| `extraWaitMs` | `0` | extra fixed delay after all other waits |
| `emulateMedia` | `"print"` | `"screen"` keeps screen CSS for screen-first layouts |
| `scale` | `1` | CSS pixel scaling (max 2) |
| `singlePage` | `false` | one page whose height grows to fit ALL content — long bills never split into fragments |
| `margins` | `0` | per-side CSS lengths: `"10mm"`, `"36pt"`, `"1in"`, `"96px"` or points |
| `maxImageDpi` | `200` | re-encode oversized images down to this DPI (`0` disables); alpha is detected from pixels, so transparent PNGs stay PNG |
| `imageQuality` | `0.82` | JPEG quality for re-encoded images |
| `fallbackFonts` | `true` | inject bundled Devanagari/Latin fallbacks |

### Server deployment notes

- **Warm, crash-resilient browser**: one browser serves many renders (fresh
  context per document); a crashed browser relaunches on the next render.
- **Running as root (PM2 uid=0) on Ubuntu 23.10+?** `apparmor_restrict_unprivileged_userns=1`
  makes Chromium crash at launch. Prefer a non-root service user; otherwise
  pass `allowInsecureSandboxForRoot: true` (root-only, explicit opt-in —
  never for untrusted content; see SECURITY.md).
- Chrome discovery covers system installs, `ONEX_CHROME_PATH`, the Playwright
  cache, and the Puppeteer cache (`~/.cache/puppeteer`).
```

### Security for untrusted input

```ts
const engine = await ONEX.launch({
  security: {
    allowFileAccess: false,          // default
    allowedHosts: ["cdn.example.com"],
    blockPrivateNetwork: true,       // SSRF protection, default
    maxPages: 200, timeoutMs: 15000, maxConcurrency: 8,
  },
});
```
See [SECURITY.md](./SECURITY.md).

## CLI

```bash
onex render invoice.html invoice.pdf --optimize balanced --format A4
onex render longbill.html one.pdf --single-page   # one auto-height page, no splits
onex inspect invoice.pdf
onex optimize big.pdf small.pdf --level maximum
onex validate invoice.pdf
onex fonts NotoSansTamil-Regular.ttf
onex version
```

## Modules

`onex-pdf` (engine) · `onex-pdf/unicode` (script + grapheme + emoji analysis) · `onex-pdf/fonts` (parsing, coverage, fallback) · `onex-pdf/optimize` · `onex-pdf/inspect` · `onex-pdf/merge`

## Measured performance (this repo's sandbox, 2 vCPU)

| Document | Raw Chromium | ONEX balanced | Saved |
| --- | --- | --- | --- |
| Multilingual invoice (2 pages, 11 scripts) | 162 KB | 128 KB | 20.8% |
| Multilingual one-pager | 65 KB | 53 KB | 19.4% |

Render time ≈ 1 s per document (cold browser), parse+optimize ≈ 10 ms.

## Honest limitations

- **RTL extraction order**: PDF content stores Arabic/Hebrew visually; `extractText()` returns visual order (same as pdftotext). NFKC-fold + reverse-compare helpers cover verification; use `normalizeForCompare`.
- **Vitext hangs in this sandbox** for the PDF-core spec file when run through vitest's fork pool; the identical assertions run green via `node scripts/test-pdf-core.mjs`. Unit suites (unicode/fonts/security) pass under vitest (42/42).
- Chromium embeds color emoji as Type3 glyph procedures — visual fidelity is perfect, and Unicode is preserved via ActualText, but emoji fonts are not re-subset by ONEX.
- One backend (Chromium). The backend interface is deliberately narrow to keep a native renderer a future option.

## License

Apache-2.0. Generated Unicode tables derive from the Unicode Character Database (Unicode License). Test fonts are Google Noto (OFL).
