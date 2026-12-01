"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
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

// src/fonts/index.ts
var fonts_exports = {};
__export(fonts_exports, {
  BUNDLED_FONTS: () => BUNDLED_FONTS,
  FontManager: () => FontManager,
  FontParseError: () => FontParseError,
  buildFallbackStackScript: () => buildFallbackStackScript,
  buildFontInjectionCss: () => buildFontInjectionCss,
  needsDevanagariFallback: () => needsDevanagariFallback,
  parseFont: () => parseFont,
  readBundledFont: () => readBundledFont
});
module.exports = __toCommonJS(fonts_exports);

// src/fonts/manager.ts
var import_node_crypto = require("node:crypto");
var import_promises = require("node:fs/promises");
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");

// src/fonts/parser.ts
var NAME_IDS = {
  family: 1,
  subfamily: 2,
  uniqueId: 3,
  fullName: 4,
  version: 5,
  postScriptName: 6,
  trademark: 7
};
var Reader = class {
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
};
var FontParseError = class extends Error {
};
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

// src/unicode/script-data.ts
var SCRIPT_NAMES = Object.freeze({
  Adlam: "Adlam",
  Ahom: "Ahom",
  Anatolian_Hieroglyphs: "Anatolian_Hieroglyphs",
  Arabic: "Arabic",
  Armenian: "Armenian",
  Avestan: "Avestan",
  Balinese: "Balinese",
  Bamum: "Bamum",
  Bassa_Vah: "Bassa_Vah",
  Batak: "Batak",
  Bengali: "Bengali",
  Bhaiksuki: "Bhaiksuki",
  Bopomofo: "Bopomofo",
  Brahmi: "Brahmi",
  Braille: "Braille",
  Buginese: "Buginese",
  Buhid: "Buhid",
  Canadian_Aboriginal: "Canadian_Aboriginal",
  Carian: "Carian",
  Caucasian_Albanian: "Caucasian_Albanian",
  Chakma: "Chakma",
  Cham: "Cham",
  Cherokee: "Cherokee",
  Chorasmian: "Chorasmian",
  Coptic: "Coptic",
  Cuneiform: "Cuneiform",
  Cypriot: "Cypriot",
  Cypro_Minoan: "Cypro_Minoan",
  Cyrillic: "Cyrillic",
  Deseret: "Deseret",
  Devanagari: "Devanagari",
  Dives_Akuru: "Dives_Akuru",
  Dogra: "Dogra",
  Duployan: "Duployan",
  Egyptian_Hieroglyphs: "Egyptian_Hieroglyphs",
  Elbasan: "Elbasan",
  Elymaic: "Elymaic",
  Ethiopic: "Ethiopic",
  Garay: "Garay",
  Georgian: "Georgian",
  Glagolitic: "Glagolitic",
  Gothic: "Gothic",
  Grantha: "Grantha",
  Greek: "Greek",
  Gujarati: "Gujarati",
  Gunjala_Gondi: "Gunjala_Gondi",
  Gurmukhi: "Gurmukhi",
  Gurung_Khema: "Gurung_Khema",
  Han: "Han",
  Hangul: "Hangul",
  Hanifi_Rohingya: "Hanifi_Rohingya",
  Hanunoo: "Hanunoo",
  Hatran: "Hatran",
  Hebrew: "Hebrew",
  Hiragana: "Hiragana",
  Imperial_Aramaic: "Imperial_Aramaic",
  Inscriptional_Pahlavi: "Inscriptional_Pahlavi",
  Inscriptional_Parthian: "Inscriptional_Parthian",
  Javanese: "Javanese",
  Kaithi: "Kaithi",
  Kannada: "Kannada",
  Katakana: "Katakana",
  Kawi: "Kawi",
  Kayah_Li: "Kayah_Li",
  Kharoshthi: "Kharoshthi",
  Khitan_Small_Script: "Khitan_Small_Script",
  Khmer: "Khmer",
  Khojki: "Khojki",
  Khudawadi: "Khudawadi",
  Kirat_Rai: "Kirat_Rai",
  Lao: "Lao",
  Latin: "Latin",
  Lepcha: "Lepcha",
  Limbu: "Limbu",
  Linear_A: "Linear_A",
  Linear_B: "Linear_B",
  Lisu: "Lisu",
  Lycian: "Lycian",
  Lydian: "Lydian",
  Mahajani: "Mahajani",
  Makasar: "Makasar",
  Malayalam: "Malayalam",
  Mandaic: "Mandaic",
  Manichaean: "Manichaean",
  Marchen: "Marchen",
  Masaram_Gondi: "Masaram_Gondi",
  Medefaidrin: "Medefaidrin",
  Meetei_Mayek: "Meetei_Mayek",
  Mende_Kikakui: "Mende_Kikakui",
  Meroitic_Cursive: "Meroitic_Cursive",
  Meroitic_Hieroglyphs: "Meroitic_Hieroglyphs",
  Miao: "Miao",
  Modi: "Modi",
  Mongolian: "Mongolian",
  Mro: "Mro",
  Multani: "Multani",
  Myanmar: "Myanmar",
  Nabataean: "Nabataean",
  Nag_Mundari: "Nag_Mundari",
  Nandinagari: "Nandinagari",
  New_Tai_Lue: "New_Tai_Lue",
  Newa: "Newa",
  Nko: "Nko",
  Nushu: "Nushu",
  Nyiakeng_Puachue_Hmong: "Nyiakeng_Puachue_Hmong",
  Ogham: "Ogham",
  Ol_Chiki: "Ol_Chiki",
  Ol_Onal: "Ol_Onal",
  Old_Hungarian: "Old_Hungarian",
  Old_Italic: "Old_Italic",
  Old_North_Arabian: "Old_North_Arabian",
  Old_Permic: "Old_Permic",
  Old_Persian: "Old_Persian",
  Old_Sogdian: "Old_Sogdian",
  Old_South_Arabian: "Old_South_Arabian",
  Old_Turkic: "Old_Turkic",
  Old_Uyghur: "Old_Uyghur",
  Oriya: "Oriya",
  Osage: "Osage",
  Osmanya: "Osmanya",
  Pahawh_Hmong: "Pahawh_Hmong",
  Palmyrene: "Palmyrene",
  Pau_Cin_Hau: "Pau_Cin_Hau",
  Phags_Pa: "Phags_Pa",
  Phoenician: "Phoenician",
  Psalter_Pahlavi: "Psalter_Pahlavi",
  Rejang: "Rejang",
  Runic: "Runic",
  Samaritan: "Samaritan",
  Saurashtra: "Saurashtra",
  Sharada: "Sharada",
  Shavian: "Shavian",
  Siddham: "Siddham",
  SignWriting: "SignWriting",
  Sinhala: "Sinhala",
  Sogdian: "Sogdian",
  Sora_Sompeng: "Sora_Sompeng",
  Soyombo: "Soyombo",
  Sundanese: "Sundanese",
  Sunuwar: "Sunuwar",
  Syloti_Nagri: "Syloti_Nagri",
  Syriac: "Syriac",
  Tagalog: "Tagalog",
  Tagbanwa: "Tagbanwa",
  Tai_Le: "Tai_Le",
  Tai_Tham: "Tai_Tham",
  Tai_Viet: "Tai_Viet",
  Takri: "Takri",
  Tamil: "Tamil",
  Tangsa: "Tangsa",
  Tangut: "Tangut",
  Telugu: "Telugu",
  Thaana: "Thaana",
  Thai: "Thai",
  Tibetan: "Tibetan",
  Tifinagh: "Tifinagh",
  Tirhuta: "Tirhuta",
  Todhri: "Todhri",
  Toto: "Toto",
  Tulu_Tigalari: "Tulu_Tigalari",
  Ugaritic: "Ugaritic",
  Vai: "Vai",
  Vithkuqi: "Vithkuqi",
  Wancho: "Wancho",
  Warang_Citi: "Warang_Citi",
  Yezidi: "Yezidi",
  Yi: "Yi",
  Zanabazar_Square: "Zanabazar_Square",
  Common: "Common (digits, punctuation, space)",
  Inherited: "Inherited (combining marks, variation selectors)",
  Unknown: "Unknown"
});
var SCRIPT_RANGES = Object.freeze([65, 90, 71, 97, 122, 71, 170, 170, 71, 186, 186, 71, 192, 214, 71, 216, 246, 71, 248, 696, 71, 736, 740, 71, 746, 747, 12, 880, 883, 43, 885, 887, 43, 890, 893, 43, 895, 895, 43, 900, 900, 43, 902, 902, 43, 904, 906, 43, 908, 908, 43, 910, 929, 43, 931, 993, 43, 994, 1007, 24, 1008, 1023, 43, 1024, 1156, 28, 1159, 1327, 28, 1329, 1366, 4, 1369, 1418, 4, 1421, 1423, 4, 1425, 1479, 53, 1488, 1514, 53, 1519, 1524, 53, 1536, 1540, 3, 1542, 1547, 3, 1549, 1562, 3, 1564, 1566, 3, 1568, 1599, 3, 1601, 1610, 3, 1622, 1647, 3, 1649, 1756, 3, 1758, 1791, 3, 1792, 1805, 141, 1807, 1866, 141, 1869, 1871, 141, 1872, 1919, 3, 1920, 1969, 152, 1984, 2042, 102, 2045, 2047, 102, 2048, 2093, 128, 2096, 2110, 128, 2112, 2139, 82, 2142, 2142, 82, 2144, 2154, 141, 2160, 2190, 3, 2192, 2193, 3, 2199, 2273, 3, 2275, 2303, 3, 2304, 2384, 30, 2389, 2403, 30, 2406, 2431, 30, 2432, 2435, 10, 2437, 2444, 10, 2447, 2448, 10, 2451, 2472, 10, 2474, 2480, 10, 2482, 2482, 10, 2486, 2489, 10, 2492, 2500, 10, 2503, 2504, 10, 2507, 2510, 10, 2519, 2519, 10, 2524, 2525, 10, 2527, 2531, 10, 2534, 2558, 10, 2561, 2563, 46, 2565, 2570, 46, 2575, 2576, 46, 2579, 2600, 46, 2602, 2608, 46, 2610, 2611, 46, 2613, 2614, 46, 2616, 2617, 46, 2620, 2620, 46, 2622, 2626, 46, 2631, 2632, 46, 2635, 2637, 46, 2641, 2641, 46, 2649, 2652, 46, 2654, 2654, 46, 2662, 2678, 46, 2689, 2691, 44, 2693, 2701, 44, 2703, 2705, 44, 2707, 2728, 44, 2730, 2736, 44, 2738, 2739, 44, 2741, 2745, 44, 2748, 2757, 44, 2759, 2761, 44, 2763, 2765, 44, 2768, 2768, 44, 2784, 2787, 44, 2790, 2801, 44, 2809, 2815, 44, 2817, 2819, 117, 2821, 2828, 117, 2831, 2832, 117, 2835, 2856, 117, 2858, 2864, 117, 2866, 2867, 117, 2869, 2873, 117, 2876, 2884, 117, 2887, 2888, 117, 2891, 2893, 117, 2901, 2903, 117, 2908, 2909, 117, 2911, 2915, 117, 2918, 2935, 117, 2946, 2947, 148, 2949, 2954, 148, 2958, 2960, 148, 2962, 2965, 148, 2969, 2970, 148, 2972, 2972, 148, 2974, 2975, 148, 2979, 2980, 148, 2984, 2986, 148, 2990, 3001, 148, 3006, 3010, 148, 3014, 3016, 148, 3018, 3021, 148, 3024, 3024, 148, 3031, 3031, 148, 3046, 3066, 148, 3072, 3084, 151, 3086, 3088, 151, 3090, 3112, 151, 3114, 3129, 151, 3132, 3140, 151, 3142, 3144, 151, 3146, 3149, 151, 3157, 3158, 151, 3160, 3162, 151, 3165, 3165, 151, 3168, 3171, 151, 3174, 3183, 151, 3191, 3199, 151, 3200, 3212, 60, 3214, 3216, 60, 3218, 3240, 60, 3242, 3251, 60, 3253, 3257, 60, 3260, 3268, 60, 3270, 3272, 60, 3274, 3277, 60, 3285, 3286, 60, 3293, 3294, 60, 3296, 3299, 60, 3302, 3311, 60, 3313, 3315, 60, 3328, 3340, 81, 3342, 3344, 81, 3346, 3396, 81, 3398, 3400, 81, 3402, 3407, 81, 3412, 3427, 81, 3430, 3455, 81, 3457, 3459, 134, 3461, 3478, 134, 3482, 3505, 134, 3507, 3515, 134, 3517, 3517, 134, 3520, 3526, 134, 3530, 3530, 134, 3535, 3540, 134, 3542, 3542, 134, 3544, 3551, 134, 3558, 3567, 134, 3570, 3572, 134, 3585, 3642, 153, 3648, 3675, 153, 3713, 3714, 70, 3716, 3716, 70, 3718, 3722, 70, 3724, 3747, 70, 3749, 3749, 70, 3751, 3773, 70, 3776, 3780, 70, 3782, 3782, 70, 3784, 3790, 70, 3792, 3801, 70, 3804, 3807, 70, 3840, 3911, 154, 3913, 3948, 154, 3953, 3991, 154, 3993, 4028, 154, 4030, 4044, 154, 4046, 4052, 154, 4057, 4058, 154, 4096, 4255, 96, 4256, 4293, 39, 4295, 4295, 39, 4301, 4301, 39, 4304, 4346, 39, 4348, 4351, 39, 4352, 4607, 49, 4608, 4680, 37, 4682, 4685, 37, 4688, 4694, 37, 4696, 4696, 37, 4698, 4701, 37, 4704, 4744, 37, 4746, 4749, 37, 4752, 4784, 37, 4786, 4789, 37, 4792, 4798, 37, 4800, 4800, 37, 4802, 4805, 37, 4808, 4822, 37, 4824, 4880, 37, 4882, 4885, 37, 4888, 4954, 37, 4957, 4988, 37, 4992, 5017, 37, 5024, 5109, 22, 5112, 5117, 22, 5120, 5759, 17, 5760, 5788, 105, 5792, 5866, 127, 5870, 5880, 127, 5888, 5909, 142, 5919, 5919, 142, 5920, 5940, 51, 5952, 5971, 16, 5984, 5996, 143, 5998, 6e3, 143, 6002, 6003, 143, 6016, 6109, 66, 6112, 6121, 66, 6128, 6137, 66, 6144, 6145, 93, 6148, 6148, 93, 6150, 6169, 93, 6176, 6264, 93, 6272, 6314, 93, 6320, 6389, 17, 6400, 6430, 73, 6432, 6443, 73, 6448, 6459, 73, 6464, 6464, 73, 6468, 6479, 73, 6480, 6509, 144, 6512, 6516, 144, 6528, 6571, 100, 6576, 6601, 100, 6608, 6618, 100, 6622, 6623, 100, 6624, 6655, 66, 6656, 6683, 15, 6686, 6687, 15, 6688, 6750, 145, 6752, 6780, 145, 6783, 6793, 145, 6800, 6809, 145, 6816, 6829, 145, 6912, 6988, 6, 6990, 7039, 6, 7040, 7103, 138, 7104, 7155, 9, 7164, 7167, 9, 7168, 7223, 72, 7227, 7241, 72, 7245, 7247, 72, 7248, 7295, 106, 7296, 7306, 28, 7312, 7354, 39, 7357, 7359, 39, 7360, 7367, 138, 7424, 7461, 71, 7462, 7466, 43, 7467, 7467, 28, 7468, 7516, 71, 7517, 7521, 43, 7522, 7525, 71, 7526, 7530, 43, 7531, 7543, 71, 7544, 7544, 28, 7545, 7614, 71, 7615, 7615, 43, 7680, 7935, 71, 7936, 7957, 43, 7960, 7965, 43, 7968, 8005, 43, 8008, 8013, 43, 8016, 8023, 43, 8025, 8025, 43, 8027, 8027, 43, 8029, 8029, 43, 8031, 8061, 43, 8064, 8116, 43, 8118, 8132, 43, 8134, 8147, 43, 8150, 8155, 43, 8157, 8175, 43, 8178, 8180, 43, 8182, 8190, 43, 8305, 8305, 71, 8319, 8319, 71, 8336, 8348, 71, 8486, 8486, 43, 8490, 8491, 71, 8498, 8498, 71, 8526, 8526, 71, 8544, 8584, 71, 10240, 10495, 14, 11264, 11359, 40, 11360, 11391, 71, 11392, 11507, 24, 11513, 11519, 24, 11520, 11557, 39, 11559, 11559, 39, 11565, 11565, 39, 11568, 11623, 155, 11631, 11632, 155, 11647, 11647, 155, 11648, 11670, 37, 11680, 11686, 37, 11688, 11694, 37, 11696, 11702, 37, 11704, 11710, 37, 11712, 11718, 37, 11720, 11726, 37, 11728, 11734, 37, 11736, 11742, 37, 11744, 11775, 28, 11904, 11929, 48, 11931, 12019, 48, 12032, 12245, 48, 12293, 12293, 48, 12295, 12295, 48, 12321, 12329, 48, 12334, 12335, 49, 12344, 12347, 48, 12353, 12438, 54, 12445, 12447, 54, 12449, 12538, 61, 12541, 12543, 61, 12549, 12591, 12, 12593, 12686, 49, 12704, 12735, 12, 12784, 12799, 61, 12800, 12830, 49, 12896, 12926, 49, 13008, 13054, 61, 13056, 13143, 61, 13312, 19903, 48, 19968, 40959, 48, 40960, 42124, 166, 42128, 42182, 166, 42192, 42239, 76, 42240, 42539, 161, 42560, 42655, 28, 42656, 42743, 7, 42786, 42887, 71, 42891, 42957, 71, 42960, 42961, 71, 42963, 42963, 71, 42965, 42972, 71, 42994, 43007, 71, 43008, 43052, 140, 43072, 43127, 123, 43136, 43205, 129, 43214, 43225, 129, 43232, 43263, 30, 43264, 43309, 63, 43311, 43311, 63, 43312, 43347, 126, 43359, 43359, 126, 43360, 43388, 49, 43392, 43469, 58, 43472, 43481, 58, 43486, 43487, 58, 43488, 43518, 96, 43520, 43574, 21, 43584, 43597, 21, 43600, 43609, 21, 43612, 43615, 21, 43616, 43647, 96, 43648, 43714, 146, 43739, 43743, 146, 43744, 43766, 87, 43777, 43782, 37, 43785, 43790, 37, 43793, 43798, 37, 43808, 43814, 37, 43816, 43822, 37, 43824, 43866, 71, 43868, 43876, 71, 43877, 43877, 43, 43878, 43881, 71, 43888, 43967, 22, 43968, 44013, 87, 44016, 44025, 87, 44032, 55203, 49, 55216, 55238, 49, 55243, 55291, 49, 63744, 64109, 48, 64112, 64217, 48, 64256, 64262, 71, 64275, 64279, 4, 64285, 64310, 53, 64312, 64316, 53, 64318, 64318, 53, 64320, 64321, 53, 64323, 64324, 53, 64326, 64335, 53, 64336, 64450, 3, 64467, 64829, 3, 64832, 64911, 3, 64914, 64967, 3, 64975, 64975, 3, 65008, 65023, 3, 65070, 65071, 28, 65136, 65140, 3, 65142, 65276, 3, 65313, 65338, 71, 65345, 65370, 71, 65382, 65391, 61, 65393, 65437, 61, 65440, 65470, 49, 65474, 65479, 49, 65482, 65487, 49, 65490, 65495, 49, 65498, 65500, 49, 65536, 65547, 75, 65549, 65574, 75, 65576, 65594, 75, 65596, 65597, 75, 65599, 65613, 75, 65616, 65629, 75, 65664, 65786, 75, 65856, 65934, 43, 65952, 65952, 43, 66176, 66204, 77, 66208, 66256, 18, 66304, 66339, 109, 66349, 66351, 109, 66352, 66378, 41, 66384, 66426, 111, 66432, 66461, 160, 66463, 66463, 160, 66464, 66499, 112, 66504, 66517, 112, 66560, 66639, 29, 66640, 66687, 131, 66688, 66717, 119, 66720, 66729, 119, 66736, 66771, 118, 66776, 66811, 118, 66816, 66855, 35, 66864, 66915, 19, 66927, 66927, 19, 66928, 66938, 162, 66940, 66954, 162, 66956, 66962, 162, 66964, 66965, 162, 66967, 66977, 162, 66979, 66993, 162, 66995, 67001, 162, 67003, 67004, 162, 67008, 67059, 157, 67072, 67382, 74, 67392, 67413, 74, 67424, 67431, 74, 67456, 67461, 71, 67463, 67504, 71, 67506, 67514, 71, 67584, 67589, 26, 67592, 67592, 26, 67594, 67637, 26, 67639, 67640, 26, 67644, 67644, 26, 67647, 67647, 26, 67648, 67669, 55, 67671, 67679, 55, 67680, 67711, 121, 67712, 67742, 97, 67751, 67759, 97, 67808, 67826, 52, 67828, 67829, 52, 67835, 67839, 52, 67840, 67867, 124, 67871, 67871, 124, 67872, 67897, 78, 67903, 67903, 78, 67968, 67999, 90, 68e3, 68023, 89, 68028, 68047, 89, 68050, 68095, 89, 68096, 68099, 64, 68101, 68102, 64, 68108, 68115, 64, 68117, 68119, 64, 68121, 68149, 64, 68152, 68154, 64, 68159, 68168, 64, 68176, 68184, 64, 68192, 68223, 114, 68224, 68255, 110, 68288, 68326, 83, 68331, 68342, 83, 68352, 68405, 5, 68409, 68415, 5, 68416, 68437, 57, 68440, 68447, 57, 68448, 68466, 56, 68472, 68479, 56, 68480, 68497, 125, 68505, 68508, 125, 68521, 68527, 125, 68608, 68680, 115, 68736, 68786, 108, 68800, 68850, 108, 68858, 68863, 108, 68864, 68903, 50, 68912, 68921, 50, 68928, 68965, 38, 68969, 68997, 38, 69006, 69007, 38, 69216, 69246, 3, 69248, 69289, 165, 69291, 69293, 165, 69296, 69297, 165, 69314, 69316, 3, 69372, 69375, 3, 69376, 69415, 113, 69424, 69465, 135, 69488, 69513, 116, 69552, 69579, 23, 69600, 69622, 36, 69632, 69709, 13, 69714, 69749, 13, 69759, 69759, 13, 69760, 69826, 59, 69837, 69837, 59, 69840, 69864, 136, 69872, 69881, 136, 69888, 69940, 20, 69942, 69959, 20, 69968, 70006, 79, 70016, 70111, 130, 70113, 70132, 134, 70144, 70161, 67, 70163, 70209, 67, 70272, 70278, 95, 70280, 70280, 95, 70282, 70285, 95, 70287, 70301, 95, 70303, 70313, 95, 70320, 70378, 68, 70384, 70393, 68, 70400, 70403, 42, 70405, 70412, 42, 70415, 70416, 42, 70419, 70440, 42, 70442, 70448, 42, 70450, 70451, 42, 70453, 70457, 42, 70460, 70468, 42, 70471, 70472, 42, 70475, 70477, 42, 70480, 70480, 42, 70487, 70487, 42, 70493, 70499, 42, 70502, 70508, 42, 70512, 70516, 42, 70528, 70537, 159, 70539, 70539, 159, 70542, 70542, 159, 70544, 70581, 159, 70583, 70592, 159, 70594, 70594, 159, 70597, 70597, 159, 70599, 70602, 159, 70604, 70613, 159, 70615, 70616, 159, 70625, 70626, 159, 70656, 70747, 101, 70749, 70753, 101, 70784, 70855, 156, 70864, 70873, 156, 71040, 71093, 132, 71096, 71133, 132, 71168, 71236, 92, 71248, 71257, 92, 71264, 71276, 93, 71296, 71353, 147, 71360, 71369, 147, 71376, 71395, 96, 71424, 71450, 1, 71453, 71467, 1, 71472, 71494, 1, 71680, 71739, 32, 71840, 71922, 164, 71935, 71935, 164, 71936, 71942, 31, 71945, 71945, 31, 71948, 71955, 31, 71957, 71958, 31, 71960, 71989, 31, 71991, 71992, 31, 71995, 72006, 31, 72016, 72025, 31, 72096, 72103, 99, 72106, 72151, 99, 72154, 72164, 99, 72192, 72263, 167, 72272, 72354, 137, 72368, 72383, 17, 72384, 72440, 122, 72448, 72457, 30, 72640, 72673, 139, 72688, 72697, 139, 72704, 72712, 11, 72714, 72758, 11, 72760, 72773, 11, 72784, 72812, 11, 72816, 72847, 84, 72850, 72871, 84, 72873, 72886, 84, 72960, 72966, 85, 72968, 72969, 85, 72971, 73014, 85, 73018, 73018, 85, 73020, 73021, 85, 73023, 73031, 85, 73040, 73049, 85, 73056, 73061, 45, 73063, 73064, 45, 73066, 73102, 45, 73104, 73105, 45, 73107, 73112, 45, 73120, 73129, 45, 73440, 73464, 80, 73472, 73488, 62, 73490, 73530, 62, 73534, 73562, 62, 73648, 73648, 76, 73664, 73713, 148, 73727, 73727, 148, 73728, 74649, 25, 74752, 74862, 25, 74864, 74868, 25, 74880, 75075, 25, 77712, 77810, 27, 77824, 78933, 34, 78944, 82938, 34, 82944, 83526, 2, 90368, 90425, 47, 92160, 92728, 7, 92736, 92766, 94, 92768, 92777, 94, 92782, 92783, 94, 92784, 92862, 149, 92864, 92873, 149, 92880, 92909, 8, 92912, 92917, 8, 92928, 92997, 120, 93008, 93017, 120, 93019, 93025, 120, 93027, 93047, 120, 93053, 93071, 120, 93504, 93561, 69, 93760, 93850, 86, 93952, 94026, 91, 94031, 94087, 91, 94095, 94111, 91, 94176, 94176, 150, 94177, 94177, 103, 94178, 94179, 48, 94180, 94180, 65, 94192, 94193, 48, 94208, 100343, 150, 100352, 101119, 150, 101120, 101589, 65, 101631, 101631, 65, 101632, 101640, 150, 110576, 110579, 61, 110581, 110587, 61, 110589, 110590, 61, 110592, 110592, 61, 110593, 110879, 54, 110880, 110882, 61, 110898, 110898, 54, 110928, 110930, 54, 110933, 110933, 61, 110948, 110951, 61, 110960, 111355, 103, 113664, 113770, 33, 113776, 113788, 33, 113792, 113800, 33, 113808, 113817, 33, 113820, 113823, 33, 119296, 119365, 43, 120832, 121483, 133, 121499, 121503, 133, 121505, 121519, 133, 122624, 122654, 71, 122661, 122666, 71, 122880, 122886, 40, 122888, 122904, 40, 122907, 122913, 40, 122915, 122916, 40, 122918, 122922, 40, 122928, 122989, 28, 123023, 123023, 28, 123136, 123180, 104, 123184, 123197, 104, 123200, 123209, 104, 123214, 123215, 104, 123536, 123566, 158, 123584, 123641, 163, 123647, 123647, 163, 124112, 124153, 98, 124368, 124410, 107, 124415, 124415, 107, 124896, 124902, 37, 124904, 124907, 37, 124909, 124910, 37, 124912, 124926, 37, 124928, 125124, 88, 125127, 125142, 88, 125184, 125259, 0, 125264, 125273, 0, 125278, 125279, 0, 126464, 126467, 3, 126469, 126495, 3, 126497, 126498, 3, 126500, 126500, 3, 126503, 126503, 3, 126505, 126514, 3, 126516, 126519, 3, 126521, 126521, 3, 126523, 126523, 3, 126530, 126530, 3, 126535, 126535, 3, 126537, 126537, 3, 126539, 126539, 3, 126541, 126543, 3, 126545, 126546, 3, 126548, 126548, 3, 126551, 126551, 3, 126553, 126553, 3, 126555, 126555, 3, 126557, 126557, 3, 126559, 126559, 3, 126561, 126562, 3, 126564, 126564, 3, 126567, 126570, 3, 126572, 126578, 3, 126580, 126583, 3, 126585, 126588, 3, 126590, 126590, 3, 126592, 126601, 3, 126603, 126619, 3, 126625, 126627, 3, 126629, 126633, 3, 126635, 126651, 3, 126704, 126705, 3, 127488, 127488, 54, 131072, 173791, 48, 173824, 177977, 48, 177984, 178205, 48, 178208, 183969, 48, 183984, 191456, 48, 191472, 192093, 48, 194560, 195101, 48, 196608, 201546, 48, 201552, 205743, 48]);
var SCRIPT_LIST = Object.freeze(["Adlam", "Ahom", "Anatolian_Hieroglyphs", "Arabic", "Armenian", "Avestan", "Balinese", "Bamum", "Bassa_Vah", "Batak", "Bengali", "Bhaiksuki", "Bopomofo", "Brahmi", "Braille", "Buginese", "Buhid", "Canadian_Aboriginal", "Carian", "Caucasian_Albanian", "Chakma", "Cham", "Cherokee", "Chorasmian", "Coptic", "Cuneiform", "Cypriot", "Cypro_Minoan", "Cyrillic", "Deseret", "Devanagari", "Dives_Akuru", "Dogra", "Duployan", "Egyptian_Hieroglyphs", "Elbasan", "Elymaic", "Ethiopic", "Garay", "Georgian", "Glagolitic", "Gothic", "Grantha", "Greek", "Gujarati", "Gunjala_Gondi", "Gurmukhi", "Gurung_Khema", "Han", "Hangul", "Hanifi_Rohingya", "Hanunoo", "Hatran", "Hebrew", "Hiragana", "Imperial_Aramaic", "Inscriptional_Pahlavi", "Inscriptional_Parthian", "Javanese", "Kaithi", "Kannada", "Katakana", "Kawi", "Kayah_Li", "Kharoshthi", "Khitan_Small_Script", "Khmer", "Khojki", "Khudawadi", "Kirat_Rai", "Lao", "Latin", "Lepcha", "Limbu", "Linear_A", "Linear_B", "Lisu", "Lycian", "Lydian", "Mahajani", "Makasar", "Malayalam", "Mandaic", "Manichaean", "Marchen", "Masaram_Gondi", "Medefaidrin", "Meetei_Mayek", "Mende_Kikakui", "Meroitic_Cursive", "Meroitic_Hieroglyphs", "Miao", "Modi", "Mongolian", "Mro", "Multani", "Myanmar", "Nabataean", "Nag_Mundari", "Nandinagari", "New_Tai_Lue", "Newa", "Nko", "Nushu", "Nyiakeng_Puachue_Hmong", "Ogham", "Ol_Chiki", "Ol_Onal", "Old_Hungarian", "Old_Italic", "Old_North_Arabian", "Old_Permic", "Old_Persian", "Old_Sogdian", "Old_South_Arabian", "Old_Turkic", "Old_Uyghur", "Oriya", "Osage", "Osmanya", "Pahawh_Hmong", "Palmyrene", "Pau_Cin_Hau", "Phags_Pa", "Phoenician", "Psalter_Pahlavi", "Rejang", "Runic", "Samaritan", "Saurashtra", "Sharada", "Shavian", "Siddham", "SignWriting", "Sinhala", "Sogdian", "Sora_Sompeng", "Soyombo", "Sundanese", "Sunuwar", "Syloti_Nagri", "Syriac", "Tagalog", "Tagbanwa", "Tai_Le", "Tai_Tham", "Tai_Viet", "Takri", "Tamil", "Tangsa", "Tangut", "Telugu", "Thaana", "Thai", "Tibetan", "Tifinagh", "Tirhuta", "Todhri", "Toto", "Tulu_Tigalari", "Ugaritic", "Vai", "Vithkuqi", "Wancho", "Warang_Citi", "Yezidi", "Yi", "Zanabazar_Square"]);

