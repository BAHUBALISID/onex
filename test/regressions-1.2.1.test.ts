/**
 * ONEX 1.2.1 regressions — the two user-reported invoice bugs:
 *
 *  1. "signature ka PNG pura black ho gaya": the oversized-image re-encode
 *     guessed PNG-vs-JPEG from the URL. A signature scanned as a transparent
 *     PNG whose URL never says "png" (QR services, /uploads/1234, data
 *     re-wrapped URLs) was re-encoded to JPEG — and JPEG has no alpha, so
 *     every transparent pixel turned BLACK. Fix: decide from the actual
 *     pixels (getImageData alpha scan), keep anything with alpha as PNG.
 *
 *  2. "page 2 tukdo me phat gaya": long content paginated at the fixed A4
 *     height. Fix: singlePage:true grows ONE page's height to fit all the
 *     content, so a bill of any length renders as one unbroken page.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import { ONEX, ONEXEngine } from '../src/index.js';
import { validatePdf, inspectPdf } from '../src/inspect/index.js';
import { parsePdf, decodeStream } from '../src/pdf/parser.js';
import { isDict, isName, isRef, isStream, type ParsedPdf, type PdfObject } from '../src/pdf/objects.js';

let engine: ONEXEngine;

beforeAll(async () => {
  engine = await ONEX.launch({ backend: 'chromium' });
});

afterAll(async () => {
  await engine.close();
});

/** Inspect the raw bytes of every image XObject (decoded where possible). */
function imageEntries(bytes: Buffer): {
  filter: string;
  smask: number | null;
  width: number;
  height: number;
  data: Buffer;
}[] {
  const parsed: ParsedPdf = parsePdf(bytes);
  // SMask objects are themselves Image XObjects (grayscale alpha planes);
  // they ARE the transparency, not a second picture — collect their numbers
  // so they can be skipped when counting real images.
  const smaskNums = new Set<number>();
  for (const o of parsed.objects.values()) {
    const obj = o.object;
    if (!isStream(obj)) continue;
    const subtype = obj.dict.map.get('Subtype');
    if (!isName(subtype) || subtype.name !== 'Image') continue;
    const smaskRef = obj.dict.map.get('SMask');
    if (isRef(smaskRef)) smaskNums.add(smaskRef.num);
  }
  const out: { filter: string; smask: number | null; width: number; height: number; data: Buffer }[] = [];
  for (const o of parsed.objects.values()) {
    if (smaskNums.has(o.num)) continue;
    const obj = o.object;
    if (!isStream(obj)) continue;
    const subtype = obj.dict.map.get('Subtype');
    if (!isName(subtype) || subtype.name !== 'Image') continue;
    const filter = obj.dict.map.get('Filter');
    let filterName = 'none';
    if (isName(filter)) filterName = filter.name;
    else if (Array.isArray(filter) && filter.length > 0 && isName(filter[0])) filterName = (filter[0] as { name: string }).name;
    const smaskRef = obj.dict.map.get('SMask');
    const smask = isRef(smaskRef) ? smaskRef.num : null;
    const width = Number(obj.dict.map.get('Width') ?? 0);
    const height = Number(obj.dict.map.get('Height') ?? 0);
    let data = obj.raw;
    try {
      data = decodeStream(obj.raw, obj.dict);
    } catch {
      /* keep raw */
    }
    out.push({ filter: filterName, smask, width, height, data });
  }
  return out;
}

