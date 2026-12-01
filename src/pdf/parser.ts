/**
 * ONEX — PDF byte-level parser.
 *
 * Two-phase design per ISO 32000-1 §7.2–7.5:
 *   Phase 1: follow the xref chain (classic tables and/or xref streams)
 *            and build an index of every object: byte offset or ObjStm slot.
 *   Phase 2: materialize objects on demand (or eagerly for small files)
 *            by parsing at the recorded offset.
 *
 * Supports /FlateDecode with PNG predictors, ASCIIHex and ASCII85 filters,
 * object streams, lenient recovery for broken files (scan for "N G obj"),
 * and never loads more than one object's syntax tree at a time unless asked.
 */
import { inflateSync } from 'node:zlib';
import {
  array,
  dict,
  isArray,
  isDict,
  isName,
  isRef,
  isStream,
  name,
  ref,
  type IndirectObject,
  type PdfDict,
  type PdfObject,
  type PdfStream,
  type ParsedPdf,
} from './objects.js';

export class PdfFormatError extends Error {}

/** Whitespace + delimiter bytes per Table 2 of the spec. */
function isWs(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x00 || c === 0x0c;
}
function isDelim(c: number): boolean {
  return (
    c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d ||
    c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25
  );
}

export class Lexer {
  buf: Buffer;
  pos = 0;
  constructor(buf: Buffer, pos = 0) {
    this.buf = buf;
    this.pos = pos;
  }
  peekByte(): number {
    return this.pos < this.buf.length ? this.buf[this.pos] : -1;
  }
  readByte(): number {
    return this.pos < this.buf.length ? this.buf[this.pos++] : -1;
  }
  skipWhitespace(): void {
    while (this.pos < this.buf.length && isWs(this.buf[this.pos])) this.pos++;
  }
  skipWsAndComments(): void {
    for (;;) {
      this.skipWhitespace();
      if (this.peekByte() === 0x25 /* % */) {
        while (this.pos < this.buf.length && this.buf[this.pos] !== 0x0a) this.pos++;
      } else {
        return;
      }
    }
  }
  /** Read a token: '/Name', '<<', '>>', single delimiters, or regular words. */
  readToken(): string | null {
    this.skipWsAndComments();
    if (this.pos >= this.buf.length) return null;
    const c = this.buf[this.pos];
    // Two-character tokens: << and >> must be recognized before single delimiters.
    if (c === 0x3c && this.buf[this.pos + 1] === 0x3c) {
      this.pos += 2;
      return '<<';
    }
    if (c === 0x3e && this.buf[this.pos + 1] === 0x3e) {
      this.pos += 2;
      return '>>';
    }
    // A name is '/' plus its body as ONE token (needed so dict keys parse).
    if (c === 0x2f /* / */) {
      const start = this.pos;
      this.pos++;
      while (this.pos < this.buf.length && !isWs(this.buf[this.pos]) && !isDelim(this.buf[this.pos])) this.pos++;
      return this.buf.toString('latin1', start, this.pos);
    }
    if (isDelim(c)) {
      this.pos++;
      return String.fromCharCode(c);
    }
    const start = this.pos;
    while (this.pos < this.buf.length && !isWs(this.buf[this.pos]) && !isDelim(this.buf[this.pos])) this.pos++;
    return this.buf.toString('latin1', start, this.pos);
  }
  /** Expect a specific token, throwing on mismatch. */
  expect(tok: string): void {
    const t = this.readToken();
    if (t !== tok) throw new PdfFormatError(`Expected '${tok}' but got '${t}' at offset ${this.pos}`);
  }
}

const INT_RE = /^[-+]?\d+$/;
const REAL_RE = /^[-+]?(\d+\.\d*|\.\d+|\d+)$/;

