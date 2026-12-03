import { createHash, createVerify, timingSafeEqual, X509Certificate } from 'node:crypto';
import {
  array,
  dict,
  isArray,
  isDict,
  isName,
  isRef,
  isStream,
  isString,
  name,
  ref,
  str,
  type IndirectObject,
  type PdfDict,
  type PdfObject,
  type PdfStream,
  type ParsedPdf,
} from '../pdf/objects.js';
import { parsePdf, deref, decodeStream } from '../pdf/parser.js';
import { writePdf } from '../pdf/writer.js';
import { inspectPdf, decodePdfText } from '../inspect/index.js';
import { assertNotSignedForMutation, isParsedPdfSigned } from '../pdf/signature-guard.js';

export type PdfALevel = 'PDF/A-1b' | 'PDF/A-2b';

export interface PdfAIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
}

export interface PdfAValidationResult {
  compliant: boolean;
  level: PdfALevel;
  issues: PdfAIssue[];
}

export interface EnforcePdfAOptions {
  level?: PdfALevel;
  title?: string;
  author?: string;
  throwOnUnembeddedFonts?: boolean;
  allowModifySigned?: boolean;
}

export interface EnforcePdfAResult {
  bytes: Buffer;
  validation: PdfAValidationResult;
  strippedActions: number;
}

export interface PdfSignatureCertificateInfo {
  subject: string;
  issuer: string;
  serialNumber: string;
  validFrom: string;
  validTo: string;
  fingerprint256: string;
}

export interface PdfSignatureInfo {
  fieldName?: string;
  signerName?: string;
  reason?: string;
  location?: string;
  signingTime?: string;
  subFilter?: string;
  byteRange: [number, number, number, number] | null;
  byteRangeValid: boolean;
  coversWholeDocument: boolean;
  trailingBytesAfterSignature: number;
  digestAlgorithm: string | null;
  digestValid: boolean | null;
  signatureValid: boolean | null;
  overallValid: boolean;
  certificates: PdfSignatureCertificateInfo[];
  errors: string[];
}

export interface PdfSignatureVerificationResult {
  signed: boolean;
  signatureCount: number;
  allValid: boolean;
  signatures: PdfSignatureInfo[];
}

interface DerNode {
  tag: number;
  constructed: boolean;
  headerLen: number;
  contentStart: number;
  end: number;
  bytes: Buffer;
  children: DerNode[];
}

function readDerNode(buf: Buffer, offset: number): DerNode | null {
  if (offset >= buf.length) return null;
  const tag = buf[offset];
  const constructed = (tag & 0x20) !== 0;
  let pos = offset + 1;
  if (pos >= buf.length) return null;
  let len = buf[pos++];
  if (len & 0x80) {
    const numBytes = len & 0x7f;
    if (numBytes === 0 || numBytes > 4 || pos + numBytes > buf.length) return null;
    len = 0;
    for (let i = 0; i < numBytes; i++) {
      len = (len << 8) | buf[pos++];
    }
  }
  const end = pos + len;
  if (end > buf.length) return null;
  const children: DerNode[] = [];
  if (constructed) {
    let cur = pos;
    while (cur < end) {
      const child = readDerNode(buf, cur);
      if (!child || child.end <= cur) break;
      children.push(child);
      cur = child.end;
    }
  }
  return {
    tag,
    constructed,
    headerLen: pos - offset,
    contentStart: pos,
    end,
    bytes: buf.subarray(offset, end),
    children,
  };
}

function decodeOid(buf: Buffer): string {
  if (buf.length === 0) return '';
  const first = buf[0];
  const parts = [Math.floor(first / 40), first % 40];
  let val = 0;
  for (let i = 1; i < buf.length; i++) {
    const b = buf[i];
    val = (val << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(val);
      val = 0;
    }
  }
  return parts.join('.');
}

const DIGEST_OIDS: Record<string, string> = {
  '1.3.14.3.2.26': 'sha1',
  '2.16.840.1.101.3.4.2.1': 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
  '2.16.840.1.101.3.4.2.4': 'sha224',
};

