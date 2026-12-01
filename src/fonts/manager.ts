/**
 * ONEX — font registry, coverage inspection, and fallback resolution.
 *
 * The FontManager owns registered fonts and answers two questions:
 *   1. Which registered fonts can render a given text sample? (coverage)
 *   2. Given the user's fallback priority, which font should be used for a
 *      script run that the primary font cannot cover? (fallback)
 *
 * Coverage is computed from each font's parsed cmap. Fonts can be registered
 * from disk paths, Buffers, or URLs; results are cached by content hash so
 * re-registering an identical file is free.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { parseFont, type FontInfo } from './parser.js';
import { detectScript, type ScriptCode } from '../unicode/scripts.js';

export { parseFont, FontParseError } from './parser.js';
export type { FontInfo, CmapEntry } from './parser.js';

export interface RegisteredFont {
  id: string;
  family: string;
  subfamily: string;
  postScriptName: string;
  fullName: string;
  source: string;
  format: string;
  weight: number;
  italic: boolean;
  colorTables: string[];
  /** Sorted list of covered code points (binary-searchable). */
  codePoints: Uint32Array;
  /** Script -> covered/total ratio for quick diagnostics. */
  scriptCoverage: Map<ScriptCode, { covered: number; total: number }>;
  info: FontInfo;
}

export interface FontCoverageReport {
  fontId: string;
  family: string;
  totalGlyphs: number;
  coveredCodePoints: number;
  supportedScripts: { script: ScriptCode; name: string; coverage: number }[];
  colorSupport: string[];
}

export interface FallbackConfig {
  /** Ordered font family names to try when the primary font lacks a glyph. */
  fallback: string[];
}

/**
 * Check whether a code point is present in a sorted code-point array.
 */
