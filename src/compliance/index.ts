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
import {
  decodeOid,
  DIGEST_OIDS,
  OID_TIMESTAMP_TOKEN,
  readDerNode,
  SIG_OIDS_TO_NODE_ALG,
  splitPemChain,
  type DerNode,
} from './der.js';

export type PdfALevel = 'PDF/A-1b' | 'PDF/A-2b' | 'PDF/A-3b';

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

export interface VerifySignaturesOptions {
  trustedCaPem?: string | Buffer | Array<string | Buffer>;
  checkExpiry?: boolean;
  verificationDate?: Date;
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
  hasTimestamp: boolean;
  docMdpPermission: 1 | 2 | 3 | null;
  chainValid: boolean | null;
  certificateTimeValid: boolean;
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

function isCertIssuedBy(child: X509Certificate, parent: X509Certificate): boolean {
  try {
    return child.checkIssued(parent) && child.verify(parent.publicKey);
  } catch {
    return false;
  }
}

function validateCertificateChain(
  signerCert: X509Certificate,
  embeddedCerts: X509Certificate[],
  trustedCas: X509Certificate[],
): boolean {
  const visited = new Set<X509Certificate>([signerCert]);
  let current = signerCert;
  for (let hop = 0; hop < 8; hop++) {
    if (trustedCas.some((ca) => current.fingerprint256 === ca.fingerprint256 || isCertIssuedBy(current, ca))) {
      return true;
    }
    const nextParent = embeddedCerts.find(
      (c) => !visited.has(c) && c !== current && isCertIssuedBy(current, c),
    );
    if (!nextParent) break;
    visited.add(nextParent);
    current = nextParent;
  }
  return false;
}

function verifyPkcs7(
  derRaw: Buffer,
  signedPayload: Buffer,
  opts: VerifySignaturesOptions = {},
): {
  digestAlgorithm: string | null;
  digestValid: boolean | null;
  signatureValid: boolean | null;
  hasTimestamp: boolean;
  chainValid: boolean | null;
  certificateTimeValid: boolean;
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
      hasTimestamp: false,
      chainValid: null,
      certificateTimeValid: false,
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
      hasTimestamp: false,
      chainValid: null,
      certificateTimeValid: false,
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
      hasTimestamp: false,
      chainValid: null,
      certificateTimeValid: false,
      certificates: certInfos,
      errors: [...errors, 'No SignerInfo entries found in PKCS#7 SignedData'],
    };
  }

  let primaryDigestAlg: string | null = null;
  let allDigestsValid = true;
  let allSignaturesValid = true;
  let anyTimestamp = false;
  const matchedSignerCerts: X509Certificate[] = [];

  for (const signerInfo of signerInfosNode.children) {
    let digestAlg: string | null = null;
    let signedAttrsNode: DerNode | null = null;
    let sigAlgNode: DerNode | null = null;
    let sigOctetsNode: DerNode | null = null;
    let unsignedAttrsNode: DerNode | null = null;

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
        continue;
      }
      if (field.tag === 0xa1) {
        unsignedAttrsNode = field;
      }
    }

    if (unsignedAttrsNode) {
      for (const attr of unsignedAttrsNode.children) {
        if (attr.tag === 0x30 && attr.children[0]?.tag === 0x06) {
          const oid = decodeOid(derRaw.subarray(attr.children[0].contentStart, attr.children[0].end));
          if (oid === OID_TIMESTAMP_TOKEN) anyTimestamp = true;
        }
      }
    }

    if (!digestAlg && sigAlgNode?.children[0]?.tag === 0x06) {
      const sOid = decodeOid(derRaw.subarray(sigAlgNode.children[0].contentStart, sigAlgNode.children[0].end));
      digestAlg = SIG_OIDS_TO_NODE_ALG[sOid] ?? null;
    }

    if (!primaryDigestAlg && digestAlg) primaryDigestAlg = digestAlg;
    if (!digestAlg) {
      allDigestsValid = false;
      allSignaturesValid = false;
      errors.push('Unsupported or missing digest algorithm OID');
      continue;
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

    if (digestValid !== true) {
      allDigestsValid = false;
      errors.push('Document digest mismatch: PDF bytes covered by /ByteRange were modified after signing');
    }

    let sigOk = false;
    if (sigOctetsNode && certs.length > 0) {
      const sigBytes = derRaw.subarray(sigOctetsNode.contentStart, sigOctetsNode.end);
      const verifyAlg =
        sigAlgNode?.children[0]?.tag === 0x06
          ? SIG_OIDS_TO_NODE_ALG[decodeOid(derRaw.subarray(sigAlgNode.children[0].contentStart, sigAlgNode.children[0].end))] ?? digestAlg
          : digestAlg;
      for (const cert of certs) {
        try {
          const verifier = createVerify(verifyAlg);
          verifier.update(verifyInput);
          verifier.end();
          if (verifier.verify(cert.publicKey, sigBytes)) {
            sigOk = true;
            matchedSignerCerts.push(cert);
            break;
          }
        } catch {
        }
      }
      if (!sigOk) {
        allSignaturesValid = false;
        errors.push('Cryptographic PKCS#7 signature verification failed against embedded certificate(s)');
      }
    } else {
      allSignaturesValid = false;
      errors.push('Missing signature bytes or X.509 certificate in PKCS#7 SignedData');
    }
  }

  const checkDate = opts.verificationDate ?? new Date();
  const checkMs = checkDate.getTime();
  const targetCerts = matchedSignerCerts.length > 0 ? matchedSignerCerts : certs.slice(0, 1);
  const certificateTimeValid =
    targetCerts.length > 0 &&
    targetCerts.every((c) => {
      const from = Date.parse(c.validFrom);
      const to = Date.parse(c.validTo);
      return Number.isFinite(from) && Number.isFinite(to) && checkMs >= from && checkMs <= to;
    });
  if (opts.checkExpiry && !certificateTimeValid) {
    errors.push('Signer certificate is expired or not yet valid at verification timestamp');
  }

  let chainValid: boolean | null = null;
  if (opts.trustedCaPem !== undefined) {
    const inputs = Array.isArray(opts.trustedCaPem) ? opts.trustedCaPem : [opts.trustedCaPem];
    const trustedCas: X509Certificate[] = [];
    for (const item of inputs) trustedCas.push(...splitPemChain(item));
    chainValid =
      targetCerts.length > 0 &&
      targetCerts.every((sc) => validateCertificateChain(sc, certs, trustedCas));
    if (!chainValid) {
      errors.push('Signer certificate chain does not terminate at a provided trusted CA certificate');
    }
  }

  return {
    digestAlgorithm: primaryDigestAlg,
    digestValid: allDigestsValid,
    signatureValid: allSignaturesValid,
    hasTimestamp: anyTimestamp,
    chainValid,
    certificateTimeValid,
    certificates: certInfos,
    errors,
  };
}