const SIG_OIDS_TO_NODE_ALG: Record<string, string> = {
  '1.2.840.113549.1.1.5': 'sha1',
  '1.2.840.113549.1.1.11': 'sha256',
  '1.2.840.113549.1.1.12': 'sha384',
  '1.2.840.113549.1.1.13': 'sha512',
  '1.2.840.113549.1.1.14': 'sha224',
  '1.2.840.10045.4.3.2': 'sha256',
  '1.2.840.10045.4.3.3': 'sha384',
  '1.2.840.10045.4.3.4': 'sha512',
};

function verifyPkcs7(
  derRaw: Buffer,
  signedPayload: Buffer,
): {
  digestAlgorithm: string | null;
  digestValid: boolean | null;
  signatureValid: boolean | null;
  certificates: PdfSignatureCertificateInfo[];
  errors: string[];
} {
  const errors: string[] = [];
  const certs: X509Certificate[] = [];
  const certInfos: PdfSignatureCertificateInfo[] = [];

  const root = readDerNode(derRaw, 0);
  if (!root || root.tag !== 0x30 || root.children.length < 2) {
    return {
      digestAlgorithm: null,
      digestValid: false,
      signatureValid: false,
      certificates: [],
      errors: ['Invalid CMS/PKCS#7 ContentInfo DER structure'],
    };
  }

  const contentTypeNode = root.children[0];
  const contentTypeOid = contentTypeNode.tag === 0x06
    ? decodeOid(derRaw.subarray(contentTypeNode.contentStart, contentTypeNode.end))
    : '';
  if (contentTypeOid !== '1.2.840.113549.1.7.2') {
    errors.push(`Unexpected CMS contentType OID: ${contentTypeOid || 'unknown'}`);
  }

  const signedDataWrapper = root.children[1];
  const signedData = signedDataWrapper.children[0];
  if (!signedData || signedData.tag !== 0x30 || signedData.children.length < 4) {
    return {
      digestAlgorithm: null,
      digestValid: false,
      signatureValid: false,
      certificates: [],
      errors: [...errors, 'Malformed CMS SignedData sequence'],
    };
  }

  let signerInfosNode: DerNode | null = null;
  for (const child of signedData.children) {
    if (child.tag === 0xa0) {
      for (const certNode of child.children) {
        try {
          const x509 = new X509Certificate(certNode.bytes);
          certs.push(x509);
          certInfos.push({
            subject: x509.subject,
            issuer: x509.issuer,
            serialNumber: x509.serialNumber,
            validFrom: x509.validFrom,
            validTo: x509.validTo,
            fingerprint256: x509.fingerprint256,
          });
        } catch {
        }
      }
    } else if (child.tag === 0x31) {
      signerInfosNode = child;
    }
  }

  if (!signerInfosNode || signerInfosNode.children.length === 0) {
    return {
      digestAlgorithm: null,
      digestValid: false,
      signatureValid: false,
      certificates: certInfos,
      errors: [...errors, 'No SignerInfo entries found in PKCS#7 SignedData'],
    };
  }

  const signerInfo = signerInfosNode.children[0];
  let digestAlg: string | null = null;
  let signedAttrsNode: DerNode | null = null;
  let sigAlgNode: DerNode | null = null;
  let sigOctetsNode: DerNode | null = null;

  let seenDigestAlg = false;
  for (const field of signerInfo.children) {
    if (field.tag === 0x30 && !seenDigestAlg && field.children[0]?.tag === 0x06) {
      const oid = decodeOid(derRaw.subarray(field.children[0].contentStart, field.children[0].end));
      if (DIGEST_OIDS[oid]) {
        digestAlg = DIGEST_OIDS[oid];
        seenDigestAlg = true;
        continue;
      }
    }
    if (field.tag === 0xa0) {
      signedAttrsNode = field;
      continue;
    }
    if (field.tag === 0x30 && seenDigestAlg && !sigAlgNode) {
      sigAlgNode = field;
      continue;
    }
    if (field.tag === 0x04 && sigAlgNode && !sigOctetsNode) {
      sigOctetsNode = field;
    }
  }

  if (!digestAlg && sigAlgNode?.children[0]?.tag === 0x06) {
    const sOid = decodeOid(derRaw.subarray(sigAlgNode.children[0].contentStart, sigAlgNode.children[0].end));
    digestAlg = SIG_OIDS_TO_NODE_ALG[sOid] ?? null;
  }

  if (!digestAlg) {
    return {
      digestAlgorithm: null,
      digestValid: null,
      signatureValid: false,
      certificates: certInfos,
      errors: [...errors, 'Unsupported or missing digest algorithm OID'],
    };
  }

  const computedDigest = createHash(digestAlg).update(signedPayload).digest();
  let digestValid: boolean | null = null;
  let verifyInput: Buffer = signedPayload;

  if (signedAttrsNode) {
    for (const attr of signedAttrsNode.children) {
      if (attr.tag !== 0x30 || attr.children.length < 2) continue;
      const oidNode = attr.children[0];
      if (oidNode.tag !== 0x06) continue;
      const oid = decodeOid(derRaw.subarray(oidNode.contentStart, oidNode.end));
      if (oid === '1.2.840.113549.1.9.4') {
        const valSet = attr.children[1];
        const oct = valSet?.children[0];
        if (oct && oct.tag === 0x04) {
          const embedded = derRaw.subarray(oct.contentStart, oct.end);
          digestValid = embedded.length === computedDigest.length && timingSafeEqual(embedded, computedDigest);
        }
      }
    }
    const retagged = Buffer.from(signedAttrsNode.bytes);
    retagged[0] = 0x31;
    verifyInput = retagged;
  } else {
    digestValid = true;
  }

  if (digestValid === false) {
    errors.push('Document digest mismatch: PDF bytes covered by /ByteRange were modified after signing');
  }

  let signatureValid: boolean | null = null;
  if (sigOctetsNode && certs.length > 0) {
    const sigBytes = derRaw.subarray(sigOctetsNode.contentStart, sigOctetsNode.end);
    const verifyAlg =
      sigAlgNode?.children[0]?.tag === 0x06
        ? SIG_OIDS_TO_NODE_ALG[decodeOid(derRaw.subarray(sigAlgNode.children[0].contentStart, sigAlgNode.children[0].end))] ?? digestAlg
        : digestAlg;
    signatureValid = false;
    for (const cert of certs) {
      try {
        const verifier = createVerify(verifyAlg);
        verifier.update(verifyInput);
        verifier.end();
        if (verifier.verify(cert.publicKey, sigBytes)) {
          signatureValid = true;
          break;
        }
      } catch {
      }
    }
    if (!signatureValid) {
      errors.push('Cryptographic PKCS#7 signature verification failed against embedded certificate(s)');
    }
  } else {
    signatureValid = false;
    errors.push('Missing signature bytes or X.509 certificate in PKCS#7 SignedData');
  }

  return {
    digestAlgorithm: digestAlg,
    digestValid,
    signatureValid,
    certificates: certInfos,
    errors,
  };
}

