/**
 * ONEX — PDF writer.
 *
 * Serializes a ParsedPdf back to bytes with modern size optimizations:
 *   - non-stream objects packed into object streams (ObjStm)
 *   - streams recompressed with zlib
 *   - cross-reference written as a compact xref stream with /W [1 4 2]
 *
 * The writer never mutates the input ParsedPdf.
 */
import { deflateSync } from 'node:zlib';
import {
  isArray,
  isName,
  isStream,
  type PdfDict,
  type PdfObject,
  type PdfStream,
  type ParsedPdf,
  type IndirectObject,
} from './objects.js';
import { decodeStream } from './parser.js';

/** Escape a name for output: #XX for delimiters and non-latin1 bytes. */
function escapeName(n: string): string {
  let out = '';
  for (const ch of n) {
    const c = ch.codePointAt(0)!;
    if (
      c === 0x23 || c <= 0x20 || c > 0x7e ||
      c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e ||
      c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d ||
      c === 0x2f || c === 0x25
    ) {
      out += '#' + c.toString(16).padStart(2, '0').toUpperCase();
    } else {
      out += ch;
    }
  }
  return out;
}

/** Escape a literal string body (without surrounding parens). */
function escapeString(raw: Buffer): string {
  let out = '';
  for (const b of raw) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += '\\' + String.fromCharCode(b);
    else if (b === 0x0a) out += '\\n';
    else if (b === 0x0d) out += '\\r';
    else if (b === 0x09) out += '\\t';
    else if (b === 0x08) out += '\\b';
    else if (b === 0x0c) out += '\\f';
    else if (b < 0x20 || b === 0x7f) out += '\\' + b.toString(8).padStart(3, '0');
    else out += String.fromCharCode(b);
  }
  return out;
}

/** Serialize a single object to PDF syntax. */
export function serializeObject(obj: PdfObject): string {
  if (obj === null) return 'null';
  if (typeof obj === 'boolean') return obj ? 'true' : 'false';
  if (typeof obj === 'number') {
    if (Number.isInteger(obj)) return String(obj);
    return String(parseFloat(obj.toFixed(4)));
  }
  if (typeof obj === 'string') return '(' + escapeString(Buffer.from(obj, 'latin1')) + ')';
  switch (obj.kind) {
    case 'ref':
      return `${obj.num} ${obj.gen} R`;
    case 'name':
      return '/' + escapeName(obj.name);
    case 'string':
      return '(' + escapeString(obj.raw) + ')';
    case 'array':
      return '[' + obj.items.map(serializeObject).join(' ') + ']';
    case 'dict': {
      const parts: string[] = [];
      for (const [k, v] of obj.map) parts.push('/' + escapeName(k) + ' ' + serializeObject(v));
      return '<<' + parts.join(' ') + '>>';
    }
    case 'stream':
      return '<<' + dictEntries(obj.dict) + '>>';
    default:
      throw new Error('Unserializable object');
  }
}

function dictEntries(d: PdfDict): string {
  const parts: string[] = [];
  for (const [k, v] of d.map) parts.push('/' + escapeName(k) + ' ' + serializeObject(v));
  return parts.join(' ');
}

/** Cap for objects packed into one ObjStm (PDF limit is 100). */
const OBJSTM_MAX = 100;

export interface WriteOptions {
  /** Pack non-stream objects into object streams (needs PDF 1.5+). Default true. */
  objectStreams?: boolean;
  /** zlib level 0–9. Default 6. */
  compressionLevel?: number;
}

export interface WriteResult {
  bytes: Buffer;
  objectCount: number;
}

/**
 * Serialize a parsed PDF with a modern, compact layout:
 * object streams, recompressed streams, and an xref stream.
 */
