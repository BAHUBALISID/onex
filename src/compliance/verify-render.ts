import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  dict,
  isDict,
  isRef,
  isStream,
  name,
  ref,
} from '../pdf/objects.js';
import { decodeStream, deref, parsePdf } from '../pdf/parser.js';
import { writePdf } from '../pdf/writer.js';
import { extractText, inspectPdf } from '../inspect/index.js';
import { extractInvoiceData, isValidGstin, type ExtractedInvoiceData } from '../extract/tables.js';

export interface RenderVerificationExpectations {
  grandTotal?: number;
  subtotal?: number;
  taxTotal?: number;
  gstin?: string;
  gstins?: string[];
  invoiceNumber?: string;
  poNumber?: string;
  requiredTexts?: string[];
  minLineItems?: number;
  verifyLineItemSum?: boolean;
  tolerance?: number;
}

export interface RenderVerificationCheck {
  field: string;
  expected: string | number | boolean;
  actual: string | number | boolean | undefined;
  passed: boolean;
}

export interface RenderAuditReport {
  passed: boolean;
  checks: RenderVerificationCheck[];
  failures: string[];
  extracted: ExtractedInvoiceData;
}

export interface RenderManifest {
  version: number;
  timestamp: string;
  sourceSha256: string;
  contentSha256: string;
  pageCount: number;
  grandTotal?: number;
  invoiceNumber?: string;
  gstins: string[];
  hmacSha256?: string;
}

export interface IntegrityVerificationResult {
  valid: boolean;
  intact: boolean;
  hmacValid: boolean | null;
  manifest: RenderManifest | null;
  mismatches: string[];
  reason?: string;
}

function stableCanonicalJson(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableCanonicalJson).join(',') + ']';
  const keys = Object.keys(val as Record<string, unknown>).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableCanonicalJson((val as Record<string, unknown>)[k])).join(',') + '}';
}

function approxEqual(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol;
}

export function verifyRenderedOutput(
  pdfBytes: Buffer,
  data: Record<string, unknown> = {},
  expectations: RenderVerificationExpectations = {},
): RenderAuditReport {
  const extracted = extractInvoiceData(pdfBytes);
  const fullTextNorm = extractText(pdfBytes).join(' ').replace(/\s+/g, ' ').trim();
  const tol = expectations.tolerance ?? 0.05;
  const checks: RenderVerificationCheck[] = [];
  const failures: string[] = [];

  const pushCheck = (
    field: string,
    expected: string | number | boolean,
    actual: string | number | boolean | undefined,
    passed: boolean,
  ): void => {
    checks.push({ field, expected, actual, passed });
    if (!passed) {
      failures.push(`${field}: expected ${String(expected)}, extracted ${String(actual)}`);
    }
  };

  const expTotal =
    expectations.grandTotal ??
    (typeof data.grandTotal === 'number'
      ? data.grandTotal
      : typeof data.total === 'number'
        ? data.total
        : undefined);
  if (expTotal !== undefined) {
    const ok = extracted.grandTotal !== undefined && approxEqual(extracted.grandTotal, expTotal, tol);
    pushCheck('grandTotal', expTotal, extracted.grandTotal, ok);
  }

  const expSub = expectations.subtotal ?? (typeof data.subtotal === 'number' ? data.subtotal : undefined);
  if (expSub !== undefined) {
    const ok = extracted.subtotal !== undefined && approxEqual(extracted.subtotal, expSub, tol);
    pushCheck('subtotal', expSub, extracted.subtotal, ok);
  }

  const expTax = expectations.taxTotal ?? (typeof data.taxTotal === 'number' ? data.taxTotal : undefined);
  if (expTax !== undefined) {
    const ok = extracted.taxTotal !== undefined && approxEqual(extracted.taxTotal, expTax, tol);
    pushCheck('taxTotal', expTax, extracted.taxTotal, ok);
  }

  const expInvNo =
    expectations.invoiceNumber ??
    (typeof data.invoiceNumber === 'string' ? data.invoiceNumber : undefined);
  if (expInvNo) {
    const ok =
      extracted.invoiceNumber?.toLowerCase() === expInvNo.toLowerCase() ||
      fullTextNorm.includes(expInvNo);
    pushCheck('invoiceNumber', expInvNo, extracted.invoiceNumber, ok);
  }

  if (expectations.poNumber) {
    const ok =
      extracted.poNumber?.toLowerCase() === expectations.poNumber.toLowerCase() ||
      fullTextNorm.includes(expectations.poNumber);
    pushCheck('poNumber', expectations.poNumber, extracted.poNumber, ok);
  }

  const expectedGstins: string[] = [];
  if (expectations.gstin) expectedGstins.push(expectations.gstin.toUpperCase());
  if (expectations.gstins) {
    for (const g of expectations.gstins) expectedGstins.push(g.toUpperCase());
  }
  if (typeof data.gstin === 'string' && !expectedGstins.includes(data.gstin.toUpperCase())) {
    expectedGstins.push(data.gstin.toUpperCase());
  }
  for (const g of expectedGstins) {
    const checksumOk = isValidGstin(g);
    const present = extracted.gstins.some((item) => item.value === g && item.validChecksum) ||
      (checksumOk && fullTextNorm.toUpperCase().includes(g));
    pushCheck(`gstin:${g}`, g, extracted.gstins.find((item) => item.value === g)?.value, present);
  }

  for (const gItem of extracted.gstins) {
    if (!gItem.validChecksum) {
      pushCheck(`gstinChecksum:${gItem.value}`, true, false, false);
    }
  }

  if (expectations.requiredTexts) {
    for (const txt of expectations.requiredTexts) {
      const compact = txt.replace(/\s+/g, '');
      const haystackCompact = fullTextNorm.replace(/\s+/g, '');
      const ok = fullTextNorm.includes(txt) || haystackCompact.includes(compact);
      pushCheck(`text:${txt.slice(0, 40)}`, true, ok, ok);
    }
  }

  if (expectations.minLineItems !== undefined) {
    const ok = extracted.lineItems.length >= expectations.minLineItems;
    pushCheck('minLineItems', expectations.minLineItems, extracted.lineItems.length, ok);
  }

  if (expectations.verifyLineItemSum && extracted.lineItems.length > 0 && extracted.subtotal !== undefined) {
    const lineSum = extracted.lineItems.reduce((acc, it) => acc + (it.amount ?? 0), 0);
    if (lineSum > 0) {
      const ok = approxEqual(lineSum, extracted.subtotal, Math.max(tol, 1));
      pushCheck('lineItemSumVsSubtotal', extracted.subtotal, lineSum, ok);
    }
  }

  return {
    passed: failures.length === 0,
    checks,
    failures,
    extracted,
  };
}

