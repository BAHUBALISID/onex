/**
 * Stream-integrity tests: the optimizer must never corrupt image streams.
 *
 * Regression for the DCTDecode bug: unsupported filters (JPEG/JPEG2000/fax)
 * used to fall back to raw bytes that were then deflated and stamped with a
 * /FlateDecode header — silently corrupting every JPEG in the document.
 */
import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { array, dict, name, ref, type PdfObject, type PdfStream } from '../src/pdf/objects.js';
import { writePdf, isPassthroughFilter } from '../src/pdf/writer.js';
import { parsePdf, decodeStream } from '../src/pdf/parser.js';
import { optimizePdf } from '../src/optimize/index.js';
import { validatePdf } from '../src/inspect/index.js';

/** Build a stream object literal (objects.ts exports no constructor). */
function mkStream(dictMap: Map<string, PdfObject>, raw: Buffer): PdfStream {
  return { kind: 'stream', dict: dict(dictMap), raw };
}

/** Minimal valid PDF wrapper around one stream object (obj 4). */
function buildPdfWithStream(stmDict: Map<string, PdfObject>, raw: Buffer): Buffer {
  const pages = dict(
    new Map<string, PdfObject>([
      ['Type', name('Catalog')],
      ['Pages', ref(2, 0)],
    ]),
  );
  const pagesObj = dict(
    new Map<string, PdfObject>([
      ['Type', name('Pages')],
      ['Kids', array([ref(3, 0)])],
      ['Count', 1],
    ]),
  );
  const page = dict(
    new Map<string, PdfObject>([
      ['Type', name('Page')],
      ['Parent', ref(2, 0)],
      ['MediaBox', array([0, 0, 100, 100])],
      ['Resources', dict(new Map<PdfObject, PdfObject>([['XObject', dict(new Map<string, PdfObject>([['Im0', ref(4, 0)]]))]]))],
    ]),
  );
  const stm = mkStream(stmDict, raw);
  const parsed = {
    objects: new Map([
      [1, { num: 1, gen: 0, object: pages }],
      [2, { num: 2, gen: 0, object: pagesObj }],
      [3, { num: 3, gen: 0, object: page }],
      [4, { num: 4, gen: 0, object: stm }],
    ]),
    trailer: dict(new Map<string, PdfObject>([['Root', ref(1, 0)]])),
    bytes: Buffer.from(''),
    maxObjNum: 4,
    startXref: 0,
  };
  return writePdf(parsed, { objectStreams: false }).bytes;
}

/** Bytes that look like a JPEG (SOI marker ... EOI marker). */
function fakeJpeg(size: number): Buffer {
  const buf = Buffer.alloc(size);
  buf[0] = 0xff; buf[1] = 0xd8; // SOI
  buf[2] = 0xff; buf[3] = 0xe0; // APP0
  for (let i = 4; i < size - 2; i++) buf[i] = (i * 7) & 0xff;
  buf[size - 2] = 0xff; buf[size - 1] = 0xd9; // EOI
  return buf;
}

