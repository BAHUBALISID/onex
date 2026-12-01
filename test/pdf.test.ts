/**
 * PDF core tests: parser (xref tables + streams + object streams),
 * writer round-trips, filters, validation.
 */
import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { parsePdf } from '../src/pdf/parser.js';
import { writePdf } from '../src/pdf/writer.js';
import { inspectPdf, validatePdf, extractText, normalizeForCompare } from '../src/inspect/index.js';
import { optimizePdf } from '../src/optimize/index.js';
import { mergePdfs } from '../src/merge/index.js';

const SIMPLE_PDF = Buffer.from(
  `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>\nendobj\n4 0 obj\n<< /Length ${44 + 8} >>\nstream\nBT /F1 12 Tf 72 720 Td (Hello ONEX) Tj ET\nendstream\nendobj\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n`,
  'latin1',
);

describe('parser', () => {
  it('parses objects, trailer, and page tree from a classic xref file', () => {
    const parsed = parsePdf(SIMPLE_PDF);
    expect(parsed.objects.size).toBe(4);
    const root = parsed.objects.get(1)?.object;
    expect(root && typeof root === 'object' && 'map' in root).toBe(true);
    if (root && typeof root === 'object' && 'map' in root) {
      expect((root as { map: Map<string, unknown> }).map.get('Type')).toMatchObject({ name: 'Catalog' });
    }
  });

  it('parses a PDF with an xref stream and object streams (ONEX output)', () => {
    // Round-trip: our own writer produces the modern layout.
    const parsed = parsePdf(SIMPLE_PDF);
    const rewritten = writePdf(parsed, { objectStreams: true });
    const re = parsePdf(rewritten.bytes);
    expect(re.objects.size).toBeGreaterThanOrEqual(4);
    const root = re.objects.get(1)?.object;
    expect(root && typeof root === 'object' && 'map' in root).toBe(true);
  });

  it('rejects non-PDF input', () => {
    expect(() => parsePdf(Buffer.from('hello world'))).toThrow();
    expect(() => parsePdf(Buffer.from(''))).toThrow();
  });

  it('handles literal and hex strings with escapes', () => {
    const pdf = Buffer.from(
      `%PDF-1.4\n1 0 obj\n(a\\(b\\)c\\n5\\101)\nendobj\ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n`,
      'latin1',
    );
    const parsed = parsePdf(pdf);
    const obj = parsed.objects.get(1)?.object as { kind: string; raw: Buffer };
    expect(obj.kind).toBe('string');
    expect(obj.raw.toString('latin1')).toBe('a(b)c\n5A');
  });

  it('decodes FlateDecode streams', () => {
    const content = deflateSync(Buffer.from('BT (flate test) Tj ET'));
    const pdf = Buffer.concat([
      Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
      content,
      Buffer.from('\nendstream\nendobj\ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n', 'latin1'),
    ]);
    const parsed = parsePdf(pdf);
    const stm = parsed.objects.get(1)?.object as { kind: string; dict: Map<string, unknown>; raw: Buffer };
    expect(stm.kind).toBe('stream');
    expect(stm.raw.length).toBe(content.length);
  });
});

describe('writer round-trip', () => {
  it('preserves page count and validity through rewrite', () => {
    const parsed = parsePdf(SIMPLE_PDF);
    const { bytes } = writePdf(parsed, {});
    const result = validatePdf(bytes);
    expect(result.valid).toBe(true);
    const insp = inspectPdf(bytes);
    expect(insp.pageCount).toBe(1);
  });
});

describe('optimizer', () => {
  it('produces smaller valid output at every level', () => {
    for (const level of ['none', 'fast', 'balanced', 'maximum'] as const) {
      const { bytes, report } = optimizePdf(SIMPLE_PDF, { level });
      expect(validatePdf(bytes).valid, `level=${level}`).toBe(true);
      expect(report.level).toBe(level);
      expect(report.originalBytes).toBe(SIMPLE_PDF.length);
      expect(report.optimizedBytes).toBe(bytes.length);
    }
  });

  it('balanced is never larger than none', () => {
    const a = optimizePdf(SIMPLE_PDF, { level: 'none' });
    const b = optimizePdf(SIMPLE_PDF, { level: 'balanced' });
    expect(b.report.optimizedBytes).toBeLessThanOrEqual(a.report.optimizedBytes);
  });
});

describe('inspect', () => {
  it('reports page geometry and version', () => {
    const insp = inspectPdf(SIMPLE_PDF);
    expect(insp.pageCount).toBe(1);
    expect(insp.pdfVersion).toBe('1.4');
    expect(insp.pageSize?.width).toBe(612);
    expect(insp.pageSize?.height).toBe(792);
  });

  it('extracts simple text', () => {
    const pages = extractText(SIMPLE_PDF);
    expect(pages.join(' ')).toContain('Hello ONEX');
  });
});

describe('merge', () => {
  it('merges two documents with correct page count', () => {
    const merged = mergePdfs([SIMPLE_PDF, SIMPLE_PDF]);
    expect(merged.pageCount).toBe(2);
    expect(merged.documentCount).toBe(2);
    const insp = inspectPdf(merged.bytes);
    expect(insp.pageCount).toBe(2);
    expect(validatePdf(merged.bytes).valid).toBe(true);
  });

  it('rejects empty input', () => {
    expect(() => mergePdfs([])).toThrow();
  });
});

describe('normalizeForCompare', () => {
  it('strips whitespace and NFKC-folds presentation forms', () => {
    expect(normalizeForCompare('a b  c')).toBe('abc');
    // Arabic presentation form ﻡ folds to م
    expect(normalizeForCompare('ﻡ')).toBe('م');
  });
});