function computeContentSha256(pdfBytes: Buffer): {
  sha256: string;
  pageCount: number;
  extracted: ExtractedInvoiceData;
} {
  const parsed = parsePdf(pdfBytes);
  const insp = inspectPdf(parsed);
  const extracted = extractInvoiceData(parsed);
  const pagesText = extractText(parsed).map((t) => t.replace(/\s+/g, ' ').trim());
  const h = createHash('sha256');
  h.update(String(insp.pageCount));
  h.update('\0');
  h.update(JSON.stringify(pagesText));
  h.update('\0');
  h.update(
    JSON.stringify({
      invoiceNumber: extracted.invoiceNumber ?? null,
      grandTotal: extracted.grandTotal ?? null,
      subtotal: extracted.subtotal ?? null,
      gstins: extracted.gstins.map((g) => g.value),
    }),
  );
  return { sha256: h.digest('hex'), pageCount: insp.pageCount, extracted };
}

function escapeXmlChars(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function injectManifestIntoXmp(existingXml: string | null, manifestJson: string): Buffer {
  const b64 = Buffer.from(manifestJson, 'utf8').toString('base64');
  const tag = `<onex:manifest xmlns:onex="https://onex.dev/ns/1.0/">${escapeXmlChars(b64)}</onex:manifest>`;
  if (existingXml && /<\/rdf:Description>/i.test(existingXml)) {
    const cleaned = existingXml.replace(/<onex:manifest[\s\S]*?<\/onex:manifest>/gi, '');
    return Buffer.from(cleaned.replace(/<\/rdf:Description>/i, `   ${tag}\n  </rdf:Description>`), 'utf8');
  }
  const xml = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:onex="https://onex.dev/ns/1.0/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   ${tag}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  return Buffer.from(xml, 'utf8');
}

export function embedRenderManifest(
  pdfBytes: Buffer,
  sourceData: unknown,
  opts: { hmacSecret?: string | Buffer } = {},
): { bytes: Buffer; manifest: RenderManifest } {
  const { sha256: contentSha256, pageCount, extracted } = computeContentSha256(pdfBytes);
  const sourceSha256 = createHash('sha256').update(stableCanonicalJson(sourceData ?? {})).digest('hex');

  const manifest: RenderManifest = {
    version: 1,
    timestamp: new Date().toISOString(),
    sourceSha256,
    contentSha256,
    pageCount,
    grandTotal: extracted.grandTotal,
    invoiceNumber: extracted.invoiceNumber,
    gstins: extracted.gstins.map((g) => g.value),
  };
  if (opts.hmacSecret) {
    manifest.hmacSha256 = createHmac('sha256', opts.hmacSecret)
      .update(stableCanonicalJson(manifest))
      .digest('hex');
  }

  const parsed = parsePdf(pdfBytes);
  const rootRef = parsed.trailer.map.get('Root');
  const root = deref(parsed, rootRef);
  if (!isDict(root)) throw new Error('Cannot embed manifest: invalid PDF Catalog');

  const existingMetaRef = root.map.get('Metadata');
  const existingMeta = deref(parsed, existingMetaRef);
  let existingXml: string | null = null;
  if (isStream(existingMeta)) {
    try {
      existingXml = decodeStream(existingMeta.raw, existingMeta.dict).toString('utf8');
    } catch {
      existingXml = existingMeta.raw.toString('utf8');
    }
  }
  const newXmp = injectManifestIntoXmp(existingXml, JSON.stringify(manifest));

  if (isStream(existingMeta)) {
    existingMeta.raw = newXmp;
    existingMeta.dict.map.delete('Filter');
    existingMeta.dict.map.delete('DecodeParms');
    existingMeta.dict.map.set('Length', newXmp.length);
  } else {
    const xmpNum = parsed.maxObjNum + 1;
    parsed.maxObjNum = xmpNum;
    parsed.objects.set(xmpNum, {
      num: xmpNum,
      gen: 0,
      object: {
        kind: 'stream',
        dict: dict({ Type: name('Metadata'), Subtype: name('XML'), Length: newXmp.length }),
        raw: newXmp,
      },
    });
    root.map.set('Metadata', ref(xmpNum, 0));
  }

  const hasPdfA =
    (existingXml && existingXml.includes('pdfaid:part')) ||
    isRef(root.map.get('OutputIntents')) ||
    root.map.has('OutputIntents');
  const isPdfA1b = Boolean(existingXml && existingXml.includes('pdfaid:part>1'));

  const written = writePdf(parsed, {
    objectStreams: !isPdfA1b,
    classicXref: isPdfA1b,
    pdfVersion: isPdfA1b ? '1.4' : '1.7',
    compressionLevel: hasPdfA ? 9 : 6,
  });

  return { bytes: written.bytes, manifest };
}

export function verifyIntegrity(
  pdfInput: Buffer,
  opts: { hmacSecret?: string | Buffer } = {},
): IntegrityVerificationResult {
  const parsed = parsePdf(pdfInput);
  const root = deref(parsed, parsed.trailer.map.get('Root'));
  if (!isDict(root)) {
    return { valid: false, intact: false, hmacValid: null, manifest: null, mismatches: ['Missing Catalog'], reason: 'Missing PDF Catalog' };
  }

  const metaStream = deref(parsed, root.map.get('Metadata'));
  if (!isStream(metaStream)) {
    return {
      valid: false,
      intact: false,
      hmacValid: null,
      manifest: null,
      mismatches: ['Missing ONEX XMP render manifest'],
      reason: 'Document contains no /Metadata stream',
    };
  }

  let xml = '';
  try {
    xml = decodeStream(metaStream.raw, metaStream.dict).toString('utf8');
  } catch {
    xml = metaStream.raw.toString('utf8');
  }

  const m = xml.match(/<onex:manifest[^>]*>([^<]+)<\/onex:manifest>/i);
  if (!m) {
    return {
      valid: false,
      intact: false,
      hmacValid: null,
      manifest: null,
      mismatches: ['Missing <onex:manifest> payload in XMP'],
      reason: 'No embedded ONEX render manifest found',
    };
  }

  let manifest: RenderManifest;
  try {
    manifest = JSON.parse(Buffer.from(m[1].trim(), 'base64').toString('utf8')) as RenderManifest;
  } catch {
    return {
      valid: false,
      intact: false,
      hmacValid: null,
      manifest: null,
      mismatches: ['Malformed base64/JSON manifest payload'],
      reason: 'Corrupt ONEX manifest',
    };
  }

  const mismatches: string[] = [];
  const current = computeContentSha256(pdfInput);
  if (current.sha256 !== manifest.contentSha256) {
    mismatches.push(`contentSha256 mismatch (expected ${manifest.contentSha256}, computed ${current.sha256})`);
  }
  if (current.pageCount !== manifest.pageCount) {
    mismatches.push(`pageCount changed (${manifest.pageCount} -> ${current.pageCount})`);
  }
  if (manifest.grandTotal !== undefined && current.extracted.grandTotal !== manifest.grandTotal) {
    mismatches.push(`grandTotal changed (${manifest.grandTotal} -> ${String(current.extracted.grandTotal)})`);
  }

  let hmacValid: boolean | null = null;
  if (opts.hmacSecret) {
    if (!manifest.hmacSha256) {
      hmacValid = false;
      mismatches.push('Manifest lacks hmacSha256 signature');
    } else {
      const unsignedCopy: RenderManifest = {
        version: manifest.version,
        timestamp: manifest.timestamp,
        sourceSha256: manifest.sourceSha256,
        contentSha256: manifest.contentSha256,
        pageCount: manifest.pageCount,
        grandTotal: manifest.grandTotal,
        invoiceNumber: manifest.invoiceNumber,
        gstins: manifest.gstins,
      };
      const expectedHmac = createHmac('sha256', opts.hmacSecret)
        .update(stableCanonicalJson(unsignedCopy))
        .digest('hex');
      const a = Buffer.from(manifest.hmacSha256, 'hex');
      const b = Buffer.from(expectedHmac, 'hex');
      hmacValid = a.length === b.length && timingSafeEqual(a, b);
      if (!hmacValid) mismatches.push('Manifest HMAC-SHA256 verification failed');
    }
  }

  const intact = mismatches.length === 0;
  return {
    valid: intact,
    intact,
    hmacValid,
    manifest,
    mismatches,
    ...(intact ? {} : { reason: mismatches.join('; ') }),
  };
}
