/**
 * ONEX — bundled runtime fonts and automatic fallback injection.
 *
 * Servers frequently have no Devanagari (or other Indic) fonts installed;
 * fc-list :lang=hi comes back empty and every browser engine renders tofu
 * boxes. ONEX therefore bundles Noto Sans Devanagari (400/700) and
 * Noto Sans (400/700) in dist/fonts/ and injects them as unicode-range
 * @font-face rules, so Hindi renders correctly even when the page CSS asks
 * for Arial/Inter/sans-serif and the OS has no Hindi font.
 *
 * Injection is layered:
 *   1. Per-family @font-face rules for every font registered via
 *      engine.fonts.register() (existing behavior).
 *   2. unicode-range fallback rules for bundled scripts: any text in the
 *      Devanagari range falls back to the bundled font regardless of the
 *      requested family, because the fallback family is appended to every
 *      computed font stack on the page.
 *   3. A document.fonts.ready wait so the PDF snapshot only happens after
 *      all injected fonts have parsed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
/** One bundled fallback font. */
export interface BundledFont {
  /** File name inside dist/fonts/. */
  file: string;
  /** CSS font family to register the fallback under. */
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  /** unicode-range() expression; when set the @font-face is range-scoped. */
  unicodeRange?: string;
}

/**
 * Bundled fallback fonts. Devanagari is the highest-impact case (Hindi
 * invoices, bills, receipts); Noto Sans covers Latin + the ₹ symbol.
 */
export const BUNDLED_FONTS: BundledFont[] = [
  {
    file: 'NotoSansDevanagari-Regular.ttf',
    family: 'Noto Sans Devanagari',
    weight: 400,
    style: 'normal',
    // Devanagari + Vedic extensions + Devanagari Extended.
    unicodeRange: 'U+0900-097F, U+1CD0-1CFF, U+A8E0-A8FF, U+20B9, U+A830-A839',
  },
  {
    file: 'NotoSansDevanagari-Bold.ttf',
    family: 'Noto Sans Devanagari',
    weight: 700,
    style: 'normal',
    unicodeRange: 'U+0900-097F, U+1CD0-1CFF, U+A8E0-A8FF, U+20B9, U+A830-A839',
  },
  {
    file: 'NotoSans-Regular.ttf',
    family: 'Noto Sans',
    weight: 400,
    style: 'normal',
    unicodeRange: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+2000-206F, U+20AC, U+2122, U+2190-21BB',
  },
  {
    file: 'NotoSans-Bold.ttf',
    family: 'Noto Sans',
    weight: 700,
    style: 'normal',
    unicodeRange: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+2000-206F, U+20AC, U+2122, U+2190-21BB',
  },
];

/** Devanagari block; used to decide whether fallback injection is needed. */
const DEVANAGARI_RE = /[\u0900-\u097F\u1CD0-\u1CFF\uA8E0-\uA8FF]/;

/** Locate dist/fonts relative to this module, robust to bundling. */
function fontsDir(): string {
  // CJS bundles: __dirname is a plain path here (import.meta.url is shimmed
  // to __filename by esbuild, and fileURLToPath(__filename) throws
  // ERR_INVALID_URL because __filename is not a file:// URL), so prefer it.
  const here =
    typeof __dirname !== 'undefined'
      ? __dirname
      : dirname(fileURLToPath(import.meta.url));
  // ESM layout: dist/esm/fonts/runtime-fonts.js -> dist/fonts/
  // CJS layout: dist/cjs/<name>.cjs -> dist/fonts/
  for (const cand of [
    join(here, '..', '..', 'fonts'),
    join(here, '..', 'fonts'),
    join(here, 'fonts'),
  ]) {
    if (existsSync(cand)) return cand;
  }
  return join(here, '..', 'fonts');
}

const fontCache = new Map<string, Buffer>();

/** Read a bundled font file (cached). Returns null when missing. */
export function readBundledFont(file: string): Buffer | null {
  const cached = fontCache.get(file);
  if (cached) return cached;
  try {
    const buf = readFileSync(join(fontsDir(), file));
    fontCache.set(file, buf);
    return buf;
  } catch {
    return null;
  }
}

export interface FontInjectionOptions {
  /** Include the Devanagari unicode-range fallback rules. Default true. */
  devanagariFallback?: boolean;
  /** Families that already render the content and need no fallback. */
  skipFallback?: boolean;
}

/**
 * Build the @font-face CSS to inject before rendering:
 * registered fonts (explicit) + bundled unicode-range fallbacks.
 * Returns an empty string when there is nothing to inject.
 */
export function buildFontInjectionCss(
  registered: { family: string; weight: number; italic: boolean; bytes: Buffer; format: string }[],
  opts: FontInjectionOptions = {},
): string {
  const parts: string[] = [];

  // 1. Explicitly registered fonts: full-coverage @font-face.
  for (const f of registered) {
    const b64 = f.bytes.toString('base64');
    const format = f.format === 'otf' ? 'opentype' : 'truetype';
    parts.push(
      `@font-face { font-family: "${f.family}"; src: url(data:font/${format};base64,${b64}) format("${format}"); ` +
        `font-weight: ${f.weight}; font-style: ${f.italic ? 'italic' : 'normal'}; }`,
    );
  }

  // 2. Bundled fallbacks, range-scoped so they only grab missing scripts.
  if (opts.devanagariFallback !== false && !opts.skipFallback) {
    for (const bf of BUNDLED_FONTS) {
      const buf = readBundledFont(bf.file);
      if (!buf) continue;
      const b64 = buf.toString('base64');
      parts.push(
        `@font-face { font-family: "${bf.family}"; ` +
          `src: url(data:font/ttf;base64,${b64}) format("truetype"); ` +
          `font-weight: ${bf.weight}; font-style: ${bf.style}; ` +
          `unicode-range: ${bf.unicodeRange}; }`,
      );
    }
  }

  return parts.join('\n');
}

/**
 * JavaScript source run via page.evaluate() after the @font-face rules are
 * injected: appends the fallback families to every computed font stack so
 * text asking for Arial/Inter/sans-serif still resolves Devanagari glyphs,
 * and watches for nodes added later (late invoice data).
 */
export function buildFallbackStackScript(): string {
  return `(function () {
  var FALLBACKS = 'Noto Sans Devanagari', LATIN = 'Noto Sans';
  function apply(node) {
    var cs = getComputedStyle(node);
    var stack = cs.fontFamily || '';
    if (stack.indexOf(FALLBACKS) !== -1) return;
    node.style.fontFamily = stack + ', ' + FALLBACKS + ', ' + LATIN;
  }
  function applyTree(root) {
    if (root.tagName === 'SCRIPT' || root.tagName === 'STYLE') return;
    apply(root);
    // Inserted subtrees (innerHTML of a fetched invoice) carry their own
    // descendants; alias those too, not just the root element.
    var els = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < els.length; i++) {
      if (els[i].tagName !== 'SCRIPT' && els[i].tagName !== 'STYLE') apply(els[i]);
    }
  }
  applyTree(document.body || document.documentElement);
  var mo = new MutationObserver(function (muts) {
    for (var m = 0; m < muts.length; m++) {
      for (var n = 0; n < muts[m].addedNodes.length; n++) {
        var node = muts[m].addedNodes[n];
        if (node.nodeType !== 1) continue;
        applyTree(node);
      }
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
})();`;
};

/** True when the HTML contains Devanagari and needs the fallback fonts. */
export function needsDevanagariFallback(html: string): boolean {
  return DEVANAGARI_RE.test(html);
}
