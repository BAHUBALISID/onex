"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/inspect/index.ts
var inspect_exports = {};
__export(inspect_exports, {
  decodePdfText: () => decodePdfText,
  decodeStream: () => decodeStream,
  deref: () => deref,
  extractText: () => extractText,
  getStreamData: () => getStreamData,
  inspectPdf: () => inspectPdf,
  normalizeForCompare: () => normalizeForCompare,
  parsePdf: () => parsePdf,
  validatePdf: () => validatePdf
});
module.exports = __toCommonJS(inspect_exports);

// src/pdf/objects.ts
function ref(num, gen = 0) {
  return { kind: "ref", num, gen };
}
function name(n) {
  return { kind: "name", name: n };
}
function dict(entries) {
  const map = entries instanceof Map ? entries : new Map(Object.entries(entries));
  return { kind: "dict", map };
}
function array(items) {
  return { kind: "array", items };
}
function isRef(o) {
  return !!o && typeof o === "object" && o.kind === "ref";
}
function isStream(o) {
  return !!o && typeof o === "object" && o.kind === "stream";
}
function isDict(o) {
  return !!o && typeof o === "object" && o.kind === "dict";
}
function isArray(o) {
  return !!o && typeof o === "object" && o.kind === "array";
}
function isName(o) {
  return !!o && typeof o === "object" && o.kind === "name";
}
function isString(o) {
  return !!o && typeof o === "object" && o.kind === "string";
}

