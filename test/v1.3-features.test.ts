import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { resolve, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  ONEX,
  PAGE_FORMATS,
  VERSION,
  extractPages,
  extractText,
  inspectPdf,
  mergePdfs,
  splitPdf,
  validatePdf,
  watermarkPdf,
} from '../src/index.js';
import puppeteer from '../src/puppeteer/index.js';
import { startServer } from '../src/server/index.js';
import { handleMcpRequest } from '../src/mcp/index.js';
import { resolveSecurity } from '../src/security.js';

function makeMultiPageSample(texts: string[]): Buffer {
  const streamBytes = deflateSync(Buffer.from('BT /F1 12 Tf 72 720 Td (SharedFontPayload1234567890) Tj ET'));
  const objects: string[] = [];
  const kidsRefs: string[] = [];
  let nextNum = 4;

  const fontNum = nextNum++;
  const sharedStreamNum = nextNum++;

  for (const t of texts) {
    const contentNum = nextNum++;
    const pageNum = nextNum++;
    const body = `BT /F1 12 Tf 72 720 Td (${t}) Tj ET`;
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj`,
    );
    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentNum} 0 R /Resources << /Font << /F1 ${fontNum} 0 R >> /XObject << /S1 ${sharedStreamNum} 0 R >> >> >>\nendobj`,
    );
    kidsRefs.push(`${pageNum} 0 R`);
  }

  const header = [
    '%PDF-1.4',
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    `2 0 obj\n<< /Type /Pages /Kids [${kidsRefs.join(' ')}] /Count ${texts.length} >>\nendobj`,
    `${fontNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj`,
  ].join('\n');

  const stmObj = Buffer.concat([
    Buffer.from(`${sharedStreamNum} 0 obj\n<< /Length ${streamBytes.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
    streamBytes,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);

  const rest = objects.join('\n') + `\ntrailer\n<< /Size ${nextNum} /Root 1 0 R >>\nstartxref\n9\n%%EOF\n`;
  return Buffer.concat([Buffer.from(header + '\n', 'latin1'), stmObj, Buffer.from(rest, 'latin1')]);
}

describe('v1.3 pure-JS PDF tools', () => {
  it('deduplicates shared streams/fonts across merged PDFs', () => {
    const a = makeMultiPageSample(['DocA Page1']);
    const b = makeMultiPageSample(['DocB Page1']);
    const merged = mergePdfs([a, b], { title: 'Dedup Check' });
    expect(merged.pageCount).toBe(2);
    expect(merged.duplicateStreamsRemoved).toBeGreaterThanOrEqual(1);
    expect(validatePdf(merged.bytes).valid).toBe(true);
    const txt = extractText(merged.bytes).join(' ');
    expect(txt).toContain('DocA Page1');
    expect(txt).toContain('DocB Page1');
  });

  it('extracts page ranges and splits PDFs cleanly', () => {
    const multi = makeMultiPageSample(['Alpha', 'Beta', 'Gamma', 'Delta']);
    const sub = extractPages(multi, '2,4');
    expect(sub.pageCount).toBe(2);
    expect(validatePdf(sub.bytes).valid).toBe(true);
    const extracted = extractText(sub.bytes);
    expect(extracted[0]).toContain('Beta');
    expect(extracted[1]).toContain('Delta');

    const chunks = splitPdf(multi, { chunkSize: 2 });
    expect(chunks).toHaveLength(2);
    expect(inspectPdf(chunks[0]).pageCount).toBe(2);
    expect(inspectPdf(chunks[1]).pageCount).toBe(2);
  });

  it('adds watermark safely and escapes PDF literal parentheses/control chars', () => {
    const pdf = makeMultiPageSample(['Invoice One', 'Invoice Two']);
    const stamped = watermarkPdf(pdf, {
      text: 'PAID (Copy)\n100%',
      opacity: 0.25,
      position: 'diagonal',
      pages: [1],
    });
    expect(validatePdf(stamped).valid).toBe(true);
    expect(inspectPdf(stamped).pageCount).toBe(2);
    const pagesText = extractText(stamped);
    expect(pagesText[0]).toContain('Invoice One');
    expect(pagesText[0]).toContain('PAID (Copy) 100%');
    expect(pagesText[1]).toContain('Invoice Two');
    expect(pagesText[1]).not.toContain('PAID');
  });

  it('rejects empty or oversized watermark text', () => {
    const pdf = makeMultiPageSample(['Test']);
    expect(() => watermarkPdf(pdf, { text: '   ' })).toThrow();
    expect(() => watermarkPdf(pdf, { text: 'x'.repeat(501) })).toThrow();
  });
});

describe('v1.3 doctor, formats, and version', () => {
  it('exposes synced package version and thermal page formats', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(ONEX.version).toBe(VERSION);
    expect(PAGE_FORMATS['80mm'].width).toBe(227);
    expect(PAGE_FORMATS['58mm'].width).toBe(164);
  });

  it('runs ONEX.doctor() cleanly', async () => {
    const report = await ONEX.doctor();
    expect(report.version).toBe(VERSION);
    expect(report.bundledFontsPresent.length).toBeGreaterThanOrEqual(4);
    expect(Array.isArray(report.warnings)).toBe(true);
  });
});

describe('v1.3 Chromium features: thermal, batch, puppeteer adapter', () => {
  it('renders 80mm thermal receipt, batch jobs, and puppeteer-compatible flow', async ({ skip }) => {
    const docReport = await ONEX.doctor();
    if (!docReport.chromiumFound) skip('No Chromium executable available');

    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setContent('<div style="width:200px"><h2>POS Receipt</h2><p>माँ ₹150.00</p></div>');
      const receipt = await doc.toBuffer({ format: '80mm', optimize: 'balanced' });
      const rInsp = inspectPdf(receipt);
      expect(rInsp.pageCount).toBe(1);
      expect(rInsp.pageSize?.width).toBeGreaterThanOrEqual(226);
      expect(rInsp.pageSize?.width).toBeLessThanOrEqual(229);

      const batch = await engine.renderBatch(
        [
          { html: '<p>Batch A</p>' },
          { html: '<p>Batch B</p>' },
        ],
        { concurrency: 2 },
      );
      expect(batch).toHaveLength(2);
      expect(batch.every((b) => b.ok && b.bytes && validatePdf(b.bytes).valid)).toBe(true);
    } finally {
      await engine.close();
    }

    const browser = await puppeteer.launch();
    try {
      const page = await browser.newPage();
      await page.setContent('<h1 id="t">Migrated</h1><p>नमस्ते</p>');
      const title = await page.$eval('#t', (el) => el.textContent);
      expect(title).toBe('Migrated');
      const buf = await page.pdf({ format: 'a4', margin: { top: '10mm', bottom: '10mm' } });
      expect(validatePdf(buf).valid).toBe(true);
      expect(extractText(buf).join(' ')).toContain('Migrated');
    } finally {
      await browser.close();
    }
  });
});

describe('v1.3 HTTP microservice and MCP server security', () => {
  it('enforces API key auth, SSRF blocks, body caps, and PDF endpoints', async () => {
    const srv = await startServer({
      host: '127.0.0.1',
      port: 0,
      apiKey: 'secret-test-key',
      maxBodyBytes: 1024 * 1024,
    });
    const base = `http://127.0.0.1:${srv.port}`;

    try {
      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
      const hJson = (await health.json()) as { ok: boolean; version: string };
      expect(hJson.ok).toBe(true);
      expect(hJson.version).toBe(VERSION);

      const unauth = await fetch(`${base}/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(unauth.status).toBe(401);

      const samplePdf = makeMultiPageSample(['Page 1', 'Page 2']);
      const inspRes = await fetch(`${base}/inspect`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer secret-test-key',
        },
        body: JSON.stringify({ pdfBase64: samplePdf.toString('base64') }),
      });
      expect(inspRes.status).toBe(200);
      expect(((await inspRes.json()) as { pageCount: number }).pageCount).toBe(2);

      const wmRes = await fetch(`${base}/watermark`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'secret-test-key',
        },
        body: JSON.stringify({ pdfBase64: samplePdf.toString('base64'), text: 'DRAFT' }),
      });
      expect(wmRes.status).toBe(200);
      const wmBuf = Buffer.from(await wmRes.arrayBuffer());
      expect(extractText(wmBuf).join(' ')).toContain('DRAFT');

      const ssrf = await fetch(`${base}/render`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer secret-test-key',
        },
        body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data' }),
      });
      expect(ssrf.status).toBe(403);
    } finally {
      await srv.close();
    }
  });

  it('handles MCP JSON-RPC requests and blocks path traversal', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'onex-mcp-'));
    try {
      const ctx = {
        security: resolveSecurity({ allowFileAccess: false }),
        getEngine: () => ONEX.launch(),
      };
      const init = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, ctx);
      expect(init?.result).toMatchObject({ protocolVersion: '2024-11-05' });

      const tools = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx);
      const list = (tools?.result as { tools: { name: string }[] }).tools.map((t) => t.name);
      expect(list).toContain('onex_render_pdf');
      expect(list).toContain('onex_watermark_pdf');
      expect(list).toContain('onex_doctor');

      const traversal = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'onex_inspect_pdf',
            arguments: { filePath: resolve('/etc/passwd') },
          },
        },
        ctx,
      );
      expect((traversal?.result as { isError?: boolean }).isError).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
