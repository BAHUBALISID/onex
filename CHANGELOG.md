# Changelog

## 1.4.0
Enterprise SaaS/ERP, Indian GovTech, Cryptographic Signing, True Redaction, Semantic Diff, Self-Auditing Renders & Hybrid E-Invoice Release.
- **Digital signing suite (`signPdf`):** Added incremental append writer `writePdfIncremental()` preserving byte-level prior signatures, hand-rolled ASN.1 DER encoder (`src/compliance/der.ts`) + PKCS#12/PFX container extraction, external eToken/PKCS#11 callback support, visual Form XObject badges, DocMDP permissions (`/P 1|2|3`), and SSRF-checked RFC 3161 TSA timestamping; upgraded `verifyPdfSignatures()` to check all `SignerInfo`s, chain validation (`trustedCaPem`), certificate validity windows, timestamps, and widget-only `/FT /Sig` signature locking.
- **Self-verified content-stream redaction (`redactPdf`):** Added pure-JS surgical text & image XObject removal with Indian PII recognizers (`aadhaar`, `pan`, `gstin`, `phone`, `ifsc`, `email`, Luhn `creditCard`), dropped image GC purging, metadata scrubbing, and fail-closed post-redaction extraction verification (`ONEX_REDACTION_VERIFICATION_FAILED`, exported also at `onex-pdf/redact`).
- **Semantic PDF diff (`diffPdfs`, `buildRedlinePdf`):** Added three-layer word/char/line Myers LCS diff, bounding-box move detection, font/image/metadata resource auditing, and visual green/red strikethrough redline PDF rendering.
- **Self-auditing renders (`engine.renderVerified`, `verifyIntegrity`):** Added round-trip rendered value verification (`ONEX_RENDER_VERIFICATION_FAILED`) with conservative retry and HMAC-SHA256 tamper-evident XMP manifests.
- **`PDF/A-3b` & Hybrid E-Invoices (`renderEInvoice`, `attachEInvoice`, `buildCiiXml`, `parseIndiaIrpQr`):** Added `PDF/A-3b` archival `/AF` + `/AFRelationship` support, EN 16931 / Factur-X CII XML generation, pure-TS ISO-18004 vector QR generation up to Version 40, India IRP JWT verification (`ONEX_IRP_QR_SIGNATURE_INVALID`), and end-to-end HTTP, MCP, and CLI parity.
- **Wiki & GitHub Pages engineering handbook (`wiki/`, `site/`):** Added full multi-page Wiki documentation and the interactive GitHub Pages engineering handbook workflow.
- **SaaS/ERP invoice & multi-page table extraction:** Added `extractPositionedText()`, `extractTables()` (CTM/`Tm`/`TJ`/Form-XObject coordinate engine with multi-page repeating header deduplication and sparse cell alignment), `extractInvoiceData()`, and `isValidGstin()` (GSTN Mod-36 checksum validation).
- **Financial & ledger report pagination:** Added `reportMode`, `avoidRowSplits`, and XSS-escaped dynamic `pageNumbers` (`"Page X of Y"`) footer templates in `RenderOptions`.
- **High-load queue backpressure & LRU cache:** Added `maxQueueSize` (`ONEX_QUEUE_FULL` -> HTTP `503 Retry-After: 5`), `queueTimeoutMs` (`ONEX_QUEUE_TIMEOUT`), and opt-in SHA-256 LRU `cache` to `ONEX.launch()` (isolated away from stateful live/URL renders).
- **Indic & RTL script expansion:** Bundled `NotoSansBengali-Regular.ttf`, `NotoSansTamil-Regular.ttf`, and `NotoSansArabic-Regular.ttf`, plus automatic `dir="auto"` / `unicode-bidi: plaintext` bidi protection for Arabic text.
- **GovTech scan quality & strict size targets:** Added `inspectScanQuality()` (`searchable | scanned | hybrid | empty`, per-page estimated DPI, `<150 DPI` blur warnings, `under200Kb` flag) and multi-pass `maxBytes` / `grayscaleImages` image downsampling in `toBuffer()`.
- **PKCS#7 signature verification & signed-PDF protection:** Added `verifyPdfSignatures()` and `isSignedPdf()` (`/ByteRange` bounds, SHA/MD5 digest verification, CMS `SignedData` + X.509 certificate verification), fixed incremental `xref` parsing across `/Prev` updates, and added `ONEX_SIGNED_DOCUMENT_IMMUTABLE` mutation guards (`allowModifySigned` opt-in) across `optimizePdf()`, `mergePdfs()`, `extractPages()`, `watermarkPdf()`, and `enforcePdfA()`.
- **`PDF/A-1b` and `PDF/A-2b` archival compliance:** Added `validatePdfA()`, `enforcePdfA()`, `RenderOptions.pdfA`, and the new `onex-pdf/compliance` subpath (uncompressed ISO 19005 XMP metadata, sRGB `OutputIntents` ICC profile, nested action/`URI`/`SMask` sanitization, and classic PDF 1.4 xref serialization).
- **Legacy Hindi encoding converters:** Added `krutiDevToUnicode()`, `chanakyaToUnicode()`, `normalizeLegacyIndicHtml()`, and automatic `convertLegacyFonts` HTML pre-normalization.
- **HTTP, MCP & CLI integration:** Exposed `/tables`, `/scan-quality`, `/verify-signatures`, `/pdfa`, and `/convert-legacy` HTTP endpoints, matching MCP tools (`onex_extract_tables`, `onex_inspect_scan`, `onex_verify_signatures`, `onex_pdfa`, `onex_convert_legacy`), and `onex tables`, `onex scan-quality`, `onex verify-signatures`, `onex pdfa`, `onex convert-legacy`, `--allow-modify-signed`, `--report`, `--page-numbers`, `--max-bytes`, `--grayscale`, and `--pdfa` CLI options.

