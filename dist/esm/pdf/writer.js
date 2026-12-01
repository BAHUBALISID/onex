import { deflateSync } from "node:zlib";
import {
  isArray,
  isName,
  isStream
} from "./objects.js";
import { decodeStream } from "./parser.js";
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
const OBJSTM_MAX = 100;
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
    const compressed = deflateSync(content, { level });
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
  const xrefCompressed = deflateSync(xrefData, { level });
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
const RECOMPRESSIBLE_FILTERS = /* @__PURE__ */ new Set(["FlateDecode", "ASCIIHexDecode", "ASCII85Decode"]);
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
  const compressed = deflateSync(data, { level });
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
export {
  isPassthroughFilter,
  serializeObject,
  writePdf
};