export function writePdf(parsed: ParsedPdf, opts: WriteOptions = {}): WriteResult {
  const useObjStm = opts.objectStreams !== false;
  const level = opts.compressionLevel ?? 6;
  const chunks: Buffer[] = [];
  let pos = 0;
  const push = (s: string | Buffer): void => {
    const b = typeof s === 'string' ? Buffer.from(s, 'latin1') : s;
    chunks.push(b);
    pos += b.length;
  };

  push('%PDF-1.7\n');
  push('%\xc7\xec\x8f\xa2\n');

  const all = [...parsed.objects.values()].filter((o) => o.object !== null);

  // Streams must stay top-level (they cannot live inside an ObjStm).
  const packed: IndirectObject[] = [];
  const topLevel: IndirectObject[] = [];
  for (const o of all) {
    if (useObjStm && !isStream(o.object)) packed.push(o);
    else topLevel.push(o);
  }

  // Allocate object numbers for ObjStm containers above the current max.
  let nextNum = parsed.maxObjNum + 1;
  const containers: { num: number; members: IndirectObject[] }[] = [];
  for (let i = 0; i < packed.length; i += OBJSTM_MAX) {
    containers.push({ num: nextNum++, members: packed.slice(i, i + OBJSTM_MAX) });
  }

  /** objnum -> top-level byte offset (type 1). */
  const offsets = new Map<number, number>();
  /** objnum -> { container, index } (type 2). */
  const inContainer = new Map<number, { containerNum: number; idx: number }>();

  // 1. top-level objects
  for (const o of topLevel) {
    offsets.set(o.num, pos);
    push(`${o.num} ${o.gen} obj\n`);
    if (isStream(o.object)) {
      push(serializeStream(stmOf(o), level));
      push('\n');
    } else {
      push(serializeObject(o.object));
    }
    push('\nendobj\n');
  }

  // 2. object streams
  for (const c of containers) {
    // Build header (num offset pairs) and body simultaneously; offsets are
    // relative to the first body byte, and the header is a single space-
    // separated list terminated by one space before the body starts.
    const headerNums: string[] = [];
    const bodyChunks: string[] = [];
    const placements: Array<{ num: number; offset: number }> = [];
    let bodyLen = 0;
    for (const m of c.members) {
      const s = serializeObject(m.object);
      placements.push({ num: m.num, offset: bodyLen });
      bodyChunks.push(s);
      bodyLen += s.length + 1; // +1 for the space separator after each object
    }
    let header = '';
    for (const p of placements) header += `${p.num} ${p.offset} `;
    const headerLen = header.length;
    const body = bodyChunks.join(' ') + ' ';
    const content = Buffer.from(header + body, 'latin1');
    const compressed = deflateSync(content, { level });

    offsets.set(c.num, pos);
    push(`${c.num} 0 obj\n`);
    push(`<< /Type /ObjStm /N ${c.members.length} /First ${headerLen} /Length ${compressed.length} /Filter /FlateDecode >>\n`);
    push('stream\n');
    push(compressed);
    push('\nendstream\nendobj\n');

    placements.forEach((p, idx) => inContainer.set(p.num, { containerNum: c.num, idx }));
  }

  // 3. xref stream
  const size = nextNum; // one past the last used number
  const rows: Buffer[] = [];
  for (let num = 0; num < size; num++) {
    const row = Buffer.alloc(7); // W = [1,4,2]
    const member = inContainer.get(num);
    const off = offsets.get(num);
    if (member) {
      row[0] = 2;
      row.writeUInt32BE(member.containerNum, 1);
      row.writeUInt16BE(member.idx, 5);
    } else if (off !== undefined && off > 0) {
      row[0] = 1;
      row.writeUInt32BE(off, 1);
      row.writeUInt16BE(0, 5);
    } else {
      row[0] = 0;
    }
    rows.push(row);
  }
  const xrefData = Buffer.concat(rows);
  const xrefCompressed = deflateSync(xrefData, { level });
  const xrefNum = nextNum;
  const xrefDictParts: string[] = [
    '/Type /XRef',
    `/Size ${size}`,
    '/W [1 4 2]',
    `/Length ${xrefCompressed.length}`,
    '/Filter /FlateDecode',
  ];
  const root = parsed.trailer.map.get('Root');
  if (root !== undefined) xrefDictParts.push('/Root ' + serializeObject(root));
  const info = parsed.trailer.map.get('Info');
  if (info !== undefined) xrefDictParts.push('/Info ' + serializeObject(info));

  const xrefOffset = pos;
  push(`${xrefNum} 0 obj\n`);
  push('<< ' + xrefDictParts.join(' ') + ' >>\nstream\n');
  push(xrefCompressed);
  push('\nendstream\nendobj\n');
  push(`startxref\n${xrefOffset}\n%%EOF\n`);

  return {
    bytes: Buffer.concat(chunks),
    objectCount: size - 1,
  };
}