// src/pdf/parser.ts
var import_node_zlib = require("node:zlib");
var PdfFormatError = class extends Error {
};
function isWs(c) {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 0 || c === 12;
}
function isDelim(c) {
  return c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
}
var Lexer = class {
  buf;
  pos = 0;
  constructor(buf, pos = 0) {
    this.buf = buf;
    this.pos = pos;
  }
  peekByte() {
    return this.pos < this.buf.length ? this.buf[this.pos] : -1;
  }
  readByte() {
    return this.pos < this.buf.length ? this.buf[this.pos++] : -1;
  }
  skipWhitespace() {
    while (this.pos < this.buf.length && isWs(this.buf[this.pos])) this.pos++;
  }
  skipWsAndComments() {
    for (; ; ) {
      this.skipWhitespace();
      if (this.peekByte() === 37) {
        while (this.pos < this.buf.length && this.buf[this.pos] !== 10) this.pos++;
      } else {
        return;
      }
    }
  }
  /** Read a token: '/Name', '<<', '>>', single delimiters, or regular words. */
  readToken() {
    this.skipWsAndComments();
    if (this.pos >= this.buf.length) return null;
    const c = this.buf[this.pos];
    if (c === 60 && this.buf[this.pos + 1] === 60) {
      this.pos += 2;
      return "<<";
    }
    if (c === 62 && this.buf[this.pos + 1] === 62) {
      this.pos += 2;
      return ">>";
    }
    if (c === 47) {
      const start2 = this.pos;
      this.pos++;
      while (this.pos < this.buf.length && !isWs(this.buf[this.pos]) && !isDelim(this.buf[this.pos])) this.pos++;
      return this.buf.toString("latin1", start2, this.pos);
    }
    if (isDelim(c)) {
      this.pos++;
      return String.fromCharCode(c);
    }
    const start = this.pos;
    while (this.pos < this.buf.length && !isWs(this.buf[this.pos]) && !isDelim(this.buf[this.pos])) this.pos++;
    return this.buf.toString("latin1", start, this.pos);
  }
  /** Expect a specific token, throwing on mismatch. */
  expect(tok) {
    const t = this.readToken();
    if (t !== tok) throw new PdfFormatError(`Expected '${tok}' but got '${t}' at offset ${this.pos}`);
  }
};
var INT_RE = /^[-+]?\d+$/;
var REAL_RE = /^[-+]?(\d+\.\d*|\.\d+|\d+)$/;
function decodeNameEscape(n) {
  return n.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
function parseObject(lex, level = 0) {
  if (level > 64) throw new PdfFormatError("Object nesting too deep");
  const tok = lex.readToken();
  if (tok === null) throw new PdfFormatError("Unexpected EOF");
  switch (tok) {
    case "<<": {
      const map = /* @__PURE__ */ new Map();
      for (; ; ) {
        lex.skipWsAndComments();
        const save2 = lex.pos;
        const t = lex.readToken();
        if (t === ">>") break;
        if (t === null) throw new PdfFormatError("Unterminated dictionary");
        if (t === "stream" || t === "endobj") {
          lex.pos = save2;
          break;
        }
        if (!t.startsWith("/")) throw new PdfFormatError(`Expected name key, got '${t}' at ${lex.pos}`);
        const key = decodeNameEscape(t.slice(1));
        map.set(key, parseObject(lex, level + 1));
      }
      const d = dict(map);
      lex.skipWsAndComments();
      const save = lex.pos;
      const kw = lex.readToken();
      if (kw === "stream") {
        if (lex.buf[lex.pos] === 13) lex.pos++;
        if (lex.buf[lex.pos] === 10) lex.pos++;
        const lengthEntry = d.map.get("Length");
        let end;
        if (typeof lengthEntry === "number" && lengthEntry >= 0) {
          end = lex.pos + lengthEntry;
          if (end > lex.buf.length || !looksLikeEndstream(lex.buf, end)) {
            end = scanForEndstream(lex.buf, lex.pos);
          }
        } else {
          end = scanForEndstream(lex.buf, lex.pos);
        }
        const raw = Buffer.from(lex.buf.subarray(lex.pos, end));
        lex.pos = end;
        lex.skipWsAndComments();
        const after = lex.readToken();
        return { kind: "stream", dict: d, raw };
      }
      lex.pos = save;
      return d;
    }
    case "[": {
      const items = [];
      for (; ; ) {
        lex.skipWsAndComments();
        const save = lex.pos;
        const t = lex.readToken();
        if (t === "]") break;
        if (t === null) throw new PdfFormatError("Unterminated array");
        lex.pos = save;
        items.push(parseObject(lex, level + 1));
      }
      return array(items);
    }
    case "(": {
      let depth = 1;
      const parts = [];
      let start = lex.pos;
      while (lex.pos < lex.buf.length) {
        const c = lex.buf[lex.pos];
        if (c === 92) {
          parts.push(lex.buf.subarray(start, lex.pos));
          lex.pos++;
          if (lex.pos >= lex.buf.length) break;
          const e = lex.buf[lex.pos];
          if (e === 110) parts.push(Buffer.from([10]));
          else if (e === 114) parts.push(Buffer.from([13]));
          else if (e === 116) parts.push(Buffer.from([9]));
          else if (e === 98) parts.push(Buffer.from([8]));
          else if (e === 102) parts.push(Buffer.from([12]));
          else if (e >= 48 && e <= 55) {
            let val = 0;
            let digits = 0;
            while (digits < 3 && lex.pos < lex.buf.length && lex.buf[lex.pos] >= 48 && lex.buf[lex.pos] <= 55) {
              val = val * 8 + (lex.buf[lex.pos] - 48);
              lex.pos++;
              digits++;
            }
            parts.push(Buffer.from([val & 255]));
            start = lex.pos;
            continue;
          } else if (e === 13) {
            lex.pos++;
            if (lex.buf[lex.pos] === 10) lex.pos++;
            start = lex.pos;
            continue;
          } else if (e === 10) {
            lex.pos++;
            start = lex.pos;
            continue;
          } else {
            parts.push(Buffer.from([e]));
          }
          lex.pos++;
          start = lex.pos;
        } else if (c === 40) {
          depth++;
          lex.pos++;
        } else if (c === 41) {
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
      return { kind: "string", raw: Buffer.concat(parts) };
    }
    case "<": {
      const start = lex.pos;
      while (lex.pos < lex.buf.length && lex.buf[lex.pos] !== 62) lex.pos++;
      if (lex.pos >= lex.buf.length) throw new PdfFormatError("Unterminated hex string");
      let hex = lex.buf.toString("latin1", start, lex.pos).replace(/[^0-9A-Fa-f]/g, "");
      if (hex.length % 2 === 1) hex += "0";
      lex.pos++;
      const bytes = Buffer.alloc(hex.length >> 1);
      for (let i = 0; i + 1 < hex.length; i += 2) bytes[i >> 1] = parseInt(hex.slice(i, i + 2), 16);
      return { kind: "string", raw: bytes };
    }
    default: {
      if (tok.startsWith("/")) {
        return name(decodeNameEscape(tok.slice(1)));
      }
      if (INT_RE.test(tok) || REAL_RE.test(tok)) {
        if (/^\d+$/.test(tok)) {
          const save = lex.pos;
          const g = lex.readToken();
          if (g !== null && /^\d+$/.test(g)) {
            const r = lex.readToken();
            if (r === "R") return ref(parseInt(tok, 10), parseInt(g, 10));
          }
          lex.pos = save;
        }
        if (tok.includes(".")) return parseFloat(tok);
        return parseInt(tok, 10);
      }
      if (tok === "true") return true;
      if (tok === "false") return false;
      if (tok === "null") return null;
      throw new PdfFormatError(`Unexpected token '${tok}' at offset ${lex.pos}`);
    }
  }
}
function looksLikeEndstream(buf, pos) {
  let p = pos;
  while (p < buf.length && (buf[p] === 32 || buf[p] === 10 || buf[p] === 13 || buf[p] === 9)) p++;
  return buf.toString("latin1", p, p + 9) === "endstream";
}
function scanForEndstream(buf, start) {
  const idx = buf.indexOf(Buffer.from("endstream"), start);
  if (idx < 0) throw new PdfFormatError("endstream not found");
  let end = idx;
  while (end > start && (buf[end - 1] === 10 || buf[end - 1] === 13)) end--;
  return end;
}
function decodeStream(raw, d) {
  const filter = d.map.get("Filter");
  let filters = [];
  if (isName(filter)) {
    filters = [{ name: filter.name }];
  } else if (isArray(filter)) {
    filters = filter.items.filter(isName).map((n) => ({ name: n.name }));
  }
  const parmsObj = d.map.get("DecodeParms") ?? d.map.get("DP");
  let parms = [];
  if (isDict(parmsObj)) parms = [parmsObj];
  else if (isArray(parmsObj)) parms = parmsObj.items.map((x) => isDict(x) ? x : void 0);
  filters.forEach((f, i) => f.parms = parms[i]);
  let data = raw;
  for (const f of filters) {
    switch (f.name) {
      case "FlateDecode": {
        try {
          data = (0, import_node_zlib.inflateSync)(data);
        } catch {
          try {
            data = (0, import_node_zlib.inflateSync)(data.subarray(0, data.length - 1));
          } catch {
            throw new PdfFormatError("FlateDecode failed (corrupt stream)");
          }
        }
        if (f.parms) data = applyPredictor(data, f.parms);
        break;
      }
      case "ASCIIHexDecode": {
        const hex = data.toString("latin1").replace(/[^0-9A-Fa-f]/g, "");
        const out = Buffer.alloc(hex.length >> 1);
        for (let i = 0; i + 1 < hex.length; i += 2) out[i >> 1] = parseInt(hex.slice(i, i + 2), 16);
        data = out;
        break;
      }
      case "ASCII85Decode":
        data = decodeAscii85(data);
        break;
      default:
        throw new PdfFormatError(`Unsupported stream filter: ${f.name}`);
    }
  }
  return data;
}
function applyPredictor(data, dp) {
  const predictor = dp.map.get("Predictor");
  if (typeof predictor !== "number" || predictor < 10) return data;
  const columns = numOr(dp.map.get("Columns"), 1);
  const colors = numOr(dp.map.get("Colors"), 1);
  const bpc = numOr(dp.map.get("BitsPerComponent"), 8);
  const bpp = Math.max(1, colors * bpc / 8);
  const rowLen = Math.ceil(columns * colors * bpc / 8);
  if (rowLen <= 0) return data;
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = Buffer.alloc(rows * rowLen);
  let prev = Buffer.alloc(rowLen);
  for (let r = 0; r < rows; r++) {
    const ft = data[r * (rowLen + 1)];
    const cur = Buffer.from(data.subarray(r * (rowLen + 1) + 1, r * (rowLen + 1) + 1 + rowLen));
    switch (ft) {
      case 1:
        for (let i = bpp; i < rowLen; i++) cur[i] = cur[i] + cur[i - bpp] & 255;
        break;
      case 2:
        for (let i = 0; i < rowLen; i++) cur[i] = cur[i] + prev[i] & 255;
        break;
      case 3:
        for (let i = 0; i < rowLen; i++) {
          const left = i >= bpp ? cur[i - bpp] : 0;
          cur[i] = cur[i] + (left + prev[i] >> 1) & 255;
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
          cur[i] = cur[i] + pred & 255;
        }
        break;
      default:
        break;
    }
    cur.copy(out, r * rowLen);
    prev = cur;
  }
  return out;
}
function numOr(v, def) {
  return typeof v === "number" ? v : def;
}
function decodeAscii85(data) {
  const s = data.toString("latin1").replace(/\s/g, "");
  const out = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === "z") {
      out.push(0, 0, 0, 0);
      i++;
      continue;
    }
    if (s[i] === "~") break;
    const grp = [];
    while (grp.length < 5 && i < s.length && s[i] !== "~" && s[i] !== "z") grp.push(s.charCodeAt(i++) - 33);
    if (grp.length === 0) break;
    let n = 0;
    for (const v of grp) n = n * 85 + Math.max(0, Math.min(84, v));
    const bytes = [n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255];
    out.push(...bytes.slice(0, Math.max(1, grp.length - 1)));
  }
  return Buffer.from(out);
}
function readUIntBE(buf, offset, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[offset + i];
  return v;
}
function parseXrefTable(lex, entries) {
  const trailerDict = dict({});
  for (; ; ) {
    const save = lex.pos;
    const t1 = lex.readToken();
    if (t1 === null) break;
    if (t1 === "trailer") {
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
      lex.skipWhitespace();
      const rowStart = lex.pos;
      const row = lex.buf.toString("latin1", rowStart, Math.min(rowStart + 20, lex.buf.length));
      const off = parseInt(row.slice(0, 10), 10);
      const gen = parseInt(row.slice(11, 16), 10);
      const type = row[17];
      lex.pos = rowStart + 20;
      if (type === "n" && off > 0) {
        entries.set(start + i, { num: start + i, gen, offset: off });
      }
    }
  }
  return null;
}
function parseXrefStreamEntries(data, d, entries) {
  const W = d.map.get("W");
  if (!isArray(W)) return;
  const w = W.items.filter((x) => typeof x === "number");
  if (w.length !== 3) return;
  const size = numOr(d.map.get("Size"), 0);
  const index = d.map.get("Index");
  let pairs = [[0, size]];
  if (isArray(index)) {
    const it = index.items.filter((x) => typeof x === "number");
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
function readXref(buf, pos) {
  const entries = /* @__PURE__ */ new Map();
  const trailer = dict({});
  const seen = /* @__PURE__ */ new Set();
  let hybridChecked = false;
  while (pos >= 0 && pos < buf.length && !seen.has(pos)) {
    seen.add(pos);
    const lex = new Lexer(buf, pos);
    const tok = lex.readToken();
    if (process.env.ONEX_DEBUG) console.error(`[onex:readXref] pos=${pos} tok=${JSON.stringify(tok)} entries=${entries.size}`);
    if (tok === "xref") {
      parseXrefTable(lex, entries);
      const xrefStm = trailer.map.get("XRefStm");
      if (typeof xrefStm === "number" && !hybridChecked) {
        const hybrid = readXref(buf, xrefStm);
        for (const [n, e] of hybrid.entries) if (!entries.has(n)) entries.set(n, e);
        hybridChecked = true;
      }
      const prev = trailer.map.get("Prev");
      pos = typeof prev === "number" ? prev : -1;
    } else if (tok !== null && /^\d+$/.test(tok)) {
      lex.pos = pos;
      const numTok = lex.readToken();
      const genTok = lex.readToken();
      const objTok = lex.readToken();
      if (process.env.ONEX_DEBUG) console.error(`[onex:readXref] stream branch: num=${numTok} gen=${genTok} obj=${objTok}`);
      if (genTok === null || objTok !== "obj") break;
      const obj = parseObject(lex, 0);
      if (!isStream(obj)) break;
      const data = decodeStream(obj.raw, obj.dict);
      parseXrefStreamEntries(data, obj.dict, entries);
      for (const [k, v] of obj.dict.map) {
        if (k === "Root" || k === "Info" || k === "Size" || k === "ID" || k === "Encrypt") trailer.map.set(k, v);
      }
      const prev = obj.dict.map.get("Prev");
      pos = typeof prev === "number" ? prev : -1;
    } else {
      break;
    }
  }
  return { entries, trailer };
}
function loadObjectStreams(buf, objects, entries, loaded) {
  const objStmNums = /* @__PURE__ */ new Set();
  for (const e of entries.values()) if (e.objStmNum !== void 0) objStmNums.add(e.objStmNum);
  for (const stmNum of objStmNums) {
    if (loaded.has(stmNum)) continue;
    loaded.add(stmNum);
    const e = entries.get(stmNum);
    if (!e || e.offset === void 0) continue;
    try {
      const lex = new Lexer(buf, e.offset);
      const numTok = lex.readToken();
      const genTok = lex.readToken();
      const objTok = lex.readToken();
      if (objTok !== "obj") continue;
      const obj = parseObject(lex, 0);
      if (!isStream(obj)) continue;
      const data = decodeStream(obj.raw, obj.dict);
      const N = numOr(obj.dict.map.get("N"), 0);
      const first = numOr(obj.dict.map.get("First"), 0);
      const headerLex = new Lexer(data, 0);
      const slots = [];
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
        }
      }
    } catch {
    }
  }
}
function parsePdf(buf) {
  if (buf.length < 8 || buf.toString("latin1", 0, 5) !== "%PDF-") {
    throw new PdfFormatError("Not a PDF file (missing %PDF- header)");
  }
  const tail = buf.subarray(Math.max(0, buf.length - 2048)).toString("latin1");
  const sxMatch = tail.match(/startxref\s+(\d+)/);
  let xrefPos = sxMatch ? parseInt(sxMatch[1], 10) : -1;
  if (xrefPos < 0 || xrefPos >= buf.length) {
    const idx = buf.indexOf(Buffer.from("xref"), 0);
    if (idx >= 0) xrefPos = idx;
  }
  const objects = /* @__PURE__ */ new Map();
  let trailerDict;
  let entries = /* @__PURE__ */ new Map();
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
  const loadedObjStms = /* @__PURE__ */ new Set();
  const materialize = (e) => {
    if (objects.has(e.num) && objects.get(e.num).object !== null) return;
    if (e.offset !== void 0) {
      try {
        const lex = new Lexer(buf, e.offset);
        const numTok = lex.readToken();
        const genTok = lex.readToken();
        const objTok = lex.readToken();
        if (objTok !== "obj") return;
        const gen = genTok !== null && /^\d+$/.test(genTok) ? parseInt(genTok, 10) : 0;
        const obj = parseObject(lex, 0);
        const save = lex.pos;
        const t = lex.readToken();
        if (t !== "endobj") lex.pos = save;
        objects.set(e.num, { num: e.num, gen, object: obj, offset: e.offset });
      } catch {
      }
    } else if (e.objStmNum !== void 0) {
      loadObjectStreams(buf, objects, entries, loadedObjStms);
    }
  };
  for (const e of entries.values()) materialize(e);
  if (objects.size === 0) {
    recoverByScan(buf, objects);
  }
  if (!trailerDict.map.get("Root")) {
    for (const o of objects.values()) {
      if (isDict(o.object)) {
        const t = o.object.map.get("Type");
        if (isName(t) && t.name === "Catalog") {
          trailerDict.map.set("Root", ref(o.num, o.gen));
          break;
        }
      }
    }
  }
  let maxObjNum = 0;
  for (const n of objects.keys()) maxObjNum = Math.max(maxObjNum, n);
  const size = trailerDict.map.get("Size");
  if (typeof size === "number" && size - 1 > maxObjNum) maxObjNum = size - 1;
  return {
    objects,
    trailer: trailerDict,
    bytes: buf,
    maxObjNum,
    startXref: xrefPos
  };
}
function recoverByScan(buf, objects) {
  const s = buf.toString("latin1");
  const re = /(?:^|[\s>\]])(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while (m = re.exec(s)) {
    const num = parseInt(m[1], 10);
    const gen = parseInt(m[2], 10);
    if (objects.has(num) && objects.get(num).object !== null) continue;
    const start = m.index + m[0].length;
    try {
      const lex = new Lexer(buf, start);
      const obj = parseObject(lex, 0);
      objects.set(num, { num, gen, object: obj, offset: m.index });
    } catch {
    }
  }
}
function deref(parsed, obj) {
  let cur = obj;
  for (let i = 0; i < 8 && cur; i++) {
    if (!isRef(cur)) return cur;
    cur = parsed.objects.get(cur.num)?.object;
  }
  return void 0;
}
function getStreamData(parsed, obj) {
  const stream = deref(parsed, obj);
  if (!isStream(stream)) return void 0;
  return decodeStream(stream.raw, stream.dict);
}

// src/inspect/index.ts
function inspectPdf(input) {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const root = deref(parsed, parsed.trailer.map.get("Root"));
  const catalog = isDict(root) ? root : dict({});
  const fonts = [];
  const images = [];
  const pages = [];
  const pagesRoot = deref(parsed, catalog.map.get("Pages"));
  let pageSize = null;
  if (isDict(pagesRoot)) {
    walkPageTree(parsed, pagesRoot, pages, fonts, images, 0);
    if (pages.length > 0) {
      pageSize = { width: pages[0].width, height: pages[0].height };
    }
  }
  let streamCount = 0;
  let hasObjStm = false;
  for (const [, o] of parsed.objects) {
    if (isStream(o.object)) {
      streamCount++;
      const t = o.object.dict.map.get("Type");
      if (isName(t) && t.name === "ObjStm") hasObjStm = true;
    }
  }
  const info = deref(parsed, parsed.trailer.map.get("Info"));
  const metadata = {};
  if (isDict(info)) {
    for (const [k, v] of info.map) {
      if (isString(v)) metadata[k] = decodePdfText(v.raw);
      else if (typeof v === "string") metadata[k] = v;
    }
  }
  return {
    pageCount: pages.length,
    pdfVersion: parsed.bytes.toString("latin1", 0, 16).match(/%PDF-(\d+\.\d+)/)?.[1] ?? "1.4",
    pageSize,
    fileSize: parsed.bytes.length,
    objects: parsed.objects.size,
    streams: streamCount,
    fonts: dedupeFonts(fonts),
    images,
    pages,
    metadata,
    encrypted: parsed.trailer.map.has("Encrypt"),
    hasXrefStream: parsed.bytes.includes(Buffer.from("/Type/XRef")),
    hasObjectStreams: hasObjStm
  };
}
function dedupeFonts(fonts) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const f of fonts) {
    const key = `${f.baseName}|${f.subtype}|${f.embedded}|${f.toUnicode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}
function walkPageTree(parsed, node, pages, fonts, images, depth) {
  if (depth > 50) return;
  const type = node.map.get("Type");
  const kids = deref(parsed, node.map.get("Kids"));
  if (isName(type) && type.name === "Page" || !kids) {
    const mbox = deref(parsed, node.map.get("MediaBox"));
    let width = 595;
    let height = 842;
    if (isArray(mbox)) {
      const n = mbox.items.filter((x) => typeof x === "number");
      if (n.length === 4) {
        width = Math.abs(n[2] - n[0]);
        height = Math.abs(n[3] - n[1]);
      }
    }
    const rotate = deref(parsed, node.map.get("Rotate"));
    const contents = node.map.get("Contents");
    let textLength = 0;
    const contentStreams = [];
    const contentsResolved = deref(parsed, contents);
    if (isStream(contentsResolved)) contentStreams.push(contentsResolved);
    else if (isArray(contentsResolved)) {
      for (const item of contentsResolved.items) {
        const s = deref(parsed, item);
        if (isStream(s)) contentStreams.push(s);
      }
    }
    for (const s of contentStreams) {
      try {
        textLength += decodeStream(s.raw, s.dict).length;
      } catch {
      }
    }
    pages.push({
      number: pages.length + 1,
      width,
      height,
      rotation: typeof rotate === "number" ? rotate : 0,
      textLength
    });
    const res = deref(parsed, node.map.get("Resources"));
    if (isDict(res)) collectResources(parsed, res, fonts, images);
    return;
  }
  if (isArray(kids)) {
    for (const kid of kids.items) {
      const k = deref(parsed, kid);
      if (isDict(k)) walkPageTree(parsed, k, pages, fonts, images, depth + 1);
    }
  }
}
function collectResources(parsed, res, fonts, images) {
  const fontDict = deref(parsed, res.map.get("Font"));
  if (isDict(fontDict)) {
    for (const f of fontDict.map.values()) {
      const fd = deref(parsed, f);
      if (!isDict(fd)) continue;
      const subtype = fd.map.get("Subtype");
      const base = fd.map.get("BaseFont");
      const name2 = isName(base) ? base.name : "(unnamed)";
      const isType3 = isName(subtype) && subtype.name === "Type3";
      const hasProgram = (d) => {
        if (["FontFile", "FontFile2", "FontFile3"].some((k) => d.map.has(k))) return true;
        const desc = deref(parsed, d.map.get("FontDescriptor"));
        if (isDict(desc) && ["FontFile", "FontFile2", "FontFile3"].some((k) => desc.map.has(k))) return true;
        const dfs = deref(parsed, d.map.get("DescendantFonts"));
        if (isArray(dfs)) {
          for (const df of dfs.items) {
            const dd = deref(parsed, df);
            if (!isDict(dd)) continue;
            const ddesc = deref(parsed, dd.map.get("FontDescriptor"));
            if (isDict(ddesc) && ["FontFile", "FontFile2", "FontFile3"].some((k) => ddesc.map.has(k))) return true;
          }
        }
        return false;
      };
      fonts.push({
        baseName: name2,
        subtype: isName(subtype) ? subtype.name : "",
        embedded: isType3 || hasProgram(fd),
        subset: /^[A-Z]{6}\+/.test(name2),
        toUnicode: fd.map.has("ToUnicode"),
        type3: isType3
      });
    }
  }
  const xo = deref(parsed, res.map.get("XObject"));
  if (isDict(xo)) {
    for (const x of xo.map.values()) {
      const xd = deref(parsed, x);
      if (!isStream(xd)) continue;
      const subtype = xd.dict.map.get("Subtype");
      if (isName(subtype) && subtype.name === "Image") {
        const w = xd.dict.map.get("Width");
        const h = xd.dict.map.get("Height");
        const filter = xd.dict.map.get("Filter");
        const cs = xd.dict.map.get("ColorSpace");
        images.push({
          width: typeof w === "number" ? w : 0,
          height: typeof h === "number" ? h : 0,
          filter: isName(filter) ? filter.name : isArray(filter) ? "chain" : "",
          colorSpace: isName(cs) ? cs.name : isArray(cs) ? "array" : "",
          bytes: xd.raw.length
        });
      }
    }
  }
}
function decodePdfText(raw) {
  if (raw.length >= 2 && raw[0] === 254 && raw[1] === 255) {
    let out = "";
    for (let i = 2; i + 1 < raw.length; i += 2) out += String.fromCharCode(raw[i] << 8 | raw[i + 1]);
    return out;
  }
  return raw.toString("latin1");
}
function parseToUnicode(data) {
  const text = data.toString("latin1");
  const map = /* @__PURE__ */ new Map();
  const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let m;
  while (m = bfcharRe.exec(text)) {
    const entryRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g;
    let e;
    while (e = entryRe.exec(m[1])) {
      map.set(parseInt(e[1], 16), decodeUtf16Hex(e[2]));
    }
  }
  const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while (m = bfrangeRe.exec(text)) {
    const entryRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let e;
    while (e = entryRe.exec(m[1])) {
      const lo = parseInt(e[1], 16);
      const hi = parseInt(e[2], 16);
      const start = parseInt(e[3], 16);
      for (let c = lo; c <= hi && c - lo < 65536; c++) {
        map.set(c, String.fromCharCode(start + (c - lo)));
      }
    }
  }
  return map;
}
function decodeUtf16Hex(hex) {
  let s = "";
  for (let i = 0; i + 3 < hex.length + 1; i += 4) {
    const code = parseInt(hex.slice(i, i + 4), 16);
    if (!Number.isNaN(code)) s += String.fromCharCode(code);
  }
  return s || String.fromCharCode(parseInt(hex, 16));
}
function extractText(input) {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const root = deref(parsed, parsed.trailer.map.get("Root"));
  const catalog = isDict(root) ? root : dict({});
  const pagesRoot = deref(parsed, catalog.map.get("Pages"));
  const out = [];
  if (!isDict(pagesRoot)) return out;
  const pages = [];
  collectLeafPages(parsed, pagesRoot, pages, 0);
  for (const page of pages) {
    out.push(extractPageText(parsed, page));
  }
  return out;
}
function collectLeafPages(parsed, node, out, depth) {
  if (depth > 50) return;
  const kids = deref(parsed, node.map.get("Kids"));
  if (isArray(kids)) {
    for (const kid of kids.items) {
      const k = deref(parsed, kid);
      if (isDict(k)) collectLeafPages(parsed, k, out, depth + 1);
    }
  } else {
    out.push(node);
  }
}
function extractPageText(parsed, page) {
  const streams = [];
  const contents = deref(parsed, page.map.get("Contents"));
  if (isStream(contents)) streams.push(contents);
  else if (isArray(contents)) {
    for (const item of contents.items) {
      const s = deref(parsed, item);
      if (isStream(s)) streams.push(s);
    }
  }
  if (streams.length === 0) return "";
  const fonts = /* @__PURE__ */ new Map();
  const res = deref(parsed, page.map.get("Resources"));
  if (isDict(res)) {
    const fontDict = deref(parsed, res.map.get("Font"));
    if (isDict(fontDict)) {
      for (const [name2, f] of fontDict.map) {
        const fd = deref(parsed, f);
        if (!isDict(fd)) continue;
        const tou = deref(parsed, fd.map.get("ToUnicode"));
        if (isStream(tou)) {
          try {
            fonts.set(name2, parseToUnicode(decodeStream(tou.raw, tou.dict)));
          } catch {
            fonts.set(name2, null);
          }
        } else {
          fonts.set(name2, null);
        }
      }
    }
  }
  let result = "";
  for (const s of streams) {
    let data;
    try {
      data = decodeStream(s.raw, s.dict);
    } catch {
      continue;
    }
    result += runContentStream(data, fonts);
  }
  return result.replace(/\u0000/g, "").replace(/[\n\r\t]|\s{2,}/g, " ").replace(/\s+([.,—₹])/g, "$1").replace(/([।,])\s+/g, "$1 ").trim();
}
function normalizeForCompare(text) {
  return text.normalize("NFKC").replace(/\s+/g, "");
}
function runContentStream(data, fonts) {
  const text = data.toString("latin1");
  let out = "";
  let i = 0;
  const n = text.length;
  let currentMap = null;
  const readString = (start) => {
    let depth = 1;
    const parts = [];
    let j = start + 1;
    while (j < n) {
      const c = text.charCodeAt(j);
      if (c === 92) {
        const e = text.charCodeAt(j + 1);
        if (e === 110) parts.push(10);
        else if (e === 114) parts.push(13);
        else if (e === 116) parts.push(9);
        else if (e === 98) parts.push(8);
        else if (e === 102) parts.push(12);
        else if (e === 40 || e === 41 || e === 92) parts.push(e);
        else if (e >= 48 && e <= 55) {
          let val = 0;
          let digits = 0;
          while (digits < 3 && text.charCodeAt(j + 1) >= 48 && text.charCodeAt(j + 1) <= 55) {
            j++;
            val = val * 8 + (text.charCodeAt(j) - 48);
            digits++;
          }
          parts.push(val & 255);
        } else if (e === 13 || e === 10) {
          if (e === 13 && text.charCodeAt(j + 2) === 10) j++;
        } else parts.push(e);
        j += 2;
        continue;
      }
      if (c === 40) {
        depth++;
        parts.push(c);
        j++;
        continue;
      }
      if (c === 41) {
        depth--;
        if (depth === 0) {
          j++;
          break;
        }
        parts.push(c);
        j++;
        continue;
      }
      parts.push(c);
      j++;
    }
    return { raw: Buffer.from(parts), next: j };
  };
  const actualTextStack = [];
  const decodeWithMap = (raw) => {
    if (currentMap && currentMap.size > 0) {
      if (raw.length % 2 === 0 && raw.length > 0) {
        let two = 0;
        let one = 0;
        for (let k = 0; k < raw.length; k += 2) {
          if (currentMap.has(raw[k] << 8 | raw[k + 1])) two++;
        }
        for (let k = 0; k < raw.length; k++) {
          if (currentMap.has(raw[k])) one++;
        }
        if (two >= one && two > 0) {
          let s2 = "";
          for (let k = 0; k < raw.length; k += 2) {
            const cid = raw[k] << 8 | raw[k + 1];
            s2 += currentMap.get(cid) ?? "";
          }
          return s2;
        }
      }
      let s = "";
      for (let k = 0; k < raw.length; k++) {
        s += currentMap.get(raw[k]) ?? "";
      }
      return s;
    }
    return decodePdfText(raw);
  };
  while (i < n) {
    const c = text[i];
    if (c === "/" && text.startsWith("/Span", i)) {
      const atIdx = text.indexOf("/ActualText", i);
      if (atIdx >= 0 && atIdx < i + 200) {
        const lt = text.indexOf("<", atIdx);
        if (lt >= 0 && text[lt + 1] !== "<") {
          const gt = text.indexOf(">", lt);
          if (gt > lt) {
            const hex = text.slice(lt + 1, gt).replace(/[^0-9A-Fa-f]/g, "");
            const raw = Buffer.alloc(hex.length >> 1);
            for (let k = 0; k + 1 < hex.length; k += 2) raw[k >> 1] = parseInt(hex.slice(k, k + 2), 16);
            actualTextStack.push(decodePdfText(raw));
            i = text.indexOf("BDC", atIdx);
            i = i >= 0 ? i + 3 : gt + 1;
            continue;
          }
        }
      }
    }
    if (c === "E" && text.startsWith("EMC", i)) {
      const span = actualTextStack.pop();
      if (span !== void 0) out += span;
      i += 3;
      continue;
    }
    if (c === "(") {
      const { raw, next } = readString(i);
      let j = next;
      while (j < n && text[j] === " ") j++;
      const two = text.slice(j, j + 2);
      if (two === "Tj") {
        if (actualTextStack.length === 0) out += decodeWithMap(raw);
        i = j + 2;
        continue;
      }
      if (two === "'" || two === '"') {
        if (actualTextStack.length === 0) out += "\n" + decodeWithMap(raw);
        i = j + 2;
        continue;
      }
      let k = next;
      let depthArr = 0;
      while (k < n) {
        const ch = text[k];
        if (ch === "[") depthArr++;
        if (ch === "]") depthArr--;
        if (ch === "T" && text[k + 1] === "J" && depthArr === 0) {
          if (actualTextStack.length === 0) out += decodeWithMap(raw);
          i = k + 2;
          break;
        }
        if (ch === "T" && text[k + 1] === "j") {
          i = k + 2;
          break;
        }
        k++;
      }
      if (k >= n || depthArr !== 0) i = next;
      continue;
    }
    if (c === "<") {
      const close = text.indexOf(">", i);
      if (close < 0) {
        i++;
        continue;
      }
      const hex = text.slice(i + 1, close).replace(/[^0-9A-Fa-f]/g, "");
      if (hex.length === 0 || hex.length % 2 !== 0) {
        i = close + 1;
        continue;
      }
      const bytes = Buffer.alloc(hex.length >> 1);
      for (let k2 = 0; k2 + 1 < hex.length; k2 += 2) bytes[k2 >> 1] = parseInt(hex.slice(k2, k2 + 2), 16);
      let j = close + 1;
      while (j < n && text[j] === " ") j++;
      const two = text.slice(j, j + 2);
      if (two === "Tj") {
        if (actualTextStack.length === 0) out += decodeWithMap(bytes);
        i = j + 2;
        continue;
      }
      if (two === "'") {
        if (actualTextStack.length === 0) out += "\n" + decodeWithMap(bytes);
        i = j + 1;
        continue;
      }
      let k = close + 1;
      let depthArr = 0;
      let emitted = false;
      while (k < n) {
        const ch = text[k];
        if (ch === "[") depthArr++;
        if (ch === "]") depthArr--;
        if (ch === "T" && text[k + 1] === "J" && depthArr === 0) {
          if (actualTextStack.length === 0) out += decodeWithMap(bytes);
          emitted = true;
          i = k + 2;
          break;
        }
        if (ch === "T" && text[k + 1] === "j") {
          i = k + 2;
          emitted = true;
          break;
        }
        if ((ch === "(" || ch === "<") && k > close + 1) break;
        k++;
      }
      if (!emitted && (k >= n || depthArr !== 0)) i = close + 1;
      if (!emitted && k < n && depthArr === 0) i = close + 1;
      continue;
    }
    if (c === "T" && text[i + 1] === "f") {
      const before = text.slice(Math.max(0, i - 128), i);
      const nm = before.match(/\/([^\s\/<>\[\]()]+)\s+[\d.]+\s*$/);
      if (nm) currentMap = fonts.get("/" + nm[1]) ?? fonts.get(nm[1]) ?? null;
      i += 2;
      continue;
    }
    if (c === "T" && (text[i + 1] === "d" || text[i + 1] === "D" || text[i + 1] === "*")) {
      out += "\n";
      i += 2;
      continue;
    }
    if (c === "E" && text.startsWith("TD", i)) {
      out += "\n";
      i += 2;
      continue;
    }
    if (c === "E" && text.startsWith("ET", i)) {
      out += "\n";
      i += 2;
      continue;
    }
    i++;
  }
  return out;
}
function validatePdf(input) {
  const issues = [];
  let parsed;
  try {
    parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  } catch (e) {
    return {
      valid: false,
      errors: 1,
      warnings: 0,
      issues: [{ level: "error", message: `Parse failed: ${e.message}` }]
    };
  }
  if (!parsed.bytes.toString("latin1", 0, 5).startsWith("%PDF-")) {
    issues.push({ level: "error", message: "Missing %PDF- header" });
  }
  if (!parsed.bytes.subarray(parsed.bytes.length - 64).toString("latin1").includes("%%EOF")) {
    issues.push({ level: "error", message: "Missing %%EOF marker" });
  }
  const root = deref(parsed, parsed.trailer.map.get("Root"));
  if (!isDict(root)) {
    issues.push({ level: "error", message: "Document catalog (Root) missing or invalid" });
  } else {
    const pagesRoot = deref(parsed, root.map.get("Pages"));
    if (!isDict(pagesRoot)) {
      issues.push({ level: "error", message: "Page tree (Pages) missing or invalid" });
    } else {
      const count = deref(parsed, pagesRoot.map.get("Count"));
      if (typeof count !== "number" || count < 1) {
        issues.push({ level: "error", message: "Page tree Count missing or zero" });
      }
    }
  }
  if (parsed.trailer.map.has("Encrypt")) {
    issues.push({ level: "warning", message: "Document is encrypted; ONEX cannot process encrypted files" });
  }
  let dangling = 0;
  const visited = /* @__PURE__ */ new Set();
  const checkRefs = (obj, depth = 0) => {
    if (depth > 100 || obj === void 0 || obj === null) return;
    if (isRef(obj)) {
      const target = parsed.objects.get(obj.num);
      if (!target || target.object === null) dangling++;
      else if (!visited.has(obj.num)) {
        visited.add(obj.num);
        checkRefs(target.object, depth + 1);
      }
      return;
    }
    if (isDict(obj)) {
      for (const v of obj.map.values()) checkRefs(v, depth + 1);
      return;
    }
    if (isArray(obj)) {
      for (const v of obj.items) checkRefs(v, depth + 1);
      return;
    }
    if (isStream(obj)) {
      for (const v of obj.dict.map.values()) checkRefs(v, depth + 1);
    }
  };
  checkRefs(parsed.trailer.map.get("Root"));
  if (dangling > 0) {
    issues.push({ level: "warning", message: `${dangling} dangling object references` });
  }
  const errors = issues.filter((x) => x.level === "error").length;
  const warnings = issues.filter((x) => x.level === "warning").length;
  if (errors === 0 && warnings === 0) {
    issues.push({ level: "info", message: `Structure OK: ${parsed.objects.size} objects, header/trailer/page tree present` });
  }
  return { valid: errors === 0, errors, warnings, issues };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  decodePdfText,
  decodeStream,
  deref,
  extractText,
  getStreamData,
  inspectPdf,
  normalizeForCompare,
  parsePdf,
  validatePdf
});