## 1.3.1
Reliability, security, Puppeteer parity, CLI, typography, and PDF post-processing release.

- **DNS-resolution & redirect SSRF defense:** Added `checkUrlAsync()` and `isSubresourceUrlPermittedAsync()` to resolve host DNS records against private, loopback, link-local, CGNAT, and IPv4-mapped IPv6 ranges (closing DNS-rebinding and HTTP redirect-to-loopback bypasses).
- **Server & MCP crash-latch fix:** Introduced shared `createLazyEngine()` controller in `startServer()` and `startMcpServer()` to reset failed browser launches on retry and clean up mid-flight launches if `close()` runs concurrently.
- **Nested Puppeteer cache discovery:** Updated `findChromium()` to scan nested Puppeteer cache trees (`chrome/<ver>/chrome-linux64/chrome`, `chrome-headless-shell/<ver>/...`, `PUPPETEER_CACHE_DIR`, `PUPPETEER_EXECUTABLE_PATH`, `PLAYWRIGHT_BROWSERS_PATH`).
- **Puppeteer drop-in parity:** Added `networkidle0` / `networkidle2` (and array) `waitUntil` mapping via `normalizeWaitUntil()`, `waitForTimeout()`, `waitForNetworkIdle()`, `$()`, `$$()`, `PuppeteerElementHandle`, multi-arg `evaluate()` / `$eval()` / `$$eval()`, `deleteCookie()`, and `setRequestInterception()` + event listener methods.
- **CLI flag parsing & multi-chunk splitting:** Fixed `parseArgs()` boolean flags (`--landscape`, `--single-page`, `--json`, `--no-background`, `--allow-file-access`) swallowing positional paths; added `--chunk-size <n>` in `onex split` and `chunkSize` multi-chunk output in `POST /split` (`{ count, chunksBase64 }`) and `onex_split_pdf`.
- **Rupee (`₹`) & bold Noto font loading:** Added `U+20B9` (`₹`) fallback detection and `unicodeRange` coverage on `NotoSans`, placed bundled Noto fallbacks ahead of OS system fallbacks, and forced explicit `face.load()` across all font faces before printing.
- **Watermark `/Rotate` & WinAnsi handling:** Updated `watermarkPdf()` to honor page `/Rotate` (`0 | 90 | 180 | 270`), map `₹` to `Rs.`, and encode common WinAnsi symbols (`€`, `•`, `–`, `—`, smart quotes, `™`).
- **Devanagari text extraction & build compatibility:** Normalized extracted PDF control characters in `src/inspect/index.ts`, removed Node 20.11+ APIs from `scripts/build.mjs` for Node 18+ build support (thanks `@c0d3d3m0n` in #2), and upgraded `vitest` to `^4.1.12` (0 npm audit vulnerabilities).

## 1.3.0
Major feature, tooling, security, and cross-platform release.

- **`onex-pdf/puppeteer` drop-in adapter:** 1-line migration wrapper supporting `launch()`, `newPage()`, `pdf()`, `screenshot()`, selectors, waits, and cookies with ONEX's optimizer and security defaults.
- **Pure-JS PDF toolkit upgrades:** Cross-document stream + resource dictionary deduplication in `mergePdfs()`, new `extractPages()`, `splitPdf()`, and `watermarkPdf()` (with literal string escaping + CTM isolation), plus CLI commands `onex merge`, `onex split`, and `onex watermark`.
- **Thermal POS presets & batch rendering:** `80mm` and `58mm` formats with automatic `singlePage` continuous height + `engine.renderBatch()` bounded worker pool.
- **`onex serve` & `Dockerfile`:** Built-in security-hardened HTTP microservice (`GET /health`, `POST /render`, `/optimize`, `/inspect`, `/merge`, `/split`, `/watermark`) with timing-safe API key auth and body caps.
- **`onex mcp` stdio MCP server:** Exposes ONEX render, inspection, extraction, optimization, merge, split, watermark, and doctor tools over JSON-RPC 2.0 with path confinement.
- **`onex doctor` & build sync:** Environment diagnostics (`ONEX.doctor()` / `onex doctor --json`), build-time synced `VERSION`, pure-Node cross-platform `scripts/build.mjs`, fixed `runtime-fonts` dev/source asset discovery, and multi-OS CI + automated tag release workflow.
- **Security hardening:** Fixed `fileAccessRoot` prefix-collision bypass via `path.relative`, blocked IPv4-mapped IPv6 (`::ffff:...`) and CGNAT SSRF ranges, and unified browser sub-resource routing with `checkUrl`.

## 1.2.3
Documentation and package release update.

- Polished `README.md` with the ONEX brand logo, badges, and updated API/CLI guides.
- Upgraded `SECURITY.md` with full default controls, defense-in-depth details, and complete `SecurityError` reference.

## 1.2.2
Two user-reported invoice bugs fixed; suite 111/111.

- **Fixed: transparent PNGs turned into black boxes.** The oversized-image
  re-encode guessed PNG-vs-JPEG from the image URL; a transparent signature
  PNG whose URL never says "png" (QR services, `/uploads/1234`, rewritten
  data URLs) was re-encoded to JPEG — which has no alpha channel — turning
  every transparent pixel black. The format is now decided from the actual
  pixels (canvas alpha scan): any image with alpha stays PNG (+SMask), only
  fully opaque images become JPEG. Works for PNG/WebP/GIF/AVIF sources
  alike, and tainted (cross-origin, no-CORS) canvases are skipped by
  detecting the read failure instead of the URL.
- **New: `singlePage` render option.** Long bills that used to split into
  page fragments now render as ONE page whose height grows to fit all the
  content (clamped to the PDF-spec 14400pt / 200in limit). Height is
  measured on the live layout at the exact print width (not the screen
  viewport), a CSS `@page { size: … }` rule is neutralized so it cannot
  re-fragment the document, and a retry loop absorbs Chromium's whole-pixel
  rounding. Available as `singlePage: true` in `toBuffer()/save()` and
  `--single-page` on the CLI.

## 1.2.0 

Full Puppeteer-parity live-page API: documents are now interactive pages you
drive before rendering — click, type, wait, intercept, screenshot — and
`toBuffer()` prints exactly that state. Suite 107/107.

- **Live pages**: every document owns a persistent page (isolated context).
  Anything done through the API below is what lands in the PDF; one-shot
  `setContent`/`setURL` documents behave exactly as before.
- **Navigation**: `goto()`, `setContentLive()`, `reload()`, `goBack()`,
  `goForward()`, `currentUrl()`, `bringToFront()`.
- **Input**: `click()` (selector or point), `type()`, `fill()`, `focus()`,
  `hover()`, `select()`, `check()/uncheck()`, `press()`, `setInputFiles()`,
  mouse primitives (`mouseMove/Down/Up/Wheel`), `scrollBy()`.
- **Queries**: `evaluate()`, `evalOnSelector()` ($eval), `content()`,
  `title()`, `textContent()`.
- **Waits**: `waitForSelector()` (attached/detached/visible/hidden),
  `waitForFunction()`, `waitForNavigation()`, `waitForRequest()`,
  `waitForResponse()`.
- **Capture & injection**: `screenshot()` (png/jpeg, fullPage, clip),
  `addStyleTag()`, `addScriptTag()`.
- **Emulation**: `setViewport()`, `setUserAgent()`, `emulate()`
  (locale/timezone/media), `emulateMediaType()`, `setOffline()`.
- **Network & auth**: `setExtraHTTPHeaders()`, `setCookies()` / `cookies()`
  / `clearCookies()`, `authenticate()` (HTTP basic), `blockUrls()`,
  `interceptRequests()` (fulfill matching requests with custom bodies).
- **Diagnostics**: `startConsoleCapture()` + `getConsoleCapture()` (console
  messages and network requests with status/failure), `exposeFunction()`
  (bridge Node callbacks into the page).
- **Crash-resilient sessions**: a browser generation ("epoch") is tracked
  per live page; if the browser dies mid-session, the next operation
  relaunches it and replays the document origin (last URL or HTML)
  transparently. `doc.wasRecovered` reports when this happened.
- `pdf()` added as a Puppeteer-style alias of `toBuffer()`.
- Render internals: one-shot renders keep fresh per-render contexts;
  live-page renders reuse the document's own page (no reload between
  `toBuffer()` calls — state survives double renders).

