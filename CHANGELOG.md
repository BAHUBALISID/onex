# Changelog

## 1.0.1 (2026-12-01)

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

## 1.0.0 (2026-11-30)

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
