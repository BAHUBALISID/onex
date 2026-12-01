/** Visual proof for the user: transparent signature + singlePage long bill. */
import { writeFile, mkdir } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { inspectPdf } from '../src/inspect/index.js';
import { ONEX } from '../src/index.js';

/** Same deterministic transparent-PNG writer as the regression test. */
function makeTransparentPng(width: number, height: number): Buffer {
  const bytes = Buffer.alloc((width * 4 + 1) * height);
  let off = 0;
  for (let y = 0; y < height; y++) {
    bytes[off++] = 0;
    for (let x = 0; x < width; x++) {
      const inStroke =
        Math.abs(x - y * (width / height) - width / 2) < width / 8 ||
        (y > height * 0.7 && x > width * 0.2 && x < width * 0.8);
      const alpha = inStroke ? 255 : 0;
      bytes[off++] = 10;
      bytes[off++] = 20;
      bytes[off++] = 90;
      bytes[off++] = alpha;
    }
  }
  const idat = deflateSync(bytes);
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crcTable: number[] = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    let crc = 0xffffffff;
    for (const b of body) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc);
    return Buffer.concat([len, body, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Long bilingual bill with a transparent signature image, exactly the
// user-reported scenario: 45 tall rows + signature at the bottom.
const rows = Array.from(
  { length: 45 },
  (_, i) =>
    `<tr><td>${i + 1}</td><td>सोने की अंगूठी (आइटम ${i + 1})</td><td>₹${((i + 1) * 1250).toLocaleString('hi-IN')}</td></tr>`,
).join('\n');
const sig = makeTransparentPng(1600, 600).toString('base64');
const html = `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8"><style>
  body { font-family: sans-serif; margin: 0; padding: 24px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .sub { color: #555; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #999; padding: 14px 10px; text-align: left; }
  th { background: #f0f0f0; }
  .sig-row { margin-top: 28px; display: flex; justify-content: space-between; align-items: flex-end; }
  .sig { width: 180px; height: 68px; }
  .stamp { border: 3px double #333; padding: 10px 16px; font-weight: bold; transform: rotate(-4deg); }
</style></head><body>
  <h1>माँ गायत्री ज्वेलर्स — बड़ा बिल</h1>
  <div class="sub">GSTIN: 08ABCDE1234F1Z5 · Date: 01-12-2026 · singlePage demo</div>
  <table>
    <thead><tr><th>#</th><th>आइटम</th><th>कीमत</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="sig-row">
    <div>
      <div>हस्ताक्षर / Signature:</div>
      <img class="sig" src="data:image/png;base64,${sig}">
    </div>
    <div class="stamp">PAID</div>
  </div>
</body></html>`;

const engine = await ONEX.launch({});
const doc = await engine.createDocument();
await doc.setContent(html);

// 1) The fix in action: singlePage + transparent signature.
const single = await doc.toBuffer({ optimize: 'balanced', singlePage: true });
await mkdir('/home/z/my-project/download/onex', { recursive: true });
await writeFile('/home/z/my-project/download/onex/onex-1.2.1-singlepage-demo.pdf', single);
console.log('singlePage:', inspectPdf(single).pageCount, 'page(s),', single.length, 'bytes');

// 2) Paginated for comparison (the old "tukde" behaviour).
const paginated = await doc.toBuffer({ optimize: 'balanced' });
console.log('paginated:  ', inspectPdf(paginated).pageCount, 'page(s),', paginated.length, 'bytes');
await doc.close();
await engine.close();