## 1.1.1 

Deployment fixes for the ojaskarigar path (CommonJS backend + `setURL` +
external QR images). Suite 89/89.

- **Fixed bundled Hindi fonts silently failing in CommonJS**: esbuild shims
  `import.meta.url` to `__filename`, so `fileURLToPath(__filename)` threw
  `ERR_INVALID_URL` under `require('onex-pdf')` and `readBundledFont()`
  swallowed it — CJS backends never loaded `dist/fonts/*.ttf`. Font
  resolution now prefers `__dirname` when running from a CJS bundle.
- **Fixed Devanagari fallback not injecting for `setURL()` documents**: the
  need was decided from the source HTML (empty for URL documents) instead of
  the live DOM. The check now reads `document.body.innerText` after
  navigation/`waitForSelector`, and re-checks right before the snapshot so
  Hindi fetched after font injection still gets the fallback.
- **Fixed `maxImageDpi` crashing on cross-origin images**: `toDataURL` on a
  tainted canvas (e.g. `api.qrserver.com` QRs without CORS) threw
  `SecurityError` and failed the whole `toBuffer()` call. Each image is now
  re-encoded independently in a try/catch (cross-origin images are skipped
  untouched), the swapped `src` is awaited via `img.decode()`, and
  zero-area/hidden images are skipped.
