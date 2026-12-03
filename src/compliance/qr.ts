import { createVerify } from 'node:crypto';
import { isValidGstin } from '../extract/tables.js';

export interface IrpQrData {
  irn?: string;
  sellerGstin?: string;
  buyerGstin?: string;
  docNo?: string;
  docDate?: string;
  docType?: string;
  totalValue?: number;
  itemCount?: number;
  mainHsnCode?: string;
  irnDate?: string;
  sellerGstinValid?: boolean;
  buyerGstinValid?: boolean;
  signatureValid: boolean | null;
  rawClaims: Record<string, unknown>;
}

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] + GF_LOG[b]) % 255];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, eccCount: number): Uint8Array {
  const gen = rsGeneratorPoly(eccCount);
  const work = new Uint8Array(data.length + eccCount);
  work.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = work[i];
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      work[i + j] ^= gfMul(gen[j], factor);
    }
  }
  return work.subarray(data.length);
}

interface QrVersionSpec {
  version: number;
  totalDataBytes: number;
  eccPerBlock: number;
  blocksGroup1: number;
  dataBytesGroup1: number;
  blocksGroup2: number;
  dataBytesGroup2: number;
  alignPositions: number[];
}

const QR_VERSIONS_M: QrVersionSpec[] = [
  { version: 1, totalDataBytes: 16, eccPerBlock: 10, blocksGroup1: 1, dataBytesGroup1: 16, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [] },
  { version: 2, totalDataBytes: 28, eccPerBlock: 16, blocksGroup1: 1, dataBytesGroup1: 28, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [6, 18] },
  { version: 3, totalDataBytes: 44, eccPerBlock: 26, blocksGroup1: 1, dataBytesGroup1: 44, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [6, 22] },
  { version: 4, totalDataBytes: 64, eccPerBlock: 18, blocksGroup1: 2, dataBytesGroup1: 32, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [6, 26] },
  { version: 5, totalDataBytes: 86, eccPerBlock: 24, blocksGroup1: 2, dataBytesGroup1: 43, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [6, 30] },
  { version: 6, totalDataBytes: 108, eccPerBlock: 16, blocksGroup1: 4, dataBytesGroup1: 27, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [6, 34] },
  { version: 7, totalDataBytes: 124, eccPerBlock: 18, blocksGroup1: 4, dataBytesGroup1: 31, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [6, 22, 38] },
  { version: 8, totalDataBytes: 154, eccPerBlock: 22, blocksGroup1: 2, dataBytesGroup1: 38, blocksGroup2: 2, dataBytesGroup2: 39, alignPositions: [6, 24, 42] },
  { version: 9, totalDataBytes: 182, eccPerBlock: 22, blocksGroup1: 3, dataBytesGroup1: 36, blocksGroup2: 2, dataBytesGroup2: 37, alignPositions: [6, 26, 46] },
  { version: 10, totalDataBytes: 216, eccPerBlock: 26, blocksGroup1: 4, dataBytesGroup1: 43, blocksGroup2: 1, dataBytesGroup2: 44, alignPositions: [6, 28, 50] },
  { version: 11, totalDataBytes: 254, eccPerBlock: 30, blocksGroup1: 1, dataBytesGroup1: 50, blocksGroup2: 4, dataBytesGroup2: 51, alignPositions: [6, 30, 54] },
  { version: 12, totalDataBytes: 290, eccPerBlock: 22, blocksGroup1: 6, dataBytesGroup1: 36, blocksGroup2: 2, dataBytesGroup2: 37, alignPositions: [6, 32, 58] },
  { version: 13, totalDataBytes: 334, eccPerBlock: 22, blocksGroup1: 8, dataBytesGroup1: 37, blocksGroup2: 1, dataBytesGroup2: 38, alignPositions: [6, 34, 62] },
  { version: 14, totalDataBytes: 365, eccPerBlock: 24, blocksGroup1: 4, dataBytesGroup1: 40, blocksGroup2: 5, dataBytesGroup2: 41, alignPositions: [6, 26, 46, 66] },
  { version: 15, totalDataBytes: 415, eccPerBlock: 24, blocksGroup1: 5, dataBytesGroup1: 41, blocksGroup2: 5, dataBytesGroup2: 42, alignPositions: [6, 26, 48, 70] },
  { version: 18, totalDataBytes: 566, eccPerBlock: 26, blocksGroup1: 9, dataBytesGroup1: 43, blocksGroup2: 4, dataBytesGroup2: 44, alignPositions: [6, 30, 56, 82] },
  { version: 22, totalDataBytes: 782, eccPerBlock: 28, blocksGroup1: 17, dataBytesGroup1: 46, blocksGroup2: 0, dataBytesGroup2: 0, alignPositions: [6, 26, 50, 74, 98] },
  { version: 25, totalDataBytes: 1000, eccPerBlock: 28, blocksGroup1: 8, dataBytesGroup1: 47, blocksGroup2: 13, dataBytesGroup2: 48, alignPositions: [6, 32, 58, 84, 110] },
  { version: 28, totalDataBytes: 1193, eccPerBlock: 28, blocksGroup1: 3, dataBytesGroup1: 45, blocksGroup2: 23, dataBytesGroup2: 46, alignPositions: [6, 26, 50, 74, 98, 122] },
  { version: 32, totalDataBytes: 1541, eccPerBlock: 28, blocksGroup1: 10, dataBytesGroup1: 46, blocksGroup2: 23, dataBytesGroup2: 47, alignPositions: [6, 34, 60, 86, 112, 138] },
  { version: 36, totalDataBytes: 1914, eccPerBlock: 28, blocksGroup1: 6, dataBytesGroup1: 47, blocksGroup2: 34, dataBytesGroup2: 48, alignPositions: [6, 24, 50, 76, 102, 128, 154] },
  { version: 40, totalDataBytes: 2334, eccPerBlock: 28, blocksGroup1: 18, dataBytesGroup1: 47, blocksGroup2: 31, dataBytesGroup2: 48, alignPositions: [6, 30, 58, 86, 114, 142, 170] },
];