export function isSignedPdf(input: Buffer | ParsedPdf): boolean {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  return isParsedPdfSigned(parsed);
}

export function verifyPdfSignatures(input: Buffer | ParsedPdf): PdfSignatureVerificationResult {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const bytes = parsed.bytes;
  const sigObjects: Array<{ dict: PdfDict; fieldName?: string }> = [];
  const seenSigDicts = new Set<PdfDict>();

  for (const [, io] of parsed.objects) {
    if (!isDict(io.object)) continue;
    const sub = io.object.map.get('Subtype');
    const ft = io.object.map.get('FT');
    if (isName(sub) && sub.name === 'Widget' && isName(ft) && ft.name === 'Sig') {
      const vObj = deref(parsed, io.object.map.get('V'));
      if (isDict(vObj) && !seenSigDicts.has(vObj)) {
        seenSigDicts.add(vObj);
        const t = io.object.map.get('T');
        sigObjects.push({ dict: vObj, fieldName: isString(t) ? decodePdfText(t.raw) : undefined });
      }
    }
  }

  for (const [, io] of parsed.objects) {
    if (!isDict(io.object)) continue;
    const tp = io.object.map.get('Type');
    if (isName(tp) && tp.name === 'Sig' && !seenSigDicts.has(io.object)) {
      seenSigDicts.add(io.object);
      sigObjects.push({ dict: io.object });
    }
  }

  if (sigObjects.length === 0) {
    return { signed: false, signatureCount: 0, allValid: false, signatures: [] };
  }

  const signatures: PdfSignatureInfo[] = [];

  for (const entry of sigObjects) {
    const sd = entry.dict;
    const errors: string[] = [];
    const brRaw = deref(parsed, sd.map.get('ByteRange'));
    let byteRange: [number, number, number, number] | null = null;
    if (isArray(brRaw) && brRaw.items.length === 4 && brRaw.items.every((x) => typeof x === 'number')) {
      byteRange = [
        brRaw.items[0] as number,
        brRaw.items[1] as number,
        brRaw.items[2] as number,
        brRaw.items[3] as number,
      ];
    }

    const contentsObj = deref(parsed, sd.map.get('Contents'));
    const contentsBuf = isString(contentsObj) ? contentsObj.raw : null;

    let byteRangeValid = false;
    let coversWholeDocument = false;
    let trailingBytes = 0;

    if (!byteRange) {
      errors.push('Missing or invalid /ByteRange array');
    } else {
      const [b0, l0, b1, l1] = byteRange;
      if (b0 !== 0 || l0 < 0 || l1 < 0 || b0 + l0 >= b1 || b1 + l1 > bytes.length) {
        errors.push(`Invalid /ByteRange bounds [${b0}, ${l0}, ${b1}, ${l1}] for file size ${bytes.length}`);
      } else {
        const gap = bytes.subarray(b0 + l0, b1).toString('latin1').trim();
        if (!gap.startsWith('<') || !gap.endsWith('>')) {
          errors.push('/ByteRange gap does not cleanly bound hex /Contents signature');
        } else {
          byteRangeValid = true;
        }
        trailingBytes = bytes.length - (b1 + l1);
        coversWholeDocument = trailingBytes === 0;
        if (!coversWholeDocument) {
          errors.push(`${trailingBytes} byte(s) appended or modified after signature /ByteRange`);
        }
      }
    }

    const getStrField = (key: string): string | undefined => {
      const v = deref(parsed, sd.map.get(key));
      return isString(v) ? decodePdfText(v.raw) : undefined;
    };
    const subFilterObj = deref(parsed, sd.map.get('SubFilter'));
    const subFilter = isName(subFilterObj) ? subFilterObj.name : undefined;

    let digestAlgorithm: string | null = null;
    let digestValid: boolean | null = null;
    let signatureValid: boolean | null = null;
    let certificates: PdfSignatureCertificateInfo[] = [];

    if (byteRangeValid && byteRange && contentsBuf && contentsBuf.length > 0) {
      const [b0, l0, b1, l1] = byteRange;
      const signedBytes = Buffer.concat([bytes.subarray(b0, b0 + l0), bytes.subarray(b1, b1 + l1)]);
      const pkcs = verifyPkcs7(contentsBuf, signedBytes);
      digestAlgorithm = pkcs.digestAlgorithm;
      digestValid = pkcs.digestValid;
      signatureValid = pkcs.signatureValid;
      certificates = pkcs.certificates;
      errors.push(...pkcs.errors);
    } else if (!contentsBuf || contentsBuf.length === 0) {
      errors.push('Missing /Contents PKCS#7 DER payload');
    }

    const overallValid =
      byteRangeValid && coversWholeDocument && digestValid === true && signatureValid === true;

    signatures.push({
      fieldName: entry.fieldName,
      signerName: getStrField('Name'),
      reason: getStrField('Reason'),
      location: getStrField('Location'),
      signingTime: getStrField('M'),
      subFilter,
      byteRange,
      byteRangeValid,
      coversWholeDocument,
      trailingBytesAfterSignature: trailingBytes,
      digestAlgorithm,
      digestValid,
      signatureValid,
      overallValid,
      certificates,
      errors,
    });
  }

  return {
    signed: true,
    signatureCount: signatures.length,
    allValid: signatures.every((s) => s.overallValid),
    signatures,
  };
}