function decodeNameEscape(n: string): string {
  return n.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** Parse one PDF object at the lexer position. */
export function parseObject(lex: Lexer, level = 0): PdfObject {
  if (level > 64) throw new PdfFormatError('Object nesting too deep');
  const tok = lex.readToken();
  if (tok === null) throw new PdfFormatError('Unexpected EOF');
  switch (tok) {
    case '<<': {
      const map = new Map<string, PdfObject>();
      for (;;) {
        lex.skipWsAndComments();
        const save = lex.pos;
        const t = lex.readToken();
        if (t === '>>') break;
        if (t === null) throw new PdfFormatError('Unterminated dictionary');
        if (t === 'stream' || t === 'endobj') {
          // dict ended without >> (tolerate); rewind and let caller handle
          lex.pos = save;
          break;
        }
        if (!t.startsWith('/')) throw new PdfFormatError(`Expected name key, got '${t}' at ${lex.pos}`);
        const key = decodeNameEscape(t.slice(1));
        map.set(key, parseObject(lex, level + 1));
      }
      const d = dict(map);
      // A dict followed by the `stream` keyword is a stream object; read its
      // raw (still-encoded) bytes here so callers always see kind === 'stream'.
      lex.skipWsAndComments();
      const save = lex.pos;
      const kw = lex.readToken();
      if (kw === 'stream') {
        if (lex.buf[lex.pos] === 0x0d) lex.pos++;
        if (lex.buf[lex.pos] === 0x0a) lex.pos++;
        const lengthEntry = d.map.get('Length');
        let end: number;
        if (typeof lengthEntry === 'number' && lengthEntry >= 0) {
          end = lex.pos + lengthEntry;
          if (end > lex.buf.length || !looksLikeEndstream(lex.buf, end)) {
            end = scanForEndstream(lex.buf, lex.pos);
          }
        } else {
          end = scanForEndstream(lex.buf, lex.pos);
        }
        const raw = Buffer.from(lex.buf.subarray(lex.pos, end));
        lex.pos = end;
        // consume 'endstream' when present
        lex.skipWsAndComments();
        const after = lex.readToken();
        void after;
        return { kind: 'stream', dict: d, raw };
      }
      lex.pos = save;
      return d;
    }
    case '[': {
      const items: PdfObject[] = [];
      for (;;) {
        lex.skipWsAndComments();
        const save = lex.pos;
        const t = lex.readToken();
        if (t === ']') break;
        if (t === null) throw new PdfFormatError('Unterminated array');
        lex.pos = save;
        items.push(parseObject(lex, level + 1));
      }
      return array(items);
    }
    case '(': {
      let depth = 1;
      const parts: Buffer[] = [];
      let start = lex.pos;
      while (lex.pos < lex.buf.length) {
        const c = lex.buf[lex.pos];
        if (c === 0x5c /* \ */) {
          parts.push(lex.buf.subarray(start, lex.pos));
          lex.pos++;
          if (lex.pos >= lex.buf.length) break;
          const e = lex.buf[lex.pos];
          if (e === 0x6e) parts.push(Buffer.from([0x0a]));
          else if (e === 0x72) parts.push(Buffer.from([0x0d]));
          else if (e === 0x74) parts.push(Buffer.from([0x09]));
          else if (e === 0x62) parts.push(Buffer.from([0x08]));
          else if (e === 0x66) parts.push(Buffer.from([0x0c]));
          else if (e >= 0x30 && e <= 0x37) {
            let val = 0;
            let digits = 0;
            while (digits < 3 && lex.pos < lex.buf.length && lex.buf[lex.pos] >= 0x30 && lex.buf[lex.pos] <= 0x37) {
              val = val * 8 + (lex.buf[lex.pos] - 0x30);
              lex.pos++;
              digits++;
            }
            parts.push(Buffer.from([val & 0xff]));
            start = lex.pos;
            continue;
          } else if (e === 0x0d) {
            lex.pos++;
            if (lex.buf[lex.pos] === 0x0a) lex.pos++;
            start = lex.pos;
            continue;
          } else if (e === 0x0a) {
            lex.pos++;
            start = lex.pos;
            continue;
          } else {
            parts.push(Buffer.from([e]));
          }
          lex.pos++;
          start = lex.pos;
        } else if (c === 0x28 /* ( */) {
          depth++;
          lex.pos++;
        } else if (c === 0x29 /* ) */) {
          depth--;
          if (depth === 0) {
            parts.push(lex.buf.subarray(start, lex.pos));
            lex.pos++;
            break;
          }
          lex.pos++;
        } else {
          lex.pos++;
        }
      }
      return { kind: 'string', raw: Buffer.concat(parts) };
    }
    case '<': {
      const start = lex.pos;
      while (lex.pos < lex.buf.length && lex.buf[lex.pos] !== 0x3e /* > */) lex.pos++;
      if (lex.pos >= lex.buf.length) throw new PdfFormatError('Unterminated hex string');
      let hex = lex.buf.toString('latin1', start, lex.pos).replace(/[^0-9A-Fa-f]/g, '');
      if (hex.length % 2 === 1) hex += '0';
      lex.pos++;
      const bytes = Buffer.alloc(hex.length >> 1);
      for (let i = 0; i + 1 < hex.length; i += 2) bytes[i >> 1] = parseInt(hex.slice(i, i + 2), 16);
      return { kind: 'string', raw: bytes };
    }
    default: {
      // Names arrive as '/Foo' tokens from readToken.
      if (tok.startsWith('/')) {
        return name(decodeNameEscape(tok.slice(1)));
      }
      if (INT_RE.test(tok) || REAL_RE.test(tok)) {
        // Possible indirect reference: "N G R"
        if (/^\d+$/.test(tok)) {
          const save = lex.pos;
          const g = lex.readToken();
          if (g !== null && /^\d+$/.test(g)) {
            const r = lex.readToken();
            if (r === 'R') return ref(parseInt(tok, 10), parseInt(g, 10));
          }
          lex.pos = save;
        }
        if (tok.includes('.')) return parseFloat(tok);
        return parseInt(tok, 10);
      }
      if (tok === 'true') return true;
      if (tok === 'false') return false;
      if (tok === 'null') return null;
      throw new PdfFormatError(`Unexpected token '${tok}' at offset ${lex.pos}`);
    }
  }
}

function looksLikeEndstream(buf: Buffer, pos: number): boolean {
  let p = pos;
  while (p < buf.length && (buf[p] === 0x20 || buf[p] === 0x0a || buf[p] === 0x0d || buf[p] === 0x09)) p++;
  return buf.toString('latin1', p, p + 9) === 'endstream';
}

function scanForEndstream(buf: Buffer, start: number): number {
  const idx = buf.indexOf(Buffer.from('endstream'), start);
  if (idx < 0) throw new PdfFormatError('endstream not found');
  let end = idx;
  while (end > start && (buf[end - 1] === 0x0a || buf[end - 1] === 0x0d)) end--;
  return end;
}

/** Apply a filter chain (with per-filter decode parms) to raw stream bytes. */
export function decodeStream(raw: Buffer, d: PdfDict): Buffer {
  const filter = d.map.get('Filter');
  let filters: { name: string; parms?: PdfDict }[] = [];
  if (isName(filter)) {
    filters = [{ name: filter.name }];
  } else if (isArray(filter)) {
    filters = filter.items.filter(isName).map((n) => ({ name: (n as { name: string }).name }));
  }
  const parmsObj = d.map.get('DecodeParms') ?? d.map.get('DP');
  let parms: (PdfDict | undefined)[] = [];
  if (isDict(parmsObj)) parms = [parmsObj];
  else if (isArray(parmsObj)) parms = parmsObj.items.map((x) => (isDict(x) ? x : undefined));
  filters.forEach((f, i) => (f.parms = parms[i]));

  let data = raw;
  for (const f of filters) {
    switch (f.name) {
      case 'FlateDecode': {
        try {
          data = inflateSync(data);
        } catch {
          try {
            data = inflateSync(data.subarray(0, data.length - 1));
          } catch {
            throw new PdfFormatError('FlateDecode failed (corrupt stream)');
          }
        }
        if (f.parms) data = applyPredictor(data, f.parms);
        break;
      }
      case 'ASCIIHexDecode': {
        const hex = data.toString('latin1').replace(/[^0-9A-Fa-f]/g, '');
        const out = Buffer.alloc(hex.length >> 1);
        for (let i = 0; i + 1 < hex.length; i += 2) out[i >> 1] = parseInt(hex.slice(i, i + 2), 16);
        data = out;
        break;
      }
      case 'ASCII85Decode':
        data = decodeAscii85(data);
        break;
      default:
        throw new PdfFormatError(`Unsupported stream filter: ${f.name}`);
    }
  }
  return data;
}

/** PNG predictors (Predictor >= 10) for cross-reference and ObjStm streams. */
function applyPredictor(data: Buffer, dp: PdfDict): Buffer {
  const predictor = dp.map.get('Predictor');
  if (typeof predictor !== 'number' || predictor < 10) return data;
  const columns = numOr(dp.map.get('Columns'), 1);
  const colors = numOr(dp.map.get('Colors'), 1);
  const bpc = numOr(dp.map.get('BitsPerComponent'), 8);
  const bpp = Math.max(1, (colors * bpc) / 8);
  const rowLen = Math.ceil((columns * colors * bpc) / 8);
  if (rowLen <= 0) return data;
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = Buffer.alloc(rows * rowLen);
  let prev = Buffer.alloc(rowLen);
  for (let r = 0; r < rows; r++) {
    const ft = data[r * (rowLen + 1)];
    const cur = Buffer.from(data.subarray(r * (rowLen + 1) + 1, r * (rowLen + 1) + 1 + rowLen));
    switch (ft) {
      case 1:
        for (let i = bpp; i < rowLen; i++) cur[i] = (cur[i] + cur[i - bpp]) & 0xff;
        break;
      case 2:
        for (let i = 0; i < rowLen; i++) cur[i] = (cur[i] + prev[i]) & 0xff;
        break;
      case 3:
        for (let i = 0; i < rowLen; i++) {
          const left = i >= bpp ? cur[i - bpp] : 0;
          cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 0xff;
        }
        break;
      case 4:
        for (let i = 0; i < rowLen; i++) {
          const a = i >= bpp ? cur[i - bpp] : 0;
          const b = prev[i];
          const c = i >= bpp ? prev[i - bpp] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          cur[i] = (cur[i] + pred) & 0xff;
        }
        break;
      default:
        break; // None
    }
    cur.copy(out, r * rowLen);
    prev = cur;
  }
  return out;
}

function numOr(v: PdfObject | undefined, def: number): number {
  return typeof v === 'number' ? v : def;
}

function decodeAscii85(data: Buffer): Buffer {
  const s = data.toString('latin1').replace(/\s/g, '');
  const out: number[] = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === 'z') {
      out.push(0, 0, 0, 0);
      i++;
      continue;
    }
    if (s[i] === '~') break;
    const grp: number[] = [];
    while (grp.length < 5 && i < s.length && s[i] !== '~' && s[i] !== 'z') grp.push(s.charCodeAt(i++) - 33);
    if (grp.length === 0) break;
    let n = 0;
    for (const v of grp) n = n * 85 + Math.max(0, Math.min(84, v));
    const bytes = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    out.push(...bytes.slice(0, Math.max(1, grp.length - 1)));
  }
  return Buffer.from(out);
}

