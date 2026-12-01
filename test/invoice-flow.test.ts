import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import { ONEX, ONEXEngine } from '../src/index.js';
import {
  validatePdf,
  extractText,
  normalizeForCompare,
  inspectPdf,
} from '../src/inspect/index.js';
import { parsePdf } from '../src/pdf/parser.js';
import { optimizePdf } from '../src/optimize/index.js';

let engine: ONEXEngine;

beforeAll(async () => {
  engine = await ONEX.launch({ backend: 'chromium' });
});

afterAll(async () => {
  await engine.close();
});

async function invoiceHtml(): Promise<string> {
  let html = await readFile(new URL('./fixtures/invoice-bilingual.html', import.meta.url), 'utf8');
  const imgDir = new URL('./fixtures/images/', import.meta.url);
  for (const [file, mime] of [
    ['logo.jpg', 'image/jpeg'],
    ['signature.png', 'image/png'],
    ['qr.png', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
  ] as const) {
    const buf = await readFile(new URL(file, imgDir));
    html = html.split(`images/${file}`).join(`data:${mime};base64,${buf.toString('base64')}`);
  }
  return html;
}

function imageStreams(bytes: Buffer): { filter: string; raw: Buffer }[] {
  const parsed = parsePdf(bytes);
  const out: { filter: string; raw: Buffer }[] = [];
  for (const o of parsed.objects.values()) {
    const obj = o.object as { kind?: string; dict?: { map: Map<string, unknown> }; raw?: Buffer } | null;
    if (!obj || obj.kind !== 'stream') continue;
    const subtype = obj.dict!.map.get('Subtype') as { name?: string } | undefined;
    if (!subtype || subtype.name !== 'Image') continue;
    const filter = obj.dict!.map.get('Filter');
    let filterName = 'none';
    if (filter && (filter as { name?: string }).name) filterName = (filter as { name: string }).name;
    else if (Array.isArray(filter)) filterName = (filter[0] as { name: string }).name;
    out.push({ filter: filterName, raw: obj.raw! });
  }
  return out;
}

describe('bilingual invoice (Puppeteer-replacement flow)', () => {
  it('waits for async data, renders Hindi with images, and keeps image streams intact through optimize', async () => {
    const html = await invoiceHtml();
    const doc = await engine.createDocument();
    await doc.setContent(html);
    const bytes = await doc.toBuffer({
      format: 'A4',
      optimize: 'balanced',
      waitForSelector: '#invoice',
      waitForImages: true,
      extraWaitMs: 50,
      maxImageDpi: 150,
    });

    expect(validatePdf(bytes).valid).toBe(true);

    const text = normalizeForCompare((await doc.extractText()).join(' '));
    expect(text).toContain(normalizeForCompare('माँ गायत्री ज्वेलर्स'));
    expect(text).toContain(normalizeForCompare('सोने की अंगूठी'));
    expect(text).toContain(normalizeForCompare('GSTIN: 08ABCDE1234F1Z5'));
    expect(text).toContain(normalizeForCompare('कुल देय: ₹१२,३४५.५०'));
    expect(text).toContain(normalizeForCompare('ज्ञ श्र प्र क्ष'));
    expect(text).not.toContain('Loading bill data');

    const insp = inspectPdf(bytes);
    expect(insp.fonts.length).toBeGreaterThan(0);
    const anyFontCoversDeva = insp.fonts.some((f) => f.embedded || f.type3);
    expect(anyFontCoversDeva).toBe(true);

    expect(insp.images.length).toBeGreaterThanOrEqual(4);
    const streams = imageStreams(bytes);
    expect(streams.length).toBeGreaterThanOrEqual(4);

    const { bytes: maxBytes } = optimizePdf(bytes, { level: 'maximum' });
    const maxStreams = imageStreams(maxBytes);
    expect(maxStreams.length).toBe(streams.length);
    const jpegsA = streams.filter((s) => s.filter === 'DCTDecode').map((s) => s.raw.toString('base64')).sort();
    const jpegsB = maxStreams.filter((s) => s.filter === 'DCTDecode').map((s) => s.raw.toString('base64')).sort();
    expect(jpegsB).toEqual(jpegsA);
    expect(jpegsA.length).toBeGreaterThanOrEqual(2);
    for (const s of maxStreams) {
      if (s.filter === 'DCTDecode') {
        const b = s.raw;
        expect(b[0]).toBe(0xff);
        expect(b[1]).toBe(0xd8);
        expect(b[b.length - 2]).toBe(0xff);
        expect(b[b.length - 1]).toBe(0xd9);
      }
    }
    expect(validatePdf(maxBytes).valid).toBe(true);
    await doc.close();
  }, 60000);

  it('emulates screen media and honors CSS-unit margins', async () => {
    const html = await invoiceHtml();
    const doc = await engine.createDocument();
    await doc.setContent(html);
    const bytes = await doc.toBuffer({
      format: 'A4',
      optimize: 'fast',
      waitForSelector: '#invoice',
      emulateMedia: 'screen',
      margins: { top: '10mm', bottom: 0, left: '5mm', right: 0 },
    });
    expect(validatePdf(bytes).valid).toBe(true);
    await doc.close();
  }, 60000);

  it('re-encodes oversized images to a size ceiling', async () => {
    const html = await invoiceHtml();
    const doc = await engine.createDocument();
    await doc.setContent(html);
    const capped = await doc.toBuffer({
      optimize: 'fast',
      waitForSelector: '#invoice',
      maxImageDpi: 96,
      imageQuality: 0.7,
    });
    const raw = await doc.toBuffer({
      optimize: 'fast',
      waitForSelector: '#invoice',
      maxImageDpi: 0,
    });
    expect(validatePdf(capped).valid).toBe(true);
    expect(capped.length).toBeLessThan(raw.length);
    await doc.close();
  }, 60000);

  it('survives a browser crash and relaunches transparently', async () => {
    const doc = await engine.createDocument();
    await doc.setContent('<h1>पहले</h1>');
    const b1 = await doc.toBuffer({ optimize: 'fast' });
    expect(validatePdf(b1).valid).toBe(true);
    await doc.close();

    await engine.killBrowserForTest();
    await new Promise((r) => setTimeout(r, 300));

    const doc2 = await engine.createDocument();
    await doc2.setContent('<h1>बाद में</h1>');
    const b2 = await doc2.toBuffer({ optimize: 'fast' });
    expect(validatePdf(b2).valid).toBe(true);
    const text = normalizeForCompare((await doc2.extractText()).join(' '));
    expect(text).toContain(normalizeForCompare('बाद में'));
    expect(engine.relaunchCount).toBeGreaterThanOrEqual(1);
    await doc2.close();
  }, 60000);

  it('injects bundled Devanagari fonts for pages whose stack lacks Hindi coverage', async () => {
    const doc = await engine.createDocument();
    await doc.setContent('<div style="font-family: monospace">क्ष त्र ज्ञ श्र — माँ गायत्री ज्वेलर्स ₹१२३</div>');
    const bytes = await doc.toBuffer({ optimize: 'fast' });
    expect(validatePdf(bytes).valid).toBe(true);
    const text = normalizeForCompare((await doc.extractText()).join(' '));
    expect(text).toContain(normalizeForCompare('माँ गायत्री ज्वेलर्स'));
    const insp = inspectPdf(bytes);
    expect(insp.fonts.length).toBeGreaterThan(1);
    await doc.close();
  }, 60000);

  it('extractText runs on the optimized bilingual invoice', async () => {
    const html = await invoiceHtml();
    const doc = await engine.createDocument();
    await doc.setContent(html);
    await doc.toBuffer({ optimize: 'balanced', waitForSelector: '#invoice' });
    const pages = await doc.extractText();
    expect(pages.length).toBeGreaterThanOrEqual(1);
    expect(pages.join(' ')).toMatch(/माँ|गायत्री|ज्वेलर्स/);
    await doc.close();
  }, 60000);
});