const FORMAT_BITS_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

function computeVersionInfoBits(ver: number): number {
  let d = ver << 12;
  for (let i = 17; i >= 12; i--) {
    if ((d >> i) & 1) d ^= 0x1f25 << (i - 12);
  }
  return (ver << 12) | d;
}

function buildQrCodewords(payloadBytes: Buffer): { spec: QrVersionSpec; bits: number[] } {
  const spec = QR_VERSIONS_M.find((v) => {
    const countBits = v.version <= 9 ? 8 : 16;
    const overheadBytes = Math.ceil((4 + countBits) / 8);
    return payloadBytes.length + overheadBytes <= v.totalDataBytes;
  });
  if (!spec) {
    throw new Error(`QR payload (${payloadBytes.length} bytes) exceeds supported capacity`);
  }

  const rawBits: number[] = [];
  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) rawBits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(payloadBytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of payloadBytes) pushBits(b, 8);

  const maxDataBits = spec.totalDataBytes * 8;
  for (let i = 0; i < 4 && rawBits.length < maxDataBits; i++) rawBits.push(0);
  while (rawBits.length % 8 !== 0) rawBits.push(0);

  const padBytes = [0xec, 0x11];
  let pIdx = 0;
  while (rawBits.length < maxDataBits) {
    pushBits(padBytes[pIdx % 2], 8);
    pIdx++;
  }

  const dataBytes = new Uint8Array(spec.totalDataBytes);
  for (let i = 0; i < spec.totalDataBytes; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | rawBits[i * 8 + b];
    dataBytes[i] = val;
  }

  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.blocksGroup1; b++) {
    const slice = dataBytes.subarray(offset, offset + spec.dataBytesGroup1);
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.eccPerBlock));
    offset += spec.dataBytesGroup1;
  }
  for (let b = 0; b < spec.blocksGroup2; b++) {
    const slice = dataBytes.subarray(offset, offset + spec.dataBytesGroup2);
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.eccPerBlock));
    offset += spec.dataBytesGroup2;
  }

  const finalBytes: number[] = [];
  const maxDataBlockLen = Math.max(spec.dataBytesGroup1, spec.dataBytesGroup2);
  for (let i = 0; i < maxDataBlockLen; i++) {
    for (const db of dataBlocks) {
      if (i < db.length) finalBytes.push(db[i]);
    }
  }
  for (let i = 0; i < spec.eccPerBlock; i++) {
    for (const eb of eccBlocks) {
      if (i < eb.length) finalBytes.push(eb[i]);
    }
  }

  const outBits: number[] = [];
  for (const byte of finalBytes) {
    for (let i = 7; i >= 0; i--) outBits.push((byte >> i) & 1);
  }
  return { spec, bits: outBits };
}

