/**
 * ONEX — OpenType font file parsing (read-only inspection).
 *
 * Parses the sfnt container (TTF/OTF/TTC) and the tables ONEX needs for
 * coverage analysis and fallback selection:
 *   - `cmap`  : character → glyph mappings (formats 4 and 12)
 *   - `OS/2`  : weight, style, Unicode ranges
 *   - `name`  : family and subfamily names (platform 3 / UTF-16BE)
 *   - `post`  : italic angle / fixed pitch
 *   - `head`  : units per em
 *   - `maxp`  : glyph count
 *   - `CBDT`/`CBLC`, `COLR`/`CPAL`, `SVG `: color glyph detection
 *
 * This is an inspection parser, not a shaping engine: shaping stays with
 * the rendering backend (Chromium/HarfBuzz). Keeping this dependency-free
 * keeps the ONEX core lightweight.
 */

export interface CmapEntry {
  unicode: number;
  glyphId: number;
}

export interface FontNameEntry {
  nameId: number;
  value: string;
}

export interface SfntTable {
  tag: string;
  offset: number;
  length: number;
  checksum: number;
}

export interface FontInfo {
  family: string;
  subfamily: string;
  postScriptName: string;
  fullName: string;
  version: string;
  /** Path or identifier the font was loaded from. */
  source: string;
  format: 'ttf' | 'otf' | 'ttc' | 'woff2' | 'woff' | 'unknown';
  unitsPerEm: number;
  glyphCount: number;
  weight: number;
  italic: boolean;
  fixedPitch: boolean;
  /** Color glyph tables present in the font. */
  colorTables: string[];
  /** cmap entries (unicode → glyphId), only non-zero glyphs. */
  cmap: CmapEntry[];
  tables: SfntTable[];
}

const NAME_IDS = {
  family: 1,
  subfamily: 2,
  uniqueId: 3,
  fullName: 4,
  version: 5,
  postScriptName: 6,
  trademark: 7,
} as const;

class Reader {
  readonly buf: Buffer;
  pos = 0;
  constructor(buf: Buffer) {
    this.buf = buf;
  }
  u8(): number { return this.buf.readUInt8(this.pos++); }
  u16(): number { const v = this.buf.readUInt16BE(this.pos); this.pos += 2; return v; }
  i16(): number { const v = this.buf.readInt16BE(this.pos); this.pos += 2; return v; }
  u32(): number { const v = this.buf.readUInt32BE(this.pos); this.pos += 4; return v; }
  i32(): number { const v = this.buf.readInt32BE(this.pos); this.pos += 4; return v; }
  tag(): string { const t = this.buf.toString('latin1', this.pos, this.pos + 4); this.pos += 4; return t; }
  seek(p: number): this { this.pos = p; return this; }
  skip(n: number): this { this.pos += n; return this; }
  remaining(): number { return this.buf.length - this.pos; }
}

export class FontParseError extends Error {}

/** Detect container format from magic bytes. */
export function detectFontFormat(buf: Buffer): FontInfo['format'] {
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x74746366) return 'ttc'; // 'ttcf'
  if (buf.length >= 4) {
    const magic = buf.readUInt32BE(0);
    if (magic === 0x00010000 || magic === 0x4f54544f /* 'OTTO' */) return 'ttf';
  }
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'wOFF') return 'woff';
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'wOF2') return 'woff2';
  return 'unknown';
}

function parseSfntDirectory(r: Reader, count: number): SfntTable[] {
  const tables: SfntTable[] = [];
  for (let i = 0; i < count; i++) {
    const tag = r.tag();
    const checksum = r.u32();
    const offset = r.u32();
    const length = r.u32();
    tables.push({ tag, offset, length, checksum });
  }
  return tables;
}

