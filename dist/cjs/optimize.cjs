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

// src/optimize/index.ts
var optimize_exports = {};
__export(optimize_exports, {
  optimizePdf: () => optimizePdf
});
module.exports = __toCommonJS(optimize_exports);
var import_node_crypto = require("node:crypto");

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

// src/pdf/writer.ts
var import_node_zlib2 = require("node:zlib");
function escapeName(n) {
  let out = "";
  for (const ch of n) {
    const c = ch.codePointAt(0);
    if (c === 35 || c <= 32 || c > 126 || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37) {
      out += "#" + c.toString(16).padStart(2, "0").toUpperCase();
    } else {
      out += ch;
    }
  }
  return out;
}
function escapeString(raw) {
  let out = "";
  for (const b of raw) {
    if (b === 40 || b === 41 || b === 92) out += "\\" + String.fromCharCode(b);
    else if (b === 10) out += "\\n";
    else if (b === 13) out += "\\r";
    else if (b === 9) out += "\\t";
    else if (b === 8) out += "\\b";
    else if (b === 12) out += "\\f";
    else if (b < 32 || b === 127) out += "\\" + b.toString(8).padStart(3, "0");
    else out += String.fromCharCode(b);
  }
  return out;
}
function serializeObject(obj) {
  if (obj === null) return "null";
  if (typeof obj === "boolean") return obj ? "true" : "false";
  if (typeof obj === "number") {
    if (Number.isInteger(obj)) return String(obj);
    return String(parseFloat(obj.toFixed(4)));
  }
  if (typeof obj === "string") return "(" + escapeString(Buffer.from(obj, "latin1")) + ")";
  switch (obj.kind) {
    case "ref":
      return `${obj.num} ${obj.gen} R`;
    case "name":
      return "/" + escapeName(obj.name);
    case "string":
      return "(" + escapeString(obj.raw) + ")";
    case "array":
      return "[" + obj.items.map(serializeObject).join(" ") + "]";
    case "dict": {
      const parts = [];
      for (const [k, v] of obj.map) parts.push("/" + escapeName(k) + " " + serializeObject(v));
      return "<<" + parts.join(" ") + ">>";
    }
    case "stream":
      return "<<" + dictEntries(obj.dict) + ">>";
    default:
      throw new Error("Unserializable object");
  }
}
function dictEntries(d) {
  const parts = [];
  for (const [k, v] of d.map) parts.push("/" + escapeName(k) + " " + serializeObject(v));
  return parts.join(" ");
}
var OBJSTM_MAX = 100;
function writePdf(parsed, opts = {}) {
  const useObjStm = opts.objectStreams !== false;
  const level = opts.compressionLevel ?? 6;
  const chunks = [];
  let pos = 0;
  const push = (s) => {
    const b = typeof s === "string" ? Buffer.from(s, "latin1") : s;
    chunks.push(b);
    pos += b.length;
  };
  push("%PDF-1.7\n");
  push("%\xC7\xEC\x8F\xA2\n");
  const all = [...parsed.objects.values()].filter((o) => o.object !== null);
  const packed = [];
  const topLevel = [];
  for (const o of all) {
    if (useObjStm && !isStream(o.object)) packed.push(o);
    else topLevel.push(o);
  }
  let nextNum = parsed.maxObjNum + 1;
  const containers = [];
  for (let i = 0; i < packed.length; i += OBJSTM_MAX) {
    containers.push({ num: nextNum++, members: packed.slice(i, i + OBJSTM_MAX) });
  }
  const offsets = /* @__PURE__ */ new Map();
  const inContainer = /* @__PURE__ */ new Map();
  for (const o of topLevel) {
    offsets.set(o.num, pos);
    push(`${o.num} ${o.gen} obj
`);
    if (isStream(o.object)) {
      push(serializeStream(stmOf(o), level));
      push("\n");
    } else {
      push(serializeObject(o.object));
    }
    push("\nendobj\n");
  }
  for (const c of containers) {
    const headerNums = [];
    const bodyChunks = [];
    const placements = [];
    let bodyLen = 0;
    for (const m of c.members) {
      const s = serializeObject(m.object);
      placements.push({ num: m.num, offset: bodyLen });
      bodyChunks.push(s);
      bodyLen += s.length + 1;
    }
    let header = "";
    for (const p of placements) header += `${p.num} ${p.offset} `;
    const headerLen = header.length;
    const body = bodyChunks.join(" ") + " ";
    const content = Buffer.from(header + body, "latin1");
    const compressed = (0, import_node_zlib2.deflateSync)(content, { level });
    offsets.set(c.num, pos);
    push(`${c.num} 0 obj
`);
    push(`<< /Type /ObjStm /N ${c.members.length} /First ${headerLen} /Length ${compressed.length} /Filter /FlateDecode >>
`);
    push("stream\n");
    push(compressed);
    push("\nendstream\nendobj\n");
    placements.forEach((p, idx) => inContainer.set(p.num, { containerNum: c.num, idx }));
  }
  const size = nextNum;
  const rows = [];
  for (let num = 0; num < size; num++) {
    const row = Buffer.alloc(7);
    const member = inContainer.get(num);
    const off = offsets.get(num);
    if (member) {
      row[0] = 2;
      row.writeUInt32BE(member.containerNum, 1);
      row.writeUInt16BE(member.idx, 5);
    } else if (off !== void 0 && off > 0) {
      row[0] = 1;
      row.writeUInt32BE(off, 1);
      row.writeUInt16BE(0, 5);
    } else {
      row[0] = 0;
    }
    rows.push(row);
  }
  const xrefData = Buffer.concat(rows);
  const xrefCompressed = (0, import_node_zlib2.deflateSync)(xrefData, { level });
  const xrefNum = nextNum;
  const xrefDictParts = [
    "/Type /XRef",
    `/Size ${size}`,
    "/W [1 4 2]",
    `/Length ${xrefCompressed.length}`,
    "/Filter /FlateDecode"
  ];
  const root = parsed.trailer.map.get("Root");
  if (root !== void 0) xrefDictParts.push("/Root " + serializeObject(root));
  const info = parsed.trailer.map.get("Info");
  if (info !== void 0) xrefDictParts.push("/Info " + serializeObject(info));
  const xrefOffset = pos;
  push(`${xrefNum} 0 obj
`);
  push("<< " + xrefDictParts.join(" ") + " >>\nstream\n");
  push(xrefCompressed);
  push("\nendstream\nendobj\n");
  push(`startxref
${xrefOffset}
%%EOF
`);
  return {
    bytes: Buffer.concat(chunks),
    objectCount: size - 1
  };
}
function stmOf(o) {
  return o.object;
}
var RECOMPRESSIBLE_FILTERS = /* @__PURE__ */ new Set(["FlateDecode", "ASCIIHexDecode", "ASCII85Decode"]);
function isPassthroughFilter(stm) {
  const filter = stm.dict.map.get("Filter");
  const names = [];
  if (isName(filter)) names.push(filter.name);
  else if (isArray(filter)) {
    for (const it of filter.items) if (isName(it)) names.push(it.name);
  }
  if (names.length === 0) return false;
  return names.some((n) => !RECOMPRESSIBLE_FILTERS.has(n));
}
function serializeStream(stm, level) {
  if (isPassthroughFilter(stm)) {
    const parts2 = [];
    for (const [k, v] of stm.dict.map) {
      if (k === "Length") continue;
      parts2.push("/" + escapeName(k) + " " + serializeObject(v));
    }
    parts2.push(`/Length ${stm.raw.length}`);
    const head2 = "<< " + parts2.join(" ") + " >>\nstream\n";
    return Buffer.concat([
      Buffer.from(head2, "latin1"),
      stm.raw,
      Buffer.from("\nendstream", "latin1")
    ]);
  }
  let data;
  try {
    data = decodeStream(stm.raw, stm.dict);
  } catch {
    const parts2 = [];
    for (const [k, v] of stm.dict.map) {
      if (k === "Length") continue;
      parts2.push("/" + escapeName(k) + " " + serializeObject(v));
    }
    parts2.push(`/Length ${stm.raw.length}`);
    const head2 = "<< " + parts2.join(" ") + " >>\nstream\n";
    return Buffer.concat([
      Buffer.from(head2, "latin1"),
      stm.raw,
      Buffer.from("\nendstream", "latin1")
    ]);
  }
  const compressed = (0, import_node_zlib2.deflateSync)(data, { level });
  const parts = [];
  for (const [k, v] of stm.dict.map) {
    if (k === "Length" || k === "Filter" || k === "DecodeParms") continue;
    parts.push("/" + escapeName(k) + " " + serializeObject(v));
  }
  parts.push(`/Length ${compressed.length}`);
  parts.push("/Filter /FlateDecode");
  const head = "<< " + parts.join(" ") + " >>\nstream\n";
  return Buffer.concat([
    Buffer.from(head, "latin1"),
    compressed,
    Buffer.from("\nendstream", "latin1")
  ]);
}