function encodeQrMatrix(text: string): { size: number; modules: Uint8Array } {
  const payload = Buffer.from(text, 'utf8');
  const { spec, bits } = buildQrCodewords(payload);
  const size = spec.version * 4 + 17;
  const grid = new Int8Array(size * size).fill(-1);
  const fnMask = new Uint8Array(size * size);

  const setFn = (r: number, c: number, val: number): void => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    grid[r * size + c] = val;
    fnMask[r * size + c] = 1;
  };

  const drawFinder = (r0: number, c0: number): void => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const isBorder = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const dark =
          !isBorder &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, dark ? 1 : 0);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    const bit = i % 2 === 0 ? 1 : 0;
    setFn(6, i, bit);
    setFn(i, 6, bit);
  }

  const ap = spec.alignPositions;
  for (const ar of ap) {
    for (const ac of ap) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9) || (ar >= size - 9 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFn(ar + dr, ac + dc, dark ? 1 : 0);
        }
      }
    }
  }

  setFn(4 * spec.version + 9, 8, 1);

  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFn(8, i, 0);
      setFn(i, 8, 0);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, 0);
    if (i < 7) setFn(size - 1 - i, 8, 0);
  }

  if (spec.version >= 7) {
    const vBits = computeVersionInfoBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >> i) & 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFn(a, size - 11 + b, bit);
      setFn(size - 11 + b, a, bit);
    }
  }

  let bitIdx = 0;
  let up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (fnMask[r * size + c]) continue;
        grid[r * size + c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
      }
    }
    up = !up;
  }

  const maskFn = (m: number, r: number, c: number): boolean => {
    switch (m) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  };

  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = new Uint8Array(size * size);

  for (let m = 0; m < 8; m++) {
    const candidate = new Uint8Array(size * size);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const v = grid[r * size + c];
        candidate[r * size + c] = fnMask[r * size + c] ? v : v ^ (maskFn(m, r, c) ? 1 : 0);
      }
    }
    const fmt = FORMAT_BITS_M[m];
    const writeFmt = (r: number, c: number, bitPos: number): void => {
      candidate[r * size + c] = (fmt >> bitPos) & 1;
    };
    for (let i = 0; i <= 5; i++) writeFmt(8, i, i);
    writeFmt(8, 7, 6);
    writeFmt(8, 8, 7);
    writeFmt(7, 8, 8);
    for (let i = 9; i < 15; i++) writeFmt(14 - i, 8, i);
    for (let i = 0; i < 8; i++) writeFmt(8, size - 1 - i, i);
    for (let i = 8; i < 15; i++) writeFmt(size - 15 + i, 8, i);
    candidate[(4 * spec.version + 9) * size + 8] = 1;

    let penalty = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (candidate[r * size + c] === candidate[r * size + c - 1]) {
          run++;
        } else {
          if (run >= 5) penalty += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) penalty += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (candidate[r * size + c] === candidate[(r - 1) * size + c]) {
          run++;
        } else {
          if (run >= 5) penalty += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) penalty += 3 + (run - 5);
    }
    if (penalty < bestScore) {
      bestScore = penalty;
      bestMask = m;
      bestGrid = candidate;
    }
  }

  void bestMask;
  return { size, modules: bestGrid };
}

