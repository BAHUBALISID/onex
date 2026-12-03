import { createDecipheriv, createHash, createPrivateKey, pbkdf2Sync, X509Certificate, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface DerNode {
  tag: number;
  constructed: boolean;
  headerLen: number;
  contentStart: number;
  end: number;
  bytes: Buffer;
  children: DerNode[];
}

export const OID_RSA_ENCRYPTION = '1.2.840.113549.1.1.1';
export const OID_SHA256_RSA = '1.2.840.113549.1.1.11';
export const OID_SHA384_RSA = '1.2.840.113549.1.1.12';
export const OID_SHA512_RSA = '1.2.840.113549.1.1.13';
export const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
export const OID_ECDSA_SHA384 = '1.2.840.10045.4.3.3';
export const OID_ECDSA_SHA512 = '1.2.840.10045.4.3.4';
export const OID_DATA = '1.2.840.113549.1.7.1';
export const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
export const OID_ENCRYPTED_DATA = '1.2.840.113549.1.7.6';
export const OID_CONTENT_TYPE = '1.2.840.113549.1.9.3';
export const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
export const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';
export const OID_TST_INFO = '1.2.840.113549.1.9.16.1.4';
export const OID_TIMESTAMP_TOKEN = '1.2.840.113549.1.9.16.2.14';
export const OID_KEY_BAG = '1.2.840.113549.1.12.10.1.1';
export const OID_PKCS8_SHROUDED_KEY_BAG = '1.2.840.113549.1.12.10.1.2';
export const OID_CERT_BAG = '1.2.840.113549.1.12.10.1.3';
export const OID_X509_CERT_TYPE = '1.2.840.113549.1.9.22.1';
export const OID_PBES2 = '1.2.840.113549.1.5.13';
export const OID_PBKDF2 = '1.2.840.113549.1.5.12';
export const OID_PBE_SHA_3DES = '1.2.840.113549.1.12.1.3';
export const OID_AES_128_CBC = '2.16.840.1.101.3.4.1.2';
export const OID_AES_192_CBC = '2.16.840.1.101.3.4.1.22';
export const OID_AES_256_CBC = '2.16.840.1.101.3.4.1.42';

export const DIGEST_OIDS: Record<string, string> = {
  '1.3.14.3.2.26': 'sha1',
  '2.16.840.1.101.3.4.2.1': 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
  '1.2.840.113549.2.5': 'md5',
};

export const NODE_ALG_TO_DIGEST_OID: Record<string, string> = {
  sha1: '1.3.14.3.2.26',
  sha256: '2.16.840.1.101.3.4.2.1',
  sha384: '2.16.840.1.101.3.4.2.2',
  sha512: '2.16.840.1.101.3.4.2.3',
};

export const SIG_OIDS_TO_NODE_ALG: Record<string, string> = {
  '1.2.840.113549.1.1.5': 'sha1',
  '1.2.840.113549.1.1.11': 'sha256',
  '1.2.840.113549.1.1.12': 'sha384',
  '1.2.840.113549.1.1.13': 'sha512',
  '1.2.840.113549.1.1.4': 'md5',
  '1.2.840.10045.4.1': 'sha1',
  '1.2.840.10045.4.3.2': 'sha256',
  '1.2.840.10045.4.3.3': 'sha384',
  '1.2.840.10045.4.3.4': 'sha512',
};

const HMAC_PRF_OIDS: Record<string, string> = {
  '1.2.840.113549.2.7': 'sha1',
  '1.2.840.113549.2.9': 'sha256',
  '1.2.840.113549.2.10': 'sha384',
  '1.2.840.113549.2.11': 'sha512',
};

export function readDerNode(buf: Buffer, offset: number): DerNode | null {
  if (offset >= buf.length) return null;
  const tag = buf[offset];
  const constructed = (tag & 0x20) !== 0;
  let pos = offset + 1;
  if (pos >= buf.length) return null;
  let lenByte = buf[pos++];
  let len = 0;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const octets = lenByte & 0x7f;
    if (octets === 0 || octets > 4 || pos + octets > buf.length) return null;
    for (let i = 0; i < octets; i++) {
      len = (len << 8) | buf[pos++];
    }
  }
  const contentStart = pos;
  const end = Math.min(buf.length, contentStart + len);
  if (contentStart + len > buf.length) return null;
  const children: DerNode[] = [];
  if (constructed) {
    let cur = contentStart;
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
    headerLen: contentStart - offset,
    contentStart,
    end,
    bytes: buf.subarray(offset, end),
    children,
  };
}