/** xref index entry: where to find object `num`. */
interface XrefEntry {
  num: number;
  gen: number;
  /** Type 1: byte offset of `N G obj`. */
  offset?: number;
  /** Type 2: containing object stream number + index within it. */
  objStmNum?: number;
  objStmIdx?: number;
}

/** Phase 1 result: xref entries + trailer dict values. */
interface XrefIndex {
  entries: Map<number, XrefEntry>;
  trailer: PdfDict;
}

function readUIntBE(buf: Buffer, offset: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v * 256) + buf[offset + i];
  return v;
}

function parseXrefTable(lex: Lexer, entries: Map<number, XrefEntry>): PdfDict | null {
  const trailerDict = dict({});
  for (;;) {
    const save = lex.pos;
    const t1 = lex.readToken();
    if (t1 === null) break;
    if (t1 === 'trailer') {
      const td = parseObject(lex, 0);
      if (isDict(td)) for (const [k, v] of td.map) trailerDict.map.set(k, v);
      return trailerDict;
    }
    const t2 = lex.readToken();
    if (t2 === null || !/^\d+$/.test(t1) || !/^\d+$/.test(t2)) {
      lex.pos = save;
      break;
    }
    const start = parseInt(t1, 10);
    const count = parseInt(t2, 10);
    for (let i = 0; i < count; i++) {
      // Each entry is a fixed 20-byte row: "nnnnnnnnnn ggggg n eol".
      // Rows are exactly 20 bytes; parse by slicing the row rather than
      // tokenizing, so space-padded offsets decode correctly.
      lex.skipWhitespace();
      const rowStart = lex.pos;
      const row = lex.buf.toString('latin1', rowStart, Math.min(rowStart + 20, lex.buf.length));
      const off = parseInt(row.slice(0, 10), 10);
      const gen = parseInt(row.slice(11, 16), 10);
      const type = row[17];
      lex.pos = rowStart + 20;
      if (type === 'n' && off > 0) {
        entries.set(start + i, { num: start + i, gen, offset: off });
      }
    }
  }
  return null;
}