- Fallback-stack MutationObserver now aliases inserted *subtrees*
  (`querySelectorAll('*')`), so `innerHTML`-rendered invoice blocks get
  Devanagari coverage for all descendants, not just the root element.

## 1.1.0 

Production readiness: Puppeteer-replacement parity, bundled Hindi fonts, and a
critical optimizer fix for JPEG images (suite 84/84).

- **Fixed JPEG/JPEG2000 corruption in the optimizer** (critical): streams with
  non-recompressible filters (`/DCTDecode`, `/JPXDecode`, `/CCITTFaxDecode`)
  used to fall back to raw bytes that were then deflated and stamped with a
  `/FlateDecode` header — silently corrupting every embedded JPEG (logos, QR
  photos, signatures) whenever `optimize` was enabled. Such streams are now
  written back byte-identical with their original filter, and undecodable
  Flate streams are left untouched instead of being re-encoded.
- **Bundled Devanagari + Latin fonts**: `dist/fonts/` now ships Noto Sans
  Devanagari (400/700) and Noto Sans (400/700). When the content contains
  Devanagari, ONEX auto-injects unicode-range `@font-face` fallbacks and
  appends them to every computed font stack — Hindi renders correctly even
  when the server has no Hindi fonts (`fc-list :lang=hi` empty) and the page
  CSS asks for Inter/Arial/sans-serif. Rendering waits for
  `document.fonts.ready` so the snapshot never captures unparsed fonts.