/** Deterministic "stroke-like" transparent PNG made without a canvas lib. */
function makeTransparentPng(width: number, height: number): Buffer {
  // Minimal PNG writer: RGBA, filter 0 per row, zlib via node's zlib.
  const zlib = require$zlib();
  const bytes = Buffer.alloc((width * 4 + 1) * height);
  let off = 0;
  for (let y = 0; y < height; y++) {
    bytes[off++] = 0; // filter type 0
    for (let x = 0; x < width; x++) {
      // Signature-like: dark blue ink strokes on transparency. A diagonal
      // band plus a horizontal tail, everything else fully transparent.
      const inStroke =
        Math.abs(x - y * (width / height) - width / 2) < width / 8 ||
        (y > height * 0.7 && x > width * 0.2 && x < width * 0.8);
      const alpha = inStroke ? 255 : 0;
      bytes[off++] = 10; // R
      bytes[off++] = 20; // G
      bytes[off++] = 90; // B
      bytes[off++] = alpha;
    }
  }
  const idat = zlib.deflateSync(bytes);
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crcTable: number[] = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    let crc = 0xffffffff;
    for (const b of body) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc);
    return Buffer.concat([len, body, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// vitest runs ESM; pull zlib in once, lazily.
import { deflateSync } from 'node:zlib';
function require$zlib(): { deflateSync: typeof deflateSync } {
  return { deflateSync };
}

describe('1.2.1 regressions', () => {
  it(
    'keeps a transparent oversized signature PNG as PNG+SMask (no black box)',
    async () => {
      // Displayed at 110px wide, a 1600px-wide image is ~10x over the
      // 200 DPI ceiling -> the re-encode path MUST trigger.
      const png = makeTransparentPng(1600, 600);
      const b64 = png.toString('base64');
      const html = `<!DOCTYPE html><html><head><style>
        body { margin:0; font-family: sans-serif; }
        .sig { width: 110px; height: 41px; }
      </style></head><body>
        <p>Signature below must stay transparent (no black box):</p>
        <img class="sig" src="data:image/png;base64,${b64}">
      </body></html>`;
      const doc = await engine.createDocument();
      await doc.setContent(html);
      const bytes = await doc.toBuffer({ optimize: 'fast' });
      expect(validatePdf(bytes).valid).toBe(true);
      const entries = imageEntries(bytes);
      expect(entries.length).toBe(1);
      const img = entries[0];
      // The transparency must survive: PNG (FlateDecode) + a real SMask, or
      // an image explicitly marked as having alpha. JPEG (DCTDecode) here
      // would be the black-box bug.
      expect(img.filter).not.toBe('DCTDecode');
      expect(img.smask).not.toBeNull();
      // SMask object must itself exist in the PDF.
      if (img.smask !== null) {
        const parsed = parsePdf(bytes);
        expect(parsed.objects.get(img.smask)).toBeDefined();
        const smaskObj = parsed.objects.get(img.smask)!.object;
        expect(isStream(smaskObj)).toBe(true);
      }
      await doc.close();
    },
    60000,
  );

  it(
    'still re-encodes oversized OPAQUE images to JPEG (shrink path intact)',
    async () => {
      const jpeg = await readFile(new URL('./fixtures/images/photo.jpg', import.meta.url));
      const b64 = jpeg.toString('base64');
      const html = `<!DOCTYPE html><html><head><style>
        body { margin:0; font-family: sans-serif; }
        .ph { width: 200px; height: 133px; }
      </style></head><body>
        <img class="ph" src="data:image/jpeg;base64,${b64}">
      </body></html>`;
      const doc = await engine.createDocument();
      await doc.setContent(html);
      const bytes = await doc.toBuffer({ optimize: 'fast' });
      expect(validatePdf(bytes).valid).toBe(true);
      const entries = imageEntries(bytes);
      expect(entries.length).toBe(1);
      expect(entries[0].filter).toBe('DCTDecode');
      await doc.close();
    },
    60000,
  );

  it(
    'singlePage renders a very long bill as exactly ONE page',
    async () => {
      // ~40 tall rows: at A4 842pt, this spans 4-5 paginated pages.
      const rows = Array.from({ length: 40 }, (_, i) => `<li>Item ${i + 1} — सोने की अंगूठी विवरण ₹${(i + 1) * 100}</li>`).join('\n');
      const html = `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><style>
        body { margin: 0; font-family: sans-serif; font-size: 14px; }
        li { height: 60px; border-bottom: 1px solid #ccc; list-style: none; padding: 8px; }
      </style></head><body>
        <h1>बड़ा बिल — single page test</h1>
        <ul>${rows}</ul>
      </body></html>`;
      const doc = await engine.createDocument();
      await doc.setContent(html);

      // Paginated: must overflow to multiple pages...
      const paginated = await doc.toBuffer({ optimize: 'fast' });
      const paginatedInfo = inspectPdf(paginated);
      expect(paginatedInfo.pageCount).toBeGreaterThan(1);

      // ...singlePage: exactly one page, tall enough to hold everything.
      const single = await doc.toBuffer({ optimize: 'fast', singlePage: true });
      expect(validatePdf(single).valid).toBe(true);
      const info = inspectPdf(single);
      expect(info.pageCount).toBe(1);
      // 40 × ~76px rows + heading ≈ 3300px ≈ 2470pt >> A4's 842pt.
      const parsed = parsePdf(single);
      const mediabox = firstMediaBox(parsed);
      expect(mediabox.height).toBeGreaterThan(2000);
      expect(mediabox.width).toBeGreaterThanOrEqual(590); // A4 width kept

      // Nothing sliced: the last item must be present in the text layer.
      const text = (await doc.extractText()).join(' ');
      expect(text).toContain('Item 40');
      await doc.close();
    },
    90000,
  );

  it(
    'singlePage with CSS @page rule and margins still fits one page',
    async () => {
      const rows = Array.from({ length: 30 }, (_, i) => `<li>Row ${i + 1}</li>`).join('\n');
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        @page { size: A4; margin: 0; }
        body { margin: 0; font-family: sans-serif; }
        li { height: 50px; border-bottom: 1px solid #eee; list-style: none; }
      </style></head><body><ul>${rows}</ul></body></html>`;
      const doc = await engine.createDocument();
      await doc.setContent(html);
      const bytes = await doc.toBuffer({ optimize: 'fast', singlePage: true, margins: { top: '10mm', bottom: '10mm' } });
      expect(validatePdf(bytes).valid).toBe(true);
      expect(inspectPdf(bytes).pageCount).toBe(1);
      await doc.close();
    },
    60000,
  );
});

/** MediaBox of the first page as {width,height} in points. */
function firstMediaBox(parsed: ParsedPdf): { width: number; height: number } {
  for (const o of parsed.objects.values()) {
    const obj = o.object;
    if (isDict(obj) && isName(obj.map.get('Type')) && (obj.map.get('Type') as { name: string }).name === 'Page') {
      const box = obj.map.get('MediaBox');
      if (box && typeof box === 'object' && box !== null && 'items' in box) {
        const nums = (box as { items: PdfObject[] }).items.map(Number);
        if (nums.length >= 4 && nums.every((n) => !Number.isNaN(n))) {
          return { width: nums[2] - nums[0], height: nums[3] - nums[1] };
        }
      }
    }
  }
  throw new Error('MediaBox not found');
}