// src/optimize/index.ts
var zlibLevels = {
  none: 6,
  fast: 6,
  balanced: 6,
  maximum: 9
};
function collectReachable(parsed) {
  const reachable = /* @__PURE__ */ new Set();
  const visit = (obj, depth = 0) => {
    if (depth > 100 || obj === void 0 || obj === null) return;
    if (isRef(obj)) {
      if (reachable.has(obj.num)) return;
      reachable.add(obj.num);
      const io = parsed.objects.get(obj.num);
      if (io) visit(io.object, depth + 1);
      return;
    }
    if (isDict(obj)) {
      for (const v of obj.map.values()) visit(v, depth + 1);
      return;
    }
    if (isArray(obj)) {
      for (const v of obj.items) visit(v, depth + 1);
      return;
    }
    if (isStream(obj)) {
      for (const v of obj.dict.map.values()) visit(v, depth + 1);
    }
  };
  visit(parsed.trailer.map.get("Root"));
  visit(parsed.trailer.map.get("Info"));
  visit(parsed.trailer.map.get("Encrypt"));
  return reachable;
}
function objectKey(o) {
  if (isStream(o.object)) {
    let data;
    try {
      data = decodeStream(o.object.raw, o.object.dict);
    } catch {
      data = o.object.raw;
    }
    const type = o.object.dict.map.get("Type");
    const subtype = o.object.dict.map.get("Subtype");
    const h = (0, import_node_crypto.createHash)("sha256");
    h.update(String(type && isName(type) ? type.name : ""));
    h.update(String(subtype && isName(subtype) ? subtype.name : ""));
    h.update(data);
    return "s:" + h.digest("hex");
  }
  return "o:" + serializeObject(o.object);
}
function optimizePdf(input, opts = {}) {
  const level = opts.level ?? "balanced";
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const originalBytes = parsed.bytes.length;
  const objectsBefore = parsed.objects.size;
  const reachable = collectReachable(parsed);
  const kept = /* @__PURE__ */ new Map();
  for (const [num, o] of parsed.objects) {
    if (reachable.has(num) || o.object === null) kept.set(num, o);
  }
  for (const v of parsed.trailer.map.values()) {
    if (isRef(v)) {
      const io = parsed.objects.get(v.num);
      if (io && io.object !== null) kept.set(v.num, io);
    }
  }
  let duplicateStreamsRemoved = 0;
  if (level === "balanced" || level === "maximum") {
    const streamKeys = /* @__PURE__ */ new Map();
    const remap = /* @__PURE__ */ new Map();
    for (const [num, o] of kept) {
      if (!isStream(o.object)) continue;
      const key = objectKey(o);
      const survivor = streamKeys.get(key);
      if (survivor !== void 0 && survivor !== num) {
        remap.set(num, survivor);
        kept.delete(num);
        duplicateStreamsRemoved++;
      } else {
        streamKeys.set(key, num);
      }
    }
    if (remap.size > 0) {
      const rewriteRefs = (obj, depth = 0) => {
        if (depth > 100) return obj;
        if (isRef(obj)) {
          const to = remap.get(obj.num);
          return to !== void 0 ? ref(to, 0) : obj;
        }
        if (isDict(obj)) {
          const m = /* @__PURE__ */ new Map();
          for (const [k, v] of obj.map) m.set(k, rewriteRefs(v, depth + 1));
          return dict(m);
        }
        if (isArray(obj)) return array(obj.items.map((v) => rewriteRefs(v, depth + 1)));
        if (isStream(obj)) {
          const m = /* @__PURE__ */ new Map();
          for (const [k, v] of obj.dict.map) m.set(k, rewriteRefs(v, depth + 1));
          return { ...obj, dict: dict(m) };
        }
        return obj;
      };
      for (const [num, o] of kept) {
        kept.set(num, { ...o, object: rewriteRefs(o.object) });
      }
      const t = /* @__PURE__ */ new Map();
      for (const [k, v] of parsed.trailer.map) t.set(k, rewriteRefs(v));
      parsed.trailer.map = t;
    }
  }
  let metadataStripped = false;
  if (level !== "none") {
    const stripMeta = opts.stripMetadata !== false;
    const stripInfo = opts.stripInfo === true;
    if (stripMeta) {
      for (const [num, o] of kept) {
        if (isStream(o.object)) {
          const type = o.object.dict.map.get("Type");
          if (isName(type) && type.name === "Metadata") {
            kept.delete(num);
            metadataStripped = true;
          }
        }
      }
      for (const [, o] of kept) {
        if (isDict(o.object) && o.object.map.has("Metadata")) {
          const m = new Map(o.object.map);
          m.delete("Metadata");
          kept.set(o.num, { ...o, object: dict(m) });
        }
      }
    }
    if (stripInfo) {
      const info = parsed.trailer.map.get("Info");
      if (isRef(info)) {
        kept.delete(info.num);
        parsed.trailer.map.delete("Info");
        metadataStripped = true;
      }
    }
  }
  const streamsRecompressed = level === "none" ? 0 : [...kept.values()].filter((o) => isStream(o.object)).length;
  const working = {
    objects: kept,
    trailer: parsed.trailer,
    bytes: parsed.bytes,
    maxObjNum: parsed.maxObjNum,
    startXref: parsed.startXref
  };
  const result = writePdf(working, {
    objectStreams: level !== "none",
    compressionLevel: zlibLevels[level]
  });
  let bytes = result.bytes;
  if (level !== "none") {
    const alt = writePdf(working, { objectStreams: false, compressionLevel: zlibLevels[level] });
    if (alt.bytes.length < bytes.length) bytes = alt.bytes;
  }
  const optimizedBytes = bytes.length;
  return {
    bytes,
    report: {
      originalBytes,
      optimizedBytes,
      savedBytes: originalBytes - optimizedBytes,
      savedPercent: originalBytes > 0 ? (originalBytes - optimizedBytes) / originalBytes * 100 : 0,
      objectsBefore,
      objectsAfter: kept.size,
      duplicateStreamsRemoved,
      streamsRecompressed,
      metadataStripped,
      level
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  optimizePdf
});
