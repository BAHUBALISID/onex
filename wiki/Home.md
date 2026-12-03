# ONEX PDF Engine Wiki

ONEX (`onex-pdf`) pairs **Chromium HTML-to-PDF rendering** (via `playwright-core`, using whatever Chrome/Chromium binary already exists on your machine) with a **zero-dependency pure TypeScript PDF engine** for byte-level compaction, extraction, redaction, compliance, semantic diffing, and cryptographic signing.

Rather than choosing between pretty typography in a browser or structural control over raw PDF streams, ONEX runs both in one cohesive toolkit with strict, fail-closed defaults for multi-tenant workloads.

## Where To Start

- **New to the internals?** Read [Architecture & Render Pipeline](Architecture-and-Pipeline) to see how one-shot and live-session documents travel through the 18-stage render pipeline and dual-layout writer.
- **Handling Indian bills, regional scripts, or DTP records?** Jump to [Unicode 16, Fonts & Legacy Indic](Unicode-Fonts-and-Legacy-Indic) and [PDF Internals & Extraction](PDF-Internals-and-Extraction).
- **Deploying in fintech, legal, or e-governance systems?** Check out:
  - [Digital Signing (`signPdf`)](Digital-Signing) for PKCS#12/PEM/eToken CMS signing, co-signing, DocMDP locks, and RFC 3161 timestamps.
  - [True Redaction (`redactPdf`)](True-Redaction) for physical content-stream & image stripping verified with a fail-closed post-audit.
  - [Semantic Diff & Redlines (`diffPdfs`)](Semantic-PDF-Diff) for word/layout/resource change detection and redline review PDFs.
  - [Self-Auditing Renders (`renderVerified`)](Verified-Rendering) for round-trip extraction verification and HMAC XMP manifests.
  - [PDF/A-3b & E-Invoices (`renderEInvoice`)](PDF-A3-EInvoice) for ZUGFeRD / Factur-X CII XML attachments and verified India GST IRP QR codes.
- **Integrating into services or AI workflows?** See [HTTP, MCP, CLI & Puppeteer](HTTP-MCP-CLI-and-Puppeteer) and [Security & SSRF Model](Security-Model).

For the complete 25-page Code Analysis Report, charts, and interactive tables online, visit the [ONEX Engineering Handbook](https://bahubalisid.github.io/onex/).