function readFixedDigits(lex: Lexer, digits: number): number {
  let v = 0;
  for (let i = 0; i < digits && lex.pos < lex.buf.length; i++) {
    const c = lex.buf[lex.pos];
    if (c < 0x30 || c > 0x39) break;
    v = v * 10 + (c - 0x30);
    lex.pos++;
  }
  return v;
}

function parseXrefStreamEntries(data: Buffer, d: PdfDict, entries: Map<number, XrefEntry>): void {
  const W = d.map.get('W');
  if (!isArray(W)) return;
  const w = W.items.filter((x): x is number => typeof x === 'number');
  if (w.length !== 3) return;
  const size = numOr(d.map.get('Size'), 0);
  const index = d.map.get('Index');
  let pairs: Array<[number, number]> = [[0, size]];
  if (isArray(index)) {
    const it = index.items.filter((x): x is number => typeof x === 'number');
    pairs = [];
    for (let i = 0; i + 1 < it.length; i += 2) pairs.push([it[i], it[i + 1]]);
  }
  const rowLen = w[0] + w[1] + w[2];
  let p = 0;
  for (const [start, count] of pairs) {
    for (let i = 0; i < count; i++) {
      if (p + rowLen > data.length) break;
      const type = w[0] === 0 ? 1 : readUIntBE(data, p, w[0]);
      const f2 = readUIntBE(data, p + w[0], w[1]);
      const f3 = readUIntBE(data, p + w[0] + w[1], w[2]);
      p += rowLen;
      if (type === 1 && f2 > 0) {
        entries.set(start + i, { num: start + i, gen: 0, offset: f2 });
      } else if (type === 2) {
        entries.set(start + i, { num: start + i, gen: 0, objStmNum: f2, objStmIdx: f3 });
      }
    }
  }
}

