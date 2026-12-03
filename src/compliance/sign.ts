import { createHash, createSign, X509Certificate, type KeyObject } from 'node:crypto';
import {
  array,
  dict,
  isArray,
  isDict,
  isRef,
  name,
  ref,
  str,
  type IndirectObject,
  type PdfDict,
  type PdfObject,
} from '../pdf/objects.js';
import { deref, parsePdf } from '../pdf/parser.js';
import { serializeObject, writePdfIncremental, type IncrementalUpdateItem } from '../pdf/writer.js';
import { checkUrlAsync, resolveSecurity, type SecurityOptions } from '../security.js';
import {
  derBitString,
  derBoolean,
  derContext,
  derInt,
  derNull,
  derOctetString,
  derOid,
  derSequence,
  derSet,
  derUtcTime,
  NODE_ALG_TO_DIGEST_OID,
  OID_CONTENT_TYPE,
  OID_DATA,
  OID_ECDSA_SHA256,
  OID_ECDSA_SHA384,
  OID_ECDSA_SHA512,
  OID_MESSAGE_DIGEST,
  OID_SHA256_RSA,
  OID_SHA384_RSA,
  OID_SHA512_RSA,
  OID_SIGNED_DATA,
  OID_SIGNING_TIME,
  OID_TIMESTAMP_TOKEN,
  parsePkcs12,
  readDerNode,
  splitPemChain,
} from './der.js';
import { collectLeafPages } from '../extract/tables.js';

export type DocMdpLevel = 'noChanges' | 'formFillAndSign' | 'annotate';

export interface SignatureAppearanceOptions {
  page?: number;
  position?: 'bottomRight' | 'bottomLeft' | 'topRight' | 'topLeft';
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  includeDate?: boolean;
}

export type SignerInput =
  | {
      p12Path?: string;
      p12Buffer?: Buffer;
      password?: string;
      passphrase?: string;
    }
  | {
      keyPem: string | Buffer;
      certPem: string | Buffer;
      chainPem?: Array<string | Buffer> | string | Buffer;
      passphrase?: string;
    }
  | {
      certPem: string | Buffer;
      chainPem?: Array<string | Buffer> | string | Buffer;
      digestAlgorithm?: 'sha256' | 'sha384' | 'sha512';
      sign: (
        data: Buffer,
        meta?: { digest: Buffer; digestAlgorithm: 'sha256' | 'sha384' | 'sha512' },
      ) => Promise<Buffer> | Buffer;
    };

export interface SignPdfOptions {
  signer: SignerInput;
  fieldName?: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  signerName?: string;
  digestAlgorithm?: 'sha256' | 'sha384' | 'sha512';
  signingTime?: Date;
  tsaUrl?: string;
  docMdp?: DocMdpLevel;
  appearance?: false | SignatureAppearanceOptions;
  security?: SecurityOptions;
}

function escapePdfLit(s: string): string {
  return s
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7e]/g, '?');
}