export function decodeOid(buf: Buffer): string {
  if (buf.length === 0) return '';
  const parts: number[] = [Math.floor(buf[0] / 40), buf[0] % 40];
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

export function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function derTlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = parts.length === 1 ? parts[0] : Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

export function derOid(oidStr: string): Buffer {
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

export function derInt(val: Buffer | number): Buffer {
  let buf = typeof val === 'number' ? Buffer.from(val === 0 ? [0] : numberToBigEndian(val)) : val;
  if (buf.length === 0) buf = Buffer.from([0]);
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
  return derTlv(0x02, buf);
}

function numberToBigEndian(val: number): number[] {
  const out: number[] = [];
  let n = Math.floor(val);
  while (n > 0) {
    out.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return out.length > 0 ? out : [0];
}

export function derNull(): Buffer {
  return Buffer.from([0x05, 0x00]);
}

export function derBoolean(v: boolean): Buffer {
  return Buffer.from([0x01, 0x01, v ? 0xff : 0x00]);
}

export function derOctetString(buf: Buffer): Buffer {
  return derTlv(0x04, buf);
}

export function derBitString(buf: Buffer, unusedBits = 0): Buffer {
  return derTlv(0x03, Buffer.from([unusedBits]), buf);
}

export function derUtf8(s: string): Buffer {
  return derTlv(0x0c, Buffer.from(s, 'utf8'));
}

export function derPrintableString(s: string): Buffer {
  return derTlv(0x13, Buffer.from(s, 'ascii'));
}

export function derUtcTime(date: Date): Buffer {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return derTlv(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

export function derSequence(...parts: Buffer[]): Buffer {
  return derTlv(0x30, ...parts);
}

export function derSet(...parts: Buffer[]): Buffer {
  return derTlv(0x31, ...parts);
}

export function derContext(tagIndex: number, constructed: boolean, ...parts: Buffer[]): Buffer {
  return derTlv((constructed ? 0xa0 : 0x80) | (tagIndex & 0x1f), ...parts);
}

export function splitPemChain(pem: string | Buffer): X509Certificate[] {
  const text = Buffer.isBuffer(pem) ? pem.toString('utf8') : pem;
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  return blocks.map((b) => new X509Certificate(b));
}

function extractOctetContent(node: DerNode, raw: Buffer): Buffer {
  if (node.tag === 0x04) {
    if (!node.constructed) {
      return raw.subarray(node.contentStart, node.end);
    }
    return Buffer.concat(node.children.map((c) => extractOctetContent(c, raw)));
  }
  return node.bytes;
}

function decryptPbes2Block(algNode: DerNode, raw: Buffer, cipherText: Buffer, password: string): Buffer | null {
  if (algNode.children.length < 2) return null;
  const kdfNode = algNode.children[0];
  const encNode = algNode.children[1];
  if (kdfNode.tag !== 0x30 || encNode.tag !== 0x30) return null;
  const kdfOid = kdfNode.children[0]?.tag === 0x06 ? decodeOid(raw.subarray(kdfNode.children[0].contentStart, kdfNode.children[0].end)) : '';
  if (kdfOid !== OID_PBKDF2) return null;

  const kdfParams = kdfNode.children[1];
  if (!kdfParams || kdfParams.children.length < 2) return null;
  const salt = raw.subarray(kdfParams.children[0].contentStart, kdfParams.children[0].end);
  const iterBytes = raw.subarray(kdfParams.children[1].contentStart, kdfParams.children[1].end);
  let iter = 0;
  for (const b of iterBytes) iter = (iter << 8) | b;

  let keyLen = 32;
  let prf = 'sha256';
  for (let idx = 2; idx < kdfParams.children.length; idx++) {
    const c = kdfParams.children[idx];
    if (c.tag === 0x02) {
      const kBytes = raw.subarray(c.contentStart, c.end);
      let kl = 0;
      for (const b of kBytes) kl = (kl << 8) | b;
      if (kl > 0) keyLen = kl;
    } else if (c.tag === 0x30 && c.children[0]?.tag === 0x06) {
      const prfOid = decodeOid(raw.subarray(c.children[0].contentStart, c.children[0].end));
      prf = HMAC_PRF_OIDS[prfOid] ?? 'sha1';
    }
  }

  const encOid = encNode.children[0]?.tag === 0x06 ? decodeOid(raw.subarray(encNode.children[0].contentStart, encNode.children[0].end)) : '';
  const ivNode = encNode.children[1];
  if (!ivNode) return null;
  const iv = raw.subarray(ivNode.contentStart, ivNode.end);

  let cipherName: string;
  if (encOid === OID_AES_128_CBC) {
    cipherName = 'aes-128-cbc';
    keyLen = 16;
  } else if (encOid === OID_AES_192_CBC) {
    cipherName = 'aes-192-cbc';
    keyLen = 24;
  } else if (encOid === OID_AES_256_CBC) {
    cipherName = 'aes-256-cbc';
    keyLen = 32;
  } else {
    return null;
  }

  const derivedKey = pbkdf2Sync(password, salt, Math.max(1, iter), keyLen, prf);
  const decipher = createDecipheriv(cipherName, derivedKey, iv);
  return Buffer.concat([decipher.update(cipherText), decipher.final()]);
}

function decryptPkcs12KdfBlock(oid: string, paramsNode: DerNode | undefined, raw: Buffer, cipherText: Buffer, password: string): Buffer | null {
  if (oid !== OID_PBE_SHA_3DES || !paramsNode || paramsNode.children.length < 2) return null;
  const salt = raw.subarray(paramsNode.children[0].contentStart, paramsNode.children[0].end);
  const iterBytes = raw.subarray(paramsNode.children[1].contentStart, paramsNode.children[1].end);
  let iter = 0;
  for (const b of iterBytes) iter = (iter << 8) | b;
  const pwUtf16 = Buffer.alloc((password.length + 1) * 2);
  for (let i = 0; i < password.length; i++) pwUtf16.writeUInt16BE(password.charCodeAt(i), i * 2);

  const derive = (id: number, nBytes: number): Buffer => {
    const v = 64;
    const u = 20;
    const D = Buffer.alloc(v, id);
    const sLen = salt.length > 0 ? Math.ceil(salt.length / v) * v : 0;
    const pLen = Math.ceil(pwUtf16.length / v) * v;
    const I = Buffer.alloc(sLen + pLen);
    for (let i = 0; i < sLen; i++) I[i] = salt[i % salt.length];
    for (let i = 0; i < pLen; i++) I[sLen + i] = pwUtf16[i % pwUtf16.length];
    const out = Buffer.alloc(nBytes);
    let filled = 0;
    while (filled < nBytes) {
      let A: Buffer = Buffer.concat([D, I]);
      for (let r = 0; r < iter; r++) {
        A = createHash('sha1').update(A).digest();
      }
      A.copy(out, filled, 0, Math.min(A.length, nBytes - filled));
      filled += u;
      if (filled >= nBytes) break;
      const B = Buffer.alloc(v);
      for (let i = 0; i < v; i++) B[i] = A[i % A.length];
      for (let k = 0; k < I.length; k += v) {
        let carry = 1;
        for (let j = v - 1; j >= 0; j--) {
          const sum = I[k + j] + B[j] + carry;
          I[k + j] = sum & 0xff;
          carry = sum >> 8;
        }
      }
    }
    return out;
  };

  const key = derive(1, 24);
  const iv = derive(2, 8);
  const decipher = createDecipheriv('des-ede3-cbc', key, iv);
  return Buffer.concat([decipher.update(cipherText), decipher.final()]);
}

function parseSafeBags(safeContentsBytes: Buffer, password: string, keys: KeyObject[], certs: X509Certificate[]): void {
  const root = readDerNode(safeContentsBytes, 0);
  if (!root || root.tag !== 0x30) return;
  for (const bag of root.children) {
    if (bag.tag !== 0x30 || bag.children.length < 2) continue;
    const bagOidNode = bag.children[0];
    if (bagOidNode.tag !== 0x06) continue;
    const bagOid = decodeOid(safeContentsBytes.subarray(bagOidNode.contentStart, bagOidNode.end));
    const bagValWrap = bag.children[1];
    const valNode = bagValWrap.tag === 0xa0 ? bagValWrap.children[0] : bagValWrap;
    if (!valNode) continue;

    if (bagOid === OID_PKCS8_SHROUDED_KEY_BAG) {
      try {
        const key = createPrivateKey({
          key: valNode.bytes,
          format: 'der',
          type: 'pkcs8',
          passphrase: password,
        });
        keys.push(key);
      } catch {
      }
    } else if (bagOid === OID_KEY_BAG) {
      try {
        keys.push(createPrivateKey({ key: valNode.bytes, format: 'der', type: 'pkcs8' }));
      } catch {
      }
    } else if (bagOid === OID_CERT_BAG && valNode.tag === 0x30 && valNode.children.length >= 2) {
      const cType = valNode.children[0];
      if (cType.tag === 0x06 && decodeOid(safeContentsBytes.subarray(cType.contentStart, cType.end)) === OID_X509_CERT_TYPE) {
        const cWrap = valNode.children[1];
        const oct = cWrap.tag === 0xa0 ? cWrap.children[0] : cWrap;
        if (oct && oct.tag === 0x04) {
          const x509Der = extractOctetContent(oct, safeContentsBytes);
          try {
            certs.push(new X509Certificate(x509Der));
          } catch {
          }
        }
      }
    }
  }
}

export function parsePkcs12(p12Input: string | Buffer, passphrase = ''): {
  privateKey: KeyObject;
  certificate: X509Certificate;
  chain: X509Certificate[];
} {
  const buf = typeof p12Input === 'string' ? readFileSync(p12Input) : p12Input;
  const pfx = readDerNode(buf, 0);
  if (!pfx || pfx.tag !== 0x30 || pfx.children.length < 2) {
    throw new Error('Invalid PKCS#12 / PFX container');
  }
  const authSafeCi = pfx.children[1];
  const ciOidNode = authSafeCi.children[0];
  if (!ciOidNode || decodeOid(buf.subarray(ciOidNode.contentStart, ciOidNode.end)) !== OID_DATA) {
    throw new Error('Unsupported PKCS#12 AuthSafe ContentType');
  }
  const ciOctet = authSafeCi.children[1]?.children[0];
  if (!ciOctet) throw new Error('Missing AuthSafe OCTET STRING');
  const authSafeBytes = extractOctetContent(ciOctet, buf);
  const authSafeSeq = readDerNode(authSafeBytes, 0);
  if (!authSafeSeq || authSafeSeq.tag !== 0x30) {
    throw new Error('Malformed AuthSafe sequence in PKCS#12');
  }

  const keys: KeyObject[] = [];
  const certs: X509Certificate[] = [];

  for (const ci of authSafeSeq.children) {
    if (ci.tag !== 0x30 || ci.children.length < 2) continue;
    const oidNode = ci.children[0];
    if (oidNode.tag !== 0x06) continue;
    const oid = decodeOid(authSafeBytes.subarray(oidNode.contentStart, oidNode.end));
    const inner = ci.children[1]?.children[0];
    if (!inner) continue;

    if (oid === OID_DATA) {
      const oct = extractOctetContent(inner, authSafeBytes);
      parseSafeBags(oct, passphrase, keys, certs);
    } else if (oid === OID_ENCRYPTED_DATA && inner.tag === 0x30 && inner.children.length >= 2) {
      const encCi = inner.children[1];
      if (!encCi || encCi.children.length < 3) continue;
      const encAlg = encCi.children[1];
      const encContentNode = encCi.children[2];
      const cipherText = authSafeBytes.subarray(encContentNode.contentStart, encContentNode.end);
      const algOid = encAlg.children[0]?.tag === 0x06 ? decodeOid(authSafeBytes.subarray(encAlg.children[0].contentStart, encAlg.children[0].end)) : '';
      let plain: Buffer | null = null;
      try {
        if (algOid === OID_PBES2 && encAlg.children[1]) {
          plain = decryptPbes2Block(encAlg.children[1], authSafeBytes, cipherText, passphrase);
        } else {
          plain = decryptPkcs12KdfBlock(algOid, encAlg.children[1], authSafeBytes, cipherText, passphrase);
        }
      } catch {
      }
      if (plain) parseSafeBags(plain, passphrase, keys, certs);
    }
  }

  if (keys.length === 0 || certs.length === 0) {
    throw new Error('Could not extract private key and X.509 certificate from PKCS#12 (check passphrase or cipher)');
  }

  const primaryKey = keys[0];
  let matchedCert = certs.find((c) => {
    try {
      return c.checkPrivateKey(primaryKey);
    } catch {
      return false;
    }
  });
  if (!matchedCert) matchedCert = certs[0];
  const chain = certs.filter((c) => c !== matchedCert);

  return { privateKey: primaryKey, certificate: matchedCert, chain };
}