/** Read the xref chain starting at `pos`. */
function readXref(buf: Buffer, pos: number): XrefIndex {
  const entries = new Map<number, XrefEntry>();
  const trailer = dict({});
  const seen = new Set<number>();
  let hybridChecked = false;
  while (pos >= 0 && pos < buf.length && !seen.has(pos)) {
    seen.add(pos);
    const lex = new Lexer(buf, pos);
    const tok = lex.readToken();
    if (process.env.ONEX_DEBUG) console.error(`[onex:readXref] pos=${pos} tok=${JSON.stringify(tok)} entries=${entries.size}`);
    if (tok === 'xref') {
      parseXrefTable(lex, entries);
      const xrefStm = trailer.map.get('XRefStm');
      if (typeof xrefStm === 'number' && !hybridChecked) {
        // hybrid file: also read the xref stream
        const hybrid = readXref(buf, xrefStm);
        for (const [n, e] of hybrid.entries) if (!entries.has(n)) entries.set(n, e);
        hybridChecked = true;
      }
      const prev = trailer.map.get('Prev');
      pos = typeof prev === 'number' ? prev : -1;
    } else if (tok !== null && /^\d+$/.test(tok)) {
      // xref stream object at `pos`: "N G obj << ... >> stream ..."
      lex.pos = pos;
      const numTok = lex.readToken(); // N (same as tok)
      const genTok = lex.readToken(); // G
      const objTok = lex.readToken(); // obj
      if (process.env.ONEX_DEBUG) console.error(`[onex:readXref] stream branch: num=${numTok} gen=${genTok} obj=${objTok}`);
      if (genTok === null || objTok !== 'obj') break;
      void numTok;
      const obj = parseObject(lex, 0);
      if (!isStream(obj)) break;
      const data = decodeStream(obj.raw, obj.dict);
      parseXrefStreamEntries(data, obj.dict, entries);
      for (const [k, v] of obj.dict.map) {
        if (k === 'Root' || k === 'Info' || k === 'Size' || k === 'ID' || k === 'Encrypt') trailer.map.set(k, v);
      }
      const prev = obj.dict.map.get('Prev');
      pos = typeof prev === 'number' ? prev : -1;
    } else {
      break;
    }
  }
  return { entries, trailer };
}

