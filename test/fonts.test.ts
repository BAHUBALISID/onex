/**
 * Font engine tests: real font parsing, coverage, fallback, inspection.
 */
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { FontManager, parseFont } from '../src/fonts/index.js';

const FIXTURES = new URL('./fixtures/fonts/', import.meta.url);
const NOTO_DEVA = new URL('NotoSansDevanagari-Regular.ttf', FIXTURES).pathname;
const NOTO_ARABIC = new URL('NotoSansArabic-Regular.ttf', FIXTURES).pathname;
const NOTO_TAMIL = new URL('NotoSansTamil-Regular.ttf', FIXTURES).pathname;
// Noto Color Emoji lives in different directories per distro/image.
const EMOJI_CANDIDATES = [
  '/usr/share/fonts/truetype/emoji/NotoColorEmoji.ttf',
  '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf',
  '/usr/share/fonts/truetype/noto-emoji/NotoColorEmoji.ttf',
];
const SYSTEM_EMOJI = EMOJI_CANDIDATES.find((p) => existsSync(p));
const SYSTEM_SANS = '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf';

describe('font parser', () => {
  it('parses a real Noto Devanagari font', async () => {
    const buf = await readFile(NOTO_DEVA);
    const info = parseFont(buf, NOTO_DEVA);
    expect(info.family).toBe('Noto Sans Devanagari');
    expect(info.subfamily).toBe('Regular');
    expect(info.unitsPerEm).toBeGreaterThan(500);
    expect(info.glyphCount).toBeGreaterThan(100);
    expect(info.weight).toBe(400);
    const cps = new Set(info.cmap.map((e) => e.unicode));
    expect(cps.has('क'.codePointAt(0)!)).toBe(true);
    expect(cps.has('ा'.codePointAt(0)!)).toBe(true);
    expect(cps.has('९'.codePointAt(0)!)).toBe(true);
  });

  it('parses Arabic with joining letters', async () => {
    const buf = await readFile(NOTO_ARABIC);
    const info = parseFont(buf, NOTO_ARABIC);
    expect(info.family).toBe('Noto Sans Arabic');
    const cps = new Set(info.cmap.map((e) => e.unicode));
    for (const ch of ['م', 'ر', 'ح', 'ب', 'ا']) {
      expect(cps.has(ch.codePointAt(0)!), ch).toBe(true);
    }
  });

  it('detects color emoji tables (CBDT/CBLC)', async ({ skip }) => {
    // System font availability differs per image; skip where absent.
    if (!SYSTEM_EMOJI) skip('Noto Color Emoji not installed on this system');
    const buf = await readFile(SYSTEM_EMOJI);
    const info = parseFont(buf, SYSTEM_EMOJI);
    expect(info.family).toBe('Noto Color Emoji');
    expect(info.colorTables).toContain('CBDT');
    expect(info.colorTables).toContain('CBLC');
    const cps = new Set(info.cmap.map((e) => e.unicode));
    expect(cps.has('😀'.codePointAt(0)!)).toBe(true);
  });

  it('rejects non-font buffers', () => {
    expect(() => parseFont(Buffer.from('not a font at all'), 'x')).toThrow();
  });
});

describe('FontManager', () => {
  it('registers, lists, unregisters fonts', async () => {
    const fm = new FontManager();
    const reg = await fm.register(NOTO_DEVA);
    expect(reg.family).toBe('Noto Sans Devanagari');
    expect(fm.list()).toHaveLength(1);
    expect(fm.unregister(reg.id)).toBe(true);
    expect(fm.list()).toHaveLength(0);
  });

  it('caches identical files by content hash', async () => {
    const fm = new FontManager();
    const a = await fm.register(NOTO_DEVA, { id: 'one' });
    const b = await fm.register(NOTO_DEVA, { id: 'two' });
    expect(a).toBe(b); // same underlying registration
  });

  it('computes text coverage with missing code points', async () => {
    const fm = new FontManager();
    const reg = await fm.register(NOTO_DEVA);
    const result = fm.coverage(reg.id, 'कख A م');
    // Devanagari covered, Latin A and Arabic م missing
    expect(result.missing).toBe(2);
    expect(result.missingCodePoints).toContain('A'.codePointAt(0)!);
    expect(result.missingCodePoints).toContain('م'.codePointAt(0)!);
  });

  it('builds inspection reports with script coverage', async () => {
    const fm = new FontManager();
    await fm.register(NOTO_DEVA);
    const report = await fm.inspectFontFile(NOTO_DEVA);
    expect(report.supportedScripts.map((s) => s.script)).toContain('Devanagari');
    expect(report.supportedScripts.map((s) => s.script)).not.toContain('Latin');
  });

  it('resolves fallback fonts for missing scripts', async () => {
    const fm = new FontManager();
    const latin = await fm.register(SYSTEM_SANS);
    await fm.register(NOTO_DEVA);
    await fm.register(NOTO_ARABIC);
    fm.setFallback(['Noto Sans Devanagari', 'Noto Sans Arabic']);
    // Latin font lacks Devanagari; the fallback chain covers it
    const missing = fm.coverage(latin.id, 'कख').missingCodePoints;
    const fb = fm.resolveFallback('Liberation Sans', missing);
    expect(fb?.family).toBe('Noto Sans Devanagari');
    // Arabic fallback resolves too
    const missingAr = fm.coverage(latin.id, 'مرحبا').missingCodePoints;
    const fbAr = fm.resolveFallback('Liberation Sans', missingAr);
    expect(fbAr?.family).toBe('Noto Sans Arabic');
    // Tamil registered but not in chain: still resolvable from registry
    await fm.register(NOTO_TAMIL);
    const missingTa = fm.coverage(latin.id, 'கர').missingCodePoints;
    const fbTa = fm.resolveFallback('Liberation Sans', missingTa);
    expect(fbTa?.family).toBe('Noto Sans Tamil');
  });
});
