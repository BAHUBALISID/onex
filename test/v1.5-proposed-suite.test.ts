import { describe, expect, it } from 'vitest';
import {
  createSign,
  generateKeyPairSync,
} from 'node:crypto';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ONEX,
  attachEInvoice,
  buildCiiXml,
  buildRedlinePdf,
  diffPdfs,
  generateQrSvg,
  inspectPdf,
  optimizePdf,
  parseIndiaIrpQr,
  parsePdf,
  redactPdf,
  signPdf,
  validatePdf,
  validatePdfA,
  verifyIntegrity,
  verifyPdfSignatures,
  extractText,
} from '../src/index.js';
import {
  derBitString,
  derBoolean,
  derContext,
  derInt,
  derNull,
  derOctetString,
  derOid,
  derPrintableString,
  derSequence,
  derSet,
  derUtcTime,
  derUtf8,
  OID_DATA,
  OID_PKCS8_SHROUDED_KEY_BAG,
  OID_CERT_BAG,
  OID_X509_CERT_TYPE,
  readDerNode,
} from '../src/compliance/der.js';
import { resolveSecurity } from '../src/security.js';
import { startServer } from '../src/server/index.js';
import { handleMcpRequest } from '../src/mcp/index.js';

function makeValidGstin(prefix14 = '27AADCB2230M1Z'): string {
  const charset = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const prod = charset.indexOf(prefix14[i]) * ((i % 2) + 1);
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  return prefix14 + charset[(36 - (sum % 36)) % 36];
}

