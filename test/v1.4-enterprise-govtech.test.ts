import { describe, expect, it } from 'vitest';
import {
  createHash,
  createSign,
  generateKeyPairSync,
} from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ONEX,
  chanakyaToUnicode,
  enforcePdfA,
  extractInvoiceData,
  extractPages,
  extractTables,
  extractText,
  inspectPdf,
  inspectScanQuality,
  isSignedPdf,
  isValidGstin,
  krutiDevToUnicode,
  mergePdfs,
  normalizeLegacyIndicHtml,
  optimizePdf,
  validatePdf,
  validatePdfA,
  verifyPdfSignatures,
  watermarkPdf,
} from '../src/index.js';
import { resolveSecurity } from '../src/security.js';
import { startServer } from '../src/server/index.js';
import { handleMcpRequest } from '../src/mcp/index.js';

function makeValidGstin(prefix14 = '27AADCB2230M1Z'): string {
  const charset = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const code = charset.indexOf(prefix14[i]);
    const prod = code * ((i % 2) + 1);
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  const check = (36 - (sum % 36)) % 36;
  return prefix14 + charset[check];
}

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

function derOid(oidStr: string): Buffer {
  const nums = oidStr.split('.').map(Number);
  const out: number[] = [nums[0] * 40 + nums[1]];
  for (let i = 2; i < nums.length; i++) {
    let v = nums[i];
    const tmp: number[] = [v & 0x7f];
    v >>>= 7;
    while (v > 0) {
      tmp.unshift((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(...tmp);
  }
  return derTlv(0x06, Buffer.from(out));
}

function derInt(val: Buffer | number): Buffer {
  let buf = typeof val === 'number' ? Buffer.from([val]) : val;
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
  return derTlv(0x02, buf);
}

function derUtf8(s: string): Buffer {
  return derTlv(0x0c, Buffer.from(s, 'utf8'));
}

function derUtcTime(yymmddhhmmssZ: string): Buffer {
  return derTlv(0x17, Buffer.from(yymmddhhmmssZ, 'ascii'));
}

function derBitString(buf: Buffer): Buffer {
  return derTlv(0x03, Buffer.concat([Buffer.from([0]), buf]));
}

function buildSelfSignedCertAndCms(): {
  certDer: Buffer;
  signDigest: (digest: Buffer) => Buffer;
} {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;

  const rdnName = derTlv(
    0x30,
    derTlv(0x31, derTlv(0x30, derOid('2.5.4.3'), derUtf8('NIC e-Sign Test DSC'))),
    derTlv(0x31, derTlv(0x30, derOid('2.5.4.6'), derTlv(0x13, Buffer.from('IN', 'ascii')))),
  );
  const sha256RsaAlg = derTlv(0x30, derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
  const tbsCert = derTlv(
    0x30,
    derTlv(0xa0, derInt(2)), // v3
    derInt(Buffer.from([0x01, 0x23, 0x45, 0x67])),
    sha256RsaAlg,
    rdnName,
    derTlv(0x30, derUtcTime('250101000000Z'), derUtcTime('350101000000Z')),
    rdnName,
    spkiDer,
  );
  const certSig = createSign('RSA-SHA256').update(tbsCert).sign(privateKey);
  const certDer = derTlv(0x30, tbsCert, sha256RsaAlg, derBitString(certSig));

  const signDigest = (digest: Buffer): Buffer => {
    const contentTypeAttr = derTlv(0x30, derOid('1.2.840.113549.1.9.3'), derTlv(0x31, derOid('1.2.840.113549.1.7.1')));
    const digestAttr = derTlv(0x30, derOid('1.2.840.113549.1.9.4'), derTlv(0x31, derTlv(0x04, digest)));
    const signedAttrsSet = derTlv(0x31, contentTypeAttr, digestAttr);
    const sigVal = createSign('RSA-SHA256').update(signedAttrsSet).sign(privateKey);

    const signedAttrsA0 = Buffer.from(signedAttrsSet);
    signedAttrsA0[0] = 0xa0;

    const digestAlgId = derTlv(0x30, derOid('2.16.840.1.101.3.4.2.1'), Buffer.from([0x05, 0x00]));
    const signerInfo = derTlv(
      0x30,
      derInt(1),
      derTlv(0x30, rdnName, derInt(Buffer.from([0x01, 0x23, 0x45, 0x67]))),
      digestAlgId,
      signedAttrsA0,
      sha256RsaAlg,
      derTlv(0x04, sigVal),
    );
    const signedData = derTlv(
      0x30,
      derInt(1),
      derTlv(0x31, digestAlgId),
      derTlv(0x30, derOid('1.2.840.113549.1.7.1')),
      derTlv(0xa0, certDer),
      derTlv(0x31, signerInfo),
    );
    return derTlv(0x30, derOid('1.2.840.113549.1.7.2'), derTlv(0xa0, signedData));
  };

  return { certDer, signDigest };
}

function buildCryptographicallySignedPdf(text = 'Approved Government Tender #2026-09'): Buffer {
  const { signDigest } = buildSelfSignedCertAndCms();
  const hexSlotLen = 8192;
  const zeroHex = '0'.repeat(hexSlotLen);
  const brPlaceholder = '/ByteRange [0000000000 0000000000 0000000000 0000000000]';
  const streamBody = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET\n`;

  const header = '%PDF-1.4\n';
  const obj1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] /SigFlags 3 >> >>\nendobj\n';
  const obj2 = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
  const obj3 =
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R /Annots [5 0 R] >>\nendobj\n';
  const obj4 = '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n';
  const obj5 = '5 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /T (Signature1) /Rect [0 0 0 0] /P 3 0 R /V 7 0 R >>\nendobj\n';
  const obj6 = `6 0 obj\n<< /Length ${Buffer.byteLength(streamBody)} >>\nstream\n${streamBody}endstream\nendobj\n`;
  const obj7 =
    `7 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /Name (Officer DSC) /Reason (Tax Approval) /Location (New Delhi) /M (D:20261201100000+05'30') ${brPlaceholder} /Contents <${zeroHex}> >>\nendobj\n`;

  const bodies = [obj1, obj2, obj3, obj4, obj5, obj6, obj7];
  const offsets: number[] = [];
  let cursor = Buffer.byteLength(header);
  for (const b of bodies) {
    offsets.push(cursor);
    cursor += Buffer.byteLength(b);
  }
  const xrefStart = cursor;
  let xref = `xref\n0 8\n0000000000 65535 f \n`;
  for (const off of offsets) {
    xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  const rawStr = header + bodies.join('') + xref + trailer;

  const contentsTag = `/Contents <${zeroHex}>`;
  const contentsStart = rawStr.indexOf('<' + zeroHex + '>');
  const contentsEnd = contentsStart + zeroHex.length + 2; // includes '<' and '>'
  const totalLen = Buffer.byteLength(rawStr, 'latin1');

  const brActual = `/ByteRange [0 ${contentsStart} ${contentsEnd} ${totalLen - contentsEnd}]`;
  if (brActual.length > brPlaceholder.length) {
    throw new Error('ByteRange placeholder overflow');
  }
  const paddedBr = brActual.padEnd(brPlaceholder.length, ' ');
  const patchedStr = rawStr.replace(brPlaceholder, paddedBr);
  const pdfBuf = Buffer.from(patchedStr, 'latin1');

  const toHash = Buffer.concat([pdfBuf.subarray(0, contentsStart), pdfBuf.subarray(contentsEnd)]);
  const digest = createHash('sha256').update(toHash).digest();
  const cmsDer = signDigest(digest);
  const cmsHex = cmsDer.toString('hex');
  if (cmsHex.length > hexSlotLen) {
    throw new Error(`CMS DER hex too large: ${cmsHex.length} > ${hexSlotLen}`);
  }
  const finalHex = cmsHex.padEnd(hexSlotLen, '0');
  pdfBuf.write(finalHex, contentsStart + 1, 'ascii');
  expect(rawStr).toContain(contentsTag);
  return pdfBuf;
}

function makeManualPdf(pagesContent: string[], opts: { addImage?: boolean; addJs?: boolean; addUri?: boolean } = {}): Buffer {
  const objects: string[] = [];
  const kidsRefs: string[] = [];
  let nextNum = 3;

  const fontNum = nextNum++;
  objects.push(`${fontNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj`);

  let imageNum: number | null = null;
  if (opts.addImage) {
    imageNum = nextNum++;
    const pixels = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0]);
    objects.push(
      `${imageNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n${pixels.toString('latin1')}\nendstream\nendobj`,
    );
  }

  let annotNum: number | null = null;
  if (opts.addUri) {
    annotNum = nextNum++;
    objects.push(
      `${annotNum} 0 obj\n<< /Type /Annot /Subtype /Link /Rect [72 700 200 720] /A << /S /URI /URI (https://example.com) >> >>\nendobj`,
    );
  }

  for (const content of pagesContent) {
    const contentNum = nextNum++;
    const fullStream = opts.addImage && imageNum ? `${content}\nq 300 0 0 300 50 300 cm /Im1 Do Q` : content;
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${Buffer.byteLength(fullStream, 'latin1')} >>\nstream\n${fullStream}\nendstream\nendobj`,
    );
    const pageNum = nextNum++;
    kidsRefs.push(`${pageNum} 0 R`);
    const xobj = imageNum ? ` /XObject << /Im1 ${imageNum} 0 R >>` : '';
    const annots = annotNum ? ` /Annots [${annotNum} 0 R]` : '';
    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontNum} 0 R >>${xobj} >> /Contents ${contentNum} 0 R${annots} >>\nendobj`,
    );
  }

  const catalogExtra = opts.addJs ? ' /OpenAction << /S /JavaScript /JS (app.alert(1)) >>' : '';
  const rootObj = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R${catalogExtra} >>\nendobj`;
  const pagesObj = `2 0 obj\n<< /Type /Pages /Kids [${kidsRefs.join(' ')}] /Count ${kidsRefs.length} >>\nendobj`;

  const all = [rootObj, pagesObj, ...objects];
  const byNum = new Map<number, string>();
  for (const o of all) {
    const num = Number(o.match(/^(\d+)\s+0\s+obj/)?.[1]);
    byNum.set(num, o);
  }
  const maxNum = Math.max(...byNum.keys());
  let out = '%PDF-1.5\n';
  const offsets: number[] = [0];
  for (let i = 1; i <= maxNum; i++) {
    offsets[i] = Buffer.byteLength(out, 'latin1');
    out += (byNum.get(i) ?? `${i} 0 obj\nnull\nendobj`) + '\n';
  }
  const xrefOff = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${maxNum + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxNum; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${maxNum + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('v1.4 SaaS/ERP & Government Sector Suite', () => {
  it('validates GSTIN checksums and extracts multi-page ERP tables & invoice fields without row/column mixup', async () => {
    const validGstin = makeValidGstin('27AADCB2230M1Z');
    const tamperedGstin = validGstin.slice(0, 14) + (validGstin[14] === '0' ? '1' : '0');
    expect(isValidGstin(validGstin)).toBe(true);
    expect(isValidGstin(tamperedGstin)).toBe(false);
    expect(isValidGstin('INVALID')).toBe(false);

    const sparsePage1 = [
      'BT /F1 10 Tf',
      '1 0 0 1 50 720 Tm (Item Description) Tj',
      '1 0 0 1 260 720 Tm (HSN) Tj',
      '1 0 0 1 350 720 Tm (Qty) Tj',
      '1 0 0 1 460 720 Tm (Amount) Tj',
      '1 0 0 1 50 695 Tm (Cloud Compute) Tj',
      '1 0 0 1 260 695 Tm (998314) Tj',
      '1 0 0 1 350 695 Tm (10) Tj',
      '1 0 0 1 460 695 Tm (5000.00) Tj',
      // Row with intentionally blank HSN + Qty columns:
      '1 0 0 1 50 670 Tm (Onboarding Fee) Tj',
      '1 0 0 1 460 670 Tm (1500.00) Tj',
      'ET',
    ].join('\n');
    const sparsePage2 = [
      'BT /F1 10 Tf',
      // Repeated table header on page 2 should be deduplicated cleanly:
      '1 0 0 1 50 720 Tm (Item Description) Tj',
      '1 0 0 1 260 720 Tm (HSN) Tj',
      '1 0 0 1 350 720 Tm (Qty) Tj',
      '1 0 0 1 460 720 Tm (Amount) Tj',
      '1 0 0 1 50 695 Tm (Support Retainer) Tj',
      '1 0 0 1 260 695 Tm (998313) Tj',
      '1 0 0 1 350 695 Tm (1) Tj',
      '1 0 0 1 460 695 Tm (2000.00) Tj',
      'ET',
    ].join('\n');

    const manualPdf = makeManualPdf([sparsePage1, sparsePage2]);
    const tables = extractTables(manualPdf);
    expect(tables).toHaveLength(1);
    expect(tables[0].pages).toEqual([1, 2]);
    expect(tables[0].headers).toEqual(['Item Description', 'HSN', 'Qty', 'Amount']);
    expect(tables[0].rows).toEqual([
      ['Cloud Compute', '998314', '10', '5000.00'],
      ['Onboarding Fee', '', '', '1500.00'],
      ['Support Retainer', '998313', '1', '2000.00'],
    ]);

    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setContent(`
        <html><body style="font-family: Arial, sans-serif; padding: 24px;">
          <h2>TAX INVOICE</h2>
          <p>Invoice No: INV-2026-8842 | P.O. No: PO-9910 | Date: 03-12-2026</p>
          <p>Supplier GSTIN: ${validGstin} | Customer GSTIN: ${tamperedGstin}</p>
          <table style="width:100%; border-collapse: collapse;">
            <thead>
              <tr><th>Description</th><th>HSN</th><th>Qty</th><th>Rate</th><th>Amount</th></tr>
            </thead>
            <tbody>
              <tr><td>Enterprise ERP License</td><td>998314</td><td>2</td><td>10000</td><td>₹20,000.00</td></tr>
              <tr><td>GST Integration Module</td><td>998313</td><td>1</td><td>5000</td><td>₹5,000.00</td></tr>
            </tbody>
          </table>
          <p>Sub Total: ₹25,000.00 | CGST 9%: ₹2,250.00 | SGST 9%: ₹2,250.00 | Grand Total: ₹29,500.00</p>
        </body></html>
      `);
      const pdf = await doc.toBuffer({ format: 'A4' });
      const inv = extractInvoiceData(pdf);
      expect(inv.invoiceNumber).toBe('INV-2026-8842');
      expect(inv.poNumber).toBe('PO-9910');
      expect(inv.currency).toBe('INR');
      expect(inv.subtotal).toBe(25000);
      expect(inv.cgst).toBe(2250);
      expect(inv.sgst).toBe(2250);
      expect(inv.taxTotal).toBe(4500);
      expect(inv.grandTotal).toBe(29500);
      expect(inv.gstins).toEqual([
        { value: validGstin, validChecksum: true },
        { value: tamperedGstin, validChecksum: false },
      ]);
      expect(inv.lineItems.length).toBeGreaterThanOrEqual(2);
    } finally {
      await engine.close();
    }
  }, 45000);

  it('renders complex multi-page ledger reports with repeating headers and dynamic Page X of Y footers (XSS-safe)', async () => {
    const engine = await ONEX.launch();
    try {
      const rows = Array.from({ length: 65 }, (_, i) => {
        const n = i + 1;
        return `<tr><td>${n}</td><td>TXN-2026-${String(n).padStart(4, '0')}</td><td>Ledger Posting Row ${n}</td><td>₹${(n * 125).toFixed(2)}</td></tr>`;
      }).join('');
      const doc = await engine.createDocument();
      await doc.setContent(`
        <html><body>
          <h1>Annual Audit Ledger</h1>
          <table style="width:100%; border-collapse: collapse;">
            <thead><tr><th>#</th><th>Ref</th><th>Particulars</th><th>Amount</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </body></html>
      `);
      const pdf = await doc.toBuffer({
        format: 'A4',
        reportMode: true,
        pageNumbers: { format: 'Ledger Page {page} of {total} <img src=x onerror=alert(1)>' },
      });
      const pages = extractText(pdf);
      expect(pages.length).toBeGreaterThanOrEqual(2);
      const p0Norm = pages[0].replace(/\s+/g, ' ');
      const p1Norm = pages[1].replace(/\s+/g, ' ');
      expect(p0Norm).toContain('TXN-2026-0001');
      expect(p0Norm).toContain(`Ledger Page 1 of ${pages.length}`);
      expect(p1Norm).toContain(`Ledger Page 2 of ${pages.length}`);
      expect(p1Norm).toContain('Particulars'); // repeating <thead>
      expect(validatePdf(pdf).valid).toBe(true);
    } finally {
      await engine.close();
    }
  }, 45000);

  it('enforces bounded queue backpressure (ONEX_QUEUE_FULL + HTTP 503) and LRU caching with live-session isolation', async () => {
    const engine = await ONEX.launch({ security: { maxConcurrency: 1 }, maxQueueSize: 1, cache: true });
    try {
      const html = '<html><body><h1>Cached Deterministic Report</h1><p>Batch A-42</p></body></html>';
      const doc1 = await engine.createDocument();
      await doc1.setContent(html);
      const firstPdf = await doc1.toBuffer({ format: 'A4', optimize: 'balanced' });

      // Second identical render hits in-memory LRU cache without stale bytes
      const doc2 = await engine.createDocument();
      await doc2.setContent(html);
      const cachedPdf = await doc2.toBuffer({ format: 'A4', optimize: 'balanced' });
      expect(cachedPdf.equals(firstPdf)).toBe(true);

      // Stateful live session must NEVER hit cache even when options match
      const liveDoc = await engine.createDocument();
      await liveDoc.setContentLive('<h1 id="dyn">Before</h1>');
      await liveDoc.evaluate(() => {
        const el = document.getElementById('dyn');
        if (el) el.textContent = 'After Mutated Live DOM';
      });
      const livePdf = await liveDoc.toBuffer({ format: 'A4' });
      expect(extractText(livePdf).join(' ')).toContain('After Mutated Live DOM');

      // maxConcurrency=1, maxQueueSize=1 -> launching 4 unique parallel renders rejects overflow with ONEX_QUEUE_FULL
      const d1 = await engine.createDocument();
      const d2 = await engine.createDocument();
      const d3 = await engine.createDocument();
      const d4 = await engine.createDocument();
      await Promise.all([
        d1.setContent('<p>Heavy Job 1</p>'),
        d2.setContent('<p>Heavy Job 2</p>'),
        d3.setContent('<p>Heavy Job 3</p>'),
        d4.setContent('<p>Heavy Job 4</p>'),
      ]);
      const settled = await Promise.allSettled([
        d1.toBuffer({ format: 'A4', extraWaitMs: 500 }),
        d2.toBuffer({ format: 'A4', extraWaitMs: 500 }),
        d3.toBuffer({ format: 'A4', extraWaitMs: 500 }),
        d4.toBuffer({ format: 'A4', extraWaitMs: 500 }),
      ]);
      const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
      expect(rejected.length).toBeGreaterThanOrEqual(2);
      expect(rejected.some((r) => (r.reason as { code?: string })?.code === 'ONEX_QUEUE_FULL')).toBe(true);
    } finally {
      await engine.close();
    }

    // Verify HTTP server returns 503 + Retry-After: 5 under queue exhaustion
    const srv = await startServer({
      host: '127.0.0.1',
      port: 0,
      launchOptions: { security: { maxConcurrency: 1 }, maxQueueSize: 0 },
    });
    try {
      const slowBody = JSON.stringify({
        html: '<html><body><script>const t=Date.now();while(Date.now()-t<600){}</script><p>Load</p></body></html>',
      });
      const reqs = [0, 1, 2].map(() =>
        fetch(`http://${srv.host}:${srv.port}/render`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: slowBody,
        }),
      );
      const responses = await Promise.all(reqs);
      const overflowRes = responses.find((r) => r.status === 503);
      expect(overflowRes).toBeDefined();
      expect(overflowRes!.headers.get('retry-after')).toBe('5');
      const errJson = (await overflowRes!.json()) as { code?: string };
      expect(errJson.code).toBe('ONEX_QUEUE_FULL');
    } finally {
      await srv.close();
    }
  }, 45000);

  it('renders Bengali, Tamil, Devanagari, and RTL Arabic cleanly with embedded fonts', async () => {
    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setContent(`
        <html lang="mul"><body>
          <p>हिन्दी: ₹1,500 कुल राशि</p>
          <p>বাংলা: ইনভয়েস নম্বর</p>
          <p>தமிழ்: மொத்த தொகை</p>
          <p id="ar">العربية: فاتورة ضريبية</p>
        </body></html>
      `);
      const pdf = await doc.toBuffer({ format: 'A4' });
      const info = inspectPdf(pdf);
      expect(info.fonts.length).toBeGreaterThan(0);
      expect(info.fonts.every((f) => f.embedded)).toBe(true);
      const txt = extractText(pdf).join(' ');
      const compactTxt = txt.replace(/\s+/g, '');
      expect(compactTxt).toContain('कुल');
      expect(compactTxt).toContain('₹1,500');
      expect(compactTxt).toContain('ইনভয়েস');
      expect(compactTxt).toContain('மொத்த');
      expect(compactTxt).toMatch(/[\u0600-\u06FF\uFB50-\uFEFF]/);
    } finally {
      await engine.close();
    }
  }, 45000);

  it('converts legacy Kruti Dev & Chanakya Hindi text and HTML into searchable Unicode PDFs', async () => {
    expect(krutiDevToUnicode('Hkkjr')).toBe('भारत');
    expect(krutiDevToUnicode('fdrkc')).toBe('किताब');
    expect(krutiDevToUnicode('deZpkjh')).toBe('कर्मचारी');

    const decodedChanakya = chanakyaToUnicode('¼æ¿´');
    expect(decodedChanakya).toBe('भारत');

    const legacyHtml = `<div style="font-family: 'Kruti Dev 010', sans-serif;">Hkkjr ljdkj - fdrkc</div>`;
    const convertedHtml = normalizeLegacyIndicHtml(legacyHtml, 'auto');
    expect(convertedHtml).toContain('भारत सरकार - किताब');
    expect(convertedHtml).toContain('Noto Sans Devanagari');

    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setContent(legacyHtml);
      const pdf = await doc.toBuffer({ format: 'A4', convertLegacyFonts: 'auto' });
      const txt = extractText(pdf).join(' ');
      expect(txt).toContain('भारत');
      expect(txt).toContain('किताब');
    } finally {
      await engine.close();
    }
  }, 45000);

  it('analyzes scanned vs searchable upload quality & enforces maxBytes + grayscale compression targets', () => {
    const searchablePdf = makeManualPdf(['BT /F1 12 Tf 72 720 Td (Searchable Govt Form Receipt Number 1234567890) Tj ET']);
    const searchableReport = inspectScanQuality(searchablePdf);
    expect(searchableReport.classification).toBe('searchable');
    expect(searchableReport.under200Kb).toBe(true);

    const lowResScanPdf = makeManualPdf([''], { addImage: true });
    const scanReport = inspectScanQuality(lowResScanPdf);
    expect(scanReport.classification).toBe('scanned');
    expect(scanReport.pages[0].lowResolution).toBe(true);
    expect(scanReport.pages[0].estimatedDpi).toBeLessThan(150);
    expect(scanReport.warnings.some((w) => w.includes('low estimated scan DPI'))).toBe(true);

    const blankPdf = makeManualPdf(['']);
    expect(inspectScanQuality(blankPdf).classification).toBe('empty');
  });

  it('downsamples oversized inline images under maxBytes + grayscaleImages during Chromium render', async () => {
    const engine = await ONEX.launch();
    try {
      const html = `
        <html><body>
          <canvas id="big" width="1200" height="900"></canvas>
          <img id="photo" alt="scan" style="width:400px;" />
          <script>
            const c = document.getElementById('big');
            const ctx = c.getContext('2d');
            for (let y = 0; y < 900; y += 30) {
              for (let x = 0; x < 1200; x += 30) {
                ctx.fillStyle = 'rgb(' + ((x * 3) % 255) + ',' + ((y * 5) % 255) + ',180)';
                ctx.fillRect(x, y, 30, 30);
              }
            }
            document.getElementById('photo').src = c.toDataURL('image/png');
            c.remove();
          </script>
        </body></html>
      `;
      const d1 = await engine.createDocument();
      await d1.setContent(html);
      const baseline = await d1.toBuffer({ format: 'A4', optimize: 'none' });

      const d2 = await engine.createDocument();
      await d2.setContent(html);
      const compact = await d2.toBuffer({
        format: 'A4',
        maxBytes: 120 * 1024,
        grayscaleImages: true,
      });
      expect(compact.length).toBeLessThan(baseline.length);
      expect(compact.length).toBeLessThanOrEqual(120 * 1024);
    } finally {
      await engine.close();
    }
  }, 45000);

  it('cryptographically verifies PKCS#7 digital signatures, detects 1-byte tampering, and blocks unsigned mutations', () => {
    const signedPdf = buildCryptographicallySignedPdf('E-Tender Approval Certificate');
    expect(isSignedPdf(signedPdf)).toBe(true);

    const verified = verifyPdfSignatures(signedPdf);
    expect(verified.signed).toBe(true);
    expect(verified.signatureCount).toBe(1);
    expect(verified.allValid).toBe(true);
    expect(verified.signatures[0].signerName).toBe('Officer DSC');
    expect(verified.signatures[0].digestValid).toBe(true);
    expect(verified.signatures[0].signatureValid).toBe(true);
    expect(verified.signatures[0].coversWholeDocument).toBe(true);
    expect(verified.signatures[0].certificates[0].subject).toContain('NIC e-Sign Test DSC');

    // 1-byte tamper in signed text invalidates cryptographic digest
    const tampered = Buffer.from(signedPdf);
    const idx = tampered.indexOf('Approval');
    expect(idx).toBeGreaterThan(0);
    tampered[idx] = 'X'.charCodeAt(0);
    const tamperResult = verifyPdfSignatures(tampered);
    expect(tamperResult.allValid).toBe(false);
    expect(tamperResult.signatures[0].digestValid).toBe(false);

    // Appending bytes after EOF triggers coversWholeDocument=false
    const appended = Buffer.concat([signedPdf, Buffer.from('%extra')]);
    const appendResult = verifyPdfSignatures(appended);
    expect(appendResult.allValid).toBe(false);
    expect(appendResult.signatures[0].coversWholeDocument).toBe(false);
    expect(appendResult.signatures[0].trailingBytesAfterSignature).toBe(6);

    // Every mutation pipeline refuses to corrupt signed PDFs without explicit opt-in
    const expectSignedBlock = (fn: () => unknown): void => {
      let caught: unknown;
      try {
        fn();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as { code?: string }).code).toBe('ONEX_SIGNED_DOCUMENT_IMMUTABLE');
      expect((caught as Error).message).toMatch(/digital signature/);
    };
    expectSignedBlock(() => optimizePdf(signedPdf, { level: 'balanced' }));
    expectSignedBlock(() => watermarkPdf(signedPdf, { text: 'DRAFT' }));
    expectSignedBlock(() => mergePdfs([signedPdf]));
    expectSignedBlock(() => extractPages(signedPdf, '1'));
    expectSignedBlock(() => enforcePdfA(signedPdf, { level: 'PDF/A-2b' }));

    // Explicit opt-in succeeds
    const resignedOpt = optimizePdf(signedPdf, { level: 'balanced', allowModifySigned: true });
    expect(resignedOpt.bytes.length).toBeGreaterThan(0);
  });

  it('validates and enforces PDF/A-1b and PDF/A-2b archival compliance', async () => {
    // Manual PDF using unembedded Helvetica + JS + external URI violates PDF/A
    const nonCompliant = makeManualPdf(['BT /F1 12 Tf 72 720 Td (Non-archival) Tj ET'], {
      addJs: true,
      addUri: true,
    });
    const preCheck = validatePdfA(nonCompliant, 'PDF/A-2b');
    expect(preCheck.compliant).toBe(false);
    expect(preCheck.issues.some((i) => i.code === 'PDFA_FORBIDDEN_ACTION_OR_MEDIA')).toBe(true);
    expect(preCheck.issues.some((i) => i.code === 'PDFA_EXTERNAL_URI')).toBe(true);
    expect(preCheck.issues.some((i) => i.code === 'PDFA_UNEMBEDDED_FONT')).toBe(true);
    expect(() => enforcePdfA(nonCompliant, { level: 'PDF/A-2b', throwOnUnembeddedFonts: true })).toThrow(/unembedded/);
    const sanitized = enforcePdfA(nonCompliant, { level: 'PDF/A-1b', throwOnUnembeddedFonts: false });
    expect(sanitized.strippedActions).toBeGreaterThanOrEqual(2);
    expect(sanitized.validation.issues.some((i) => i.code === 'PDFA_FORBIDDEN_ACTION_OR_MEDIA')).toBe(false);
    expect(sanitized.validation.issues.some((i) => i.code === 'PDFA_EXTERNAL_URI')).toBe(false);

    // Real Chromium-rendered PDF has embedded fonts -> enforcePdfA makes it 100% PDF/A-2b & PDF/A-1b compliant
    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setContent('<html><body><h1>DigiLocker Archival Record</h1><p>Verified Certificate</p></body></html>');
      const pdf2b = await doc.toBuffer({ format: 'A4', pdfA: 'PDF/A-2b' });
      const val2b = validatePdfA(pdf2b, 'PDF/A-2b');
      expect(val2b.compliant).toBe(true);
      expect(val2b.issues.filter((i) => i.level === 'error')).toHaveLength(0);
      expect(pdf2b.toString('latin1')).toContain('pdfaid:part>2</pdfaid:part');

      const doc1b = await engine.createDocument();
      await doc1b.setContent('<html><body><h1>Legacy e-District 1b Archive</h1></body></html>');
      const pdf1b = await doc1b.toBuffer({ format: 'A4', pdfA: 'PDF/A-1b' });
      const val1b = validatePdfA(pdf1b, 'PDF/A-1b');
      expect(val1b.compliant).toBe(true);
      expect(pdf1b.toString('latin1').startsWith('%PDF-1.4')).toBe(true);
      expect(pdf1b.toString('latin1')).toContain('pdfaid:part>1</pdfaid:part');
      expect(pdf1b.toString('latin1')).toContain('/GTS_PDFA1');
    } finally {
      await engine.close();
    }
  }, 45000);

  it('exposes new ERP & GovTech endpoints over HTTP, MCP, and CLI', async () => {
    const validGstin = makeValidGstin('29ABCDE1234F1Z');
    const engine = await ONEX.launch();
    let samplePdf: Buffer;
    try {
      const doc = await engine.createDocument();
      await doc.setContent(`
        <html><body>
          <p>Invoice No: INV-900 | Supplier GSTIN: ${validGstin} | Grand Total: ₹1,180.00</p>
          <table><thead><tr><th>Item</th><th>Amount</th></tr></thead><tbody><tr><td>Fee</td><td>1180</td></tr></tbody></table>
        </body></html>
      `);
      samplePdf = await doc.toBuffer({ format: 'A4', pdfA: 'PDF/A-2b' });
    } finally {
      await engine.close();
    }
    const sampleB64 = samplePdf.toString('base64');

    // HTTP endpoints
    const srv = await startServer({ host: '127.0.0.1', port: 0 });
    try {
      const tRes = await fetch(`http://${srv.host}:${srv.port}/tables`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64: sampleB64, invoice: true }),
      });
      expect(tRes.status).toBe(200);
      const tJson = (await tRes.json()) as { invoiceNumber?: string };
      expect(tJson.invoiceNumber).toBe('INV-900');

      const sqRes = await fetch(`http://${srv.host}:${srv.port}/scan-quality`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64: sampleB64 }),
      });
      expect(sqRes.status).toBe(200);
      expect(((await sqRes.json()) as { classification: string }).classification).toBe('searchable');

      const vsRes = await fetch(`http://${srv.host}:${srv.port}/verify-signatures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64: buildCryptographicallySignedPdf().toString('base64') }),
      });
      expect(vsRes.status).toBe(200);
      expect(((await vsRes.json()) as { allValid: boolean }).allValid).toBe(true);

      const paRes = await fetch(`http://${srv.host}:${srv.port}/pdfa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64: sampleB64, level: 'PDF/A-2b' }),
      });
      expect(paRes.status).toBe(200);
      expect(((await paRes.json()) as { compliant: boolean }).compliant).toBe(true);

      const clRes = await fetch(`http://${srv.host}:${srv.port}/convert-legacy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hkkjr', encoding: 'krutidev' }),
      });
      expect(clRes.status).toBe(200);
      expect(((await clRes.json()) as { text: string }).text).toBe('भारत');
    } finally {
      await srv.close();
    }

    // MCP JSON-RPC tools
    const mcpCtx = {
      security: resolveSecurity(),
      getEngine: () => ONEX.launch(),
    };
    const mcpInv = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'onex_extract_tables', arguments: { pdfBase64: sampleB64, invoice: true } },
      },
      mcpCtx,
    );
    expect(mcpInv?.result).toBeDefined();
    expect(JSON.stringify(mcpInv?.result)).toContain('INV-900');

    const mcpConv = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'onex_convert_legacy', arguments: { text: 'fdrkc', encoding: 'krutidev' } },
      },
      mcpCtx,
    );
    expect(JSON.stringify(mcpConv?.result)).toContain('किताब');

    // Built CLI binary (dist/cli.cjs)
    const dir = mkdtempSync(join(tmpdir(), 'onex-v14-cli-'));
    try {
      const pdfFile = join(dir, 'sample.pdf');
      const outPdfA = join(dir, 'archival.pdf');
      writeFileSync(pdfFile, samplePdf);
      const cliPath = resolve(process.cwd(), 'dist/cli.cjs');

      const rTables = spawnSync(process.execPath, [cliPath, 'tables', pdfFile, '--invoice'], { encoding: 'utf8' });
      expect(rTables.status).toBe(0);
      expect(JSON.parse(rTables.stdout).invoiceNumber).toBe('INV-900');

      const rScan = spawnSync(process.execPath, [cliPath, 'scan-quality', pdfFile], { encoding: 'utf8' });
      expect(rScan.status).toBe(0);
      expect(JSON.parse(rScan.stdout).classification).toBe('searchable');

      const rPdfA = spawnSync(process.execPath, [cliPath, 'pdfa', pdfFile, outPdfA, '--level', 'PDF/A-1b', '--enforce'], {
        encoding: 'utf8',
      });
      expect(rPdfA.status).toBe(0);
      expect(validatePdfA(readFileSync(outPdfA), 'PDF/A-1b').compliant).toBe(true);

      const rConv = spawnSync(process.execPath, [cliPath, 'convert-legacy', 'Hkkjr'], { encoding: 'utf8' });
      expect(rConv.status).toBe(0);
      expect(rConv.stdout.trim()).toBe('भारत');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45000);
});
