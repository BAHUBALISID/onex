<div align="center">
  <img src="https://raw.githubusercontent.com/BAHUBALISID/onex/main/assets/onex-logo.png" alt="ONEX" width="120" />
  <h1>ONEX Security Policy</h1>
  <p><strong>Fail-closed defaults across rendering, PDF post-processing, HTTP server, and MCP tools.</strong></p>
</div>

---

ONEX is engineered to render **untrusted HTML, templates, and external URLs** in multi-tenant server environments. Security controls are enabled by default rather than opt-in.

## Default Security Posture (Fail-Closed)

| Control | Default Policy | Details |
| --- | --- | --- |
| **Local file access** | **Denied** (`allowFileAccess: false`) | `file://` URLs and local paths outside trusted roots are rejected |
| **Allowed URL schemes** | `https:` and `http:` only | Blocks `file:`, `javascript:`, `data:` top-level navigations, and custom schemes |
| **SSRF / Private networks** | **Blocked** (`blockPrivateNetwork: true`) | Blocks `localhost`, `*.localhost`, `*.local`, `*.internal`, `0.0.0.0`, `10.0.0.0/8`, `127.0.0.0/8`, `100.64.0.0/10`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16` (cloud metadata), `::`, `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 (`::ffff:127.0.0.1`, etc.) |
| **Input size limit** | **10 MiB** (`maxInputBytes`) | Rejects oversized HTML payloads before browser ingestion |
| **Page limit** | **1000 pages** (`maxPages`) | Prevents unbounded page-generation DoS |
| **Render timeout** | **30 seconds** (`timeoutMs`) | Enforced per render / live-page operation |
| **Engine & batch concurrency** | **4** (`maxConcurrency`, bounded queue `maxQueueSize`) | Bounds active renders and queued waiters (`ONEX_QUEUE_FULL` -> HTTP `503`) |
| **Signed PDF immutability** | **Protected** (`allowModifySigned: false`) | Mutating a signed PDF refuses with `ONEX_SIGNED_DOCUMENT_IMMUTABLE` unless opted in |
| **Browser sandbox** | **Always enforced** | Refuses unsafe Chromium flags at launch |

---

## Defense-in-Depth Architecture

1. **Launch-Time Switch Denylist**
   ONEX refuses to start Chromium with flags that weaken process isolation or open remote debugging surfaces (`--no-sandbox`, `--disable-web-security`, `--allow-file-access-from-files`, `--remote-debugging-port`, `--remote-allow-origins`, `--disable-site-isolation-trials`, `--no-zygote`).