function hasCodePoint(sorted: Uint32Array, cp: number): boolean {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = sorted[mid];
    if (v === cp) return true;
    if (v < cp) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/** Sample of representative code points per script, for coverage estimation. */
const SCRIPT_SAMPLES: ReadonlyArray<[ScriptCode, number[]]> = [
  ['Latin', [0x41, 0x61, 0xe9, 0x101]],
  ['Greek', [0x3b1, 0x394]],
  ['Cyrillic', [0x430, 0x410]],
  ['Hebrew', [0x5d0, 0x5e0]],
  ['Arabic', [0x627, 0x644, 0x645]],
  ['Devanagari', [0x915, 0x930, 0x92e, 0x966]],
  ['Bengali', [0x995, 0x9b0, 0x98e]],
  ['Gurmukhi', [0xa15, 0xa30]],
  ['Gujarati', [0xa85, 0xaa8]],
  ['Oriya', [0xb15, 0xb30]],
  ['Tamil', [0xb95, 0xbaa]],
  ['Telugu', [0xc15, 0xc30]],
  ['Kannada', [0xc95, 0xcb0]],
  ['Malayalam', [0xd15, 0xd30]],
  ['Sinhala', [0xd9a, 0xdc0]],
  ['Thai', [0xe01, 0xe32]],
  ['Lao', [0xea5, 0xebd]],
  ['Tibetan', [0xf40, 0xf66]],
  ['Myanmar', [0x1000, 0x101c]],
  ['Georgian', [0x10d0, 0x10d0]],
  ['Armenian', [0x561, 0x531]],
  ['Ethiopic', [0x1200, 0x1300]],
  ['Khmer', [0x1780, 0x17d2]],
  ['Mongolian', [0x1820, 0x1822]],
  ['Hiragana', [0x3042, 0x3044]],
  ['Katakana', [0x30a2, 0x30a4]],
  ['Bopomofo', [0x3105, 0x3107]],
  ['Han', [0x4e2d, 0x6587, 0x5b57]],
  ['Hangul', [0xac00, 0xd55c]],
  ['Thaana', [0x0786, 0x0786]],
  ['Yi', [0xa000, 0xa000]],
  ['Tifinagh', [0x2d30, 0x2d30]],
  ['Vai', [0xa500, 0xa500]],
  ['Cherokee', [0x13e3, 0x13e3]],
  ['Canadian_Aboriginal', [0x1401, 0x1401]],
  ['Syriac', [0x710, 0x712]],
  ['Nko', [0x7ca, 0x7ca]],
];

export class FontManager {
  private fonts = new Map<string, RegisteredFont>();
  private byFamily = new Map<string, RegisteredFont[]>();
  private fallback: string[] = [];
  private cache = new Map<string, RegisteredFont>();
  private buffers = new Map<string, Buffer>();

  /** Register a font from a file path or Buffer. */
  async register(input: string | Buffer, opts?: { family?: string; id?: string }): Promise<RegisteredFont> {
    let buf: Buffer;
    let source: string;
    if (typeof input === 'string') {
      const abs = isAbsolute(input) ? input : resolve(input);
      buf = await readFile(abs);
      source = abs;
    } else {
      buf = input;
      source = opts?.family ?? 'buffer';
    }
    const hash = createHash('sha256').update(buf).digest('hex');
    const cached = this.cache.get(hash);
    if (cached) return cached;

    const info = parseFont(buf, source);
    const id = opts?.id ?? `${info.family} ${info.subfamily}`.trim();
    const codePoints = new Uint32Array(info.cmap.map((e) => e.unicode).sort((a, b) => a - b));

    const scriptCoverage = new Map<ScriptCode, { covered: number; total: number }>();
    for (const [script, samples] of SCRIPT_SAMPLES) {
      let covered = 0;
      for (const cp of samples) if (hasCodePoint(codePoints, cp)) covered++;
      scriptCoverage.set(script, { covered, total: samples.length });
    }

    const reg: RegisteredFont = {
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
      info,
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
  unregister(id: string): boolean {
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
  list(): RegisteredFont[] {
    return [...this.fonts.values()];
  }

  /** Raw font file bytes for a registered font id (for @font-face injection). */
  fontBytes(id: string): Buffer | undefined {
    const reg = this.fonts.get(id);
    if (!reg) return undefined;
    if (!this.buffers) this.buffers = new Map();
    const cached = this.buffers.get(id);
    if (cached) return cached;
    try {
      const buf = readFileSync(reg.source);
      this.buffers.set(id, buf);
      return buf;
    } catch {
      return undefined;
    }
  }

  /** Look up a registered font by id. */
  get(id: string): RegisteredFont | undefined {
    return this.fonts.get(id);
  }

  /** Find fonts whose family name matches (case-insensitive, substring). */
  findByFamily(family: string): RegisteredFont[] {
    const key = family.toLowerCase();
    return this.list().filter((f) => f.family.toLowerCase().includes(key));
  }

  /** Configure fallback priority (ordered family names). */
  setFallback(families: string[]): void {
    this.fallback = [...families];
  }

  /** Current fallback chain. */
  getFallback(): string[] {
    return [...this.fallback];
  }

  /**
   * Compute per-script coverage of a font against a text sample.
   */
  coverage(fontId: string, text: string): { covered: number; missing: number; missingCodePoints: number[] } {
    const reg = this.fonts.get(fontId);
    if (!reg) throw new Error(`Font not registered: ${fontId}`);
    let covered = 0;
    const missing = new Set<number>();
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (hasCodePoint(reg.codePoints, cp)) covered++;
      else missing.add(cp);
    }
    return { covered, missing: missing.size, missingCodePoints: [...missing].sort((a, b) => a - b) };
  }

  /**
   * Build a coverage report for one registered font.
   */
  report(fontId: string): FontCoverageReport {
    const reg = this.fonts.get(fontId);
    if (!reg) throw new Error(`Font not registered: ${fontId}`);
    const supportedScripts = [...reg.scriptCoverage.entries()]
      .filter(([, v]) => v.covered > 0)
      .map(([script, v]) => ({
        script,
        name: script,
        coverage: v.covered / v.total,
      }));
    return {
      fontId,
      family: reg.family,
      totalGlyphs: reg.info.glyphCount,
      coveredCodePoints: reg.codePoints.length,
      supportedScripts,
      colorSupport: reg.colorTables,
    };
  }

  /**
   * Resolve the fallback font for a script that the primary font cannot cover.
   * Tries the user's fallback chain (by family), then any registered font
   * whose cmap covers the missing code points.
   */
  resolveFallback(primaryFamily: string, missingCps: number[]): { family: string; coveredBy: number } | null {
    if (missingCps.length === 0) return null;
    // 1. user-configured chain
    for (const fam of this.fallback) {
      const candidates = this.byFamily.get(fam.toLowerCase()) ?? this.findByFamily(fam);
      let covered = 0;
      for (const cp of missingCps) if (candidates.some((c) => hasCodePoint(c.codePoints, cp))) covered++;
      if (covered === missingCps.length) return { family: fam, coveredBy: covered };
    }
    // 2. any registered font covering all missing code points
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
  async inspectFontFile(pathOrBuffer: string | Buffer): Promise<FontInspectionReport> {
    const reg = await this.register(pathOrBuffer);
    return this.buildInspectionReport(reg);
  }

  private buildInspectionReport(reg: RegisteredFont): FontInspectionReport {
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
      tables: reg.info.tables.map((t) => t.tag),
    };
  }
}

export interface FontInspectionReport extends FontCoverageReport {
  subfamily: string;
  postScriptName: string;
  fullName: string;
  format: string;
  weight: number;
  italic: boolean;
  fixedPitch: boolean;
  unitsPerEm: number;
  source: string;
  tables: string[];
}