// src/unicode/scripts.ts
var RTL_SCRIPTS = new Set(
  [
    "Arabic",
    "Hebrew",
    "Thaana",
    "Nko",
    "Samaritan",
    "Mandaic",
    "Syriac",
    "Phoenician",
    "Imperial_Aramaic",
    "Nabataean",
    "Palmyrene",
    "Manichaean",
    "Old_Hungarian",
    "Old_Italic",
    "Old_Turkic",
    "Old_North_Arabian",
    "Old_South_Arabian",
    "Cypriot",
    "Adlam",
    "Hanifi_Rohingya",
    "Yezidi",
    "Garay"
  ].filter((s) => SCRIPT_LIST.includes(s))
);

// src/fonts/manager.ts
function hasCodePoint(sorted, cp) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const v = sorted[mid];
    if (v === cp) return true;
    if (v < cp) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}
var SCRIPT_SAMPLES = [
  ["Latin", [65, 97, 233, 257]],
  ["Greek", [945, 916]],
  ["Cyrillic", [1072, 1040]],
  ["Hebrew", [1488, 1504]],
  ["Arabic", [1575, 1604, 1605]],
  ["Devanagari", [2325, 2352, 2350, 2406]],
  ["Bengali", [2453, 2480, 2446]],
  ["Gurmukhi", [2581, 2608]],
  ["Gujarati", [2693, 2728]],
  ["Oriya", [2837, 2864]],
  ["Tamil", [2965, 2986]],
  ["Telugu", [3093, 3120]],
  ["Kannada", [3221, 3248]],
  ["Malayalam", [3349, 3376]],
  ["Sinhala", [3482, 3520]],
  ["Thai", [3585, 3634]],
  ["Lao", [3749, 3773]],
  ["Tibetan", [3904, 3942]],
  ["Myanmar", [4096, 4124]],
  ["Georgian", [4304, 4304]],
  ["Armenian", [1377, 1329]],
  ["Ethiopic", [4608, 4864]],
  ["Khmer", [6016, 6098]],
  ["Mongolian", [6176, 6178]],
  ["Hiragana", [12354, 12356]],
  ["Katakana", [12450, 12452]],
  ["Bopomofo", [12549, 12551]],
  ["Han", [20013, 25991, 23383]],
  ["Hangul", [44032, 54620]],
  ["Thaana", [1926, 1926]],
  ["Yi", [40960, 40960]],
  ["Tifinagh", [11568, 11568]],
  ["Vai", [42240, 42240]],
  ["Cherokee", [5091, 5091]],
  ["Canadian_Aboriginal", [5121, 5121]],
  ["Syriac", [1808, 1810]],
  ["Nko", [1994, 1994]]
];
var FontManager = class {
  fonts = /* @__PURE__ */ new Map();
  byFamily = /* @__PURE__ */ new Map();
  fallback = [];
  cache = /* @__PURE__ */ new Map();
  buffers = /* @__PURE__ */ new Map();
  async register(input, opts) {
    let buf;
    let source;
    if (typeof input === "string") {
      const abs = (0, import_node_path.isAbsolute)(input) ? input : (0, import_node_path.resolve)(input);
      buf = await (0, import_promises.readFile)(abs);
      source = abs;
    } else {
      buf = input;
      source = opts?.family ?? "buffer";
    }
    const hash = (0, import_node_crypto.createHash)("sha256").update(buf).digest("hex");
    const cached = this.cache.get(hash);
    if (cached) return cached;
    const info = parseFont(buf, source);
    const id = opts?.id ?? `${info.family} ${info.subfamily}`.trim();
    const codePoints = new Uint32Array(info.cmap.map((e) => e.unicode).sort((a, b) => a - b));
    const scriptCoverage = /* @__PURE__ */ new Map();
    for (const [script, samples] of SCRIPT_SAMPLES) {
      let covered = 0;
      for (const cp of samples) if (hasCodePoint(codePoints, cp)) covered++;
      scriptCoverage.set(script, { covered, total: samples.length });
    }
    const reg = {
      id,
      family: opts?.family ?? info.family,
      subfamily: info.subfamily,
      postScriptName: info.postScriptName,
      fullName: info.fullName,
      source,
      format: info.format,
      weight: info.weight,
      italic: info.italic,
      colorTables: info.colorTables,
      codePoints,
      scriptCoverage,
      info
    };
    this.fonts.set(id, reg);
    const famKey = reg.family.toLowerCase();
    const list = this.byFamily.get(famKey) ?? [];
    list.push(reg);
    this.byFamily.set(famKey, list);
    this.cache.set(hash, reg);
    return reg;
  }
  unregister(id) {
    const reg = this.fonts.get(id);
    if (!reg) return false;
    this.fonts.delete(id);
    const famKey = reg.family.toLowerCase();
    const list = this.byFamily.get(famKey);
    if (list) {
      const idx = list.indexOf(reg);
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) this.byFamily.delete(famKey);
    }
    return true;
  }
  /** All registered fonts. */
  list() {
    return [...this.fonts.values()];
  }
  fontBytes(id) {
    const reg = this.fonts.get(id);
    if (!reg) return void 0;
    if (!this.buffers) this.buffers = /* @__PURE__ */ new Map();
    const cached = this.buffers.get(id);
    if (cached) return cached;
    try {
      const buf = (0, import_node_fs.readFileSync)(reg.source);
      this.buffers.set(id, buf);
      return buf;
    } catch {
      return void 0;
    }
  }
  get(id) {
    return this.fonts.get(id);
  }
  findByFamily(family) {
    const key = family.toLowerCase();
    return this.list().filter((f) => f.family.toLowerCase().includes(key));
  }
  setFallback(families) {
    this.fallback = [...families];
  }
  getFallback() {
    return [...this.fallback];
  }
  coverage(fontId, text) {
    const reg = this.fonts.get(fontId);
    if (!reg) throw new Error(`Font not registered: ${fontId}`);
    let covered = 0;
    const missing = /* @__PURE__ */ new Set();
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (hasCodePoint(reg.codePoints, cp)) covered++;
      else missing.add(cp);
    }
    return { covered, missing: missing.size, missingCodePoints: [...missing].sort((a, b) => a - b) };
  }
  report(fontId) {
    const reg = this.fonts.get(fontId);
    if (!reg) throw new Error(`Font not registered: ${fontId}`);
    const supportedScripts = [...reg.scriptCoverage.entries()].filter(([, v]) => v.covered > 0).map(([script, v]) => ({
      script,
      name: script,
      coverage: v.covered / v.total
    }));
    return {
      fontId,
      family: reg.family,
      totalGlyphs: reg.info.glyphCount,
      coveredCodePoints: reg.codePoints.length,
      supportedScripts,
      colorSupport: reg.colorTables
    };
  }
  resolveFallback(primaryFamily, missingCps) {
    if (missingCps.length === 0) return null;
    for (const fam of this.fallback) {
      const candidates = this.byFamily.get(fam.toLowerCase()) ?? this.findByFamily(fam);
      let covered = 0;
      for (const cp of missingCps) if (candidates.some((c) => hasCodePoint(c.codePoints, cp))) covered++;
      if (covered === missingCps.length) return { family: fam, coveredBy: covered };
    }
    for (const reg of this.fonts.values()) {
      let covered = 0;
      for (const cp of missingCps) if (hasCodePoint(reg.codePoints, cp)) covered++;
      if (covered === missingCps.length) return { family: reg.family, coveredBy: covered };
    }
    return null;
  }
  async inspectFontFile(pathOrBuffer) {
    const reg = await this.register(pathOrBuffer);
    return this.buildInspectionReport(reg);
  }
  buildInspectionReport(reg) {
    const report = this.report(reg.id);
    return {
      ...report,
      supportedScripts: report.supportedScripts.map((s) => ({ ...s, name: s.script })),
      subfamily: reg.subfamily,
      postScriptName: reg.postScriptName,
      fullName: reg.fullName,
      format: reg.format,
      weight: reg.weight,
      italic: reg.italic,
      fixedPitch: reg.info.fixedPitch,
      unitsPerEm: reg.info.unitsPerEm,
      source: reg.source,
      tables: reg.info.tables.map((t) => t.tag)
    };
  }
};