function parseCmap(buf: Buffer, table: SfntTable): CmapEntry[] {
  const r = new Reader(buf).seek(table.offset + 2); // skip version
  const numTables = r.u16();
  let best: { offset: number; platform: number; encoding: number } | null = null;
  for (let i = 0; i < numTables; i++) {
    const platform = r.u16();
    const encoding = r.u16();
    const offset = r.u32();
    // Prefer Unicode full repertoire (3,10), then BMP (3,1), then (0,x)
    const score =
      (platform === 3 && encoding === 10) ? 4 :
      (platform === 0 && encoding >= 4 && encoding <= 6) ? 3 :
      (platform === 3 && encoding === 1) ? 2 :
      (platform === 0) ? 1 : 0;
    if (!best || score > best.platform) best = { offset, platform: score, encoding };
  }
  if (!best || best.platform === 0) return [];
  const entries: CmapEntry[] = [];
  const sub = new Reader(buf).seek(table.offset + best.offset);
  const format = sub.u16();
  if (format === 4) {
    sub.skip(2); // length
    sub.skip(2); // language
    const segCountX2 = sub.u16();
    const segCount = segCountX2 / 2;
    sub.skip(6); // searchRange, entrySelector, rangeShift
    const endCodes: number[] = [];
    for (let i = 0; i < segCount; i++) endCodes.push(sub.u16());
    sub.skip(2); // reservedPad
    const startCodes: number[] = [];
    for (let i = 0; i < segCount; i++) startCodes.push(sub.u16());
    const idDeltas: number[] = [];
    for (let i = 0; i < segCount; i++) idDeltas.push(sub.i16());
    const idRangeOffsets: number[] = [];
    for (let i = 0; i < segCount; i++) idRangeOffsets.push(sub.u16());
    // Address of idRangeOffsets[i] within the file, for format-4 indirect lookups.
    const idRangeOffsetPos = sub.pos - segCount * 2;
    for (let i = 0; i < segCount; i++) {
      for (let cp = startCodes[i]; cp <= endCodes[i] && cp !== 0xffff; cp++) {
        let gid: number;
        if (idRangeOffsets[i] === 0) {
          gid = (cp + idDeltas[i]) & 0xffff;
        } else {
          const glyphIndexAddress =
            idRangeOffsetPos + i * 2 + idRangeOffsets[i] + (cp - startCodes[i]) * 2;
          const g = buf.readUInt16BE(glyphIndexAddress);
          gid = g === 0 ? 0 : (g + idDeltas[i]) & 0xffff;
        }
        if (gid !== 0) entries.push({ unicode: cp, glyphId: gid });
      }
    }
  } else if (format === 12) {
    sub.skip(2); // reserved
    sub.skip(4); // length
    sub.skip(4); // language
    const nGroups = sub.u32();
    for (let i = 0; i < nGroups; i++) {
      const start = sub.u32();
      const end = sub.u32();
      const startGid = sub.u32();
      for (let cp = start; cp <= end && entries.length < 200000; cp++) {
        entries.push({ unicode: cp, glyphId: startGid + (cp - start) });
      }
      if (entries.length >= 200000) break; // sanity cap
    }
  }
  return entries;
}

function parseName(buf: Buffer, table: SfntTable): FontNameEntry[] {
  const r = new Reader(buf).seek(table.offset);
  const format = r.u16();
  if (format !== 0) return [];
  const count = r.u16();
  const stringOffset = r.u16();
  const out: FontNameEntry[] = [];
  for (let i = 0; i < count; i++) {
    const platform = r.u16();
    const encoding = r.u16();
    const language = r.u16();
    const nameId = r.u16();
    const length = r.u16();
    const offset = r.u16();
    if (nameId === NAME_IDS.family || nameId === NAME_IDS.subfamily || nameId === NAME_IDS.fullName || nameId === NAME_IDS.postScriptName || nameId === NAME_IDS.version) {
      let value = '';
      const abs = table.offset + stringOffset + offset;
      if (platform === 3 || platform === 0) {
        value = decodeUtf16Be(buf.subarray(abs, abs + length));
      } else if (platform === 1) {
        value = buf.toString('latin1', abs, abs + length);
      }
      if (value) out.push({ nameId, value: value.trim() });
    }
  }
  return out;
}

function decodeUtf16Be(b: Buffer): string {
  let out = '';
  for (let i = 0; i + 1 < b.length; i += 2) {
    out += String.fromCharCode((b[i] << 8) | b[i + 1]);
  }
  return out;
}

function parseOs2(buf: Buffer, table: SfntTable): { weight: number; italic: boolean } {
  const r = new Reader(buf).seek(table.offset);
  const version = r.u16();
  const xAvgCharWidth = r.i16();
  void xAvgCharWidth;
  const weightClass = r.u16();
  const widthClass = r.u16();
  void widthClass;
  const fsType = r.u16();
  void fsType;
  // subscript/superscript etc. — skip to fsSelection via fixed offsets per version
  r.skip(2 * 5); // ySubscriptXSize..ySuperscriptYSize (5 int16)
  r.skip(2 * 4); // ySubscriptXOffset..yStrikeoutSize (4 int16)
  const fsSelection = r.u16();
  if (version >= 1 && r.remaining() > 0) {
    // ulUnicodeRange1..4 and achVendID follow; nothing needed here.
  }
  return { weight: weightClass, italic: (fsSelection & 1) === 1 };
}