function pdfDateString(d: Date): string {
  const yyyy = String(d.getUTCFullYear()).padStart(4, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `D:${yyyy}${mm}${dd}${hh}${mi}${ss}Z`;
}

function extractIssuerAndSerialDer(cert: X509Certificate): { issuerDer: Buffer; serialDer: Buffer } {
  const root = readDerNode(cert.raw, 0);
  if (!root || root.tag !== 0x30 || root.children.length < 1) {
    throw new Error('Malformed X.509 certificate DER');
  }
  const tbs = root.children[0];
  let idx = 0;
  if (tbs.children[0]?.tag === 0xa0) idx = 1;
  const serialNode = tbs.children[idx];
  const issuerNode = tbs.children[idx + 2];
  if (!serialNode || !issuerNode) {
    throw new Error('Missing X.509 serialNumber or issuer field');
  }
  return {
    issuerDer: issuerNode.bytes,
    serialDer: serialNode.bytes,
  };
}

function extractSubjectCommonName(cert: X509Certificate): string {
  const m = cert.subject.match(/CN=([^\n]+)/);
  return m ? m[1].trim() : 'Digitally Signed';
}

function sigAlgInfo(
  cert: X509Certificate,
  digestAlg: 'sha256' | 'sha384' | 'sha512',
): { sigAlgDer: Buffer; nodeAlg: string } {
  const kt = cert.publicKey.asymmetricKeyType;
  if (kt === 'ec') {
    const oid =
      digestAlg === 'sha384' ? OID_ECDSA_SHA384 : digestAlg === 'sha512' ? OID_ECDSA_SHA512 : OID_ECDSA_SHA256;
    const nodeAlg =
      digestAlg === 'sha384' ? 'SHA384' : digestAlg === 'sha512' ? 'SHA512' : 'SHA256';
    return { sigAlgDer: derSequence(derOid(oid)), nodeAlg };
  }
  const oid = digestAlg === 'sha384' ? OID_SHA384_RSA : digestAlg === 'sha512' ? OID_SHA512_RSA : OID_SHA256_RSA;
  const nodeAlg =
    digestAlg === 'sha384' ? 'RSA-SHA384' : digestAlg === 'sha512' ? 'RSA-SHA512' : 'RSA-SHA256';
  return { sigAlgDer: derSequence(derOid(oid), derNull()), nodeAlg };
}

async function fetchRfc3161Token(
  tsaUrl: string,
  signatureBytes: Buffer,
  digestAlg: 'sha256' | 'sha384' | 'sha512',
  secOpts?: SecurityOptions,
): Promise<Buffer> {
  const sec = resolveSecurity(secOpts);
  await checkUrlAsync(tsaUrl, sec, 'tsa');
  const hashOid = NODE_ALG_TO_DIGEST_OID[digestAlg] ?? NODE_ALG_TO_DIGEST_OID.sha256;
  const imprintDigest = createHash(digestAlg).update(signatureBytes).digest();
  const reqDer = derSequence(
    derInt(1),
    derSequence(derSequence(derOid(hashOid), derNull()), derOctetString(imprintDigest)),
    derBoolean(true),
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(sec.timeoutMs, 15_000));
  try {
    const res = await fetch(tsaUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/timestamp-query' },
      body: new Uint8Array(reqDer),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`TSA HTTP error ${res.status}`);
    }
    const respBuf = Buffer.from(await res.arrayBuffer());
    const respNode = readDerNode(respBuf, 0);
    if (!respNode || respNode.tag !== 0x30 || respNode.children.length < 2) {
      throw new Error('Malformed RFC 3161 TimeStampResp');
    }
    const statusInfo = respNode.children[0];
    const pkiStatusNode = statusInfo.children[0];
    const statusVal = pkiStatusNode ? respBuf.readUInt8(pkiStatusNode.contentStart) : -1;
    if (statusVal !== 0 && statusVal !== 1) {
      throw new Error(`TSA rejected timestamp request with PKIStatus ${statusVal}`);
    }
    return respNode.children[1].bytes;
  } finally {
    clearTimeout(timer);
  }
}

function buildAppearanceFormStream(
  width: number,
  height: number,
  lines: string[],
): PdfObject {
  const safeW = Math.max(80, width);
  const safeH = Math.max(30, height);
  const ops: string[] = [
    'q',
    `0.96 0.98 1.0 rg 0 0 ${safeW.toFixed(2)} ${safeH.toFixed(2)} re f`,
    `0.15 0.35 0.65 RG 0.8 w 0.4 0.4 ${(safeW - 0.8).toFixed(2)} ${(safeH - 0.8).toFixed(2)} re S`,
    'BT /F1 8 Tf 0.08 0.14 0.25 rg',
  ];
  let yCursor = safeH - 12;
  for (const line of lines.slice(0, 4)) {
    ops.push(`1 0 0 1 6 ${yCursor.toFixed(2)} Tm (${escapePdfLit(line)}) Tj`);
    yCursor -= 10;
  }
  ops.push('ET Q');
  return {
    kind: 'stream',
    dict: dict({
      Type: name('XObject'),
      Subtype: name('Form'),
      BBox: array([0, 0, safeW, safeH]),
      Resources: dict({
        Font: dict({
          F1: dict({
            Type: name('Font'),
            Subtype: name('Type1'),
            BaseFont: name('Helvetica'),
            Encoding: name('WinAnsiEncoding'),
          }),
        }),
      }),
    }),
    raw: Buffer.from(ops.join('\n'), 'latin1'),
  };
}

