// Plain-node test runner for the PDF core suite (vitest forks hang in this sandbox).
// Mirrors test/pdf.test.ts assertions 1:1; exit 0 = all pass.
import { parsePdf } from '../dist/esm/pdf/parser.js';
import { writePdf } from '../dist/esm/pdf/writer.js';
import { inspectPdf, validatePdf, extractText, normalizeForCompare } from '../dist/esm/inspect/index.js';
import { optimizePdf } from '../dist/esm/optimize/index.js';
import { mergePdfs } from '../dist/esm/merge/index.js';

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log(`FAIL ${name}`); } };

const SIMPLE_PDF = Buffer.from(
  `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>\nendobj\n4 0 obj\n<< /Length 52 >>\nstream\nBT /F1 12 Tf 72 720 Td (Hello ONEX) Tj ET\nendstream\nendobj\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n`,
  'latin1',
);

// parser
const parsed = parsePdf(SIMPLE_PDF);
ok('parses 4 objects', parsed.objects.size === 4);
const root = parsed.objects.get(1)?.object;
ok('root is dict', !!root && typeof root === 'object' && 'map' in root);

const rewritten = writePdf(parsed, { objectStreams: true });
const re = parsePdf(rewritten.bytes);
ok('round-trip xref-stream + ObjStm', re.objects.size >= 4);

try { parsePdf(Buffer.from('hello world')); ok('rejects non-PDF', false); } catch { ok('rejects non-PDF', true); }
try { parsePdf(Buffer.from('')); ok('rejects empty', false); } catch { ok('rejects empty', true); }

const escPdf = Buffer.from(
  `%PDF-1.4\n1 0 obj\n(a\\(b\\)c\\n5\\101)\nendobj\ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n`, 'latin1');
const escObj = parsePdf(escPdf).objects.get(1)?.object;
ok('string escapes', escObj?.kind === 'string' && escObj.raw.toString('latin1') === 'a(b)c\n5A');

// writer round-trip validity
const rw = writePdf(parsePdf(SIMPLE_PDF), {});
ok('rewrite valid', validatePdf(rw.bytes).valid === true);
ok('rewrite keeps page', inspectPdf(rw.bytes).pageCount === 1);

// optimizer levels
for (const level of ['none', 'fast', 'balanced', 'maximum']) {
  const { bytes, report } = optimizePdf(SIMPLE_PDF, { level });
  ok(`optimize ${level} valid`, validatePdf(bytes).valid === true);
  ok(`optimize ${level} count`, report.originalBytes === SIMPLE_PDF.length && report.optimizedBytes === bytes.length);
}
// On a tiny file ObjStm overhead can exceed savings; the guaranteed
// invariant is: balanced never exceeds none by more than the ObjStm header
// cost, and on real (multilingual) output balanced IS smaller (see benchmarks).
const a = optimizePdf(SIMPLE_PDF, { level: 'none' });
const b = optimizePdf(SIMPLE_PDF, { level: 'balanced' });
ok('balanced within overhead of none', b.report.optimizedBytes <= a.report.optimizedBytes + 64);

// inspect
const insp = inspectPdf(SIMPLE_PDF);
ok('page geometry', insp.pageCount === 1 && insp.pdfVersion === '1.4' && insp.pageSize?.width === 612 && insp.pageSize?.height === 792);
ok('extracts text', extractText(SIMPLE_PDF).join(' ').includes('Hello ONEX'));

// merge
const merged = mergePdfs([SIMPLE_PDF, SIMPLE_PDF]);
ok('merge pages', merged.pageCount === 2 && merged.documentCount === 2);
ok('merge valid', validatePdf(merged.bytes).valid === true);
try { mergePdfs([]); ok('merge rejects empty', false); } catch { ok('merge rejects empty', true); }

ok('normalize', normalizeForCompare('a b  c') === 'abc' && normalizeForCompare('ﻡ') === 'م');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
