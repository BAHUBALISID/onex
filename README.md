# ONEX — Universal Lightweight Multilingual PDF Engine

> Universal text support. Minimal output size. Reliable rendering. Lightweight developer experience.

ONEX renders **any language** — Hindi, Arabic, Urdu, Chinese, Japanese, Korean, Thai, Hebrew, emoji and 160+ more scripts — into small, valid, searchable PDFs, and optimizes them with its own PDF pipeline.

```
"माँ गायत्री ज्वेलर्स — Invoice ₹१२,३४५.५० — مرحبا — こんにちは — 😀 👨‍👩‍👧‍👦 🇮🇳"
```
renders with correct shaping, and extracts back **character-perfect**.

## Install

```bash
# GitHub Packages (this repository)
npm install @bahubalisid/onex-pdf --registry=https://npm.pkg.github.com/

# or in .npmrc:
#   @bahubalisid:registry=https://npm.pkg.github.com/
#   //npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

**No browser is downloaded at install.** Point ONEX at any Chromium:

```bash
export ONEX_CHROME_PATH=/path/to/chrome        # or pass executablePath
npx playwright install chromium                 # one convenient way to get one
```

## Quick start

```ts
import { ONEX } from "@bahubalisid/onex-pdf";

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

## Why ONEX is different

| Concern | ONEX approach |
| --- | --- |
| Text shaping | Chromium/HarfBuzz: Indic conjuncts, Arabic joining, bidi — not reimplemented, verified |
| Unicode data | Generated from official Unicode 16.0 UCD (scripts, grapheme breaks, emoji properties) |
| Output size | Own optimizer: object-stream packing, duplicate-stream dedup, reachability pruning, recompression — **~17–21% smaller** than Chromium output, text stays searchable |
| Package size | ~3 MB with one runtime dep (`playwright-core`); the browser stays out of the package |
| Security | Fail-closed: file access off, SSRF blocked, unsafe browser switches refused |
| Text integrity | `extractText()` verifies what actually got embedded (ToUnicode + /ActualText) |

## API surface

**Engine** — `launch() close() createDocument() getVersion() getCapabilities() fonts.inspectFontFile()`
**Document** — `setContent() setHTML() setURL() setLanguage() setMetadata() setMargins() setPageSize() toBuffer() save() inspect() validate() extractText() close()`
**FontManager** — `register() unregister() list() coverage() report() setFallback() resolveFallback()`

### Optimization levels

`none` (recompress only) · `fast` (+ObjStm packing, metadata strip) · `balanced` (+dedup; default) · `maximum` (best-of zlib levels)

### Font fallback

```ts
await engine.fonts.register("./fonts/NotoSansDevanagari-Regular.ttf");
engine.fonts.setFallback(["Noto Sans Devanagari", "Noto Sans Arabic"]);
const report = await ONEX.inspectFont("./fonts/custom.ttf");  // coverage inspection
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
onex inspect invoice.pdf
onex optimize big.pdf small.pdf --level maximum
onex validate invoice.pdf
onex fonts NotoSansTamil-Regular.ttf
onex version
```

## Modules

`@bahubalisid/onex-pdf` (engine) · `@bahubalisid/onex-pdf/unicode` (script + grapheme + emoji analysis) · `@bahubalisid/onex-pdf/fonts` (parsing, coverage, fallback) · `@bahubalisid/onex-pdf/optimize` · `@bahubalisid/onex-pdf/inspect` · `@bahubalisid/onex-pdf/merge`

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