2. **Unified Sub-Resource, DNS-Resolution & Redirect SSRF Validation**
   Every navigation, browser sub-resource request (`<img>`, `<script>`, CSS, XHR/fetch), and HTTP `3xx` redirect hop (`route.fetch({ maxRedirects: 0 })`) passes through `checkUrl` / `checkUrlAsync` and `isSubresourceUrlPermitted` / `isSubresourceUrlPermittedAsync` — normalizing trailing DNS dots/zone IDs, validating IPv4/IPv6 ranges (`fe80::/10`, `fc00::/7`, IPv4-mapped/compatible, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`), checking DNS resolution results, and blocking `file://` access outside `fileAccessRoot`. Interception helpers (`blockUrls`, `interceptRequests`, `setRequestInterception`) chain back into the context security policy via `route.fallback()`.
3. **Strict Path & Symlink Containment (`realpathSync` + `path.relative`)**
   `checkFilePath()` and `file://` URL validation resolve canonical realpaths (including ancestor symlink resolution for new output paths) before checking containment via `path.relative`, preventing symlink escapes and sibling-prefix bypasses (e.g. `/srv/docs-secret` when `fileAccessRoot` is `/srv/docs`).
4. **PDF Content-Stream, Dynamic Footer & XMP Sanitization**
   `watermarkPdf()` strips control characters, bounds text length (`<= 500`), and escapes PDF literal string delimiters (`(`, `)`, `\`) so user-supplied watermark strings cannot inject PDF operators; `ensureHtmlDoc()` strips unsafe characters from `lang`; `pageNumbers` footer formatting escapes HTML metacharacters; and PDF/A XMP metadata generation escapes XML entities.
5. **Signed Document Protection, Microservice & MCP Hardening**
   - `optimizePdf()`, `mergePdfs()`, `extractPages()`, `watermarkPdf()`, and `enforcePdfA()` inspect PDF dictionaries for `/Type /Sig` signatures and throw `ONEX_SIGNED_DOCUMENT_IMMUTABLE` by default so signed government/DSC PDFs are never silently invalidated without explicit `allowModifySigned: true`.
   - `onex serve` binds to `127.0.0.1` by default, enforces Slowloris timeouts (`requestTimeout = 60s`, `headersTimeout = 15s`) and request body caps (`413` early abort), validates Bearer/`x-api-key` tokens via SHA-256 + `crypto.timingSafeEqual`, returns HTTP `503 Retry-After: 5` on `ONEX_QUEUE_FULL`/`ONEX_QUEUE_TIMEOUT`, sets `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`, bounds split/merge array sizes, and applies full SSRF protection on `/render`.
   - `onex mcp` confines all file reads and writes via `checkFilePath` against explicit security roots (`process.cwd()` or `fileAccessRoot`) and caps merge/split batch bounds.
6. **Isolated Contexts, Cache Isolation, CSP-Safe Evaluation & Clean Teardown**
   Each document runs in an isolated `BrowserContext` (no shared cookies, cache, or storage). Opt-in LRU render caching (`cache: true`) strictly keys off deterministic `setContent()` HTML + options + metadata + custom fonts and bypasses stateful live-page or URL renders so authenticated sessions cannot bleed across requests. Multi-argument Puppeteer evaluation (`evaluate`, `$eval`, `$$eval`, `waitForFunction`, `ElementHandle.evaluate`) uses CDP `Runtime.callFunctionOn` rather than in-page `new Function()`, preventing `unsafe-eval`/Trusted-Types failures and `window.Function` monkey-patching. Contexts and pages close in `finally` blocks, and `engine.close()` tears down resources idempotently.

---

## Configuring Trusted Access

### Allow only specific external hosts

```ts
import { ONEX } from "onex-pdf";

const engine = await ONEX.launch({
  security: {
    allowedHosts: ["cdn.example.com", "assets.example.com"],
    blockPrivateNetwork: true,
    maxInputBytes: 5 * 1024 * 1024,
    timeoutMs: 15_000,
    maxConcurrency: 4,
  },
});
```

### Confine local file access to a single directory

```ts
const engine = await ONEX.launch({
  security: {
    allowFileAccess: true,
    fileAccessRoot: "/srv/documents",
  },
});
```

### Root containers on Ubuntu 23.10+ (`AppArmor` userns restriction)

On hosts where `kernel.apparmor_restrict_unprivileged_userns=1` blocks Chromium's user-namespace sandbox when running as `uid=0` (e.g., PM2 as `root`):

- **Recommended:** Run the Node service under a dedicated non-root user (the included `Dockerfile` uses `USER node`).
- **Trusted internal inputs only:** Pass `allowInsecureSandboxForRoot: true` to `ONEX.launch()`. Never enable this when rendering untrusted user HTML or URLs.

---

## Security Error Codes

All policy violations throw `SecurityError` (`err.code`):

| Code | Trigger |
| --- | --- |
| `ONEX_UNSAFE_BROWSER_ARG` | Forbidden Chromium CLI switch passed at launch |
| `ONEX_INVALID_URL` | Malformed or unparseable URL |
| `ONEX_FILE_ACCESS_DISABLED` | `file://` URL attempted while `allowFileAccess` is `false` |
| `ONEX_PATH_TRAVERSAL` | File path resolves outside allowed roots |
| `ONEX_SCHEME_BLOCKED` | URL scheme not in `allowedSchemes` |
| `ONEX_HOST_BLOCKED` | Host matches `blockedHosts` |
| `ONEX_HOST_NOT_ALLOWED` | Host missing from `allowedHosts` allowlist |
| `ONEX_PRIVATE_NETWORK` | Host resolves to loopback, link-local, metadata, CGNAT, or RFC1918/ULA range |
| `ONEX_INPUT_TOO_LARGE` | HTML payload exceeds `maxInputBytes` |
| `ONEX_TOO_MANY_PAGES` | Document exceeds `maxPages` |
| `ONEX_QUEUE_FULL` | Pending render waiters reached `maxQueueSize` (HTTP `503 Retry-After: 5`) |
| `ONEX_QUEUE_TIMEOUT` | Queued render timed out after `queueTimeoutMs` (HTTP `503 Retry-After: 5`) |
| `ONEX_SIGNED_DOCUMENT_IMMUTABLE` | Mutation attempted on a digitally signed PDF without `allowModifySigned: true` |
| `ONEX_REDACTION_VERIFICATION_FAILED` | Post-redaction audit detected residual PII/target strings (`redactPdf` fail-closed guard) |
| `ONEX_RENDER_VERIFICATION_FAILED` | Self-audit check on `renderVerified()` failed after retry |
| `ONEX_IRP_QR_SIGNATURE_INVALID` | India IRP JWT QR signature verification failed under `renderEInvoice()` |
| `ONEX_FILE_NOT_FOUND` / `ONEX_NOT_A_FILE` | Target local asset does not exist or is not a regular file |
| `ONEX_SECURITY` | Generic security policy error |

---

## Reporting a Vulnerability

If you discover a security vulnerability in ONEX, please do **not** open a public issue with exploit details. Instead, report it privately via [GitHub Security Advisories](https://github.com/BAHUBALISID/onex/security/advisories/new).

Please include:
- Affected version (`onex-pdf` / `@bahubalisid/onex-pdf`)
- Minimal reproduction steps or HTML/config snippet
- Expected vs. observed security behavior