function parseHead(buf: Buffer, table: SfntTable): { unitsPerEm: number } {
  const r = new Reader(buf).seek(table.offset);
  const major = r.u16();
  const minor = r.u16();
  void major; void minor;
  r.skip(4); // fontRevision (Fixed)
  r.skip(4); // checkSumAdjustment
  r.skip(4); // magic
  r.skip(2); // flags
  return { unitsPerEm: r.u16() };
}

function parseMaxp(buf: Buffer, table: SfntTable): { glyphCount: number } {
  const r = new Reader(buf).seek(table.offset);
  r.skip(4); // version
  return { glyphCount: r.u16() };
}

function parsePost(buf: Buffer, table: SfntTable): { italicAngle: number; fixedPitch: boolean } {
  const r = new Reader(buf).seek(table.offset);
  const italicAngleFixed = r.i32();
  const fixedPitch = r.u32() !== 0;
  return { italicAngle: italicAngleFixed / 65536, fixedPitch };
}

/** Parse a font buffer into inspectable FontInfo. */
export function parseFont(buf: Buffer, source: string): FontInfo {
  const format = detectFontFormat(buf);
  if (format === 'ttc') {
    // Collection: parse the first font.
    const r = new Reader(buf);
    r.skip(4); // tag 'ttcf'
    r.skip(4); // version
    const numFonts = r.u32();
    if (numFonts > 0) {
      const first = r.u32();
      return parseSfnt(buf, first, source, 'ttc');
    }
    throw new FontParseError('Empty font collection');
  }
  if (format === 'woff' || format === 'woff2') {
    // WOFF containers require decompression; report gracefully.
    throw new FontParseError(
      `WOFF/WOFF2 inspection is not supported yet — convert to TTF/OTF first (got ${format})`,
    );
  }
  if (format === 'unknown') {
    throw new FontParseError('Unrecognized font file format');
  }
  return parseSfnt(buf, 0, source, format);
}

function parseSfnt(buf: Buffer, sfntOffset: number, source: string, format: FontInfo['format']): FontInfo {
  const r = new Reader(buf).seek(sfntOffset);
  const sfntVersion = r.u32();
  if (sfntVersion !== 0x00010000 && sfntVersion !== 0x4f54544f && sfntVersion !== 0x74727565) {
    throw new FontParseError(`Bad sfnt version 0x${sfntVersion.toString(16)}`);
  }
  const numTables = r.u16();
  r.skip(6); // searchRange, entrySelector, rangeShift
  const tables = parseSfntDirectory(r, numTables);
  const byTag = new Map(tables.map((t) => [t.tag, t]));

  const head = byTag.get('head');
  const os2 = byTag.get('OS/2');
  const nameT = byTag.get('name');
  const maxp = byTag.get('maxp');
  const post = byTag.get('post');
  const cmapT = byTag.get('cmap');

  if (!head || !cmapT) throw new FontParseError('Required tables head/cmap missing');

  const names = nameT ? parseName(buf, nameT) : [];
  const get = (id: number) => names.find((n) => n.nameId === id)?.value;
  const os2Info = os2 ? parseOs2(buf, os2) : { weight: 400, italic: false };
  const headInfo = parseHead(buf, head);
  const maxpInfo = maxp ? parseMaxp(buf, maxp) : { glyphCount: 0 };
  const postInfo = post ? parsePost(buf, post) : { italicAngle: 0, fixedPitch: false };
  const cmap = parseCmap(buf, cmapT);

  const colorTables = tables.filter((t) =>
    ['CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG '].includes(t.tag),
  ).map((t) => t.tag);

  return {
    family: get(NAME_IDS.family) ?? pathBasename(source),
    subfamily: get(NAME_IDS.subfamily) ?? 'Regular',
    postScriptName: get(NAME_IDS.postScriptName) ?? '',
    fullName: get(NAME_IDS.fullName) ?? '',
    version: get(NAME_IDS.version) ?? '',
    source,
    format,
    unitsPerEm: headInfo.unitsPerEm,
    glyphCount: maxpInfo.glyphCount,
    weight: os2Info.weight,
    italic: os2Info.italic || postInfo.italicAngle !== 0,
    fixedPitch: postInfo.fixedPitch,
    colorTables,
    cmap,
    tables,
  };
}

function pathBasename(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i >= 0 ? p.slice(i + 1) : p;
}