export async function signPdf(input: Buffer, opts: SignPdfOptions): Promise<Buffer> {
  if (!Buffer.isBuffer(input) || input.length === 0) {
    throw new Error('signPdf requires a non-empty PDF buffer');
  }
  if (!opts || !opts.signer) {
    throw new Error('signPdf requires a signer');
  }

  let privateKey: KeyObject | null = null;
  let customSignFn: ((data: Buffer, meta?: { digest: Buffer; digestAlgorithm: 'sha256' | 'sha384' | 'sha512' }) => Promise<Buffer> | Buffer) | null = null;
  let primaryCert: X509Certificate;
  let chainCerts: X509Certificate[] = [];

  if ('sign' in opts.signer) {
    customSignFn = opts.signer.sign;
    const primaryList = splitPemChain(opts.signer.certPem);
    if (primaryList.length === 0) throw new Error('signer.certPem contains no valid X.509 certificate');
    primaryCert = primaryList[0];
    chainCerts = primaryList.slice(1);
    if (opts.signer.chainPem) {
      const extra = Array.isArray(opts.signer.chainPem) ? opts.signer.chainPem : [opts.signer.chainPem];
      for (const item of extra) chainCerts.push(...splitPemChain(item));
    }
  } else if ('keyPem' in opts.signer) {
    const primaryList = splitPemChain(opts.signer.certPem);
    if (primaryList.length === 0) throw new Error('signer.certPem contains no valid X.509 certificate');
    primaryCert = primaryList[0];
    chainCerts = primaryList.slice(1);
    if (opts.signer.chainPem) {
      const extra = Array.isArray(opts.signer.chainPem) ? opts.signer.chainPem : [opts.signer.chainPem];
      for (const item of extra) chainCerts.push(...splitPemChain(item));
    }
    const { createPrivateKey } = await import('node:crypto');
    privateKey = createPrivateKey(
      opts.signer.passphrase
        ? { key: opts.signer.keyPem, passphrase: opts.signer.passphrase }
        : opts.signer.keyPem,
    );
  } else {
    const pw = opts.signer.passphrase ?? opts.signer.password ?? '';
    const src = opts.signer.p12Buffer ?? opts.signer.p12Path;
    if (!src) throw new Error('PKCS#12 signer requires p12Buffer or p12Path');
    const parsed12 = parsePkcs12(src, pw);
    privateKey = parsed12.privateKey;
    primaryCert = parsed12.certificate;
    chainCerts = parsed12.chain;
  }

  const digestAlg: 'sha256' | 'sha384' | 'sha512' =
    opts.digestAlgorithm ?? ('digestAlgorithm' in opts.signer && opts.signer.digestAlgorithm ? opts.signer.digestAlgorithm : 'sha256');
  const signingTime = opts.signingTime ?? new Date();
  const displayName = opts.signerName ?? extractSubjectCommonName(primaryCert);

  const parsed = parsePdf(input);
  const rootRef = parsed.trailer.map.get('Root');
  const catalog = deref(parsed, rootRef);
  if (!isDict(catalog) || !isRef(rootRef)) {
    throw new Error('Cannot sign PDF: invalid Catalog root');
  }
  const pagesRoot = deref(parsed, catalog.map.get('Pages'));
  if (!isDict(pagesRoot)) {
    throw new Error('Cannot sign PDF: missing Pages tree');
  }
  const leaves: Array<{ dict: PdfDict }> = [];
  collectLeafPages(parsed, pagesRoot, {}, leaves as never, 0);

  const dictToId = new Map<PdfDict, { num: number; gen: number }>();
  for (const [num, io] of parsed.objects) {
    if (isDict(io.object)) {
      dictToId.set(io.object, { num, gen: io.gen });
    }
  }
  const pageRefs = leaves
    .map((leaf) => {
      const id = dictToId.get(leaf.dict);
      return id ? { ...id, dict: leaf.dict } : null;
    })
    .filter((p): p is { num: number; gen: number; dict: PdfDict } => p !== null);
  if (pageRefs.length === 0) throw new Error('Cannot sign PDF: no page objects found');

  const appOpts = opts.appearance === false ? null : (opts.appearance ?? {});
  const pageIdx = Math.max(0, Math.min(pageRefs.length - 1, (appOpts?.page ?? 1) - 1));
  const targetPage = pageRefs[pageIdx];

  let nextNum = parsed.maxObjNum + 1;
  const sigNum = nextNum++;
  const widgetNum = nextNum++;
  const apNum = appOpts ? nextNum++ : null;

  let rectArr: [number, number, number, number] = [0, 0, 0, 0];
  if (appOpts) {
    const mb = deref(parsed, targetPage.dict.map.get('MediaBox'));
    let pw = 595;
    let ph = 842;
    if (isArray(mb) && mb.items.length >= 4) {
      const nums = mb.items.filter((v): v is number => typeof v === 'number');
      if (nums.length >= 4) {
        pw = Math.abs(nums[2] - nums[0]);
        ph = Math.abs(nums[3] - nums[1]);
      }
    }
    const bw = appOpts.width ?? 190;
    const bh = appOpts.height ?? 52;
    const pad = 24;
    let bx = appOpts.x;
    let by = appOpts.y;
    if (bx === undefined || by === undefined) {
      const pos = appOpts.position ?? 'bottomRight';
      if (pos === 'bottomLeft') {
        bx = pad;
        by = pad;
      } else if (pos === 'topLeft') {
        bx = pad;
        by = ph - bh - pad;
      } else if (pos === 'topRight') {
        bx = pw - bw - pad;
        by = ph - bh - pad;
      } else {
        bx = pw - bw - pad;
        by = pad;
      }
    }
    rectArr = [bx, by, bx + bw, by + bh];
  }

  const allCertDerLen = [primaryCert, ...chainCerts].reduce((acc, c) => acc + c.raw.length, 0);
  const slotBytes = Math.max(8192, allCertDerLen + (opts.tsaUrl ? 6144 : 2048));
  const hexSlotLen = slotBytes * 2;
  const zeroHex = '0'.repeat(hexSlotLen);
  const brPlaceholder = '/ByteRange [0000000000 0000000000 0000000000 0000000000]';

  const sigMetaParts: string[] = [
    '/Type /Sig',
    '/Filter /Adobe.PPKLite',
    '/SubFilter /adbe.pkcs7.detached',
    `/Name ${serializeObject(str(displayName))}`,
    `/M ${serializeObject(str(pdfDateString(signingTime)))}`,
  ];
  if (opts.reason) sigMetaParts.push(`/Reason ${serializeObject(str(opts.reason))}`);
  if (opts.location) sigMetaParts.push(`/Location ${serializeObject(str(opts.location))}`);
  if (opts.contactInfo) sigMetaParts.push(`/ContactInfo ${serializeObject(str(opts.contactInfo))}`);
  if (opts.docMdp) {
    const pNum = opts.docMdp === 'noChanges' ? 1 : opts.docMdp === 'formFillAndSign' ? 2 : 3;
    sigMetaParts.push(
      `/Reference [<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P ${pNum} /V /1.2 >> >>]`,
    );
  }
  const sigRawDict = `<< ${sigMetaParts.join(' ')} ${brPlaceholder} /Contents <${zeroHex}> >>`;

  const existingAcro = deref(parsed, catalog.map.get('AcroForm'));
  const existingFields: PdfObject[] = [];
  if (isDict(existingAcro)) {
    const flds = deref(parsed, existingAcro.map.get('Fields'));
    if (isArray(flds)) existingFields.push(...flds.items);
  }
  const fieldName = opts.fieldName ?? `Signature${existingFields.length + 1}`;
  const updatedAcroMap = new Map(isDict(existingAcro) ? existingAcro.map : undefined);
  updatedAcroMap.set('Fields', array([...existingFields, ref(widgetNum, 0)]));
  updatedAcroMap.set('SigFlags', 3);

  const catalogMap = new Map(catalog.map);
  catalogMap.set('AcroForm', dict(updatedAcroMap));
  if (opts.docMdp) {
    const existingPerms = deref(parsed, catalogMap.get('Perms'));
    const permsMap = new Map(isDict(existingPerms) ? existingPerms.map : undefined);
    permsMap.set('DocMDP', ref(sigNum, 0));
    catalogMap.set('Perms', dict(permsMap));
  }

  const pageMap = new Map(targetPage.dict.map);
  const existingAnnots = deref(parsed, pageMap.get('Annots'));
  const annotItems = isArray(existingAnnots) ? [...existingAnnots.items] : [];
  annotItems.push(ref(widgetNum, 0));
  pageMap.set('Annots', array(annotItems));

  const widgetMap = new Map<string, PdfObject>([
    ['Type', name('Annot')],
    ['Subtype', name('Widget')],
    ['FT', name('Sig')],
    ['T', str(fieldName)],
    ['F', 132],
    ['Rect', array(rectArr)],
    ['P', ref(targetPage.num, targetPage.gen)],
    ['V', ref(sigNum, 0)],
  ]);

  const updates: IncrementalUpdateItem[] = [
    { num: rootRef.num, gen: rootRef.gen, object: dict(catalogMap) },
    { num: targetPage.num, gen: targetPage.gen, object: dict(pageMap) },
    { num: sigNum, gen: 0, rawBody: sigRawDict },
    { num: widgetNum, gen: 0, object: dict(widgetMap) },
  ];

  if (appOpts && apNum !== null) {
    const lines: string[] = [`Signed by: ${displayName}`];
    if (opts.reason) lines.push(`Reason: ${opts.reason}`);
    if (opts.location) lines.push(`Location: ${opts.location}`);
    if (appOpts.includeDate !== false) lines.push(`Date: ${signingTime.toISOString().slice(0, 19)}Z`);
    const apObj = buildAppearanceFormStream(rectArr[2] - rectArr[0], rectArr[3] - rectArr[1], lines);
    widgetMap.set('AP', dict({ N: ref(apNum, 0) }));
    updates.push({ num: apNum, gen: 0, object: apObj });
  }

  const inc = writePdfIncremental(input, parsed, updates);
  const outBuf = Buffer.from(inc.bytes);

  const marker = Buffer.from(`<${zeroHex}>`, 'latin1');
  const sigOffset = inc.offsets.get(sigNum) ?? input.length;
  const contentsStart = outBuf.indexOf(marker, sigOffset);
  if (contentsStart < 0) {
    throw new Error('Internal signing error: failed to locate /Contents slot');
  }
  const contentsEnd = contentsStart + hexSlotLen + 2;
  const brStart = outBuf.indexOf(Buffer.from(brPlaceholder, 'latin1'), sigOffset);
  if (brStart < 0) {
    throw new Error('Internal signing error: failed to locate /ByteRange placeholder');
  }

  const actualBr = `/ByteRange [0 ${contentsStart} ${contentsEnd} ${outBuf.length - contentsEnd}]`;
  if (actualBr.length > brPlaceholder.length) {
    throw new Error('/ByteRange exceeds reserved placeholder width');
  }
  outBuf.write(actualBr.padEnd(brPlaceholder.length, ' '), brStart, 'latin1');

  const signedPayload = Buffer.concat([outBuf.subarray(0, contentsStart), outBuf.subarray(contentsEnd)]);
  const docDigest = createHash(digestAlg).update(signedPayload).digest();

  const digestOid = NODE_ALG_TO_DIGEST_OID[digestAlg];
  const digestAlgId = derSequence(derOid(digestOid), derNull());

  const attrContentType = derSequence(derOid(OID_CONTENT_TYPE), derSet(derOid(OID_DATA)));
  const attrSigningTime = derSequence(derOid(OID_SIGNING_TIME), derSet(derUtcTime(signingTime)));
  const attrMsgDigest = derSequence(derOid(OID_MESSAGE_DIGEST), derSet(derOctetString(docDigest)));
  const signedAttrsList = [attrContentType, attrMsgDigest, attrSigningTime];
  const signedAttrsSet = derSet(...signedAttrsList);

  const { sigAlgDer, nodeAlg } = sigAlgInfo(primaryCert, digestAlg);
  let signatureBytes: Buffer;
  if (privateKey) {
    const s = createSign(nodeAlg);
    s.update(signedAttrsSet);
    s.end();
    signatureBytes = s.sign(privateKey);
  } else {
    signatureBytes = Buffer.from(await customSignFn!(signedAttrsSet, { digest: docDigest, digestAlgorithm: digestAlg }));
  }

  const signedAttrsImplicit = derContext(0, true, ...signedAttrsList);
  const { issuerDer, serialDer } = extractIssuerAndSerialDer(primaryCert);

  let unsignedAttrsPart: Buffer = Buffer.alloc(0);
  if (opts.tsaUrl) {
    const tstToken = await fetchRfc3161Token(opts.tsaUrl, signatureBytes, digestAlg, opts.security);
    const tstAttr = derSequence(derOid(OID_TIMESTAMP_TOKEN), derSet(tstToken));
    unsignedAttrsPart = derContext(1, true, tstAttr);
  }

  const signerInfo = derSequence(
    derInt(1),
    derSequence(issuerDer, serialDer),
    digestAlgId,
    signedAttrsImplicit,
    sigAlgDer,
    derOctetString(signatureBytes),
    ...(unsignedAttrsPart.length > 0 ? [unsignedAttrsPart] : []),
  );

  const allCertDers = [primaryCert.raw, ...chainCerts.map((c) => c.raw)];
  const signedData = derSequence(
    derInt(1),
    derSet(digestAlgId),
    derSequence(derOid(OID_DATA)),
    derContext(0, true, ...allCertDers),
    derSet(signerInfo),
  );
  const contentInfo = derSequence(derOid(OID_SIGNED_DATA), derContext(0, true, signedData));
  const hexPayload = contentInfo.toString('hex');
  if (hexPayload.length > hexSlotLen) {
    throw new Error(`CMS signature DER (${hexPayload.length} hex chars) exceeded reserved slot (${hexSlotLen})`);
  }
  outBuf.write(hexPayload.padEnd(hexSlotLen, '0'), contentsStart + 1, 'latin1');
  return outBuf;
}