function stmOf(o: IndirectObject): PdfStream {
  return o.object as PdfStream;
}

/** Stream filters the writer can decode and recompress safely. */
const RECOMPRESSIBLE_FILTERS = new Set(['FlateDecode', 'ASCIIHexDecode', 'ASCII85Decode']);

/** True when a stream's filter chain is already final binary image data. */
export function isPassthroughFilter(stm: PdfStream): boolean {
  const filter = stm.dict.map.get('Filter');
  const names: string[] = [];
  if (isName(filter)) names.push(filter.name);
  else if (isArray(filter)) {
    for (const it of filter.items) if (isName(it)) names.push(it.name);
  }
  // No filter means the raw bytes are the content: safe to recompress.
  if (names.length === 0) return false;
  // Any non-recompressible filter (DCTDecode/JPXDecode/CCITTFaxDecode/...)
  // marks the bytes as final encoded data — recompressing them or replacing
  // the filter header corrupts the stream.
  return names.some((n) => !RECOMPRESSIBLE_FILTERS.has(n));
}

/** Serialize a stream object: recompress its decoded data. */
function serializeStream(stm: PdfStream, level: number): Buffer {
  // Final encoded data (JPEG/JPEG2000/fax images): write bytes unchanged and
  // keep the original /Filter — never deflate over already-encoded streams.
  if (isPassthroughFilter(stm)) {
    const parts: string[] = [];
    for (const [k, v] of stm.dict.map) {
      if (k === 'Length') continue; // recalculated below
      parts.push('/' + escapeName(k) + ' ' + serializeObject(v));
    }
    parts.push(`/Length ${stm.raw.length}`);
    const head = '<< ' + parts.join(' ') + ' >>\nstream\n';
    return Buffer.concat([
      Buffer.from(head, 'latin1'),
      stm.raw,
      Buffer.from('\nendstream', 'latin1'),
    ]);
  }

  let data: Buffer;
  try {
    data = decodeStream(stm.raw, stm.dict);
  } catch {
    // Undecodable despite a recompressible-looking filter: write unchanged
    // rather than risk re-encoding corrupt data.
    const parts: string[] = [];
    for (const [k, v] of stm.dict.map) {
      if (k === 'Length') continue;
      parts.push('/' + escapeName(k) + ' ' + serializeObject(v));
    }
    parts.push(`/Length ${stm.raw.length}`);
    const head = '<< ' + parts.join(' ') + ' >>\nstream\n';
    return Buffer.concat([
      Buffer.from(head, 'latin1'),
      stm.raw,
      Buffer.from('\nendstream', 'latin1'),
    ]);
  }
  const compressed = deflateSync(data, { level });
  const parts: string[] = [];
  for (const [k, v] of stm.dict.map) {
    if (k === 'Length' || k === 'Filter' || k === 'DecodeParms') continue;
    parts.push('/' + escapeName(k) + ' ' + serializeObject(v));
  }
  parts.push(`/Length ${compressed.length}`);
  parts.push('/Filter /FlateDecode');
  const head = '<< ' + parts.join(' ') + ' >>\nstream\n';
  return Buffer.concat([
    Buffer.from(head, 'latin1'),
    compressed,
    Buffer.from('\nendstream', 'latin1'),
  ]);
}