describe('stream filter passthrough', () => {
  it('marks DCTDecode/JPXDecode/CCITTFaxDecode as passthrough', () => {
    for (const f of ['DCTDecode', 'JPXDecode', 'CCITTFaxDecode', 'DCT', 'JPX', 'CCF']) {
      const stm = mkStream(new Map<string, PdfObject>([['Filter', name(f)]]), Buffer.from('x'));
      expect(isPassthroughFilter(stm), f).toBe(true);
    }
    const flate = mkStream(new Map<string, PdfObject>([['Filter', name('FlateDecode')]]), Buffer.from('x'));
    expect(isPassthroughFilter(flate)).toBe(false);
    const none = mkStream(new Map<string, PdfObject>(), Buffer.from('x'));
    expect(isPassthroughFilter(none)).toBe(false);
  });

  it('writes DCTDecode (JPEG) streams back unchanged through writePdf', () => {
    const jpeg = fakeJpeg(2048);
    const stmDict = new Map<string, PdfObject>([
      ['Type', name('XObject')],
      ['Subtype', name('Image')],
      ['Width', 64],
      ['Height', 64],
      ['ColorSpace', name('DeviceRGB')],
      ['BitsPerComponent', 8],
      ['Filter', name('DCTDecode')],
      ['Length', jpeg.length],
    ]);
    const pdf = buildPdfWithStream(stmDict, jpeg);
    const out = parsePdf(pdf);
    const stm = out.objects.get(4)!.object as any;
    // The filter must still be DCTDecode, not FlateDecode.
    const filter = stm.dict.map.get('Filter');
    expect(filter && (filter as any).name).toBe('DCTDecode');
    // The bytes must be byte-identical to the original JPEG.
    expect(stm.raw.equals(jpeg)).toBe(true);
  });

  it('optimizes a PDF containing JPEG streams without corrupting them', () => {
    const jpeg = fakeJpeg(4096);
    const stmDict = new Map<string, PdfObject>([
      ['Type', name('XObject')],
      ['Subtype', name('Image')],
      ['Width', 128],
      ['Height', 128],
      ['ColorSpace', name('DeviceRGB')],
      ['BitsPerComponent', 8],
      ['Filter', name('DCTDecode')],
      ['Length', jpeg.length],
    ]);
    const pdf = buildPdfWithStream(stmDict, jpeg);
    // Round-trip through the full optimizer at every level.
    for (const level of ['fast', 'balanced', 'maximum'] as const) {
      const { bytes } = optimizePdf(pdf, { level });
      const out = parsePdf(bytes);
      const stm = out.objects.get(4)!.object as any;
      const filter = stm.dict.map.get('Filter');
      expect(filter && (filter as any).name, level).toBe('DCTDecode');
      expect(stm.raw.equals(jpeg), `${level}: JPEG bytes identical`).toBe(true);
      expect(validatePdf(bytes).valid, level).toBe(true);
    }
  });

  it('still recompresses FlateDecode streams', () => {
    const content = Buffer.from('QBUiIDIwIDIwIHJlIDYwIDYwIHcgUQ==', 'latin1');
    const compressed = deflateSync(content);
    const stmDict = new Map<string, PdfObject>([
      ['Length', compressed.length],
      ['Filter', name('FlateDecode')],
    ]);
    const pdf = buildPdfWithStream(stmDict, compressed);
    const out = parsePdf(pdf);
    const stm = out.objects.get(4)!.object as any;
    expect((stm.dict.map.get('Filter') as any).name).toBe('FlateDecode');
    expect(decodeStream(stm.raw, stm.dict).equals(content)).toBe(true);
  });

  it('leaves undecodable FlateDecode streams untouched rather than corrupting them', () => {
    const garbage = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x99]);
    const stmDict = new Map<string, PdfObject>([
      ['Length', garbage.length],
      ['Filter', name('FlateDecode')],
    ]);
    const pdf = buildPdfWithStream(stmDict, garbage);
    const out = parsePdf(pdf);
    const stm = out.objects.get(4)!.object as any;
    // Written back unchanged: same filter, same bytes.
    expect((stm.dict.map.get('Filter') as any).name).toBe('FlateDecode');
    expect(stm.raw.equals(garbage)).toBe(true);
  });

  it('handles multi-filter chains with a terminal image codec', () => {
    // FlateDecode then DCTDecode is unusual but legal: passthrough wins.
    const jpeg = fakeJpeg(1024);
    const stmDict = new Map<string, PdfObject>([
      ['Type', name('XObject')],
      ['Subtype', name('Image')],
      ['Width', 32],
      ['Height', 32],
      ['Filter', array([name('FlateDecode'), name('DCTDecode')])],
      ['Length', jpeg.length],
    ]);
    const pdf = buildPdfWithStream(stmDict, jpeg);
    const { bytes } = optimizePdf(pdf, { level: 'balanced' });
    const out = parsePdf(bytes);
    const stm = out.objects.get(4)!.object as any;
    expect(stm.raw.equals(jpeg)).toBe(true);
  });
});