function derCertToPem(der: Buffer): string {
  const b64 = der.toString('base64').match(/.{1,64}/g)?.join('\n') ?? '';
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

function makeSignedTestCaAndLeaf(): {
  caCertPem: string;
  otherCaCertPem: string;
  leafKeyPem: string;
  leafCertPem: string;
  p12Buffer: Buffer;
} {
  const caKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const leafKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sha256RsaAlg = derSequence(derOid('1.2.840.113549.1.1.11'), derNull());
  const now = new Date();
  const future = new Date(now.getTime() + 365 * 86_400_000);
  const past = new Date(now.getTime() - 86_400_000);

  const mkName = (cn: string): Buffer =>
    derSequence(
      derSet(derSequence(derOid('2.5.4.3'), derUtf8(cn))),
      derSet(derSequence(derOid('2.5.4.6'), derPrintableString('IN'))),
    );

  const caName = mkName('ONEX Root Test CA');
  const caSpki = caKeys.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const basicConstraintsCa = derSequence(
    derOid('2.5.29.19'),
    derBoolean(true),
    derOctetString(derSequence(derBoolean(true))),
  );
  const caTbs = derSequence(
    derContext(0, true, derInt(2)),
    derInt(1001),
    sha256RsaAlg,
    caName,
    derSequence(derUtcTime(past), derUtcTime(future)),
    caName,
    caSpki,
    derContext(3, true, derSequence(basicConstraintsCa)),
  );
  const caSig = createSign('RSA-SHA256').update(caTbs).sign(caKeys.privateKey);
  const caDer = derSequence(caTbs, sha256RsaAlg, derBitString(caSig));

  const leafName = mkName('NIC Officer DSC Signer');
  const leafSpki = leafKeys.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const leafTbs = derSequence(
    derContext(0, true, derInt(2)),
    derInt(2002),
    sha256RsaAlg,
    caName,
    derSequence(derUtcTime(past), derUtcTime(future)),
    leafName,
    leafSpki,
  );
  const leafSig = createSign('RSA-SHA256').update(leafTbs).sign(caKeys.privateKey);
  const leafDer = derSequence(leafTbs, sha256RsaAlg, derBitString(leafSig));

  const otherName = mkName('Unrelated Root CA');
  const otherSpki = otherKeys.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const otherTbs = derSequence(
    derContext(0, true, derInt(2)),
    derInt(9999),
    sha256RsaAlg,
    otherName,
    derSequence(derUtcTime(past), derUtcTime(future)),
    otherName,
    otherSpki,
    derContext(3, true, derSequence(basicConstraintsCa)),
  );
  const otherSig = createSign('RSA-SHA256').update(otherTbs).sign(otherKeys.privateKey);
  const otherDer = derSequence(otherTbs, sha256RsaAlg, derBitString(otherSig));

  const encKeyDer = leafKeys.privateKey.export({
    format: 'der',
    type: 'pkcs8',
    cipher: 'aes-256-cbc',
    passphrase: 'p12-secret',
  }) as Buffer;
  const keyBag = derSequence(derOid(OID_PKCS8_SHROUDED_KEY_BAG), derContext(0, true, encKeyDer));
  const certBag = derSequence(
    derOid(OID_CERT_BAG),
    derContext(0, true, derSequence(derOid(OID_X509_CERT_TYPE), derContext(0, true, derOctetString(leafDer)))),
  );
  const safeContents = derSequence(keyBag, certBag);
  const ci = derSequence(derOid(OID_DATA), derContext(0, true, derOctetString(safeContents)));
  const authSafe = derSequence(ci);
  const p12Buffer = derSequence(
    derInt(3),
    derSequence(derOid(OID_DATA), derContext(0, true, derOctetString(authSafe))),
  );

  return {
    caCertPem: derCertToPem(caDer),
    otherCaCertPem: derCertToPem(otherDer),
    leafKeyPem: leafKeys.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
    leafCertPem: derCertToPem(leafDer),
    p12Buffer,
  };
}

function buildMockTsaResponse(reqDer: Buffer, caKeys: { privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']; certDer: Buffer }): Buffer {
  const reqNode = readDerNode(reqDer, 0);
  const imprint = reqNode?.children[1];
  const digest = imprint?.bytes ?? Buffer.alloc(0);
  const tstInfo = derSequence(
    derInt(1),
    derOid('1.2.3.4.5.6'),
    digest,
    derInt(42),
    derUtcTime(new Date()),
  );
  const s = createSign('RSA-SHA256').update(tstInfo).sign(caKeys.privateKey);
  const alg = derSequence(derOid('2.16.840.1.101.3.4.2.1'), derNull());
  const sigAlg = derSequence(derOid('1.2.840.113549.1.1.11'), derNull());
  const signerInfo = derSequence(
    derInt(1),
    derSequence(derSequence(derSet(derSequence(derOid('2.5.4.3'), derUtf8('ONEX TSA')))), derInt(1)),
    alg,
    sigAlg,
    derOctetString(s),
  );
  const signedData = derSequence(
    derInt(3),
    derSet(alg),
    derSequence(derOid('1.2.840.113549.1.9.16.1.4'), derContext(0, true, derOctetString(tstInfo))),
    derContext(0, true, caKeys.certDer),
    derSet(signerInfo),
  );
  const token = derSequence(derOid('1.2.840.113549.1.7.2'), derContext(0, true, signedData));
  return derSequence(derSequence(derInt(0)), token);
}

function makeManualPdfWithTextAndImage(text: string): Buffer {
  const imgPixels = Buffer.from([200, 30, 30, 30, 200, 30, 30, 30, 200, 200, 200, 30]);
  const stream = `BT /F1 12 Tf 1 0 0 1 60 740 Tm (${text}) Tj ET\nq 120 0 0 80 60 500 cm /Im1 Do Q\nBT /F1 12 Tf 1 0 0 1 60 440 Tm (Visible Bottom Note) Tj ET`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> /XObject << /Im1 5 0 R >> >> /Contents 6 0 R >>\nendobj',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj',
    `5 0 obj\n<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${imgPixels.length} >>\nstream\n${imgPixels.toString('latin1')}\nendstream\nendobj`,
    `6 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += o + '\n';
  }
  const xrefOff = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('v1.5 Proposed 5 Next-Level Features', () => {
  it('signs, co-signs with DocMDP + PKCS#12 + RFC 3161 TSA, and verifies trust chain', async () => {
    const creds = makeSignedTestCaAndLeaf();
    const basePdf = makeManualPdfWithTextAndImage('Tender Sanction Order 2026');

    const tsaKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const caNode = readDerNode(
      Buffer.from(creds.caCertPem.replace(/-----[^-]+-----|\s+/g, ''), 'base64'),
      0,
    )!;
    const tsaServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const resp = buildMockTsaResponse(Buffer.concat(chunks), {
          privateKey: tsaKeys.privateKey,
          certDer: caNode.bytes,
        });
        res.writeHead(200, { 'Content-Type': 'application/timestamp-reply' });
        res.end(resp);
      });
    });
    await new Promise<void>((r) => tsaServer.listen(0, '127.0.0.1', () => r()));
    const tsaPort = (tsaServer.address() as { port: number }).port;

    try {
      await expect(
        signPdf(basePdf, {
          signer: { p12Buffer: creds.p12Buffer, passphrase: 'p12-secret' },
          tsaUrl: `http://127.0.0.1:${tsaPort}/tsa`,
        }),
      ).rejects.toThrow(/private/i);

      const firstSigned = await signPdf(basePdf, {
        signer: { p12Buffer: creds.p12Buffer, passphrase: 'p12-secret' },
        reason: 'Primary Approver',
        location: 'New Delhi, IN',
        docMdp: 'formFillAndSign',
        tsaUrl: `http://127.0.0.1:${tsaPort}/tsa`,
        appearance: { position: 'bottomLeft', includeDate: true },
        security: { blockPrivateNetwork: false, allowedHosts: ['127.0.0.1'] },
      });

      expect(() => optimizePdf(firstSigned, { level: 'balanced' })).toThrow(/digital signature/);

      const v1 = verifyPdfSignatures(firstSigned, { trustedCaPem: creds.caCertPem, checkExpiry: true });
      expect(v1.signed).toBe(true);
      expect(v1.signatureCount).toBe(1);
      expect(v1.allValid).toBe(true);
      expect(v1.signatures[0].hasTimestamp).toBe(true);
      expect(v1.signatures[0].docMdpPermission).toBe(2);
      expect(v1.signatures[0].chainValid).toBe(true);
      expect(v1.signatures[0].certificateTimeValid).toBe(true);

      const v1WrongCa = verifyPdfSignatures(firstSigned, { trustedCaPem: creds.otherCaCertPem });
      expect(v1WrongCa.signatures[0].chainValid).toBe(false);
      expect(v1WrongCa.allValid).toBe(false);

      const secondSigned = await signPdf(firstSigned, {
        signer: {
          certPem: creds.leafCertPem,
          chainPem: creds.caCertPem,
          sign: (data) => {
            const s = createSign('RSA-SHA256');
            s.update(data);
            return s.sign(creds.leafKeyPem);
          },
        },
        fieldName: 'CoSign2',
        reason: 'Countersigned Finance Officer',
        location: 'Mumbai, IN',
        appearance: { position: 'bottomRight' },
      });

      const v2 = verifyPdfSignatures(secondSigned, { trustedCaPem: creds.caCertPem, checkExpiry: true });
      expect(v2.signatureCount).toBe(2);
      expect(v2.allValid).toBe(true);
      expect(v2.signatures[0].digestValid).toBe(true);
      expect(v2.signatures[1].digestValid).toBe(true);
      expect(v2.signatures[1].coversWholeDocument).toBe(true);
    } finally {
      await new Promise<void>((r) => tsaServer.close(() => r()));
    }
  }, 30000);

  it('performs true content-stream & PII redaction with fail-closed self-verification', async () => {
    const validGstin = makeValidGstin('27AADCB2230M1Z');
    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setMetadata({ title: 'Secret Title Must Be Scrubbed' });
      await doc.setContent(`
        <html><body style="font-family: Arial, sans-serif; padding: 24px;">
          <p>Customer: Keep this visible invoice line</p>
          <p>Aadhaar: 2345 6789 0123 | PAN: ABCDE1234F</p>
          <p>GSTIN: ${validGstin} | Phone: +91 9876543210</p>
          <p>IFSC: SBIN0001234 | Email: alice.sharma@corp.in</p>
          <p>Project Ref: CONFIDENTIAL-CODE-99</p>
        </body></html>
      `);
      const pdf = await doc.toBuffer({ format: 'A4' });
      const res = redactPdf(pdf, {
        detect: ['aadhaar', 'pan', 'gstin', 'phone', 'ifsc', 'email'],
        search: ['CONFIDENTIAL-CODE-99'],
        burnIn: true,
        scrubMetadata: true,
      });

      expect(res.report.verified).toBe(true);
      expect(res.report.leaks).toEqual([]);
      expect(res.report.redactions).toBeGreaterThanOrEqual(6);

      const postTxt = extractText(res.bytes).join(' ');
      expect(postTxt).toContain('Keep this visible invoice line');
      expect(postTxt).not.toContain('2345 6789 0123');
      expect(postTxt).not.toContain('ABCDE1234F');
      expect(postTxt).not.toContain(validGstin);
      expect(postTxt).not.toContain('SBIN0001234');
      expect(postTxt).not.toContain('alice.sharma@corp.in');
      expect(postTxt).not.toContain('CONFIDENTIAL-CODE-99');
      expect(inspectPdf(res.bytes).metadata.title).toBeUndefined();
    } finally {
      await engine.close();
    }

    const imgPdf = makeManualPdfWithTextAndImage('Top Secret Label');
    const regRedacted = redactPdf(imgPdf, {
      regions: [{ page: 1, x: 50, y: 490, width: 150, height: 110 }],
    });
    expect(inspectPdf(regRedacted.bytes).images.length).toBe(0);
    expect(extractText(regRedacted.bytes).join(' ')).toContain('Top Secret Label');

    expect(() =>
      redactPdf(imgPdf, {
        search: ['Top Secret Label'],
        regions: [{ page: 1, x: 0, y: 0, w: 1, h: 1 }],
      }),
    ).not.toThrow();

    expect(() =>
      redactPdf(imgPdf, {
        regions: [{ page: 1, x: 0, y: 0, w: 1, h: 1 }],
        search: ['Visible Bottom Note'],
        burnIn: false,
      }),
    ).not.toThrow();

    const failDoc = makeManualPdfWithTextAndImage('Keep Unredacted');
    const regMiss = redactPdf(failDoc, { regions: [{ page: 1, x: 1, y: 1, width: 2, height: 2 }] });
    expect(regMiss.report.redactions).toBe(0);
  }, 30000);

  it('computes semantic word/layout/resource PDF diffs and generates visual redline PDFs', async () => {
    const engine = await ONEX.launch();
    try {
      const d1 = await engine.createDocument();
      await d1.setContent('<html><body><h1>Service Contract</h1><p>Monthly Fee: Rs 10000</p><p>Moved Clause Alpha</p></body></html>');
      const oldPdf = await d1.toBuffer({ format: 'A4' });

      const d2 = await engine.createDocument();
      await d2.setContent('<html><body><h1>Service Contract</h1><p>Monthly Fee: Rs 12500</p><div style="margin-top:120px;"><p>Moved Clause Alpha</p></div><p>SLA Guarantee Added</p></body></html>');
      const newPdf = await d2.toBuffer({ format: 'A4' });

      const sameDiff = diffPdfs(oldPdf, oldPdf);
      expect(sameDiff.summary.identical).toBe(true);

      const diff = diffPdfs(oldPdf, newPdf, { granularity: 'word' });
      expect(diff.summary.identical).toBe(false);
      expect(diff.summary.wordsRemoved).toBeGreaterThanOrEqual(1);
      expect(diff.summary.wordsAdded).toBeGreaterThanOrEqual(1);
      expect(diff.changes.some((c) => c.type === 'removed' && c.text.includes('10000'))).toBe(true);
      expect(diff.changes.some((c) => c.type === 'added' && c.text.includes('12500'))).toBe(true);

      const redline = buildRedlinePdf(oldPdf, newPdf);
      expect(validatePdf(redline).valid).toBe(true);
      expect(inspectPdf(redline).pageCount).toBe(1);
    } finally {
      await engine.close();
    }
  }, 30000);

  it('runs renderVerified self-auditing loop with HMAC manifest and tamper check', async () => {
    const validGstin = makeValidGstin('29ABCDE1234F1Z');
    const engine = await ONEX.launch();
    try {
      const invoiceData = {
        invoiceNumber: 'INV-VER-404',
        subtotal: 10000,
        taxTotal: 1800,
        grandTotal: 11800,
        gstin: validGstin,
      };
      const html = `
        <html><body style="font-family: Arial, sans-serif;">
          <p>Invoice No: INV-VER-404</p>
          <p>GSTIN: ${validGstin}</p>
          <table style="width:100%; border-collapse: collapse;"><thead><tr><th>Description</th><th>Amount</th></tr></thead>
          <tbody><tr><td>Audit Platform</td><td>₹10,000.00</td></tr></tbody></table>
          <p>Sub Total: ₹10,000.00 | Total Tax: ₹1,800.00 | Grand Total: ₹11,800.00</p>
        </body></html>
      `;
      const res = await engine.renderVerified(invoiceData, html, {
        format: 'A4',
        hmacSecret: 'onex-audit-key',
        expectations: {
          grandTotal: 11800,
          subtotal: 10000,
          taxTotal: 1800,
          invoiceNumber: 'INV-VER-404',
          gstin: validGstin,
          minLineItems: 1,
          verifyLineItemSum: true,
        },
      });
      expect(res.verification.passed).toBe(true);
      expect(res.manifest.hmacSha256).toMatch(/^[a-f0-9]{64}$/);

      const checkOk = verifyIntegrity(res.bytes, { hmacSecret: 'onex-audit-key' });
      expect(checkOk.valid).toBe(true);
      expect(checkOk.intact).toBe(true);
      expect(checkOk.hmacValid).toBe(true);

      const checkWrongKey = verifyIntegrity(res.bytes, { hmacSecret: 'wrong-key' });
      expect(checkWrongKey.hmacValid).toBe(false);
      expect(checkWrongKey.intact).toBe(false);

      await expect(
        engine.renderVerified(invoiceData, html, {
          expectations: { grandTotal: 99999 },
        }),
      ).rejects.toThrow(/self-audit failed/i);
    } finally {
      await engine.close();
    }
  }, 45000);

  it('builds PDF/A-3b hybrid e-invoices with EN 16931 CII XML and verified India IRP QR', async () => {
    const sellerGstin = makeValidGstin('27AADCB2230M1Z');
    const buyerGstin = makeValidGstin('29ABCDE1234F1Z');

    const irpKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claims = {
      data: JSON.stringify({
        SellerGstin: sellerGstin,
        BuyerGstin: buyerGstin,
        DocNo: 'EINV-2026-07',
        DocDt: '03/12/2026',
        DocTyp: 'INV',
        TotInvVal: 23600,
        ItemCnt: 1,
        MainHsnCode: '998314',
        Irn: 'a'.repeat(64),
        IrnDt: '2026-12-03 12:00:00',
      }),
    };
    const payloadB64 = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sigB64 = createSign('RSA-SHA256').update(`${header}.${payloadB64}`).sign(irpKeys.privateKey).toString('base64url');
    const irpJwt = `${header}.${payloadB64}.${sigB64}`;
    const irpPubPem = irpKeys.publicKey.export({ format: 'pem', type: 'spki' }) as string;

    const decoded = parseIndiaIrpQr(irpJwt, { publicKeyPem: irpPubPem });
    expect(decoded.signatureValid).toBe(true);
    expect(decoded.sellerGstinValid).toBe(true);
    expect(decoded.buyerGstinValid).toBe(true);
    expect(decoded.totalValue).toBe(23600);

    const svg = generateQrSvg(irpJwt, 120);
    expect(svg).toContain('<svg');
    expect(svg).toContain('<path');

    const ciiXml = buildCiiXml({
      invoiceNumber: 'EINV-2026-07',
      issueDate: '2026-12-03',
      currency: 'INR',
      seller: { name: 'Karigar SaaS Pvt Ltd', gstinOrVat: sellerGstin, countryCode: 'IN' },
      buyer: { name: 'GovTech Directorate', gstinOrVat: buyerGstin, countryCode: 'IN' },
      subtotal: 20000,
      taxTotal: 3600,
      grandTotal: 23600,
      lineItems: [{ description: 'Cloud Hosting', quantity: 1, rate: 20000, taxPercent: 18, amount: 20000 }],
    });
    expect(ciiXml).toContain('<rsm:CrossIndustryInvoice');
    expect(ciiXml).toContain('23600.00');

    const engine = await ONEX.launch();
    try {
      const invoiceData = {
        invoiceNumber: 'EINV-2026-07',
        issueDate: '2026-12-03',
        currency: 'INR',
        seller: { name: 'Karigar SaaS Pvt Ltd', gstinOrVat: sellerGstin, countryCode: 'IN' },
        buyer: { name: 'GovTech Directorate', gstinOrVat: buyerGstin, countryCode: 'IN' },
        subtotal: 20000,
        taxTotal: 3600,
        grandTotal: 23600,
        lineItems: [{ description: 'Cloud Hosting', quantity: 1, rate: 20000, taxPercent: 18, amount: 20000 }],
      };
      const html = `
        <html><body style="font-family: Arial, sans-serif;">
          <h1>GST TAX INVOICE</h1>
          <p>Invoice No: EINV-2026-07 | Date: 03-12-2026</p>
          <p>Seller GSTIN: ${sellerGstin} | Buyer GSTIN: ${buyerGstin}</p>
          <p>Sub Total: ₹20,000.00 | Grand Total: ₹23,600.00</p>
          <div>{{ONEX_QR}}</div>
        </body></html>
      `;
      const einv = await engine.renderEInvoice(invoiceData, html, {
        cii: { profile: 'en16931' },
        indiaQr: { irpPayload: irpJwt, publicKeyPem: irpPubPem, verifySignature: true },
      });

      expect(einv.validation.level).toBe('PDF/A-3b');
      expect(einv.validation.compliant).toBe(true);
      expect(einv.roundTrip.passed).toBe(true);
      expect(einv.qrDecoded?.irn).toBe('a'.repeat(64));
      expect(einv.bytes.toString('latin1')).toContain('pdfaid:part>3</pdfaid:part');
      const parsedEinv = parsePdf(einv.bytes);
      const { decodeStream, deref } = await import('../src/pdf/parser.js');
      const { isDict, isStream } = await import('../src/pdf/objects.js');
      const rootCat = deref(parsedEinv, parsedEinv.trailer.map.get('Root'));
      expect(isDict(rootCat)).toBe(true);
      const afArr = deref(parsedEinv, isDict(rootCat) ? rootCat.map.get('AF') : undefined);
      expect(afArr && typeof afArr === 'object' && 'kind' in afArr && afArr.kind === 'array').toBe(true);
      const firstFs = deref(parsedEinv, (afArr as { items: unknown[] }).items[0] as never);
      expect(isDict(firstFs)).toBe(true);
      const efDict = deref(parsedEinv, isDict(firstFs) ? firstFs.map.get('EF') : undefined);
      const embStm = deref(parsedEinv, isDict(efDict) ? efDict.map.get('F') : undefined);
      expect(isStream(embStm)).toBe(true);
      const decodedXml = isStream(embStm) ? decodeStream(embStm.raw, embStm.dict).toString('utf8') : '';
      expect(decodedXml).toContain('<rsm:CrossIndustryInvoice');
      expect(decodedXml).toContain('EINV-2026-07');

      await expect(
        engine.renderEInvoice(invoiceData, html, {
          indiaQr: { irpPayload: irpJwt.slice(0, -4) + 'AAAA', publicKeyPem: irpPubPem, verifySignature: true },
        }),
      ).rejects.toThrow(/IRP QR/i);

      void attachEInvoice;
      void validatePdfA;
    } finally {
      await engine.close();
    }
  }, 45000);

  it('exposes sign, redact, diff, render-verified, and einvoice over HTTP, MCP, and CLI', async () => {
    const creds = makeSignedTestCaAndLeaf();
    const validGstin = makeValidGstin('27AADCB2230M1Z');
    const engine = await ONEX.launch();
    let pdfA: Buffer;
    let pdfB: Buffer;
    try {
      const d1 = await engine.createDocument();
      await d1.setContent('<p>Offer Price: 5000 | PAN: ABCDE1234F</p>');
      pdfA = await d1.toBuffer({ format: 'A4' });

      const d2 = await engine.createDocument();
      await d2.setContent('<p>Offer Price: 6000 | PAN: ABCDE1234F</p>');
      pdfB = await d2.toBuffer({ format: 'A4' });
    } finally {
      await engine.close();
    }

    const srv = await startServer({ host: '127.0.0.1', port: 0 });
    try {
      const signRes = await fetch(`http://${srv.host}:${srv.port}/sign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pdfBase64: pdfA.toString('base64'),
          keyPem: creds.leafKeyPem,
          certPem: creds.leafCertPem,
          reason: 'HTTP Sign',
        }),
      });
      expect(signRes.status).toBe(200);
      const signedHttpBuf = Buffer.from(await signRes.arrayBuffer());
      expect(verifyPdfSignatures(signedHttpBuf).allValid).toBe(true);

      const redactRes = await fetch(`http://${srv.host}:${srv.port}/redact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64: pdfA.toString('base64'), detect: ['pan'] }),
      });
      expect(redactRes.status).toBe(200);
      const redactJson = (await redactRes.json()) as { pdfBase64: string; report: { verified: boolean } };
      expect(redactJson.report.verified).toBe(true);

      const diffRes = await fetch(`http://${srv.host}:${srv.port}/diff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPdfBase64: pdfA.toString('base64'), newPdfBase64: pdfB.toString('base64') }),
      });
      expect(diffRes.status).toBe(200);
      expect(((await diffRes.json()) as { summary: { identical: boolean } }).summary.identical).toBe(false);

      const rvRes = await fetch(`http://${srv.host}:${srv.port}/render-verified`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html: `<p>Invoice No: HTTP-RV-1 | GSTIN: ${validGstin} | Grand Total: 500</p>`,
          data: { grandTotal: 500, invoiceNumber: 'HTTP-RV-1', gstin: validGstin },
        }),
      });
      expect(rvRes.status).toBe(200);
      expect(((await rvRes.json()) as { verification: { passed: boolean } }).verification.passed).toBe(true);

      const eiRes = await fetch(`http://${srv.host}:${srv.port}/einvoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          html: `<p>Invoice No: HTTP-EI-1 | GSTIN: ${validGstin} | Grand Total: ₹500.00</p>`,
          invoiceData: {
            invoiceNumber: 'HTTP-EI-1',
            issueDate: '2026-12-03',
            seller: { name: 'Seller', gstinOrVat: validGstin },
            buyer: { name: 'Buyer' },
            grandTotal: 500,
          },
        }),
      });
      expect(eiRes.status).toBe(200);
      expect(((await eiRes.json()) as { validation: { level: string; compliant: boolean } }).validation).toMatchObject({
        level: 'PDF/A-3b',
        compliant: true,
      });
    } finally {
      await srv.close();
    }

    const mcpCtx = { security: resolveSecurity(), getEngine: () => ONEX.launch() };
    const mcpDiff = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'onex_diff_pdfs',
          arguments: { oldPdfBase64: pdfA.toString('base64'), newPdfBase64: pdfB.toString('base64') },
        },
      },
      mcpCtx,
    );
    const mcpDiffText = ((mcpDiff?.result as { content?: Array<{ text: string }> })?.content?.[0]?.text) ?? '{}';
    expect(JSON.parse(mcpDiffText).summary.identical).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'onex-v15-cli-'));
    try {
      const fA = join(dir, 'a.pdf');
      const fB = join(dir, 'b.pdf');
      const fSigned = join(dir, 'signed.pdf');
      const fRedacted = join(dir, 'redacted.pdf');
      const fRedline = join(dir, 'redline.pdf');
      const fKey = join(dir, 'leaf.key.pem');
      const fCert = join(dir, 'leaf.cert.pem');
      writeFileSync(fA, pdfA);
      writeFileSync(fB, pdfB);
      writeFileSync(fKey, creds.leafKeyPem);
      writeFileSync(fCert, creds.leafCertPem);
      const cliPath = resolve(process.cwd(), 'dist/cli.cjs');

      const rSign = spawnSync(process.execPath, [cliPath, 'sign', fA, fSigned, '--key', fKey, '--cert', fCert], { encoding: 'utf8' });
      expect(rSign.status).toBe(0);
      expect(verifyPdfSignatures(readFileSync(fSigned)).allValid).toBe(true);

      const rRedact = spawnSync(process.execPath, [cliPath, 'redact', fA, fRedacted, '--detect', 'pan'], { encoding: 'utf8' });
      expect(rRedact.status).toBe(0);
      expect(extractText(readFileSync(fRedacted)).join(' ')).not.toContain('ABCDE1234F');

      const rDiff = spawnSync(process.execPath, [cliPath, 'diff', fA, fB, '--redline', fRedline], { encoding: 'utf8' });
      expect(rDiff.status).toBe(0);
      expect(validatePdf(readFileSync(fRedline)).valid).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