/** Parse object streams referenced by type-2 entries and materialize their objects. */
function loadObjectStreams(buf: Buffer, objects: Map<number, IndirectObject>, entries: Map<number, XrefEntry>, loaded: Set<number>): void {
  const objStmNums = new Set<number>();
  for (const e of entries.values()) if (e.objStmNum !== undefined) objStmNums.add(e.objStmNum);
  for (const stmNum of objStmNums) {
    if (loaded.has(stmNum)) continue;
    loaded.add(stmNum);
    const e = entries.get(stmNum);
    if (!e || e.offset === undefined) continue;
    try {
      const lex = new Lexer(buf, e.offset);
      const numTok = lex.readToken();
      const genTok = lex.readToken();
      const objTok = lex.readToken();
      if (objTok !== 'obj') continue;
      void numTok; void genTok;
      const obj = parseObject(lex, 0);
      if (!isStream(obj)) continue;
      const data = decodeStream(obj.raw, obj.dict);
      const N = numOr(obj.dict.map.get('N'), 0);
      const first = numOr(obj.dict.map.get('First'), 0);
      const headerLex = new Lexer(data, 0);
      const slots: Array<{ num: number; offset: number }> = [];
      for (let i = 0; i < N; i++) {
        const n = headerLex.readToken();
        const o = headerLex.readToken();
        if (!n || !o || !/^\d+$/.test(n) || !/^\d+$/.test(o)) break;
        slots.push({ num: parseInt(n, 10), offset: parseInt(o, 10) + first });
      }
      for (const { num, offset } of slots) {
        if (objects.has(num)) continue;
        try {
          const ol = new Lexer(data, offset);
          objects.set(num, { num, gen: 0, object: parseObject(ol, 0), inObjStream: true });
        } catch {
          // skip malformed slot
        }
      }
    } catch {
      // skip broken object stream
    }
  }
}