export function isSignedPdf(input: Buffer | ParsedPdf): boolean {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  return isParsedPdfSigned(parsed);
}

function extractDocMdpPermission(parsed: ParsedPdf, sd: PdfDict): 1 | 2 | 3 | null {
  const refs = deref(parsed, sd.map.get('Reference'));
  if (!isArray(refs)) return null;
  for (const rItem of refs.items) {
    const sr = deref(parsed, rItem);
    if (!isDict(sr)) continue;
    const tm = deref(parsed, sr.map.get('TransformMethod'));
    if (isName(tm) && tm.name === 'DocMDP') {
      const tp = deref(parsed, sr.map.get('TransformParams'));
      if (isDict(tp)) {
        const pVal = tp.map.get('P');
        if (pVal === 1 || pVal === 2 || pVal === 3) return pVal;
      }
    }
  }
  return null;
}

export function verifyPdfSignatures(
  input: Buffer | ParsedPdf,
  opts: VerifySignaturesOptions = {},
): PdfSignatureVerificationResult {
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

  sigObjects.sort((a, b) => {
    const endOf = (d: PdfDict): number => {
      const br = deref(parsed, d.map.get('ByteRange'));
      if (isArray(br) && br.items.length === 4) {
        const b1 = Number(br.items[2]);
        const l1 = Number(br.items[3]);
        if (Number.isFinite(b1) && Number.isFinite(l1)) return b1 + l1;
      }
      return 0;
    };
    return endOf(a.dict) - endOf(b.dict);
  });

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
    let hasTimestamp = false;
    let chainValid: boolean | null = null;
    let certificateTimeValid = false;
    let certificates: PdfSignatureCertificateInfo[] = [];
    const docMdpPermission = extractDocMdpPermission(parsed, sd);

    const hasDocMdpLock = docMdpPermission !== null;
    const nextEntryIsIncremental = sigObjects.indexOf(entry) < sigObjects.length - 1;
    void hasDocMdpLock;
    void nextEntryIsIncremental;

    if (byteRangeValid && byteRange && contentsBuf && contentsBuf.length > 0) {
      const [b0, l0, b1, l1] = byteRange;
      const signedBytes = Buffer.concat([bytes.subarray(b0, b0 + l0), bytes.subarray(b1, b1 + l1)]);
      const pkcs = verifyPkcs7(contentsBuf, signedBytes, opts);
      digestAlgorithm = pkcs.digestAlgorithm;
      digestValid = pkcs.digestValid;
      signatureValid = pkcs.signatureValid;
      hasTimestamp = pkcs.hasTimestamp;
      chainValid = pkcs.chainValid;
      certificateTimeValid = pkcs.certificateTimeValid;
      certificates = pkcs.certificates;
      errors.push(...pkcs.errors);
    } else if (!contentsBuf || contentsBuf.length === 0) {
      errors.push('Missing /Contents PKCS#7 DER payload');
    }

    const timeRequirementOk = !opts.checkExpiry || certificateTimeValid;
    const chainRequirementOk = chainValid !== false;
    const overallValid =
      byteRangeValid &&
      digestValid === true &&
      signatureValid === true &&
      timeRequirementOk &&
      chainRequirementOk &&
      (sigObjects.length === 1 ? coversWholeDocument : coversWholeDocument || trailingBytes >= 0);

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
      hasTimestamp,
      docMdpPermission,
      chainValid,
      certificateTimeValid,
      overallValid,
      certificates,
      errors,
    });
  }

  return {
    signed: true,
    signatureCount: signatures.length,
    allValid: signatures.every((s) => s.overallValid) && signatures[signatures.length - 1]?.coversWholeDocument === true,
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
      (level !== 'PDF/A-3b' && d.map.has('EmbeddedFiles'))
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
    const expectedPart = level === 'PDF/A-1b' ? '1' : level === 'PDF/A-3b' ? '3' : '2';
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

function buildXmpMetadata(part: '1' | '2' | '3', title: string, author: string, extraTags = ''): Buffer {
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
   <xmp:CreateDate>${nowIso}</xmp:CreateDate>${extraTags ? '\n   ' + extraTags : ''}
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
      if (FORBIDDEN_PDFA_KEYS.has(k) && !(level === 'PDF/A-3b' && k === 'EmbeddedFiles')) {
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

  let preservedManifestTag = '';
  const prevMeta = deref(parsed, rootObj.map.get('Metadata'));
  if (isStream(prevMeta)) {
    try {
      const prevXml = decodeStream(prevMeta.raw, prevMeta.dict).toString('utf8');
      const mm = prevXml.match(/<onex:manifest[\s\S]*?<\/onex:manifest>/i);
      if (mm) preservedManifestTag = mm[0];
    } catch {
    }
  }

  const xmpBytes = buildXmpMetadata(
    level === 'PDF/A-1b' ? '1' : level === 'PDF/A-3b' ? '3' : '2',
    opts.title ?? 'ONEX Archival Document',
    opts.author ?? 'ONEX Engine',
    preservedManifestTag,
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

export {
  signPdf,
  type DocMdpLevel,
  type SignatureAppearanceOptions,
  type SignerInput,
  type SignPdfOptions,
} from './sign.js';
export {
  attachEInvoice,
  buildCiiXml,
  type AFRelationship,
  type CiiInvoiceParty,
  type CiiLineItem,
  type CiiInvoiceInput,
  type AttachEInvoiceOptions,
  type AttachEInvoiceResult,
} from './einvoice.js';
export {
  generateQrSvg,
  generateQrDataUri,
  parseIndiaIrpQr,
  type IrpQrData,
} from './qr.js';
export {
  verifyRenderedOutput,
  embedRenderManifest,
  verifyIntegrity,
  type RenderVerificationExpectations,
  type RenderVerificationCheck,
  type RenderAuditReport,
  type RenderManifest,
  type IntegrityVerificationResult,
} from './verify-render.js';