const FORBIDDEN_PDFA_KEYS = new Set(['JavaScript', 'JS', 'Launch', 'URI', 'Sound', 'Movie', 'RichMedia', 'EmbeddedFiles']);

function scanForbiddenFeatures(
  parsed: ParsedPdf,
  level: PdfALevel,
  issues: PdfAIssue[],
): void {
  let foundJsOrMedia = false;
  let foundUri = false;
  let foundObjStm = false;
  let foundTransparency = false;

  const inspectDict = (obj: PdfObject, depth: number): void => {
    if (depth > 64 || obj === null || typeof obj !== 'object') return;
    if (isArray(obj)) {
      for (const item of obj.items) inspectDict(item, depth + 1);
      return;
    }
    const d = isDict(obj) ? obj : isStream(obj) ? obj.dict : null;
    if (!d) return;

    if (isStream(obj)) {
      const t = d.map.get('Type');
      if (isName(t) && (t.name === 'ObjStm' || t.name === 'XRef')) foundObjStm = true;
    }

    if (
      d.map.has('JavaScript') ||
      d.map.has('JS') ||
      d.map.has('Launch') ||
      d.map.has('Sound') ||
      d.map.has('Movie') ||
      d.map.has('RichMedia') ||
      d.map.has('EmbeddedFiles')
    ) {
      foundJsOrMedia = true;
    }
    const sAction = d.map.get('S');
    if (isName(sAction) && (sAction.name === 'JavaScript' || sAction.name === 'Launch' || sAction.name === 'Sound' || sAction.name === 'Movie')) {
      foundJsOrMedia = true;
    }
    if (d.map.has('URI') || (isName(sAction) && sAction.name === 'URI')) {
      foundUri = true;
    }
    if (d.map.has('SMask') && !isName(d.map.get('SMask'))) {
      foundTransparency = true;
    }
    const caBig = d.map.get('CA');
    const caSmall = d.map.get('ca');
    if ((typeof caBig === 'number' && caBig < 1) || (typeof caSmall === 'number' && caSmall < 1)) {
      foundTransparency = true;
    }

    for (const v of d.map.values()) {
      if (v && typeof v === 'object' && !isRef(v)) {
        inspectDict(v, depth + 1);
      }
    }
  };

  for (const [, io] of parsed.objects) {
    if (io.object) inspectDict(io.object, 0);
  }

  if (foundJsOrMedia) {
    issues.push({ level: 'error', code: 'PDFA_FORBIDDEN_ACTION_OR_MEDIA', message: 'PDF/A forbids JavaScript, Launch, EmbeddedFiles, Sound/Movie/RichMedia' });
  }
  if (foundUri) {
    issues.push({ level: 'error', code: 'PDFA_EXTERNAL_URI', message: 'PDF/A forbids external URI link actions (/URI)' });
  }
  if (level === 'PDF/A-1b' && foundObjStm) {
    issues.push({ level: 'error', code: 'PDFA1_OBJECT_STREAMS', message: 'PDF/A-1b forbids PDF 1.5+ object streams (/ObjStm) and XRef streams' });
  }
  if (level === 'PDF/A-1b' && foundTransparency) {
    issues.push({ level: 'error', code: 'PDFA1_TRANSPARENCY', message: 'PDF/A-1b forbids transparency (/SMask or alpha < 1.0)' });
  }
}

