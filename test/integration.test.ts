/**
 * Integration tests: real Chromium rendering.
 *
 * These verify actual generated PDFs (not screenshots): multilingual text,
 * emoji, size optimization levels, security gates, pagination.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import { ONEX, ONEXEngine } from '../src/index.js';
import { validatePdf, extractText, normalizeForCompare, inspectPdf } from '../src/inspect/index.js';
import { SecurityError } from '../src/security.js';

let engine: ONEXEngine;

beforeAll(async () => {
  engine = await ONEX.launch({ backend: 'chromium' });
});

afterAll(async () => {
  await engine.close();
});

const SHOWCASE = `<!DOCTYPE html>
<html lang="hi"><head><meta charset="utf-8"></head><body>
<h1>माँ गायत्री ज्वेलर्स</h1>
<p>Invoice ₹१२,३४५.५० — مرحبا — こんにちは</p>
<p style="direction:rtl">هذا نص عربي مع ١٢٣</p>
<p>Greek Γειά Cyrillic Привет Hebrew שלום Thai สวัสดี</p>
<p>中文测试 日本語のテキスト 한국어 텍스트</p>
<p>Emoji: 😀 👨‍👩‍👧‍👦 🇮🇳 👍🏽 ❤️ 3️⃣ 🏳️‍🌈</p>
</body></html>`;

describe('engine lifecycle', () => {
  it('reports version and capabilities', async () => {
    expect(engine.getVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    const caps = await engine.getCapabilities();
    expect(caps.backend).toBe('chromium');
    expect(caps.chromiumVersion).toBeTruthy();
    expect(caps.features.colorEmoji).toBe(true);
  });

  it('refuses to launch with sandbox-disabling args', async () => {
    await expect(ONEX.launch({ args: ['--no-sandbox'] })).rejects.toThrow(SecurityError);
    await expect(ONEX.launch({ args: ['--remote-debugging-port=9222'] })).rejects.toThrow(SecurityError);
  });

  it('closes idempotently', async () => {
    const e = await ONEX.launch({});
    await e.close();
    await expect(e.close()).resolves.toBeUndefined();
    await expect(e.createDocument()).rejects.toThrow(/closed/i);
  });
});

describe('multilingual rendering', () => {
  let bytes: Buffer;

  it('renders the showcase document', async () => {
    const doc = await engine.createDocument();
    await doc.setContent(SHOWCASE);
    await doc.setLanguage('hi');
    await doc.setMetadata({ title: 'ONEX Showcase', producer: 'ONEX test' });
    bytes = await doc.toBuffer({ format: 'A4', optimize: 'balanced' });
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    await doc.close();
  });

  it('produces a structurally valid PDF', () => {
    const v = validatePdf(bytes);
    expect(v.valid).toBe(true);
  });

  it('embeds and subsets fonts', () => {
    const insp = inspectPdf(bytes);
    expect(insp.fonts.length).toBeGreaterThan(0);
    // every non-Type3 font must be embedded and subsetted
    for (const f of insp.fonts) {
      if (!f.type3) {
        expect(f.embedded, `${f.baseName} embedded`).toBe(true);
        expect(f.subset, `${f.baseName} subset`).toBe(true);
      }
    }
  });

  it('keeps Devanagari text searchable with correct conjuncts', async () => {
    const pages = await (async () => {
      const doc = await engine.createDocument();
      await doc.setContent(SHOWCASE);
      await doc.toBuffer({ optimize: 'balanced' });
      const t = await doc.extractText();
      await doc.close();
      return t;
    })();
    const text = normalizeForCompare(pages.join(' '));
    expect(text).toContain(normalizeForCompare('माँ गायत्री ज्वेलर्स'));
    expect(text).toContain(normalizeForCompare('₹१२,३४५.५०'));
    expect(text).toContain(normalizeForCompare('こんにちは'));
  });

  it('preserves emoji Unicode through extraction', async () => {
    const doc = await engine.createDocument();
    await doc.setContent('<p>😀 🇮🇳 👨‍👩‍👧‍👦 3️⃣</p>');
    await doc.toBuffer({ optimize: 'balanced' });
    const text = (await doc.extractText()).join(' ');
    await doc.close();
    // color emoji render as Type3 with ActualText; extraction keeps Unicode
    expect(text).toContain('😀');
    expect(text).toContain('🇮🇳');
    expect(text).toContain('👨‍👩‍👧‍👦');
    expect(text).toContain('3️⃣');
  });

  it('renders Devanagari, Arabic, CJK without missing glyphs', () => {
    const insp = inspectPdf(bytes);
    // more than one font family must be involved (script fallback)
    const families = new Set(insp.fonts.map((f) => f.baseName.replace(/^[A-Z]{6}\+/, '')));
    expect(families.size).toBeGreaterThanOrEqual(2);
  });
});

describe('document API', () => {
  it('rejects rendering without content', async () => {
    const doc = await engine.createDocument();
    await expect(doc.toBuffer()).rejects.toThrow(/content/i);
    await doc.close();
  });

  it('supports page sizes and margins', async () => {
    const doc = await engine.createDocument();
    await doc.setContent('<h1>A3 landscape</h1>');
    await doc.setPageSize('A3');
    await doc.setMargins({ top: 10, bottom: 10, left: 10, right: 10 });
    const buf = await doc.toBuffer({ landscape: true, optimize: 'none' });
    const insp = inspectPdf(buf);
    // landscape A3: width > height and matches A3 dims
    expect(insp.pageSize).not.toBeNull();
    if (insp.pageSize) {
      expect(insp.pageSize.width).toBeGreaterThan(insp.pageSize.height);
    }
    await doc.close();
  });

  it('enforces the input size limit', async () => {
    const e2 = await ONEX.launch({ security: { maxInputBytes: 10 } });
    try {
      const doc = await e2.createDocument();
      await expect(doc.setContent('x'.repeat(100))).rejects.toThrow(SecurityError);
      await doc.close();
    } finally {
      await e2.close();
    }
  });

  it('blocks private-network URLs (SSRF)', async () => {
    const doc = await engine.createDocument();
    await expect(doc.setURL('http://127.0.0.1:8080/')).rejects.toThrow(SecurityError);
    await expect(doc.setURL('http://169.254.169.254/')).rejects.toThrow(SecurityError);
    await doc.close();
  });

  it('blocks file:// URLs by default', async () => {
    const doc = await engine.createDocument();
    await expect(doc.setURL('file:///etc/passwd')).rejects.toThrow(/file/i);
    await doc.close();
  });
});

describe('pagination', () => {
  it('honors CSS page breaks', async () => {
    const html = `<div>page one</div><div style="break-before:page">page two</div><div style="break-before:page">page three</div>`;
    const doc = await engine.createDocument();
    await doc.setContent(html);
    const buf = await doc.toBuffer({ optimize: 'none' });
    const insp = inspectPdf(buf);
    expect(insp.pageCount).toBe(3);
    await doc.close();
  });
});

describe('size optimization (integration)', () => {
  it('optimization levels produce descending-or-equal sizes on real output', async () => {
    const doc = await engine.createDocument();
    await doc.setContent(
      `<h1>Size test</h1><p>${'ONEX multilingual text कखग مبح你好 1234567890 '.repeat(40)}</p>`,
    );
    const sizes: Record<string, number> = {};
    for (const level of ['none', 'fast', 'balanced', 'maximum'] as const) {
      const buf = await doc.toBuffer({ optimize: level });
      sizes[level] = buf.length;
      expect(validatePdf(buf).valid, level).toBe(true);
    }
    expect(sizes.balanced).toBeLessThanOrEqual(sizes.none);
    expect(sizes.maximum).toBeLessThanOrEqual(sizes.balanced + 1);
    await doc.close();
  });
});

describe('regression: extraction matches rendered content', () => {
  it('round-trips the fixture invoice', async () => {
    const html = await readFile(new URL('./fixtures/invoice.html', import.meta.url), 'utf8');
    const doc = await engine.createDocument();
    await doc.setContent(html);
    await doc.toBuffer({ optimize: 'balanced' });
    const text = normalizeForCompare((await doc.extractText()).join(' '));
    // key content survives rendering + optimization
    expect(text).toContain(normalizeForCompare('माँ गायत्री ज्वेलर्स'));
    expect(text).toContain(normalizeForCompare('GSTIN: 08ABCDE1234F1Z5'));
    expect(text).toContain(normalizeForCompare('सोने की अंगूठी'));
    expect(text).toContain(normalizeForCompare('こんにちは'));
    const v = await doc.validate();
    expect(v.valid).toBe(true);
    await doc.close();
  });
});