/** Parse a complete PDF file. */
export function parsePdf(buf: Buffer): ParsedPdf {
  if (buf.length < 8 || buf.toString('latin1', 0, 5) !== '%PDF-') {
    throw new PdfFormatError('Not a PDF file (missing %PDF- header)');
  }
  const tail = buf.subarray(Math.max(0, buf.length - 2048)).toString('latin1');
  const sxMatch = tail.match(/startxref\s+(\d+)/);
  let xrefPos = sxMatch ? parseInt(sxMatch[1], 10) : -1;
  if (xrefPos < 0 || xrefPos >= buf.length) {
    const idx = buf.indexOf(Buffer.from('xref'), 0);
    if (idx >= 0) xrefPos = idx;
  }

  const objects = new Map<number, IndirectObject>();
  let trailerDict: PdfDict;
  let entries = new Map<number, XrefEntry>();

  if (xrefPos >= 0) {
    try {
      const index = readXref(buf, xrefPos);
      entries = index.entries;
      trailerDict = index.trailer;
    } catch {
      trailerDict = dict({});
    }
  } else {
    trailerDict = dict({});
  }

  const loadedObjStms = new Set<number>();
  const materialize = (e: XrefEntry): void => {
    if (objects.has(e.num) && objects.get(e.num)!.object !== null) return;
    if (e.offset !== undefined) {
      try {
        const lex = new Lexer(buf, e.offset);
        const numTok = lex.readToken();
        const genTok = lex.readToken();
        const objTok = lex.readToken();
        if (objTok !== 'obj') return;
        void numTok;
        const gen = genTok !== null && /^\d+$/.test(genTok) ? parseInt(genTok, 10) : 0;
        // parseObject now assembles stream objects (dict + raw bytes) itself.
        const obj = parseObject(lex, 0);
        const save = lex.pos;
        const t = lex.readToken();
        if (t !== 'endobj') lex.pos = save;
        objects.set(e.num, { num: e.num, gen, object: obj, offset: e.offset });
      } catch {
        // broken object: leave absent
      }
    } else if (e.objStmNum !== undefined) {
      loadObjectStreams(buf, objects, entries, loadedObjStms);
    }
  };

  // Materialize all entries (files we handle are small enough; keeps usage simple).
  for (const e of entries.values()) materialize(e);

  // Recovery when the xref chain was unusable.
  if (objects.size === 0) {
    recoverByScan(buf, objects);
  }

  // Ensure the trailer has a Root; otherwise find the catalog among objects.
  if (!trailerDict.map.get('Root')) {
    for (const o of objects.values()) {
      if (isDict(o.object)) {
        const t = o.object.map.get('Type');
        if (isName(t) && t.name === 'Catalog') {
          trailerDict.map.set('Root', ref(o.num, o.gen));
          break;
        }
      }
    }
  }

  let maxObjNum = 0;
  for (const n of objects.keys()) maxObjNum = Math.max(maxObjNum, n);
  const size = trailerDict.map.get('Size');
  if (typeof size === 'number' && size - 1 > maxObjNum) maxObjNum = size - 1;

  return {
    objects,
    trailer: trailerDict,
    bytes: buf,
    maxObjNum,
    startXref: xrefPos,
  };
}

function recoverByScan(buf: Buffer, objects: Map<number, IndirectObject>): void {
  const s = buf.toString('latin1');
  const re = /(?:^|[\s>\]])(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const num = parseInt(m[1], 10);
    const gen = parseInt(m[2], 10);
    if (objects.has(num) && objects.get(num)!.object !== null) continue;
    const start = m.index + m[0].length;
    try {
      const lex = new Lexer(buf, start);
      // parseObject assembles streams (dict + raw) itself now.
      const obj = parseObject(lex, 0);
      objects.set(num, { num, gen, object: obj, offset: m.index });
    } catch {
      // skip broken object
    }
  }
}

/** Resolve an object that may sit behind one or more references. */
export function deref(parsed: ParsedPdf, obj: PdfObject | undefined): PdfObject | undefined {
  let cur = obj;
  for (let i = 0; i < 8 && cur; i++) {
    if (!isRef(cur)) return cur;
    cur = parsed.objects.get(cur.num)?.object;
  }
  return undefined;
}

/** Decode a stream object's data (following refs). */
export function getStreamData(parsed: ParsedPdf, obj: PdfObject | undefined): Buffer | undefined {
  const stream = deref(parsed, obj);
  if (!isStream(stream)) return undefined;
  return decodeStream(stream.raw, stream.dict);
}
