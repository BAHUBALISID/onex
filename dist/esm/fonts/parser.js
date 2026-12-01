const NAME_IDS = {
  family: 1,
  subfamily: 2,
  uniqueId: 3,
  fullName: 4,
  version: 5,
  postScriptName: 6,
  trademark: 7
};
class Reader {
  buf;
  pos = 0;
  constructor(buf) {
    this.buf = buf;
  }
  u8() {
    return this.buf.readUInt8(this.pos++);
  }
  u16() {
    const v = this.buf.readUInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  i16() {
    const v = this.buf.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  u32() {
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  i32() {
    const v = this.buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  tag() {
    const t = this.buf.toString("latin1", this.pos, this.pos + 4);
    this.pos += 4;
    return t;
  }
  seek(p) {
    this.pos = p;
    return this;
  }
  skip(n) {
    this.pos += n;
    return this;
  }
  remaining() {
    return this.buf.length - this.pos;
  }
}
class FontParseError extends Error {
}
function detectFontFormat(buf) {
  if (buf.length >= 4 && buf.readUInt32BE(0) === 1953784678) return "ttc";
  if (buf.length >= 4) {
    const magic = buf.readUInt32BE(0);
    if (magic === 65536 || magic === 1330926671) return "ttf";
  }
  if (buf.length >= 4 && buf.toString("latin1", 0, 4) === "wOFF") return "woff";
  if (buf.length >= 4 && buf.toString("latin1", 0, 4) === "wOF2") return "woff2";
  return "unknown";
}
function parseSfntDirectory(r, count) {
  const tables = [];
  for (let i = 0; i < count; i++) {
    const tag = r.tag();
    const checksum = r.u32();
    const offset = r.u32();
    const length = r.u32();
    tables.push({ tag, offset, length, checksum });
  }
  return tables;
}
function parseCmap(buf, table) {
  const r = new Reader(buf).seek(table.offset + 2);
  const numTables = r.u16();
  let best = null;
  for (let i = 0; i < numTables; i++) {
    const platform = r.u16();
    const encoding = r.u16();
    const offset = r.u32();
    const score = platform === 3 && encoding === 10 ? 4 : platform === 0 && encoding >= 4 && encoding <= 6 ? 3 : platform === 3 && encoding === 1 ? 2 : platform === 0 ? 1 : 0;
    if (!best || score > best.platform) best = { offset, platform: score, encoding };
  }
  if (!best || best.platform === 0) return [];
  const entries = [];
  const sub = new Reader(buf).seek(table.offset + best.offset);
  const format = sub.u16();
  if (format === 4) {
    sub.skip(2);
    sub.skip(2);
    const segCountX2 = sub.u16();
    const segCount = segCountX2 / 2;
    sub.skip(6);
    const endCodes = [];
    for (let i = 0; i < segCount; i++) endCodes.push(sub.u16());
    sub.skip(2);
    const startCodes = [];
    for (let i = 0; i < segCount; i++) startCodes.push(sub.u16());
    const idDeltas = [];
    for (let i = 0; i < segCount; i++) idDeltas.push(sub.i16());
    const idRangeOffsets = [];
    for (let i = 0; i < segCount; i++) idRangeOffsets.push(sub.u16());
    const idRangeOffsetPos = sub.pos - segCount * 2;
    for (let i = 0; i < segCount; i++) {
      for (let cp = startCodes[i]; cp <= endCodes[i] && cp !== 65535; cp++) {
        let gid;
        if (idRangeOffsets[i] === 0) {
          gid = cp + idDeltas[i] & 65535;
        } else {
          const glyphIndexAddress = idRangeOffsetPos + i * 2 + idRangeOffsets[i] + (cp - startCodes[i]) * 2;
          const g = buf.readUInt16BE(glyphIndexAddress);
          gid = g === 0 ? 0 : g + idDeltas[i] & 65535;
        }
        if (gid !== 0) entries.push({ unicode: cp, glyphId: gid });
      }
    }
  } else if (format === 12) {
    sub.skip(2);
    sub.skip(4);
    sub.skip(4);
    const nGroups = sub.u32();
    for (let i = 0; i < nGroups; i++) {
      const start = sub.u32();
      const end = sub.u32();
      const startGid = sub.u32();
      for (let cp = start; cp <= end && entries.length < 2e5; cp++) {
        entries.push({ unicode: cp, glyphId: startGid + (cp - start) });
      }
      if (entries.length >= 2e5) break;
    }
  }
  return entries;
}
function parseName(buf, table) {
  const r = new Reader(buf).seek(table.offset);
  const format = r.u16();
  if (format !== 0) return [];
  const count = r.u16();
  const stringOffset = r.u16();
  const out = [];
  for (let i = 0; i < count; i++) {
    const platform = r.u16();
    const encoding = r.u16();
    const language = r.u16();
    const nameId = r.u16();
    const length = r.u16();
    const offset = r.u16();
    if (nameId === NAME_IDS.family || nameId === NAME_IDS.subfamily || nameId === NAME_IDS.fullName || nameId === NAME_IDS.postScriptName || nameId === NAME_IDS.version) {
      let value = "";
      const abs = table.offset + stringOffset + offset;
      if (platform === 3 || platform === 0) {
        value = decodeUtf16Be(buf.subarray(abs, abs + length));
      } else if (platform === 1) {
        value = buf.toString("latin1", abs, abs + length);
      }
      if (value) out.push({ nameId, value: value.trim() });
    }
  }
  return out;
}
function decodeUtf16Be(b) {
  let out = "";
  for (let i = 0; i + 1 < b.length; i += 2) {
    out += String.fromCharCode(b[i] << 8 | b[i + 1]);
  }
  return out;
}
function parseOs2(buf, table) {
  const r = new Reader(buf).seek(table.offset);
  const version = r.u16();
  const xAvgCharWidth = r.i16();
  const weightClass = r.u16();
  const widthClass = r.u16();
  const fsType = r.u16();
  r.skip(2 * 5);
  r.skip(2 * 4);
  const fsSelection = r.u16();
  if (version >= 1 && r.remaining() > 0) {
  }
  return { weight: weightClass, italic: (fsSelection & 1) === 1 };
}
function parseHead(buf, table) {
  const r = new Reader(buf).seek(table.offset);
  const major = r.u16();
  const minor = r.u16();
  r.skip(4);
  r.skip(4);
  r.skip(4);
  r.skip(2);
  return { unitsPerEm: r.u16() };
}
function parseMaxp(buf, table) {
  const r = new Reader(buf).seek(table.offset);
  r.skip(4);
  return { glyphCount: r.u16() };
}
function parsePost(buf, table) {
  const r = new Reader(buf).seek(table.offset);
  const italicAngleFixed = r.i32();
  const fixedPitch = r.u32() !== 0;
  return { italicAngle: italicAngleFixed / 65536, fixedPitch };
}
function parseFont(buf, source) {
  const format = detectFontFormat(buf);
  if (format === "ttc") {
    const r = new Reader(buf);
    r.skip(4);
    r.skip(4);
    const numFonts = r.u32();
    if (numFonts > 0) {
      const first = r.u32();
      return parseSfnt(buf, first, source, "ttc");
    }
    throw new FontParseError("Empty font collection");
  }
  if (format === "woff" || format === "woff2") {
    throw new FontParseError(
      `WOFF/WOFF2 inspection is not supported yet \u2014 convert to TTF/OTF first (got ${format})`
    );
  }
  if (format === "unknown") {
    throw new FontParseError("Unrecognized font file format");
  }
  return parseSfnt(buf, 0, source, format);
}
function parseSfnt(buf, sfntOffset, source, format) {
  const r = new Reader(buf).seek(sfntOffset);
  const sfntVersion = r.u32();
  if (sfntVersion !== 65536 && sfntVersion !== 1330926671 && sfntVersion !== 1953658213) {
    throw new FontParseError(`Bad sfnt version 0x${sfntVersion.toString(16)}`);
  }
  const numTables = r.u16();
  r.skip(6);
  const tables = parseSfntDirectory(r, numTables);
  const byTag = new Map(tables.map((t) => [t.tag, t]));
  const head = byTag.get("head");
  const os2 = byTag.get("OS/2");
  const nameT = byTag.get("name");
  const maxp = byTag.get("maxp");
  const post = byTag.get("post");
  const cmapT = byTag.get("cmap");
  if (!head || !cmapT) throw new FontParseError("Required tables head/cmap missing");
  const names = nameT ? parseName(buf, nameT) : [];
  const get = (id) => names.find((n) => n.nameId === id)?.value;
  const os2Info = os2 ? parseOs2(buf, os2) : { weight: 400, italic: false };
  const headInfo = parseHead(buf, head);
  const maxpInfo = maxp ? parseMaxp(buf, maxp) : { glyphCount: 0 };
  const postInfo = post ? parsePost(buf, post) : { italicAngle: 0, fixedPitch: false };
  const cmap = parseCmap(buf, cmapT);
  const colorTables = tables.filter(
    (t) => ["CBDT", "CBLC", "COLR", "CPAL", "SVG "].includes(t.tag)
  ).map((t) => t.tag);
  return {
    family: get(NAME_IDS.family) ?? pathBasename(source),
    subfamily: get(NAME_IDS.subfamily) ?? "Regular",
    postScriptName: get(NAME_IDS.postScriptName) ?? "",
    fullName: get(NAME_IDS.fullName) ?? "",
    version: get(NAME_IDS.version) ?? "",
    source,
    format,
    unitsPerEm: headInfo.unitsPerEm,
    glyphCount: maxpInfo.glyphCount,
    weight: os2Info.weight,
    italic: os2Info.italic || postInfo.italicAngle !== 0,
    fixedPitch: postInfo.fixedPitch,
    colorTables,
    cmap,
    tables
  };
}
function pathBasename(p) {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}
export {
  FontParseError,
  detectFontFormat,
  parseFont
};
