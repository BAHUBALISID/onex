import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface BundledFont {
  file: string;
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  unicodeRange?: string;
}

export const BUNDLED_FONTS: BundledFont[] = [
  {
    file: 'NotoSansDevanagari-Regular.ttf',
    family: 'Noto Sans Devanagari',
    weight: 400,
    style: 'normal',
    unicodeRange: 'U+0900-097F, U+1CD0-1CFF, U+A8E0-A8FF, U+A830-A839',
  },
  {
    file: 'NotoSansDevanagari-Bold.ttf',
    family: 'Noto Sans Devanagari',
    weight: 700,
    style: 'normal',
    unicodeRange: 'U+0900-097F, U+1CD0-1CFF, U+A8E0-A8FF, U+A830-A839',
  },
  {
    file: 'NotoSansBengali-Regular.ttf',
    family: 'Noto Sans Bengali',
    weight: 400,
    style: 'normal',
    unicodeRange: 'U+0980-09FF, U+0964-0965',
  },
  {
    file: 'NotoSansTamil-Regular.ttf',
    family: 'Noto Sans Tamil',
    weight: 400,
    style: 'normal',
    unicodeRange: 'U+0B80-0BFF, U+0964-0965',
  },
  {
    file: 'NotoSansArabic-Regular.ttf',
    family: 'Noto Sans Arabic',
    weight: 400,
    style: 'normal',
    unicodeRange: 'U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF',
  },
  {
    file: 'NotoSans-Regular.ttf',
    family: 'ONEX Rupee',
    weight: 400,
    style: 'normal',
    unicodeRange: 'U+20B9',
  },
  {
    file: 'NotoSans-Bold.ttf',
    family: 'ONEX Rupee',
    weight: 700,
    style: 'normal',
    unicodeRange: 'U+20B9',
  },
  {
    file: 'NotoSans-Regular.ttf',
    family: 'Noto Sans',
    weight: 400,
    style: 'normal',
    unicodeRange: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+2000-206F, U+20AC, U+20B9, U+2122, U+2190-21BB',
  },
  {
    file: 'NotoSans-Bold.ttf',
    family: 'Noto Sans',
    weight: 700,
    style: 'normal',
    unicodeRange: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+2000-206F, U+20AC, U+20B9, U+2122, U+2190-21BB',
  },
];

const MULTISCRIPT_OR_RUPEE_RE = /[\u0590-\u08FF\u0900-\u0DFF\u1CD0-\u1CFF\u20B9\uA830-\uA839\uA8E0-\uA8FF\uFB1D-\uFEFF]/;

function fontsDir(): string {
  const here =
    typeof __dirname !== 'undefined'
      ? __dirname
      : dirname(fileURLToPath(import.meta.url));
  const sentinel = BUNDLED_FONTS[0].file;
  for (const cand of [
    join(here, '..', '..', 'fonts'),
    join(here, '..', 'fonts'),
    join(here, 'fonts'),
    join(here, 'assets'),
  ]) {
    if (existsSync(join(cand, sentinel))) return cand;
  }
  return join(here, 'assets');
}

const fontCache = new Map<string, Buffer>();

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
  devanagariFallback?: boolean;
  skipFallback?: boolean;
}

export function buildFontInjectionCss(
  registered: { family: string; weight: number; italic: boolean; bytes: Buffer; format: string }[],
  opts: FontInjectionOptions = {},
): string {
  const parts: string[] = [];

  for (const f of registered) {
    const b64 = f.bytes.toString('base64');
    const format = f.format === 'otf' ? 'opentype' : 'truetype';
    parts.push(
      `@font-face { font-family: "${f.family}"; src: url(data:font/${format};base64,${b64}) format("${format}"); ` +
        `font-weight: ${f.weight}; font-style: ${f.italic ? 'italic' : 'normal'}; }`,
    );
  }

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

export function buildFallbackStackScript(): string {
  return `(function () {
  var INDIC = ["'Noto Sans Devanagari'", "'Noto Sans Bengali'", "'Noto Sans Tamil'", "'Noto Sans Arabic'"];
  var RUPEE = "'ONEX Rupee'", LATIN = "'Noto Sans'";
  var RTL_RE = /[\\u0590-\\u08FF\\uFB1D-\\uFEFF]/;
  var GENERIC = {
    'sans-serif': true, 'serif': true, 'monospace': true, 'system-ui': true,
    '-apple-system': true, 'blinkmacsystemfont': true, 'segoe ui': true,
    'roboto': true, 'arial': true, 'helvetica': true, 'helvetica neue': true,
    'liberation sans': true, 'dejavu sans': true, 'freesans': true
  };
  var INJECTED_HEAD = INDIC.concat([RUPEE]);
  function insertFallbacks(stack) {
    var parts = stack ? stack.split(',') : [];
    var out = [];
    var inserted = false;
    var hasLatin = false;
    for (var i = 0; i < parts.length; i++) {
      var raw = parts[i].trim();
      if (!raw) continue;
      var unquoted = raw.replace(/^['"]|['"]$/g, '').toLowerCase();
      if (unquoted === 'noto sans') hasLatin = true;
      if (!inserted && GENERIC[unquoted]) {
        for (var k = 0; k < INJECTED_HEAD.length; k++) out.push(INJECTED_HEAD[k]);
        inserted = true;
      }
      out.push(raw);
    }
    if (!inserted) {
      for (var k2 = 0; k2 < INJECTED_HEAD.length; k2++) out.push(INJECTED_HEAD[k2]);
    }
    if (!hasLatin) out.push(LATIN);
    return out.join(', ');
  }
  function apply(node) {
    var cs = getComputedStyle(node);
    var stack = cs.fontFamily || '';
    if (stack.indexOf('ONEX Rupee') === -1) {
      node.style.fontFamily = insertFallbacks(stack);
    }
    if (!node.getAttribute('dir')) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var child = node.childNodes[i];
        if (child.nodeType === 3 && RTL_RE.test(child.nodeValue || '')) {
          node.style.unicodeBidi = 'plaintext';
          if (cs.direction !== 'rtl') node.setAttribute('dir', 'auto');
          break;
        }
      }
    }
  }
  function applyTree(root) {
    if (root.tagName === 'SCRIPT' || root.tagName === 'STYLE') return;
    apply(root);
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
}

export function needsFontFallback(html: string): boolean {
  return MULTISCRIPT_OR_RUPEE_RE.test(html);
}

export function needsDevanagariFallback(html: string): boolean {
  return needsFontFallback(html);
}
