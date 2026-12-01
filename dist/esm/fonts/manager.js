import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parseFont } from "./parser.js";
import { detectScript } from "../unicode/scripts.js";
import { parseFont as parseFont2, FontParseError } from "./parser.js";
function hasCodePoint(sorted, cp) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const v = sorted[mid];
    if (v === cp) return true;
    if (v < cp) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}
const SCRIPT_SAMPLES = [
  ["Latin", [65, 97, 233, 257]],
  ["Greek", [945, 916]],
  ["Cyrillic", [1072, 1040]],
  ["Hebrew", [1488, 1504]],
  ["Arabic", [1575, 1604, 1605]],
  ["Devanagari", [2325, 2352, 2350, 2406]],
  ["Bengali", [2453, 2480, 2446]],
  ["Gurmukhi", [2581, 2608]],
  ["Gujarati", [2693, 2728]],
  ["Oriya", [2837, 2864]],
  ["Tamil", [2965, 2986]],
  ["Telugu", [3093, 3120]],
  ["Kannada", [3221, 3248]],
  ["Malayalam", [3349, 3376]],
  ["Sinhala", [3482, 3520]],
  ["Thai", [3585, 3634]],
  ["Lao", [3749, 3773]],
  ["Tibetan", [3904, 3942]],
  ["Myanmar", [4096, 4124]],
  ["Georgian", [4304, 4304]],
  ["Armenian", [1377, 1329]],
  ["Ethiopic", [4608, 4864]],
  ["Khmer", [6016, 6098]],
  ["Mongolian", [6176, 6178]],
  ["Hiragana", [12354, 12356]],
  ["Katakana", [12450, 12452]],
  ["Bopomofo", [12549, 12551]],
  ["Han", [20013, 25991, 23383]],
  ["Hangul", [44032, 54620]],
  ["Thaana", [1926, 1926]],
  ["Yi", [40960, 40960]],
  ["Tifinagh", [11568, 11568]],
  ["Vai", [42240, 42240]],
  ["Cherokee", [5091, 5091]],
  ["Canadian_Aboriginal", [5121, 5121]],
  ["Syriac", [1808, 1810]],
  ["Nko", [1994, 1994]]
];
class FontManager {
  fonts = /* @__PURE__ */ new Map();
  byFamily = /* @__PURE__ */ new Map();
  fallback = [];
  cache = /* @__PURE__ */ new Map();
  buffers = /* @__PURE__ */ new Map();
  /** Register a font from a file path or Buffer. */
  async register(input, opts) {
    let buf;
    let source;
    if (typeof input === "string") {
      const abs = isAbsolute(input) ? input : resolve(input);
      buf = await readFile(abs);
      source = abs;
    } else {
      buf = input;
      source = opts?.family ?? "buffer";
    }
    const hash = createHash("sha256").update(buf).digest("hex");
    const cached = this.cache.get(hash);
    if (cached) return cached;
    const info = parseFont(buf, source);
    const id = opts?.id ?? `${info.family} ${info.subfamily}`.trim();
    const codePoints = new Uint32Array(info.cmap.map((e) => e.unicode).sort((a, b) => a - b));
    const scriptCoverage = /* @__PURE__ */ new Map();
    for (const [script, samples] of SCRIPT_SAMPLES) {
      let covered = 0;
      for (const cp of samples) if (hasCodePoint(codePoints, cp)) covered++;
      scriptCoverage.set(script, { covered, total: samples.length });
    }
    const reg = {
      id,
      family: opts?.family ?? info.family,
      subfamily: info.subfamily,
      postScriptName: info.postScriptName,
      fullName: info.fullName,
      source,
      format: info.format,
      weight: info.weight,
      italic: info.italic,
      colorTables: info.colorTables,
      codePoints,
      scriptCoverage,
      info
    };
    this.fonts.set(id, reg);
    const famKey = reg.family.toLowerCase();
    const list = this.byFamily.get(famKey) ?? [];
    list.push(reg);
    this.byFamily.set(famKey, list);
    this.cache.set(hash, reg);
    return reg;
  }
  /** Remove a font by id. Returns true when it was present. */
  unregister(id) {
    const reg = this.fonts.get(id);
    if (!reg) return false;
    this.fonts.delete(id);
    const famKey = reg.family.toLowerCase();
    const list = this.byFamily.get(famKey);
    if (list) {
      const idx = list.indexOf(reg);
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) this.byFamily.delete(famKey);
    }
    return true;
  }
  /** All registered fonts. */
  list() {
    return [...this.fonts.values()];
  }
  /** Raw font file bytes for a registered font id (for @font-face injection). */
  fontBytes(id) {
    const reg = this.fonts.get(id);
    if (!reg) return void 0;
    if (!this.buffers) this.buffers = /* @__PURE__ */ new Map();
    const cached = this.buffers.get(id);
    if (cached) return cached;
    try {
      const buf = readFileSync(reg.source);
      this.buffers.set(id, buf);
      return buf;
    } catch {
      return void 0;
    }
  }
  /** Look up a registered font by id. */
  get(id) {
    return this.fonts.get(id);
  }
  /** Find fonts whose family name matches (case-insensitive, substring). */
  findByFamily(family) {
    const key = family.toLowerCase();
    return this.list().filter((f) => f.family.toLowerCase().includes(key));
  }
  /** Configure fallback priority (ordered family names). */
  setFallback(families) {
    this.fallback = [...families];
  }
  /** Current fallback chain. */
  getFallback() {
    return [...this.fallback];
  }
  /**
   * Compute per-script coverage of a font against a text sample.
   */
  coverage(fontId, text) {
    const reg = this.fonts.get(fontId);
    if (!reg) throw new Error(`Font not registered: ${fontId}`);
    let covered = 0;
    const missing = /* @__PURE__ */ new Set();
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (hasCodePoint(reg.codePoints, cp)) covered++;
      else missing.add(cp);
    }
    return { covered, missing: missing.size, missingCodePoints: [...missing].sort((a, b) => a - b) };
  }
  /**
   * Build a coverage report for one registered font.
   */
  report(fontId) {
    const reg = this.fonts.get(fontId);
    if (!reg) throw new Error(`Font not registered: ${fontId}`);
    const supportedScripts = [...reg.scriptCoverage.entries()].filter(([, v]) => v.covered > 0).map(([script, v]) => ({
      script,
      name: script,
      coverage: v.covered / v.total
    }));
    return {
      fontId,
      family: reg.family,
      totalGlyphs: reg.info.glyphCount,
      coveredCodePoints: reg.codePoints.length,
      supportedScripts,
      colorSupport: reg.colorTables
    };
  }
  /**
   * Resolve the fallback font for a script that the primary font cannot cover.
   * Tries the user's fallback chain (by family), then any registered font
   * whose cmap covers the missing code points.
   */
  resolveFallback(primaryFamily, missingCps) {
    if (missingCps.length === 0) return null;
    for (const fam of this.fallback) {
      const candidates = this.byFamily.get(fam.toLowerCase()) ?? this.findByFamily(fam);
      let covered = 0;
      for (const cp of missingCps) if (candidates.some((c) => hasCodePoint(c.codePoints, cp))) covered++;
      if (covered === missingCps.length) return { family: fam, coveredBy: covered };
    }
    for (const reg of this.fonts.values()) {
      let covered = 0;
      for (const cp of missingCps) if (hasCodePoint(reg.codePoints, cp)) covered++;
      if (covered === missingCps.length) return { family: reg.family, coveredBy: covered };
    }
    return null;
  }
  /**
   * Inspect a font file without registering it (the `ONEX.inspectFont` API).
   */
  async inspectFontFile(pathOrBuffer) {
    const reg = await this.register(pathOrBuffer);
    return this.buildInspectionReport(reg);
  }
  buildInspectionReport(reg) {
    const report = this.report(reg.id);
    return {
      ...report,
      supportedScripts: report.supportedScripts.map((s) => ({ ...s, name: s.script })),
      subfamily: reg.subfamily,
      postScriptName: reg.postScriptName,
      fullName: reg.fullName,
      format: reg.format,
      weight: reg.weight,
      italic: reg.italic,
      fixedPitch: reg.info.fixedPitch,
      unitsPerEm: reg.info.unitsPerEm,
      source: reg.source,
      tables: reg.info.tables.map((t) => t.tag)
    };
  }
}
export {
  FontManager,
  FontParseError,
  parseFont2 as parseFont
};