// src/fonts/runtime-fonts.ts
var import_node_fs2 = require("node:fs");
var import_node_path2 = require("node:path");
var import_node_url = require("node:url");
var BUNDLED_FONTS = [
  {
    file: "NotoSansDevanagari-Regular.ttf",
    family: "Noto Sans Devanagari",
    weight: 400,
    style: "normal",
    // Devanagari + Vedic extensions + Devanagari Extended.
    unicodeRange: "U+0900-097F, U+1CD0-1CFF, U+A8E0-A8FF, U+20B9, U+A830-A839"
  },
  {
    file: "NotoSansDevanagari-Bold.ttf",
    family: "Noto Sans Devanagari",
    weight: 700,
    style: "normal",
    unicodeRange: "U+0900-097F, U+1CD0-1CFF, U+A8E0-A8FF, U+20B9, U+A830-A839"
  },
  {
    file: "NotoSans-Regular.ttf",
    family: "Noto Sans",
    weight: 400,
    style: "normal",
    unicodeRange: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+2000-206F, U+20AC, U+2122, U+2190-21BB"
  },
  {
    file: "NotoSans-Bold.ttf",
    family: "Noto Sans",
    weight: 700,
    style: "normal",
    unicodeRange: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+2000-206F, U+20AC, U+2122, U+2190-21BB"
  }
];
var DEVANAGARI_RE = /[\u0900-\u097F\u1CD0-\u1CFF\uA8E0-\uA8FF]/;
function fontsDir() {
  const here = typeof __dirname !== "undefined" ? __dirname : (0, import_node_path2.dirname)((0, import_node_url.fileURLToPath)(__filename));
  for (const cand of [
    (0, import_node_path2.join)(here, "..", "..", "fonts"),
    (0, import_node_path2.join)(here, "..", "fonts"),
    (0, import_node_path2.join)(here, "fonts")
  ]) {
    if ((0, import_node_fs2.existsSync)(cand)) return cand;
  }
  return (0, import_node_path2.join)(here, "..", "fonts");
}
var fontCache = /* @__PURE__ */ new Map();
function readBundledFont(file) {
  const cached = fontCache.get(file);
  if (cached) return cached;
  try {
    const buf = (0, import_node_fs2.readFileSync)((0, import_node_path2.join)(fontsDir(), file));
    fontCache.set(file, buf);
    return buf;
  } catch {
    return null;
  }
}
function buildFontInjectionCss(registered, opts = {}) {
  const parts = [];
  for (const f of registered) {
    const b64 = f.bytes.toString("base64");
    const format = f.format === "otf" ? "opentype" : "truetype";
    parts.push(
      `@font-face { font-family: "${f.family}"; src: url(data:font/${format};base64,${b64}) format("${format}"); font-weight: ${f.weight}; font-style: ${f.italic ? "italic" : "normal"}; }`
    );
  }
  if (opts.devanagariFallback !== false && !opts.skipFallback) {
    for (const bf of BUNDLED_FONTS) {
      const buf = readBundledFont(bf.file);
      if (!buf) continue;
      const b64 = buf.toString("base64");
      parts.push(
        `@font-face { font-family: "${bf.family}"; src: url(data:font/ttf;base64,${b64}) format("truetype"); font-weight: ${bf.weight}; font-style: ${bf.style}; unicode-range: ${bf.unicodeRange}; }`
      );
    }
  }
  return parts.join("\n");
}
function buildFallbackStackScript() {
  return `(function () {
  var FALLBACKS = 'Noto Sans Devanagari', LATIN = 'Noto Sans';
  function apply(node) {
    var cs = getComputedStyle(node);
    var stack = cs.fontFamily || '';
    if (stack.indexOf(FALLBACKS) !== -1) return;
    node.style.fontFamily = stack + ', ' + FALLBACKS + ', ' + LATIN;
  }
  function applyTree(root) {
    if (root.tagName === 'SCRIPT' || root.tagName === 'STYLE') return;
    apply(root);
    // Inserted subtrees (innerHTML of a fetched invoice) carry their own
    // descendants; alias those too, not just the root element.
    var els = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < els.length; i++) {
      if (els[i].tagName !== 'SCRIPT' && els[i].tagName !== 'STYLE') apply(els[i]);
    }
  }
  applyTree(document.body || document.documentElement);
  var mo = new MutationObserver(function (muts) {
    for (var m = 0; m < muts.length; m++) {
      for (var n = 0; n < muts[m].addedNodes.length; n++) {
        var node = muts[m].addedNodes[n];
        if (node.nodeType !== 1) continue;
        applyTree(node);
      }
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
})();`;
}
function needsDevanagariFallback(html) {
  return DEVANAGARI_RE.test(html);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BUNDLED_FONTS,
  FontManager,
  FontParseError,
  buildFallbackStackScript,
  buildFontInjectionCss,
  needsDevanagariFallback,
  parseFont,
  readBundledFont
});