export function generateQrSvg(text: string, pixelSize = 140): string {
  const { size, modules } = encodeQrMatrix(text);
  const quiet = 4;
  const total = size + quiet * 2;
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r * size + c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${parts.join('')}" fill="#000000"/></svg>`;
}

export function generateQrDataUri(text: string, pixelSize = 140): string {
  const svg = generateQrSvg(text, pixelSize);
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}

function decodeBase64Url(s: string): Buffer {
  const norm = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (norm.length % 4)) % 4;
  return Buffer.from(norm + '='.repeat(pad), 'base64');
}

export function parseIndiaIrpQr(
  payload: string,
  opts: { publicKeyPem?: string | Buffer } = {},
): IrpQrData {
  const trimmed = payload.trim();
  const segments = trimmed.split('.');
  let claimsObj: Record<string, unknown>;
  let signatureValid: boolean | null = null;

  if (segments.length === 3 && segments[0].length > 4 && segments[1].length > 4) {
    const headerJson = JSON.parse(decodeBase64Url(segments[0]).toString('utf8')) as { alg?: string };
    claimsObj = JSON.parse(decodeBase64Url(segments[1]).toString('utf8')) as Record<string, unknown>;
    if (typeof claimsObj.data === 'string') {
      try {
        claimsObj = JSON.parse(claimsObj.data) as Record<string, unknown>;
      } catch {
      }
    }
    if (opts.publicKeyPem) {
      const algUpper = String(headerJson.alg ?? 'RS256').toUpperCase();
      const digestAlg = algUpper.endsWith('384') ? 'SHA384' : algUpper.endsWith('512') ? 'SHA512' : 'SHA256';
      const signingInput = Buffer.from(`${segments[0]}.${segments[1]}`, 'ascii');
      const sigBytes = decodeBase64Url(segments[2]);
      const v = createVerify(digestAlg);
      v.update(signingInput);
      v.end();
      signatureValid = algUpper.startsWith('ES')
        ? v.verify({ key: opts.publicKeyPem, dsaEncoding: 'ieee-p1363' }, sigBytes)
        : v.verify(opts.publicKeyPem, sigBytes);
    }
  } else {
    claimsObj = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof claimsObj.data === 'string') {
      try {
        claimsObj = JSON.parse(claimsObj.data) as Record<string, unknown>;
      } catch {
      }
    }
  }

  const pickStr = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      if (typeof claimsObj[k] === 'string' && String(claimsObj[k]).trim()) return String(claimsObj[k]).trim();
    }
    return undefined;
  };
  const pickNum = (...keys: string[]): number | undefined => {
    for (const k of keys) {
      const n = Number(claimsObj[k]);
      if (Number.isFinite(n)) return n;
    }
    return undefined;
  };

  const sellerGstin = pickStr('SellerGstin', 'sellerGstin');
  const buyerGstin = pickStr('BuyerGstin', 'buyerGstin');

  return {
    irn: pickStr('Irn', 'irn'),
    sellerGstin,
    buyerGstin,
    docNo: pickStr('DocNo', 'docNo'),
    docDate: pickStr('DocDt', 'docDt', 'docDate'),
    docType: pickStr('DocTyp', 'docType'),
    totalValue: pickNum('TotInvVal', 'totalValue', 'grandTotal'),
    itemCount: pickNum('ItemCnt', 'itemCount'),
    mainHsnCode: pickStr('MainHsnCode', 'mainHsnCode'),
    irnDate: pickStr('IrnDt', 'irnDt'),
    sellerGstinValid: sellerGstin ? isValidGstin(sellerGstin) : undefined,
    buyerGstinValid: buyerGstin ? isValidGstin(buyerGstin) : undefined,
    signatureValid,
    rawClaims: claimsObj,
  };
}