export function validatePdfA(input: Buffer | ParsedPdf, level: PdfALevel = 'PDF/A-2b'): PdfAValidationResult {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const insp = inspectPdf(parsed);
  const issues: PdfAIssue[] = [];

  if (insp.encrypted || parsed.trailer.map.has('Encrypt')) {
    issues.push({ level: 'error', code: 'PDFA_ENCRYPTED', message: 'PDF/A forbids encrypted documents' });
  }

  if (level === 'PDF/A-1b') {
    const ver = parseFloat(insp.pdfVersion);
    if (Number.isFinite(ver) && ver > 1.4) {
      issues.push({ level: 'error', code: 'PDFA1_VERSION', message: `PDF/A-1b requires PDF 1.4 header (found ${insp.pdfVersion})` });
    }
  }

  for (const font of insp.fonts) {
    if (!font.embedded) {
      issues.push({ level: 'error', code: 'PDFA_UNEMBEDDED_FONT', message: `Font "${font.baseName}" is not embedded` });
    }
  }

  scanForbiddenFeatures(parsed, level, issues);

  const root = deref(parsed, parsed.trailer.map.get('Root'));
  const catalog = isDict(root) ? root : dict({});

  const metaStream = deref(parsed, catalog.map.get('Metadata'));
  if (!isStream(metaStream)) {
    issues.push({ level: 'error', code: 'PDFA_MISSING_XMP_METADATA', message: 'Catalog missing /Metadata XMP stream' });
  } else {
    if (level === 'PDF/A-1b' && metaStream.dict.map.has('Filter')) {
      issues.push({ level: 'error', code: 'PDFA1_COMPRESSED_METADATA', message: 'PDF/A-1b requires XMP /Metadata stream to be uncompressed' });
    }
    let metaBytes = metaStream.raw;
    try {
      metaBytes = decodeStream(metaStream.raw, metaStream.dict);
    } catch {
    }
    const xml = metaBytes.toString('utf8');
    const expectedPart = level === 'PDF/A-1b' ? '1' : '2';
    const hasPart = new RegExp(`pdfaid:part>${expectedPart}<|pdfaid:part="${expectedPart}"`).test(xml);
    const hasConf = /pdfaid:conformance>[AB]<|pdfaid:conformance="[AB]"/.test(xml);
    if (!hasPart || !hasConf) {
      issues.push({ level: 'error', code: 'PDFA_INVALID_XMP_DECLARATION', message: `XMP Metadata lacks valid pdfaid:part=${expectedPart} & pdfaid:conformance=B` });
    }
  }

  const outIntents = deref(parsed, catalog.map.get('OutputIntents'));
  let validIntent = false;
  if (isArray(outIntents)) {
    for (const item of outIntents.items) {
      const oid = deref(parsed, item);
      if (isDict(oid) && isName(oid.map.get('S')) && (oid.map.get('S') as { name: string }).name === 'GTS_PDFA1') {
        const icc = deref(parsed, oid.map.get('DestOutputProfile'));
        if (isStream(icc) && icc.raw.length >= 128) {
          validIntent = true;
          break;
        }
      }
    }
  }
  if (!validIntent) {
    issues.push({ level: 'error', code: 'PDFA_MISSING_OUTPUT_INTENT', message: 'Catalog missing /OutputIntents (/S /GTS_PDFA1) with valid ICC profile' });
  }

  return {
    compliant: !issues.some((i) => i.level === 'error'),
    level,
    issues,
  };
}