- **Puppeteer-replacement render options**:
  - `waitUntil`: `'load' | 'domcontentloaded' | 'networkidle' | 'commit'` (was hardcoded `'load'`)
  - `waitForSelector` + timeout: render only after async data fetch completes
  - `waitForImages` (default true) + `extraWaitMs`: logos/signatures/QRs fully loaded
  - `emulateMedia`: `'screen' | 'print'` for screen-first layouts
  - `scale` (CSS pixel scaling), passed through to Chromium
  - `margins` now accept CSS units — `"10mm"`, `"36pt"`, `"1in"`, `"96px"` —
    and default to **0** on all sides (invoice layouts are full-bleed; the
    old 36 pt default broke bill templates designed at 0 mm)
- **Render-time image re-encoding**: `maxImageDpi` (default 200) and
  `imageQuality` (default 0.82) downscale/ JPEG-compress oversized embedded
  images (3000 px camera logos etc.) before the PDF snapshot — big size wins
  for WhatsApp-delivered invoices.
- **Crash-resilient engine**: the warm browser is reused across renders with a
  fresh context per document (storage/cookie isolation), and a crashed
  browser is relaunched transparently on the next render.
- **Root/Ubuntu 23.10+ support**: `allowInsecureSandboxForRoot: true`
  (launch option) is an explicit, root-only opt-in for `--no-sandbox` on
  hosts where `apparmor_restrict_unprivileged_userns=1` makes Chromium crash
  under root. Refused when not running as root; see SECURITY.md.
- Chrome auto-discovery now also scans the Puppeteer cache layout
  (`~/.cache/puppeteer/chrome/*/chrome-linux*/chrome`).
- New regression suites: stream-integrity (6 tests: filter passthrough,
  optimizer round-trips) and bilingual invoice flow (6 tests: async data
  wait, JPEG/PNG/QR integrity through optimize, image re-encoding, crash
  recovery, CSS-unit margins, screen media emulation).

## 1.0.1 

Audit fixes (full re-verification pass; suite now genuinely green, 72/72):

- Fixed `validatePdf` hang: the reference walker had no visited set, so the
  mandatory Page→Pages→Kids cycle made validation time exponential on any
  multi-page document (2-page merge: hang → 16 ms).
- Fixed optimizer size regression on tiny documents: `balanced`/`maximum` now
  fall back to a plain xref table when object-stream overhead exceeds savings.
- Fixed CJS bundles: a leftover ESM banner (`import.meta` shim) made every
  `dist/cjs/*.cjs` file un-requireable (SyntaxError). Removed.
- Fixed package exports: `require` paths pointed at `dist/cjs/<name>/index.cjs`
  but the build emits flat `dist/cjs/<name>.cjs` — subpath require failed.
- CLI bundle now ships a shebang so the `onex` bin works through `.bin` symlinks.
- Corrected test-count documentation (83 → 72; the earlier number was wrong).

## 1.0.0 

Initial production release.

- Chromium rendering backend via `playwright-core` (no browser bundled or downloaded at install).
- Unicode 16.0 data pipeline: script detection (168 scripts), UAX #29 extended
  grapheme segmentation, emoji sequence classification (ZWJ, flags, skin tones, keycaps).
- Font engine: TTF/OTF/TTC parsing (cmap formats 4 & 12, OS/2, name, post, head,
  maxp, color tables), FontManager with coverage reports and fallback chains.
- PDF core: full object parser (classic xref, xref streams, object streams,
  FlateDecode + PNG predictors, ASCIIHex/ASCII85) and modern writer
  (ObjStm packing, xref streams).
- Optimizer: `none` / `fast` / `balanced` / `maximum` levels; reachability
  pruning, duplicate-stream deduplication, metadata stripping, recompression.
- Inspection: structure report, font embedding verification, text extraction
  via ToUnicode CMaps and /ActualText spans (Chromium complex-script path).
- Merge: page-tree concatenation with full object renumbering.
- Security: fail-closed URL/file policies, SSRF protection, input limits,
  unsafe browser-switch denylist.
- CLI: `onex render|inspect|optimize|validate|fonts|version`.
