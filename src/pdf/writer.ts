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

const OBJSTM_MAX = 100;

export interface WriteOptions {
  objectStreams?: boolean;
  classicXref?: boolean;
  pdfVersion?: string;
  compressionLevel?: number;
}

export interface WriteResult {
  bytes: Buffer;
  objectCount: number;
}

export function writePdf(parsed: ParsedPdf, opts: WriteOptions = {}): WriteResult {
  const classicXref = opts.classicXref === true;
  const useObjStm = !classicXref && opts.objectStreams !== false;
  const pdfVersion = opts.pdfVersion ?? (classicXref ? '1.4' : '1.7');
  const level = opts.compressionLevel ?? 6;
  const chunks: Buffer[] = [];
  let pos = 0;
  const push = (s: string | Buffer): void => {
    const b = typeof s === 'string' ? Buffer.from(s, 'latin1') : s;
    chunks.push(b);
    pos += b.length;
  };

  push(`%PDF-${pdfVersion}\n`);
  push('%\xc7\xec\x8f\xa2\n');

  const all = [...parsed.objects.values()].filter((o) => o.object !== null);

  const packed: IndirectObject[] = [];
  const topLevel: IndirectObject[] = [];
  for (const o of all) {
    if (useObjStm && !isStream(o.object)) packed.push(o);
    else topLevel.push(o);
  }

  let nextNum = parsed.maxObjNum + 1;
  const containers: { num: number; members: IndirectObject[] }[] = [];
  for (let i = 0; i < packed.length; i += OBJSTM_MAX) {
    containers.push({ num: nextNum++, members: packed.slice(i, i + OBJSTM_MAX) });
  }

  const offsets = new Map<number, number>();
  const inContainer = new Map<number, { containerNum: number; idx: number }>();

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

  for (const c of containers) {
    const headerNums: string[] = [];
    const bodyChunks: string[] = [];
    const placements: Array<{ num: number; offset: number }> = [];
    let bodyLen = 0;
    for (const m of c.members) {
      const s = serializeObject(m.object);
      placements.push({ num: m.num, offset: bodyLen });
      bodyChunks.push(s);
      bodyLen += s.length + 1;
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

  const size = nextNum;
  if (classicXref) {
    const xrefOffset = pos;
    push(`xref\n0 ${size}\n`);
    push('0000000000 65535 f \n');
    for (let num = 1; num < size; num++) {
      const off = offsets.get(num);
      if (off !== undefined && off > 0) {
        push(`${String(off).padStart(10, '0')} 00000 n \n`);
      } else {
        push('0000000000 65535 f \n');
      }
    }
    const trailerParts: string[] = [`/Size ${size}`];
    const root = parsed.trailer.map.get('Root');
    if (root !== undefined) trailerParts.push('/Root ' + serializeObject(root));
    const info = parsed.trailer.map.get('Info');
    if (info !== undefined) trailerParts.push('/Info ' + serializeObject(info));
    push(`trailer\n<< ${trailerParts.join(' ')} >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
    return {
      bytes: Buffer.concat(chunks),
      objectCount: size - 1,
    };
  }

  const rows: Buffer[] = [];
  for (let num = 0; num < size; num++) {
    const row = Buffer.alloc(7);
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

const RECOMPRESSIBLE_FILTERS = new Set(['FlateDecode', 'ASCIIHexDecode', 'ASCII85Decode']);

export function isPassthroughFilter(stm: PdfStream): boolean {
  const filter = stm.dict.map.get('Filter');
  const names: string[] = [];
  if (isName(filter)) names.push(filter.name);
  else if (isArray(filter)) {
    for (const it of filter.items) if (isName(it)) names.push(it.name);
  }
  if (names.length === 0) return false;
  return names.some((n) => !RECOMPRESSIBLE_FILTERS.has(n));
}

function serializeStream(stm: PdfStream, level: number): Buffer {
  const stmType = stm.dict.map.get('Type');
  if (isName(stmType) && stmType.name === 'Metadata') {
    let rawMeta = stm.raw;
    if (stm.dict.map.has('Filter')) {
      try {
        rawMeta = decodeStream(stm.raw, stm.dict);
      } catch {
      }
    }
    const parts: string[] = [];
    for (const [k, v] of stm.dict.map) {
      if (k === 'Length' || k === 'Filter' || k === 'DecodeParms') continue;
      parts.push('/' + escapeName(k) + ' ' + serializeObject(v));
    }
    parts.push(`/Length ${rawMeta.length}`);
    const head = '<< ' + parts.join(' ') + ' >>\nstream\n';
    return Buffer.concat([
      Buffer.from(head, 'latin1'),
      rawMeta,
      Buffer.from('\nendstream', 'latin1'),
    ]);
  }

  if (isPassthroughFilter(stm)) {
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

  let data: Buffer;
  try {
    data = decodeStream(stm.raw, stm.dict);
  } catch {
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

export interface IncrementalUpdateItem {
  num: number;
  gen?: number;
  object?: PdfObject;
  rawBody?: string | Buffer;
}

export interface IncrementalWriteResult {
  bytes: Buffer;
  offsets: Map<number, number>;
  xrefOffset: number;
}

export function writePdfIncremental(
  basePdf: Buffer,
  parsed: ParsedPdf,
  updates: IncrementalUpdateItem[],
  trailerOverrides: Record<string, PdfObject> = {},
): IncrementalWriteResult {
  const chunks: Buffer[] = [basePdf];
  let pos = basePdf.length;
  const push = (s: string | Buffer): void => {
    const b = typeof s === 'string' ? Buffer.from(s, 'latin1') : s;
    chunks.push(b);
    pos += b.length;
  };

  if (pos === 0 || (basePdf[pos - 1] !== 0x0a && basePdf[pos - 1] !== 0x0d)) {
    push('\n');
  }

  const offsets = new Map<number, number>();
  let maxNum = parsed.maxObjNum;

  for (const item of updates) {
    const gen = item.gen ?? 0;
    if (item.num > maxNum) maxNum = item.num;
    offsets.set(item.num, pos);
    push(`${item.num} ${gen} obj\n`);
    if (item.rawBody !== undefined) {
      push(item.rawBody);
    } else if (item.object !== undefined) {
      if (isStream(item.object)) {
        push(serializeStream(item.object, 6));
      } else {
        push(serializeObject(item.object));
      }
    }
    push('\nendobj\n');
  }

  const sortedNums = [...offsets.keys()].sort((a, b) => a - b);
  const xrefOffset = pos;
  push('xref\n');

  let idx = 0;
  while (idx < sortedNums.length) {
    const start = sortedNums[idx];
    let count = 1;
    while (idx + count < sortedNums.length && sortedNums[idx + count] === start + count) {
      count++;
    }
    push(`${start} ${count}\n`);
    for (let k = 0; k < count; k++) {
      const off = offsets.get(start + k)!;
      push(`${String(off).padStart(10, '0')} ${String(0).padStart(5, '0')} n \n`);
    }
    idx += count;
  }

  const size = maxNum + 1;
  const trailerMap = new Map(parsed.trailer.map);
  for (const [k, v] of Object.entries(trailerOverrides)) {
    trailerMap.set(k, v);
  }
  trailerMap.delete('XRefStm');
  trailerMap.delete('W');
  trailerMap.delete('Type');
  trailerMap.delete('Index');
  trailerMap.delete('Length');
  trailerMap.delete('Filter');
  trailerMap.set('Size', size);
  if (parsed.startXref > 0) {
    trailerMap.set('Prev', parsed.startXref);
  }

  const trailerParts: string[] = [];
  for (const [k, v] of trailerMap) {
    trailerParts.push('/' + escapeName(k) + ' ' + serializeObject(v));
  }
  push(`trailer\n<< ${trailerParts.join(' ')} >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return {
    bytes: Buffer.concat(chunks),
    offsets,
    xrefOffset,
  };
}