function buildMinimalSrgbIccProfile(): Buffer {
  const headerSize = 128;
  const tagCount = 5;
  const tableStart = headerSize + 4;
  const tableSize = tagCount * 12;
  let dataOffset = tableStart + tableSize;
  const align4 = (n: number): number => (n + 3) & ~3;

  const mkXyzTag = (x: number, y: number, z: number): Buffer => {
    const b = Buffer.alloc(20);
    b.write('XYZ ', 0, 'ascii');
    b.writeInt32BE(Math.round(x * 65536), 8);
    b.writeInt32BE(Math.round(y * 65536), 12);
    b.writeInt32BE(Math.round(z * 65536), 16);
    return b;
  };

  const mkDescTag = (label: string): Buffer => {
    const txt = Buffer.from(label + '\0', 'ascii');
    const b = Buffer.alloc(align4(90 + txt.length));
    b.write('desc', 0, 'ascii');
    b.writeUInt32BE(txt.length, 8);
    txt.copy(b, 12);
    return b;
  };

  const tags: Array<{ sig: string; data: Buffer }> = [
    { sig: 'desc', data: mkDescTag('sRGB IEC61966-2.1') },
    { sig: 'wtpt', data: mkXyzTag(0.95047, 1.0, 1.08883) },
    { sig: 'rXYZ', data: mkXyzTag(0.43607, 0.2225, 0.01393) },
    { sig: 'gXYZ', data: mkXyzTag(0.38515, 0.71687, 0.09708) },
    { sig: 'bXYZ', data: mkXyzTag(0.14307, 0.06061, 0.7141) },
  ];

  const entries: Array<{ sig: string; offset: number; size: number; data: Buffer }> = [];
  for (const t of tags) {
    const paddedSize = align4(t.data.length);
    entries.push({ sig: t.sig, offset: dataOffset, size: t.data.length, data: t.data });
    dataOffset += paddedSize;
  }

  const profile = Buffer.alloc(dataOffset);
  profile.writeUInt32BE(dataOffset, 0);
  profile.write('ONEX', 4, 'ascii');
  profile.writeUInt32BE(0x02100000, 8);
  profile.write('mntr', 12, 'ascii');
  profile.write('RGB ', 16, 'ascii');
  profile.write('XYZ ', 20, 'ascii');
  profile.writeUInt16BE(2026, 24);
  profile.writeUInt16BE(1, 26);
  profile.writeUInt16BE(1, 28);
  profile.write('acsp', 36, 'ascii');
  profile.write('MSFT', 40, 'ascii');
  profile.write('sRGB', 48, 'ascii');
  profile.writeInt32BE(Math.round(0.9642 * 65536), 68);
  profile.writeInt32BE(Math.round(1.0 * 65536), 72);
  profile.writeInt32BE(Math.round(0.8249 * 65536), 76);

  profile.writeUInt32BE(tagCount, headerSize);
  let tPos = tableStart;
  for (const e of entries) {
    profile.write(e.sig, tPos, 'ascii');
    profile.writeUInt32BE(e.offset, tPos + 4);
    profile.writeUInt32BE(e.size, tPos + 8);
    e.data.copy(profile, e.offset);
    tPos += 12;
  }
  return profile;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildXmpMetadata(part: '1' | '2', title: string, author: string): Buffer {
  const nowIso = new Date().toISOString();
  const xml = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <pdfaid:part>${part}</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(title)}</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq><rdf:li>${escapeXml(author)}</rdf:li></rdf:Seq></dc:creator>
   <xmp:CreateDate>${nowIso}</xmp:CreateDate>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  return Buffer.from(xml, 'utf8');
}

function sanitizePdfObjectTree(obj: PdfObject, level: PdfALevel, stats: { stripped: number }, depth = 0): PdfObject {
  if (depth > 64 || obj === null || typeof obj !== 'object') return obj;
  if (isArray(obj)) {
    return array(obj.items.map((it) => sanitizePdfObjectTree(it, level, stats, depth + 1)));
  }
  if (isDict(obj) || isStream(obj)) {
    const srcMap = isStream(obj) ? obj.dict.map : obj.map;
    const clean = new Map<string, PdfObject>();
    for (const [k, v] of srcMap) {
      if (FORBIDDEN_PDFA_KEYS.has(k)) {
        stats.stripped++;
        continue;
      }
      if ((k === 'A' || k === 'OpenAction' || k === 'AA' || k === 'Next') && isDict(v)) {
        const sVal = v.map.get('S');
        if (isName(sVal) && (FORBIDDEN_PDFA_KEYS.has(sVal.name) || sVal.name === 'URI')) {
          stats.stripped++;
          continue;
        }
      }
      if (k === 'Annots' && isArray(v)) {
        clean.set(
          k,
          array(
            v.items.filter((an) => {
              if (isDict(an) && isDict(an.map.get('A'))) {
                const s = (an.map.get('A') as PdfDict).map.get('S');
                if (isName(s) && s.name === 'URI') {
                  stats.stripped++;
                  return false;
                }
              }
              return true;
            }),
          ),
        );
        continue;
      }
      if (level === 'PDF/A-1b' && k === 'SMask') {
        stats.stripped++;
        continue;
      }
      if (level === 'PDF/A-1b' && (k === 'CA' || k === 'ca') && typeof v === 'number' && v < 1) {
        clean.set(k, 1);
        continue;
      }
      clean.set(k, sanitizePdfObjectTree(v, level, stats, depth + 1));
    }
    if (isStream(obj)) {
      return { kind: 'stream', dict: dict(clean), raw: obj.raw };
    }
    return dict(clean);
  }
  return obj;
}

export function enforcePdfA(input: Buffer | ParsedPdf, opts: EnforcePdfAOptions = {}): EnforcePdfAResult {
  const level: PdfALevel = opts.level ?? 'PDF/A-2b';
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;

  assertNotSignedForMutation(parsed, 'enforce PDF/A', opts.allowModifySigned);

  if (parsed.trailer.map.has('Encrypt')) {
    throw new Error('Cannot convert an encrypted PDF to PDF/A');
  }

  const stats = { stripped: 0 };
  const nextObjects = new Map<number, IndirectObject>();
  for (const [num, io] of parsed.objects) {
    if (isStream(io.object)) {
      const tp = io.object.dict.map.get('Type');
      if (isName(tp) && (tp.name === 'ObjStm' || tp.name === 'XRef')) continue;
    }
    if (isDict(io.object) && io.object.map.has('S')) {
      const sVal = io.object.map.get('S');
      if (isName(sVal) && (FORBIDDEN_PDFA_KEYS.has(sVal.name) || sVal.name === 'URI')) {
        stats.stripped++;
        continue;
      }
    }
    nextObjects.set(num, { ...io, object: sanitizePdfObjectTree(io.object, level, stats) });
  }

  const rootRef = parsed.trailer.map.get('Root');
  const rootObj = deref(parsed, rootRef);
  if (!isDict(rootObj)) {
    throw new Error('Cannot enforce PDF/A: Catalog missing');
  }
  const rootNum = isRef(rootRef) ? rootRef.num : -1;

  let nextNum = parsed.maxObjNum + 1;
  const xmpNum = nextNum++;
  const iccNum = nextNum++;
  const oiNum = nextNum++;

  const xmpBytes = buildXmpMetadata(
    level === 'PDF/A-1b' ? '1' : '2',
    opts.title ?? 'ONEX Archival Document',
    opts.author ?? 'ONEX Engine',
  );
  nextObjects.set(xmpNum, {
    num: xmpNum,
    gen: 0,
    object: {
      kind: 'stream',
      dict: dict({ Type: name('Metadata'), Subtype: name('XML'), Length: xmpBytes.length }),
      raw: xmpBytes,
    },
  });

  const iccBytes = buildMinimalSrgbIccProfile();
  nextObjects.set(iccNum, {
    num: iccNum,
    gen: 0,
    object: {
      kind: 'stream',
      dict: dict({ N: 3, Length: iccBytes.length }),
      raw: iccBytes,
    },
  });

  nextObjects.set(oiNum, {
    num: oiNum,
    gen: 0,
    object: dict({
      Type: name('OutputIntent'),
      S: name('GTS_PDFA1'),
      OutputConditionIdentifier: str('sRGB IEC61966-2.1'),
      RegistryName: str('http://www.color.org'),
      DestOutputProfile: ref(iccNum, 0),
    }),
  });

  if (rootNum > 0) {
    const cleanRootMap = new Map((nextObjects.get(rootNum)?.object as PdfDict | undefined)?.map ?? rootObj.map);
    cleanRootMap.set('Metadata', ref(xmpNum, 0));
    cleanRootMap.set('OutputIntents', array([ref(oiNum, 0)]));
    nextObjects.set(rootNum, { num: rootNum, gen: 0, object: dict(cleanRootMap) });
  }

  if (level === 'PDF/A-1b') {
    for (const [num, io] of nextObjects) {
      if (isDict(io.object) && io.object.map.has('Annots')) {
        const annots = io.object.map.get('Annots');
        if (isArray(annots)) {
          const kept = annots.items.filter((item) => {
            if (!isRef(item)) return true;
            const an = nextObjects.get(item.num)?.object;
            if (isDict(an) && isRef(an.map.get('A'))) {
              const act = nextObjects.get((an.map.get('A') as { num: number }).num)?.object;
              if (!act) {
                stats.stripped++;
                return false;
              }
            }
            return true;
          });
          const m = new Map(io.object.map);
          m.set('Annots', array(kept));
          nextObjects.set(num, { ...io, object: dict(m) });
        }
      }
    }
  }

  const working: ParsedPdf = {
    objects: nextObjects,
    trailer: parsed.trailer,
    bytes: parsed.bytes,
    maxObjNum: nextNum - 1,
    startXref: 0,
  };

  const written = writePdf(working, {
    objectStreams: level !== 'PDF/A-1b',
    classicXref: level === 'PDF/A-1b',
    pdfVersion: level === 'PDF/A-1b' ? '1.4' : '1.7',
    compressionLevel: 9,
  });

  const validation = validatePdfA(written.bytes, level);
  if (!validation.compliant && opts.throwOnUnembeddedFonts !== false) {
    const unembedded = validation.issues.filter((i) => i.code === 'PDFA_UNEMBEDDED_FONT');
    if (unembedded.length > 0) {
      throw new Error(
        `Cannot satisfy ${level} because unembedded fonts remain: ${unembedded.map((u) => u.message).join('; ')}`,
      );
    }
  }

  return {
    bytes: written.bytes,
    validation,
    strippedActions: stats.stripped,
  };
}
