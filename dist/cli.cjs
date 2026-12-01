#!/usr/bin/env node
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/fonts/parser.ts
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
var NAME_IDS, Reader, FontParseError;
var init_parser = __esm({
  "src/fonts/parser.ts"() {
    "use strict";
    NAME_IDS = {
      family: 1,
      subfamily: 2,
      uniqueId: 3,
      fullName: 4,
      version: 5,
      postScriptName: 6,
      trademark: 7
    };
    Reader = class {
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
    FontParseError = class extends Error {
    };
  }
});

// src/unicode/script-data.ts
var SCRIPT_NAMES, SCRIPT_RANGES, SCRIPT_LIST;
var init_script_data = __esm({
  "src/unicode/script-data.ts"() {
    "use strict";
    SCRIPT_NAMES = Object.freeze({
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
    SCRIPT_RANGES = Object.freeze([65, 90, 71, 97, 122, 71, 170, 170, 71, 186, 186, 71, 192, 214, 71, 216, 246, 71, 248, 696, 71, 736, 740, 71, 746, 747, 12, 880, 883, 43, 885, 887, 43, 890, 893, 43, 895, 895, 43, 900, 900, 43, 902, 902, 43, 904, 906, 43, 908, 908, 43, 910, 929, 43, 931, 993, 43, 994, 1007, 24, 1008, 1023, 43, 1024, 1156, 28, 1159, 1327, 28, 1329, 1366, 4, 1369, 1418, 4, 1421, 1423, 4, 1425, 1479, 53, 1488, 1514, 53, 1519, 1524, 53, 1536, 1540, 3, 1542, 1547, 3, 1549, 1562, 3, 1564, 1566, 3, 1568, 1599, 3, 1601, 1610, 3, 1622, 1647, 3, 1649, 1756, 3, 1758, 1791, 3, 1792, 1805, 141, 1807, 1866, 141, 1869, 1871, 141, 1872, 1919, 3, 1920, 1969, 152, 1984, 2042, 102, 2045, 2047, 102, 2048, 2093, 128, 2096, 2110, 128, 2112, 2139, 82, 2142, 2142, 82, 2144, 2154, 141, 2160, 2190, 3, 2192, 2193, 3, 2199, 2273, 3, 2275, 2303, 3, 2304, 2384, 30, 2389, 2403, 30, 2406, 2431, 30, 2432, 2435, 10, 2437, 2444, 10, 2447, 2448, 10, 2451, 2472, 10, 2474, 2480, 10, 2482, 2482, 10, 2486, 2489, 10, 2492, 2500, 10, 2503, 2504, 10, 2507, 2510, 10, 2519, 2519, 10, 2524, 2525, 10, 2527, 2531, 10, 2534, 2558, 10, 2561, 2563, 46, 2565, 2570, 46, 2575, 2576, 46, 2579, 2600, 46, 2602, 2608, 46, 2610, 2611, 46, 2613, 2614, 46, 2616, 2617, 46, 2620, 2620, 46, 2622, 2626, 46, 2631, 2632, 46, 2635, 2637, 46, 2641, 2641, 46, 2649, 2652, 46, 2654, 2654, 46, 2662, 2678, 46, 2689, 2691, 44, 2693, 2701, 44, 2703, 2705, 44, 2707, 2728, 44, 2730, 2736, 44, 2738, 2739, 44, 2741, 2745, 44, 2748, 2757, 44, 2759, 2761, 44, 2763, 2765, 44, 2768, 2768, 44, 2784, 2787, 44, 2790, 2801, 44, 2809, 2815, 44, 2817, 2819, 117, 2821, 2828, 117, 2831, 2832, 117, 2835, 2856, 117, 2858, 2864, 117, 2866, 2867, 117, 2869, 2873, 117, 2876, 2884, 117, 2887, 2888, 117, 2891, 2893, 117, 2901, 2903, 117, 2908, 2909, 117, 2911, 2915, 117, 2918, 2935, 117, 2946, 2947, 148, 2949, 2954, 148, 2958, 2960, 148, 2962, 2965, 148, 2969, 2970, 148, 2972, 2972, 148, 2974, 2975, 148, 2979, 2980, 148, 2984, 2986, 148, 2990, 3001, 148, 3006, 3010, 148, 3014, 3016, 148, 3018, 3021, 148, 3024, 3024, 148, 3031, 3031, 148, 3046, 3066, 148, 3072, 3084, 151, 3086, 3088, 151, 3090, 3112, 151, 3114, 3129, 151, 3132, 3140, 151, 3142, 3144, 151, 3146, 3149, 151, 3157, 3158, 151, 3160, 3162, 151, 3165, 3165, 151, 3168, 3171, 151, 3174, 3183, 151, 3191, 3199, 151, 3200, 3212, 60, 3214, 3216, 60, 3218, 3240, 60, 3242, 3251, 60, 3253, 3257, 60, 3260, 3268, 60, 3270, 3272, 60, 3274, 3277, 60, 3285, 3286, 60, 3293, 3294, 60, 3296, 3299, 60, 3302, 3311, 60, 3313, 3315, 60, 3328, 3340, 81, 3342, 3344, 81, 3346, 3396, 81, 3398, 3400, 81, 3402, 3407, 81, 3412, 3427, 81, 3430, 3455, 81, 3457, 3459, 134, 3461, 3478, 134, 3482, 3505, 134, 3507, 3515, 134, 3517, 3517, 134, 3520, 3526, 134, 3530, 3530, 134, 3535, 3540, 134, 3542, 3542, 134, 3544, 3551, 134, 3558, 3567, 134, 3570, 3572, 134, 3585, 3642, 153, 3648, 3675, 153, 3713, 3714, 70, 3716, 3716, 70, 3718, 3722, 70, 3724, 3747, 70, 3749, 3749, 70, 3751, 3773, 70, 3776, 3780, 70, 3782, 3782, 70, 3784, 3790, 70, 3792, 3801, 70, 3804, 3807, 70, 3840, 3911, 154, 3913, 3948, 154, 3953, 3991, 154, 3993, 4028, 154, 4030, 4044, 154, 4046, 4052, 154, 4057, 4058, 154, 4096, 4255, 96, 4256, 4293, 39, 4295, 4295, 39, 4301, 4301, 39, 4304, 4346, 39, 4348, 4351, 39, 4352, 4607, 49, 4608, 4680, 37, 4682, 4685, 37, 4688, 4694, 37, 4696, 4696, 37, 4698, 4701, 37, 4704, 4744, 37, 4746, 4749, 37, 4752, 4784, 37, 4786, 4789, 37, 4792, 4798, 37, 4800, 4800, 37, 4802, 4805, 37, 4808, 4822, 37, 4824, 4880, 37, 4882, 4885, 37, 4888, 4954, 37, 4957, 4988, 37, 4992, 5017, 37, 5024, 5109, 22, 5112, 5117, 22, 5120, 5759, 17, 5760, 5788, 105, 5792, 5866, 127, 5870, 5880, 127, 5888, 5909, 142, 5919, 5919, 142, 5920, 5940, 51, 5952, 5971, 16, 5984, 5996, 143, 5998, 6e3, 143, 6002, 6003, 143, 6016, 6109, 66, 6112, 6121, 66, 6128, 6137, 66, 6144, 6145, 93, 6148, 6148, 93, 6150, 6169, 93, 6176, 6264, 93, 6272, 6314, 93, 6320, 6389, 17, 6400, 6430, 73, 6432, 6443, 73, 6448, 6459, 73, 6464, 6464, 73, 6468, 6479, 73, 6480, 6509, 144, 6512, 6516, 144, 6528, 6571, 100, 6576, 6601, 100, 6608, 6618, 100, 6622, 6623, 100, 6624, 6655, 66, 6656, 6683, 15, 6686, 6687, 15, 6688, 6750, 145, 6752, 6780, 145, 6783, 6793, 145, 6800, 6809, 145, 6816, 6829, 145, 6912, 6988, 6, 6990, 7039, 6, 7040, 7103, 138, 7104, 7155, 9, 7164, 7167, 9, 7168, 7223, 72, 7227, 7241, 72, 7245, 7247, 72, 7248, 7295, 106, 7296, 7306, 28, 7312, 7354, 39, 7357, 7359, 39, 7360, 7367, 138, 7424, 7461, 71, 7462, 7466, 43, 7467, 7467, 28, 7468, 7516, 71, 7517, 7521, 43, 7522, 7525, 71, 7526, 7530, 43, 7531, 7543, 71, 7544, 7544, 28, 7545, 7614, 71, 7615, 7615, 43, 7680, 7935, 71, 7936, 7957, 43, 7960, 7965, 43, 7968, 8005, 43, 8008, 8013, 43, 8016, 8023, 43, 8025, 8025, 43, 8027, 8027, 43, 8029, 8029, 43, 8031, 8061, 43, 8064, 8116, 43, 8118, 8132, 43, 8134, 8147, 43, 8150, 8155, 43, 8157, 8175, 43, 8178, 8180, 43, 8182, 8190, 43, 8305, 8305, 71, 8319, 8319, 71, 8336, 8348, 71, 8486, 8486, 43, 8490, 8491, 71, 8498, 8498, 71, 8526, 8526, 71, 8544, 8584, 71, 10240, 10495, 14, 11264, 11359, 40, 11360, 11391, 71, 11392, 11507, 24, 11513, 11519, 24, 11520, 11557, 39, 11559, 11559, 39, 11565, 11565, 39, 11568, 11623, 155, 11631, 11632, 155, 11647, 11647, 155, 11648, 11670, 37, 11680, 11686, 37, 11688, 11694, 37, 11696, 11702, 37, 11704, 11710, 37, 11712, 11718, 37, 11720, 11726, 37, 11728, 11734, 37, 11736, 11742, 37, 11744, 11775, 28, 11904, 11929, 48, 11931, 12019, 48, 12032, 12245, 48, 12293, 12293, 48, 12295, 12295, 48, 12321, 12329, 48, 12334, 12335, 49, 12344, 12347, 48, 12353, 12438, 54, 12445, 12447, 54, 12449, 12538, 61, 12541, 12543, 61, 12549, 12591, 12, 12593, 12686, 49, 12704, 12735, 12, 12784, 12799, 61, 12800, 12830, 49, 12896, 12926, 49, 13008, 13054, 61, 13056, 13143, 61, 13312, 19903, 48, 19968, 40959, 48, 40960, 42124, 166, 42128, 42182, 166, 42192, 42239, 76, 42240, 42539, 161, 42560, 42655, 28, 42656, 42743, 7, 42786, 42887, 71, 42891, 42957, 71, 42960, 42961, 71, 42963, 42963, 71, 42965, 42972, 71, 42994, 43007, 71, 43008, 43052, 140, 43072, 43127, 123, 43136, 43205, 129, 43214, 43225, 129, 43232, 43263, 30, 43264, 43309, 63, 43311, 43311, 63, 43312, 43347, 126, 43359, 43359, 126, 43360, 43388, 49, 43392, 43469, 58, 43472, 43481, 58, 43486, 43487, 58, 43488, 43518, 96, 43520, 43574, 21, 43584, 43597, 21, 43600, 43609, 21, 43612, 43615, 21, 43616, 43647, 96, 43648, 43714, 146, 43739, 43743, 146, 43744, 43766, 87, 43777, 43782, 37, 43785, 43790, 37, 43793, 43798, 37, 43808, 43814, 37, 43816, 43822, 37, 43824, 43866, 71, 43868, 43876, 71, 43877, 43877, 43, 43878, 43881, 71, 43888, 43967, 22, 43968, 44013, 87, 44016, 44025, 87, 44032, 55203, 49, 55216, 55238, 49, 55243, 55291, 49, 63744, 64109, 48, 64112, 64217, 48, 64256, 64262, 71, 64275, 64279, 4, 64285, 64310, 53, 64312, 64316, 53, 64318, 64318, 53, 64320, 64321, 53, 64323, 64324, 53, 64326, 64335, 53, 64336, 64450, 3, 64467, 64829, 3, 64832, 64911, 3, 64914, 64967, 3, 64975, 64975, 3, 65008, 65023, 3, 65070, 65071, 28, 65136, 65140, 3, 65142, 65276, 3, 65313, 65338, 71, 65345, 65370, 71, 65382, 65391, 61, 65393, 65437, 61, 65440, 65470, 49, 65474, 65479, 49, 65482, 65487, 49, 65490, 65495, 49, 65498, 65500, 49, 65536, 65547, 75, 65549, 65574, 75, 65576, 65594, 75, 65596, 65597, 75, 65599, 65613, 75, 65616, 65629, 75, 65664, 65786, 75, 65856, 65934, 43, 65952, 65952, 43, 66176, 66204, 77, 66208, 66256, 18, 66304, 66339, 109, 66349, 66351, 109, 66352, 66378, 41, 66384, 66426, 111, 66432, 66461, 160, 66463, 66463, 160, 66464, 66499, 112, 66504, 66517, 112, 66560, 66639, 29, 66640, 66687, 131, 66688, 66717, 119, 66720, 66729, 119, 66736, 66771, 118, 66776, 66811, 118, 66816, 66855, 35, 66864, 66915, 19, 66927, 66927, 19, 66928, 66938, 162, 66940, 66954, 162, 66956, 66962, 162, 66964, 66965, 162, 66967, 66977, 162, 66979, 66993, 162, 66995, 67001, 162, 67003, 67004, 162, 67008, 67059, 157, 67072, 67382, 74, 67392, 67413, 74, 67424, 67431, 74, 67456, 67461, 71, 67463, 67504, 71, 67506, 67514, 71, 67584, 67589, 26, 67592, 67592, 26, 67594, 67637, 26, 67639, 67640, 26, 67644, 67644, 26, 67647, 67647, 26, 67648, 67669, 55, 67671, 67679, 55, 67680, 67711, 121, 67712, 67742, 97, 67751, 67759, 97, 67808, 67826, 52, 67828, 67829, 52, 67835, 67839, 52, 67840, 67867, 124, 67871, 67871, 124, 67872, 67897, 78, 67903, 67903, 78, 67968, 67999, 90, 68e3, 68023, 89, 68028, 68047, 89, 68050, 68095, 89, 68096, 68099, 64, 68101, 68102, 64, 68108, 68115, 64, 68117, 68119, 64, 68121, 68149, 64, 68152, 68154, 64, 68159, 68168, 64, 68176, 68184, 64, 68192, 68223, 114, 68224, 68255, 110, 68288, 68326, 83, 68331, 68342, 83, 68352, 68405, 5, 68409, 68415, 5, 68416, 68437, 57, 68440, 68447, 57, 68448, 68466, 56, 68472, 68479, 56, 68480, 68497, 125, 68505, 68508, 125, 68521, 68527, 125, 68608, 68680, 115, 68736, 68786, 108, 68800, 68850, 108, 68858, 68863, 108, 68864, 68903, 50, 68912, 68921, 50, 68928, 68965, 38, 68969, 68997, 38, 69006, 69007, 38, 69216, 69246, 3, 69248, 69289, 165, 69291, 69293, 165, 69296, 69297, 165, 69314, 69316, 3, 69372, 69375, 3, 69376, 69415, 113, 69424, 69465, 135, 69488, 69513, 116, 69552, 69579, 23, 69600, 69622, 36, 69632, 69709, 13, 69714, 69749, 13, 69759, 69759, 13, 69760, 69826, 59, 69837, 69837, 59, 69840, 69864, 136, 69872, 69881, 136, 69888, 69940, 20, 69942, 69959, 20, 69968, 70006, 79, 70016, 70111, 130, 70113, 70132, 134, 70144, 70161, 67, 70163, 70209, 67, 70272, 70278, 95, 70280, 70280, 95, 70282, 70285, 95, 70287, 70301, 95, 70303, 70313, 95, 70320, 70378, 68, 70384, 70393, 68, 70400, 70403, 42, 70405, 70412, 42, 70415, 70416, 42, 70419, 70440, 42, 70442, 70448, 42, 70450, 70451, 42, 70453, 70457, 42, 70460, 70468, 42, 70471, 70472, 42, 70475, 70477, 42, 70480, 70480, 42, 70487, 70487, 42, 70493, 70499, 42, 70502, 70508, 42, 70512, 70516, 42, 70528, 70537, 159, 70539, 70539, 159, 70542, 70542, 159, 70544, 70581, 159, 70583, 70592, 159, 70594, 70594, 159, 70597, 70597, 159, 70599, 70602, 159, 70604, 70613, 159, 70615, 70616, 159, 70625, 70626, 159, 70656, 70747, 101, 70749, 70753, 101, 70784, 70855, 156, 70864, 70873, 156, 71040, 71093, 132, 71096, 71133, 132, 71168, 71236, 92, 71248, 71257, 92, 71264, 71276, 93, 71296, 71353, 147, 71360, 71369, 147, 71376, 71395, 96, 71424, 71450, 1, 71453, 71467, 1, 71472, 71494, 1, 71680, 71739, 32, 71840, 71922, 164, 71935, 71935, 164, 71936, 71942, 31, 71945, 71945, 31, 71948, 71955, 31, 71957, 71958, 31, 71960, 71989, 31, 71991, 71992, 31, 71995, 72006, 31, 72016, 72025, 31, 72096, 72103, 99, 72106, 72151, 99, 72154, 72164, 99, 72192, 72263, 167, 72272, 72354, 137, 72368, 72383, 17, 72384, 72440, 122, 72448, 72457, 30, 72640, 72673, 139, 72688, 72697, 139, 72704, 72712, 11, 72714, 72758, 11, 72760, 72773, 11, 72784, 72812, 11, 72816, 72847, 84, 72850, 72871, 84, 72873, 72886, 84, 72960, 72966, 85, 72968, 72969, 85, 72971, 73014, 85, 73018, 73018, 85, 73020, 73021, 85, 73023, 73031, 85, 73040, 73049, 85, 73056, 73061, 45, 73063, 73064, 45, 73066, 73102, 45, 73104, 73105, 45, 73107, 73112, 45, 73120, 73129, 45, 73440, 73464, 80, 73472, 73488, 62, 73490, 73530, 62, 73534, 73562, 62, 73648, 73648, 76, 73664, 73713, 148, 73727, 73727, 148, 73728, 74649, 25, 74752, 74862, 25, 74864, 74868, 25, 74880, 75075, 25, 77712, 77810, 27, 77824, 78933, 34, 78944, 82938, 34, 82944, 83526, 2, 90368, 90425, 47, 92160, 92728, 7, 92736, 92766, 94, 92768, 92777, 94, 92782, 92783, 94, 92784, 92862, 149, 92864, 92873, 149, 92880, 92909, 8, 92912, 92917, 8, 92928, 92997, 120, 93008, 93017, 120, 93019, 93025, 120, 93027, 93047, 120, 93053, 93071, 120, 93504, 93561, 69, 93760, 93850, 86, 93952, 94026, 91, 94031, 94087, 91, 94095, 94111, 91, 94176, 94176, 150, 94177, 94177, 103, 94178, 94179, 48, 94180, 94180, 65, 94192, 94193, 48, 94208, 100343, 150, 100352, 101119, 150, 101120, 101589, 65, 101631, 101631, 65, 101632, 101640, 150, 110576, 110579, 61, 110581, 110587, 61, 110589, 110590, 61, 110592, 110592, 61, 110593, 110879, 54, 110880, 110882, 61, 110898, 110898, 54, 110928, 110930, 54, 110933, 110933, 61, 110948, 110951, 61, 110960, 111355, 103, 113664, 113770, 33, 113776, 113788, 33, 113792, 113800, 33, 113808, 113817, 33, 113820, 113823, 33, 119296, 119365, 43, 120832, 121483, 133, 121499, 121503, 133, 121505, 121519, 133, 122624, 122654, 71, 122661, 122666, 71, 122880, 122886, 40, 122888, 122904, 40, 122907, 122913, 40, 122915, 122916, 40, 122918, 122922, 40, 122928, 122989, 28, 123023, 123023, 28, 123136, 123180, 104, 123184, 123197, 104, 123200, 123209, 104, 123214, 123215, 104, 123536, 123566, 158, 123584, 123641, 163, 123647, 123647, 163, 124112, 124153, 98, 124368, 124410, 107, 124415, 124415, 107, 124896, 124902, 37, 124904, 124907, 37, 124909, 124910, 37, 124912, 124926, 37, 124928, 125124, 88, 125127, 125142, 88, 125184, 125259, 0, 125264, 125273, 0, 125278, 125279, 0, 126464, 126467, 3, 126469, 126495, 3, 126497, 126498, 3, 126500, 126500, 3, 126503, 126503, 3, 126505, 126514, 3, 126516, 126519, 3, 126521, 126521, 3, 126523, 126523, 3, 126530, 126530, 3, 126535, 126535, 3, 126537, 126537, 3, 126539, 126539, 3, 126541, 126543, 3, 126545, 126546, 3, 126548, 126548, 3, 126551, 126551, 3, 126553, 126553, 3, 126555, 126555, 3, 126557, 126557, 3, 126559, 126559, 3, 126561, 126562, 3, 126564, 126564, 3, 126567, 126570, 3, 126572, 126578, 3, 126580, 126583, 3, 126585, 126588, 3, 126590, 126590, 3, 126592, 126601, 3, 126603, 126619, 3, 126625, 126627, 3, 126629, 126633, 3, 126635, 126651, 3, 126704, 126705, 3, 127488, 127488, 54, 131072, 173791, 48, 173824, 177977, 48, 177984, 178205, 48, 178208, 183969, 48, 183984, 191456, 48, 191472, 192093, 48, 194560, 195101, 48, 196608, 201546, 48, 201552, 205743, 48]);
    SCRIPT_LIST = Object.freeze(["Adlam", "Ahom", "Anatolian_Hieroglyphs", "Arabic", "Armenian", "Avestan", "Balinese", "Bamum", "Bassa_Vah", "Batak", "Bengali", "Bhaiksuki", "Bopomofo", "Brahmi", "Braille", "Buginese", "Buhid", "Canadian_Aboriginal", "Carian", "Caucasian_Albanian", "Chakma", "Cham", "Cherokee", "Chorasmian", "Coptic", "Cuneiform", "Cypriot", "Cypro_Minoan", "Cyrillic", "Deseret", "Devanagari", "Dives_Akuru", "Dogra", "Duployan", "Egyptian_Hieroglyphs", "Elbasan", "Elymaic", "Ethiopic", "Garay", "Georgian", "Glagolitic", "Gothic", "Grantha", "Greek", "Gujarati", "Gunjala_Gondi", "Gurmukhi", "Gurung_Khema", "Han", "Hangul", "Hanifi_Rohingya", "Hanunoo", "Hatran", "Hebrew", "Hiragana", "Imperial_Aramaic", "Inscriptional_Pahlavi", "Inscriptional_Parthian", "Javanese", "Kaithi", "Kannada", "Katakana", "Kawi", "Kayah_Li", "Kharoshthi", "Khitan_Small_Script", "Khmer", "Khojki", "Khudawadi", "Kirat_Rai", "Lao", "Latin", "Lepcha", "Limbu", "Linear_A", "Linear_B", "Lisu", "Lycian", "Lydian", "Mahajani", "Makasar", "Malayalam", "Mandaic", "Manichaean", "Marchen", "Masaram_Gondi", "Medefaidrin", "Meetei_Mayek", "Mende_Kikakui", "Meroitic_Cursive", "Meroitic_Hieroglyphs", "Miao", "Modi", "Mongolian", "Mro", "Multani", "Myanmar", "Nabataean", "Nag_Mundari", "Nandinagari", "New_Tai_Lue", "Newa", "Nko", "Nushu", "Nyiakeng_Puachue_Hmong", "Ogham", "Ol_Chiki", "Ol_Onal", "Old_Hungarian", "Old_Italic", "Old_North_Arabian", "Old_Permic", "Old_Persian", "Old_Sogdian", "Old_South_Arabian", "Old_Turkic", "Old_Uyghur", "Oriya", "Osage", "Osmanya", "Pahawh_Hmong", "Palmyrene", "Pau_Cin_Hau", "Phags_Pa", "Phoenician", "Psalter_Pahlavi", "Rejang", "Runic", "Samaritan", "Saurashtra", "Sharada", "Shavian", "Siddham", "SignWriting", "Sinhala", "Sogdian", "Sora_Sompeng", "Soyombo", "Sundanese", "Sunuwar", "Syloti_Nagri", "Syriac", "Tagalog", "Tagbanwa", "Tai_Le", "Tai_Tham", "Tai_Viet", "Takri", "Tamil", "Tangsa", "Tangut", "Telugu", "Thaana", "Thai", "Tibetan", "Tifinagh", "Tirhuta", "Todhri", "Toto", "Tulu_Tigalari", "Ugaritic", "Vai", "Vithkuqi", "Wancho", "Warang_Citi", "Yezidi", "Yi", "Zanabazar_Square"]);
  }
});

// src/unicode/scripts.ts
function isRtlScript(script) {
  return RTL_SCRIPTS.has(script);
}
function detectScript(cp) {
  if (cp < 0 || cp > 1114111) return "Unknown";
  if (cp >= 65 && cp <= 90) return "Latin";
  if (cp >= 97 && cp <= 122) return "Latin";
  if (cp >= 48 && cp <= 57) return "Common";
  const t = SCRIPT_RANGES;
  let lo = 0;
  let hi = t.length / 3 - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const base = mid * 3;
    if (cp < t[base]) hi = mid - 1;
    else if (cp > t[base + 1]) lo = mid + 1;
    else return SCRIPT_LIST[t[base + 2]];
  }
  if (cp >= 768 && cp <= 879 || // combining diacritical marks
  cp >= 6832 && cp <= 6911 || cp >= 7616 && cp <= 7679 || cp >= 8400 && cp <= 8447 || cp >= 65024 && cp <= 65039 || // variation selectors
  cp >= 65056 && cp <= 65071 || cp >= 8204 && cp <= 8205) {
    return "Inherited";
  }
  return "Common";
}
function splitIntoScriptRuns(text) {
  const cps = [...text].map((ch) => ch.codePointAt(0));
  const n = cps.length;
  if (n === 0) return [];
  const raw = new Array(n);
  for (let i = 0; i < n; i++) raw[i] = detectScript(cps[i]);
  const resolved = raw.slice();
  for (let i = 0; i < n; i++) {
    if (raw[i] !== "Common" && raw[i] !== "Inherited") continue;
    let before;
    for (let j = i - 1; j >= 0; j--) {
      if (raw[j] !== "Common" && raw[j] !== "Inherited" && raw[j] !== "Unknown") {
        before = raw[j];
        break;
      }
    }
    let after;
    for (let j = i + 1; j < n; j++) {
      if (raw[j] !== "Common" && raw[j] !== "Inherited" && raw[j] !== "Unknown") {
        after = raw[j];
        break;
      }
    }
    if (before && before === after) resolved[i] = before;
    else if (before && !after) resolved[i] = before;
    else if (!before && after) resolved[i] = after;
  }
  const runs = [];
  let start = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || resolved[i] !== resolved[start]) {
      const script = resolved[start];
      runs.push({
        script,
        start,
        end: i,
        direction: isRtlScript(script) ? "rtl" : "ltr"
      });
      start = i;
    }
  }
  return runs;
}
function detectScripts(text) {
  const map = /* @__PURE__ */ new Map();
  for (const ch of text) {
    const s = detectScript(ch.codePointAt(0));
    map.set(s, (map.get(s) ?? 0) + 1);
  }
  return map;
}
var RTL_SCRIPTS;
var init_scripts = __esm({
  "src/unicode/scripts.ts"() {
    "use strict";
    init_script_data();
    RTL_SCRIPTS = new Set(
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
  }
});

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
var import_node_crypto, import_promises, import_node_fs, import_node_path, SCRIPT_SAMPLES, FontManager;
var init_manager = __esm({
  "src/fonts/manager.ts"() {
    "use strict";
    import_node_crypto = require("node:crypto");
    import_promises = require("node:fs/promises");
    import_node_fs = require("node:fs");
    import_node_path = require("node:path");
    init_parser();
    init_scripts();
    init_parser();
    SCRIPT_SAMPLES = [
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
    FontManager = class {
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
  }
});

// src/fonts/runtime-fonts.ts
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
var import_node_fs2, import_node_path2, import_node_url, BUNDLED_FONTS, DEVANAGARI_RE, fontCache;
var init_runtime_fonts = __esm({
  "src/fonts/runtime-fonts.ts"() {
    "use strict";
    import_node_fs2 = require("node:fs");
    import_node_path2 = require("node:path");
    import_node_url = require("node:url");
    BUNDLED_FONTS = [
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
    DEVANAGARI_RE = /[\u0900-\u097F\u1CD0-\u1CFF\uA8E0-\uA8FF]/;
    fontCache = /* @__PURE__ */ new Map();
  }
});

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
var init_fonts = __esm({
  "src/fonts/index.ts"() {
    "use strict";
    init_manager();
    init_parser();
    init_runtime_fonts();
  }
});

// src/engine/page-pool.ts
var PagePool;
var init_page_pool = __esm({
  "src/engine/page-pool.ts"() {
    "use strict";
    PagePool = class {
      constructor(host) {
        this.host = host;
      }
      pages = /* @__PURE__ */ new Map();
      /**
       * Get (or create) the live page for a document key. When the browser has
       * been relaunched since the page was created, the page is recreated and
       * its origin (last URL or HTML) replayed so the session continues.
       */
      async acquire(key) {
        await this.host.ensureBrowser();
        const existing = this.pages.get(key);
        if (existing && existing.epoch === this.host.epoch) {
          return { live: existing, recovered: false };
        }
        const recovered = existing !== void 0;
        const context = await this.host.newDocumentContext();
        const page = await context.newPage();
        const live = { page, context, epoch: this.host.epoch, origin: existing?.origin ?? null };
        if (recovered && live.origin) {
          try {
            if (live.origin.kind === "url") {
              await page.goto(live.origin.url, {
                waitUntil: live.origin.waitUntil ?? "load"
              });
            } else {
              await page.setContent(live.origin.html, { waitUntil: "load" });
            }
          } catch {
          }
        }
        this.pages.set(key, live);
        return { live, recovered };
      }
      /**
       * Look up the live page for a document without creating one.
       * Returns null when the document has no page yet.
       */
      peek(key) {
        const live = this.pages.get(key);
        return live ?? null;
      }
      /** Remember the origin for crash replay. */
      setOrigin(key, origin) {
        const live = this.pages.get(key);
        if (live) live.origin = origin;
      }
      /** Drop and close a document's page (document close). */
      async release(key) {
        const live = this.pages.get(key);
        if (!live) return;
        this.pages.delete(key);
        try {
          await live.page.close();
        } catch {
        }
        try {
          await live.context.close();
        } catch {
        }
      }
      /** Close every pooled page (engine close). */
      async releaseAll() {
        const keys = [...this.pages.keys()];
        for (const k of keys) await this.release(k);
      }
    };
  }
});

// src/security.ts
function resolveSecurity(opts = {}) {
  return {
    allowFileAccess: opts.allowFileAccess ?? DEFAULT_SECURITY.allowFileAccess,
    fileAccessRoot: opts.fileAccessRoot ? (0, import_node_path3.resolve)(opts.fileAccessRoot) : null,
    allowedSchemes: opts.allowedSchemes ?? DEFAULT_SECURITY.allowedSchemes,
    allowedHosts: opts.allowedHosts && opts.allowedHosts.length > 0 ? opts.allowedHosts : null,
    blockedHosts: opts.blockedHosts ?? [],
    blockPrivateNetwork: opts.blockPrivateNetwork ?? DEFAULT_SECURITY.blockPrivateNetwork,
    maxPages: opts.maxPages ?? DEFAULT_SECURITY.maxPages,
    maxInputBytes: opts.maxInputBytes ?? DEFAULT_SECURITY.maxInputBytes,
    timeoutMs: opts.timeoutMs ?? DEFAULT_SECURITY.timeoutMs,
    maxConcurrency: opts.maxConcurrency ?? DEFAULT_SECURITY.maxConcurrency
  };
}
function isPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "0.0.0.0" || h === "::" || h === "::1") return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    if (a === 10 || a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 0) return true;
  }
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true;
  return false;
}
function checkUrl(url, sec, purpose = "load") {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new SecurityError(`Invalid URL: ${url}`, "ONEX_INVALID_URL");
  }
  if (parsed.protocol === "file:") {
    if (!sec.allowFileAccess) {
      throw new SecurityError(
        `file:// access is disabled (set allowFileAccess to enable it)`,
        "ONEX_FILE_ACCESS_DISABLED"
      );
    }
    if (sec.fileAccessRoot) {
      const p = (0, import_node_url2.fileURLToPath)(parsed);
      const root = (0, import_node_path3.resolve)(sec.fileAccessRoot);
      if (!p.startsWith(root + "/") && p !== root) {
        throw new SecurityError(
          `File access outside allowed root: ${p} (root: ${root})`,
          "ONEX_PATH_TRAVERSAL"
        );
      }
    }
    return parsed;
  }
  if (!sec.allowedSchemes.includes(parsed.protocol)) {
    throw new SecurityError(
      `Scheme ${parsed.protocol} not allowed for ${purpose} (allowed: ${sec.allowedSchemes.join(", ")})`,
      "ONEX_SCHEME_BLOCKED"
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (sec.blockedHosts.includes(host)) {
    throw new SecurityError(`Host ${host} is blocked`, "ONEX_HOST_BLOCKED");
  }
  if (sec.allowedHosts && !sec.allowedHosts.includes(host)) {
    throw new SecurityError(`Host ${host} is not in the allowlist`, "ONEX_HOST_NOT_ALLOWED");
  }
  if (sec.blockPrivateNetwork && isPrivateHost(host)) {
    throw new SecurityError(
      `Private network host ${host} is blocked (SSRF protection)`,
      "ONEX_PRIVATE_NETWORK"
    );
  }
  return parsed;
}
function checkFilePath(path, sec, ...roots) {
  const abs = (0, import_node_path3.resolve)(path);
  if (sec.allowFileAccess && (!sec.fileAccessRoot || abs.startsWith((0, import_node_path3.resolve)(sec.fileAccessRoot)))) {
    return abs;
  }
  for (const root of roots) {
    const r = (0, import_node_path3.resolve)(root);
    if (abs === r || abs.startsWith(r + "/")) return abs;
  }
  throw new SecurityError(
    `File access denied: ${abs} (not within trusted roots and file access is disabled)`,
    "ONEX_PATH_TRAVERSAL"
  );
}
function checkInputSize(bytes, sec) {
  if (bytes > sec.maxInputBytes) {
    throw new SecurityError(
      `Input too large: ${bytes} bytes (limit ${sec.maxInputBytes})`,
      "ONEX_INPUT_TOO_LARGE"
    );
  }
}
var import_node_path3, import_node_url2, DEFAULT_SECURITY, SecurityError;
var init_security = __esm({
  "src/security.ts"() {
    "use strict";
    import_node_path3 = require("node:path");
    import_node_url2 = require("node:url");
    DEFAULT_SECURITY = Object.freeze({
      allowFileAccess: false,
      fileAccessRoot: null,
      allowedSchemes: ["https:", "http:"],
      allowedHosts: null,
      blockedHosts: [],
      blockPrivateNetwork: true,
      maxPages: 1e3,
      maxInputBytes: 10 * 1024 * 1024,
      timeoutMs: 3e4,
      maxConcurrency: 4
    });
    SecurityError = class extends Error {
      code;
      constructor(message, code = "ONEX_SECURITY") {
        super(message);
        this.name = "SecurityError";
        this.code = code;
      }
    };
  }
});

// src/pdf/objects.ts
function ref(num, gen = 0) {
  return { kind: "ref", num, gen };
}
function name(n) {
  return { kind: "name", name: n };
}
function str(s) {
  return { kind: "string", raw: Buffer.from(s, "latin1") };
}
function strUtf16(s) {
  const b = Buffer.alloc(2 + s.length * 2);
  b.writeUInt16BE(65279, 0);
  for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2);
  return { kind: "string", raw: b };
}
function textString(s) {
  if (/^[\x00-\xff]*$/.test(s)) return str(s);
  return strUtf16(s);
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
var init_objects = __esm({
  "src/pdf/objects.ts"() {
    "use strict";
  }
});

// src/pdf/parser.ts
function isWs(c) {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 0 || c === 12;
}
function isDelim(c) {
  return c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
}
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
var import_node_zlib, PdfFormatError, Lexer, INT_RE, REAL_RE;
var init_parser2 = __esm({
  "src/pdf/parser.ts"() {
    "use strict";
    import_node_zlib = require("node:zlib");
    init_objects();
    PdfFormatError = class extends Error {
    };
    Lexer = class {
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
    INT_RE = /^[-+]?\d+$/;
    REAL_RE = /^[-+]?(\d+\.\d*|\.\d+|\d+)$/;
  }
});

// src/pdf/writer.ts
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
var import_node_zlib2, OBJSTM_MAX, RECOMPRESSIBLE_FILTERS;
var init_writer = __esm({
  "src/pdf/writer.ts"() {
    "use strict";
    import_node_zlib2 = require("node:zlib");
    init_objects();
    init_parser2();
    OBJSTM_MAX = 100;
    RECOMPRESSIBLE_FILTERS = /* @__PURE__ */ new Set(["FlateDecode", "ASCIIHexDecode", "ASCII85Decode"]);
  }
});

// src/optimize/index.ts
var optimize_exports = {};
__export(optimize_exports, {
  optimizePdf: () => optimizePdf
});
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
    const h = (0, import_node_crypto2.createHash)("sha256");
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
var import_node_crypto2, zlibLevels;
var init_optimize = __esm({
  "src/optimize/index.ts"() {
    "use strict";
    import_node_crypto2 = require("node:crypto");
    init_objects();
    init_parser2();
    init_writer();
    zlibLevels = {
      none: 6,
      fast: 6,
      balanced: 6,
      maximum: 9
    };
  }
});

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
var init_inspect = __esm({
  "src/inspect/index.ts"() {
    "use strict";
    init_objects();
    init_parser2();
  }
});

// src/unicode/emoji-data.ts
var EMOJI_HAS_EMOJI, EMOJI_PRESENTATION, EMOJI_MODIFIER, EMOJI_MODIFIER_BASE, EMOJI_COMPONENT, EMOJI_EXTPICT, GB_CR, GB_LF, GB_CONTROL, GB_EXTEND, GB_ZWJ, GB_RI, GB_PREPEND, GB_SPACINGMARK, GB_L, GB_V, GB_T, GB_LV, GB_LVT, GB_EXTPICT;
var init_emoji_data = __esm({
  "src/unicode/emoji-data.ts"() {
    "use strict";
    EMOJI_HAS_EMOJI = Object.freeze([35, 35, 42, 42, 48, 57, 169, 169, 174, 174, 8252, 8252, 8265, 8265, 8482, 8482, 8505, 8505, 8596, 8601, 8617, 8618, 8986, 8987, 9e3, 9e3, 9167, 9167, 9193, 9203, 9208, 9210, 9410, 9410, 9642, 9643, 9654, 9654, 9664, 9664, 9723, 9726, 9728, 9732, 9742, 9742, 9745, 9745, 9748, 9749, 9752, 9752, 9757, 9757, 9760, 9760, 9762, 9763, 9766, 9766, 9770, 9770, 9774, 9775, 9784, 9786, 9792, 9792, 9794, 9794, 9800, 9811, 9823, 9824, 9827, 9827, 9829, 9830, 9832, 9832, 9851, 9851, 9854, 9855, 9874, 9879, 9881, 9881, 9883, 9884, 9888, 9889, 9895, 9895, 9898, 9899, 9904, 9905, 9917, 9918, 9924, 9925, 9928, 9928, 9934, 9935, 9937, 9937, 9939, 9940, 9961, 9962, 9968, 9973, 9975, 9978, 9981, 9981, 9986, 9986, 9989, 9989, 9992, 9997, 9999, 9999, 10002, 10002, 10004, 10004, 10006, 10006, 10013, 10013, 10017, 10017, 10024, 10024, 10035, 10036, 10052, 10052, 10055, 10055, 10060, 10060, 10062, 10062, 10067, 10069, 10071, 10071, 10083, 10084, 10133, 10135, 10145, 10145, 10160, 10160, 10175, 10175, 10548, 10549, 11013, 11015, 11035, 11036, 11088, 11088, 11093, 11093, 12336, 12336, 12349, 12349, 12951, 12951, 12953, 12953, 126980, 126980, 127183, 127183, 127344, 127345, 127358, 127359, 127374, 127374, 127377, 127386, 127462, 127487, 127489, 127490, 127514, 127514, 127535, 127535, 127538, 127546, 127568, 127569, 127744, 127777, 127780, 127891, 127894, 127895, 127897, 127899, 127902, 127984, 127987, 127989, 127991, 128253, 128255, 128317, 128329, 128334, 128336, 128359, 128367, 128368, 128371, 128378, 128391, 128391, 128394, 128397, 128400, 128400, 128405, 128406, 128420, 128421, 128424, 128424, 128433, 128434, 128444, 128444, 128450, 128452, 128465, 128467, 128476, 128478, 128481, 128481, 128483, 128483, 128488, 128488, 128495, 128495, 128499, 128499, 128506, 128591, 128640, 128709, 128715, 128722, 128725, 128727, 128732, 128741, 128745, 128745, 128747, 128748, 128752, 128752, 128755, 128764, 128992, 129003, 129008, 129008, 129292, 129338, 129340, 129349, 129351, 129535, 129648, 129660, 129664, 129673, 129679, 129734, 129742, 129756, 129759, 129769, 129776, 129784]);
    EMOJI_PRESENTATION = Object.freeze([8986, 8987, 9193, 9196, 9200, 9200, 9203, 9203, 9725, 9726, 9748, 9749, 9800, 9811, 9855, 9855, 9875, 9875, 9889, 9889, 9898, 9899, 9917, 9918, 9924, 9925, 9934, 9934, 9940, 9940, 9962, 9962, 9970, 9971, 9973, 9973, 9978, 9978, 9981, 9981, 9989, 9989, 9994, 9995, 10024, 10024, 10060, 10060, 10062, 10062, 10067, 10069, 10071, 10071, 10133, 10135, 10160, 10160, 10175, 10175, 11035, 11036, 11088, 11088, 11093, 11093, 126980, 126980, 127183, 127183, 127374, 127374, 127377, 127386, 127462, 127487, 127489, 127489, 127514, 127514, 127535, 127535, 127538, 127542, 127544, 127546, 127568, 127569, 127744, 127776, 127789, 127797, 127799, 127868, 127870, 127891, 127904, 127946, 127951, 127955, 127968, 127984, 127988, 127988, 127992, 128062, 128064, 128064, 128066, 128252, 128255, 128317, 128331, 128334, 128336, 128359, 128378, 128378, 128405, 128406, 128420, 128420, 128507, 128591, 128640, 128709, 128716, 128716, 128720, 128722, 128725, 128727, 128732, 128735, 128747, 128748, 128756, 128764, 128992, 129003, 129008, 129008, 129292, 129338, 129340, 129349, 129351, 129535, 129648, 129660, 129664, 129673, 129679, 129734, 129742, 129756, 129759, 129769, 129776, 129784]);
    EMOJI_MODIFIER = Object.freeze([127995, 127999]);
    EMOJI_MODIFIER_BASE = Object.freeze([9757, 9757, 9977, 9977, 9994, 9997, 127877, 127877, 127938, 127940, 127943, 127943, 127946, 127948, 128066, 128067, 128070, 128080, 128102, 128120, 128124, 128124, 128129, 128131, 128133, 128135, 128143, 128143, 128145, 128145, 128170, 128170, 128372, 128373, 128378, 128378, 128400, 128400, 128405, 128406, 128581, 128583, 128587, 128591, 128675, 128675, 128692, 128694, 128704, 128704, 128716, 128716, 129292, 129292, 129295, 129295, 129304, 129311, 129318, 129318, 129328, 129337, 129340, 129342, 129399, 129399, 129461, 129462, 129464, 129465, 129467, 129467, 129485, 129487, 129489, 129501, 129731, 129733, 129776, 129784]);
    EMOJI_COMPONENT = Object.freeze([35, 35, 42, 42, 48, 57, 8205, 8205, 8419, 8419, 65039, 65039, 127462, 127487, 127995, 127999, 129456, 129459, 917536, 917631]);
    EMOJI_EXTPICT = Object.freeze([169, 169, 174, 174, 8252, 8252, 8265, 8265, 8482, 8482, 8505, 8505, 8596, 8601, 8617, 8618, 8986, 8987, 9e3, 9e3, 9096, 9096, 9167, 9167, 9193, 9203, 9208, 9210, 9410, 9410, 9642, 9643, 9654, 9654, 9664, 9664, 9723, 9726, 9728, 9733, 9735, 9746, 9748, 9861, 9872, 9989, 9992, 10002, 10004, 10004, 10006, 10006, 10013, 10013, 10017, 10017, 10024, 10024, 10035, 10036, 10052, 10052, 10055, 10055, 10060, 10060, 10062, 10062, 10067, 10069, 10071, 10071, 10083, 10087, 10133, 10135, 10145, 10145, 10160, 10160, 10175, 10175, 10548, 10549, 11013, 11015, 11035, 11036, 11088, 11088, 11093, 11093, 12336, 12336, 12349, 12349, 12951, 12951, 12953, 12953, 126976, 127231, 127245, 127247, 127279, 127279, 127340, 127345, 127358, 127359, 127374, 127374, 127377, 127386, 127405, 127461, 127489, 127503, 127514, 127514, 127535, 127535, 127538, 127546, 127548, 127551, 127561, 127994, 128e3, 128317, 128326, 128591, 128640, 128767, 128884, 128895, 128981, 129023, 129036, 129039, 129096, 129103, 129114, 129119, 129160, 129167, 129198, 129279, 129292, 129338, 129340, 129349, 129351, 129791, 130048, 131069]);
    GB_CR = Object.freeze([13, 13]);
    GB_LF = Object.freeze([10, 10]);
    GB_CONTROL = Object.freeze([0, 9, 11, 12, 14, 31, 127, 159, 173, 173, 1564, 1564, 6158, 6158, 8203, 8203, 8206, 8207, 8232, 8238, 8288, 8303, 65279, 65279, 65520, 65531, 78896, 78911, 113824, 113827, 119155, 119162, 917504, 917535, 917632, 917759, 918e3, 921599]);
    GB_EXTEND = Object.freeze([768, 879, 1155, 1161, 1425, 1469, 1471, 1471, 1473, 1474, 1476, 1477, 1479, 1479, 1552, 1562, 1611, 1631, 1648, 1648, 1750, 1756, 1759, 1764, 1767, 1768, 1770, 1773, 1809, 1809, 1840, 1866, 1958, 1968, 2027, 2035, 2045, 2045, 2070, 2073, 2075, 2083, 2085, 2087, 2089, 2093, 2137, 2139, 2199, 2207, 2250, 2273, 2275, 2306, 2362, 2362, 2364, 2364, 2369, 2376, 2381, 2381, 2385, 2391, 2402, 2403, 2433, 2433, 2492, 2492, 2494, 2494, 2497, 2500, 2509, 2509, 2519, 2519, 2530, 2531, 2558, 2558, 2561, 2562, 2620, 2620, 2625, 2626, 2631, 2632, 2635, 2637, 2641, 2641, 2672, 2673, 2677, 2677, 2689, 2690, 2748, 2748, 2753, 2757, 2759, 2760, 2765, 2765, 2786, 2787, 2810, 2815, 2817, 2817, 2876, 2876, 2878, 2879, 2881, 2884, 2893, 2893, 2901, 2903, 2914, 2915, 2946, 2946, 3006, 3006, 3008, 3008, 3021, 3021, 3031, 3031, 3072, 3072, 3076, 3076, 3132, 3132, 3134, 3136, 3142, 3144, 3146, 3149, 3157, 3158, 3170, 3171, 3201, 3201, 3260, 3260, 3263, 3264, 3266, 3266, 3270, 3272, 3274, 3277, 3285, 3286, 3298, 3299, 3328, 3329, 3387, 3388, 3390, 3390, 3393, 3396, 3405, 3405, 3415, 3415, 3426, 3427, 3457, 3457, 3530, 3530, 3535, 3535, 3538, 3540, 3542, 3542, 3551, 3551, 3633, 3633, 3636, 3642, 3655, 3662, 3761, 3761, 3764, 3772, 3784, 3790, 3864, 3865, 3893, 3893, 3895, 3895, 3897, 3897, 3953, 3966, 3968, 3972, 3974, 3975, 3981, 3991, 3993, 4028, 4038, 4038, 4141, 4144, 4146, 4151, 4153, 4154, 4157, 4158, 4184, 4185, 4190, 4192, 4209, 4212, 4226, 4226, 4229, 4230, 4237, 4237, 4253, 4253, 4957, 4959, 5906, 5909, 5938, 5940, 5970, 5971, 6002, 6003, 6068, 6069, 6071, 6077, 6086, 6086, 6089, 6099, 6109, 6109, 6155, 6157, 6159, 6159, 6277, 6278, 6313, 6313, 6432, 6434, 6439, 6440, 6450, 6450, 6457, 6459, 6679, 6680, 6683, 6683, 6742, 6742, 6744, 6750, 6752, 6752, 6754, 6754, 6757, 6764, 6771, 6780, 6783, 6783, 6832, 6862, 6912, 6915, 6964, 6973, 6978, 6980, 7019, 7027, 7040, 7041, 7074, 7077, 7080, 7085, 7142, 7142, 7144, 7145, 7149, 7149, 7151, 7155, 7212, 7219, 7222, 7223, 7376, 7378, 7380, 7392, 7394, 7400, 7405, 7405, 7412, 7412, 7416, 7417, 7616, 7679, 8204, 8204, 8400, 8432, 11503, 11505, 11647, 11647, 11744, 11775, 12330, 12335, 12441, 12442, 42607, 42610, 42612, 42621, 42654, 42655, 42736, 42737, 43010, 43010, 43014, 43014, 43019, 43019, 43045, 43046, 43052, 43052, 43204, 43205, 43232, 43249, 43263, 43263, 43302, 43309, 43335, 43345, 43347, 43347, 43392, 43394, 43443, 43443, 43446, 43449, 43452, 43453, 43456, 43456, 43493, 43493, 43561, 43566, 43569, 43570, 43573, 43574, 43587, 43587, 43596, 43596, 43644, 43644, 43696, 43696, 43698, 43700, 43703, 43704, 43710, 43711, 43713, 43713, 43756, 43757, 43766, 43766, 44005, 44005, 44008, 44008, 44013, 44013, 64286, 64286, 65024, 65039, 65056, 65071, 65438, 65439, 66045, 66045, 66272, 66272, 66422, 66426, 68097, 68099, 68101, 68102, 68108, 68111, 68152, 68154, 68159, 68159, 68325, 68326, 68900, 68903, 68969, 68973, 69291, 69292, 69372, 69375, 69446, 69456, 69506, 69509, 69633, 69633, 69688, 69702, 69744, 69744, 69747, 69748, 69759, 69761, 69811, 69814, 69817, 69818, 69826, 69826, 69888, 69890, 69927, 69931, 69933, 69940, 70003, 70003, 70016, 70017, 70070, 70078, 70080, 70080, 70089, 70092, 70095, 70095, 70191, 70193, 70196, 70199, 70206, 70206, 70209, 70209, 70367, 70367, 70371, 70378, 70400, 70401, 70459, 70460, 70462, 70462, 70464, 70464, 70477, 70477, 70487, 70487, 70502, 70508, 70512, 70516, 70584, 70584, 70587, 70592, 70594, 70594, 70597, 70597, 70599, 70601, 70606, 70608, 70610, 70610, 70625, 70626, 70712, 70719, 70722, 70724, 70726, 70726, 70750, 70750, 70832, 70832, 70835, 70840, 70842, 70842, 70845, 70845, 70847, 70848, 70850, 70851, 71087, 71087, 71090, 71093, 71100, 71101, 71103, 71104, 71132, 71133, 71219, 71226, 71229, 71229, 71231, 71232, 71339, 71339, 71341, 71341, 71344, 71351, 71453, 71453, 71455, 71455, 71458, 71461, 71463, 71467, 71727, 71735, 71737, 71738, 71984, 71984, 71995, 71998, 72003, 72003, 72148, 72151, 72154, 72155, 72160, 72160, 72193, 72202, 72243, 72248, 72251, 72254, 72263, 72263, 72273, 72278, 72281, 72283, 72330, 72342, 72344, 72345, 72752, 72758, 72760, 72765, 72767, 72767, 72850, 72871, 72874, 72880, 72882, 72883, 72885, 72886, 73009, 73014, 73018, 73018, 73020, 73021, 73023, 73029, 73031, 73031, 73104, 73105, 73109, 73109, 73111, 73111, 73459, 73460, 73472, 73473, 73526, 73530, 73536, 73538, 73562, 73562, 78912, 78912, 78919, 78933, 90398, 90409, 90413, 90415, 92912, 92916, 92976, 92982, 94031, 94031, 94095, 94098, 94180, 94180, 94192, 94193, 113821, 113822, 118528, 118573, 118576, 118598, 119141, 119145, 119149, 119154, 119163, 119170, 119173, 119179, 119210, 119213, 119362, 119364, 121344, 121398, 121403, 121452, 121461, 121461, 121476, 121476, 121499, 121503, 121505, 121519, 122880, 122886, 122888, 122904, 122907, 122913, 122915, 122916, 122918, 122922, 123023, 123023, 123184, 123190, 123566, 123566, 123628, 123631, 124140, 124143, 124398, 124399, 125136, 125142, 125252, 125258, 127995, 127999, 917536, 917631, 917760, 917999]);
    GB_ZWJ = Object.freeze([8205, 8205]);
    GB_RI = Object.freeze([127462, 127487]);
    GB_PREPEND = Object.freeze([1536, 1541, 1757, 1757, 1807, 1807, 2192, 2193, 2274, 2274, 3406, 3406, 69821, 69821, 69837, 69837, 70082, 70083, 70609, 70609, 71999, 71999, 72001, 72001, 72250, 72250, 72324, 72329, 73030, 73030, 73474, 73474]);
    GB_SPACINGMARK = Object.freeze([2307, 2307, 2363, 2363, 2366, 2368, 2377, 2380, 2382, 2383, 2434, 2435, 2495, 2496, 2503, 2504, 2507, 2508, 2563, 2563, 2622, 2624, 2691, 2691, 2750, 2752, 2761, 2761, 2763, 2764, 2818, 2819, 2880, 2880, 2887, 2888, 2891, 2892, 3007, 3007, 3009, 3010, 3014, 3016, 3018, 3020, 3073, 3075, 3137, 3140, 3202, 3203, 3262, 3262, 3265, 3265, 3267, 3268, 3315, 3315, 3330, 3331, 3391, 3392, 3398, 3400, 3402, 3404, 3458, 3459, 3536, 3537, 3544, 3550, 3570, 3571, 3635, 3635, 3763, 3763, 3902, 3903, 3967, 3967, 4145, 4145, 4155, 4156, 4182, 4183, 4228, 4228, 6070, 6070, 6078, 6085, 6087, 6088, 6435, 6438, 6441, 6443, 6448, 6449, 6451, 6456, 6681, 6682, 6741, 6741, 6743, 6743, 6765, 6770, 6916, 6916, 6974, 6977, 7042, 7042, 7073, 7073, 7078, 7079, 7143, 7143, 7146, 7148, 7150, 7150, 7204, 7211, 7220, 7221, 7393, 7393, 7415, 7415, 43043, 43044, 43047, 43047, 43136, 43137, 43188, 43203, 43346, 43346, 43395, 43395, 43444, 43445, 43450, 43451, 43454, 43455, 43567, 43568, 43571, 43572, 43597, 43597, 43755, 43755, 43758, 43759, 43765, 43765, 44003, 44004, 44006, 44007, 44009, 44010, 44012, 44012, 69632, 69632, 69634, 69634, 69762, 69762, 69808, 69810, 69815, 69816, 69932, 69932, 69957, 69958, 70018, 70018, 70067, 70069, 70079, 70079, 70094, 70094, 70188, 70190, 70194, 70195, 70368, 70370, 70402, 70403, 70463, 70463, 70465, 70468, 70471, 70472, 70475, 70476, 70498, 70499, 70585, 70586, 70602, 70602, 70604, 70605, 70709, 70711, 70720, 70721, 70725, 70725, 70833, 70834, 70841, 70841, 70843, 70844, 70846, 70846, 70849, 70849, 71088, 71089, 71096, 71099, 71102, 71102, 71216, 71218, 71227, 71228, 71230, 71230, 71340, 71340, 71342, 71343, 71454, 71454, 71462, 71462, 71724, 71726, 71736, 71736, 71985, 71989, 71991, 71992, 72e3, 72e3, 72002, 72002, 72145, 72147, 72156, 72159, 72164, 72164, 72249, 72249, 72279, 72280, 72343, 72343, 72751, 72751, 72766, 72766, 72873, 72873, 72881, 72881, 72884, 72884, 73098, 73102, 73107, 73108, 73110, 73110, 73461, 73462, 73475, 73475, 73524, 73525, 73534, 73535, 90410, 90412, 94033, 94087]);
    GB_L = Object.freeze([4352, 4447, 43360, 43388]);
    GB_V = Object.freeze([4448, 4519, 55216, 55238, 93539, 93539, 93543, 93546]);
    GB_T = Object.freeze([4520, 4607, 55243, 55291]);
    GB_LV = Object.freeze([44032, 44032, 44060, 44060, 44088, 44088, 44116, 44116, 44144, 44144, 44172, 44172, 44200, 44200, 44228, 44228, 44256, 44256, 44284, 44284, 44312, 44312, 44340, 44340, 44368, 44368, 44396, 44396, 44424, 44424, 44452, 44452, 44480, 44480, 44508, 44508, 44536, 44536, 44564, 44564, 44592, 44592, 44620, 44620, 44648, 44648, 44676, 44676, 44704, 44704, 44732, 44732, 44760, 44760, 44788, 44788, 44816, 44816, 44844, 44844, 44872, 44872, 44900, 44900, 44928, 44928, 44956, 44956, 44984, 44984, 45012, 45012, 45040, 45040, 45068, 45068, 45096, 45096, 45124, 45124, 45152, 45152, 45180, 45180, 45208, 45208, 45236, 45236, 45264, 45264, 45292, 45292, 45320, 45320, 45348, 45348, 45376, 45376, 45404, 45404, 45432, 45432, 45460, 45460, 45488, 45488, 45516, 45516, 45544, 45544, 45572, 45572, 45600, 45600, 45628, 45628, 45656, 45656, 45684, 45684, 45712, 45712, 45740, 45740, 45768, 45768, 45796, 45796, 45824, 45824, 45852, 45852, 45880, 45880, 45908, 45908, 45936, 45936, 45964, 45964, 45992, 45992, 46020, 46020, 46048, 46048, 46076, 46076, 46104, 46104, 46132, 46132, 46160, 46160, 46188, 46188, 46216, 46216, 46244, 46244, 46272, 46272, 46300, 46300, 46328, 46328, 46356, 46356, 46384, 46384, 46412, 46412, 46440, 46440, 46468, 46468, 46496, 46496, 46524, 46524, 46552, 46552, 46580, 46580, 46608, 46608, 46636, 46636, 46664, 46664, 46692, 46692, 46720, 46720, 46748, 46748, 46776, 46776, 46804, 46804, 46832, 46832, 46860, 46860, 46888, 46888, 46916, 46916, 46944, 46944, 46972, 46972, 47e3, 47e3, 47028, 47028, 47056, 47056, 47084, 47084, 47112, 47112, 47140, 47140, 47168, 47168, 47196, 47196, 47224, 47224, 47252, 47252, 47280, 47280, 47308, 47308, 47336, 47336, 47364, 47364, 47392, 47392, 47420, 47420, 47448, 47448, 47476, 47476, 47504, 47504, 47532, 47532, 47560, 47560, 47588, 47588, 47616, 47616, 47644, 47644, 47672, 47672, 47700, 47700, 47728, 47728, 47756, 47756, 47784, 47784, 47812, 47812, 47840, 47840, 47868, 47868, 47896, 47896, 47924, 47924, 47952, 47952, 47980, 47980, 48008, 48008, 48036, 48036, 48064, 48064, 48092, 48092, 48120, 48120, 48148, 48148, 48176, 48176, 48204, 48204, 48232, 48232, 48260, 48260, 48288, 48288, 48316, 48316, 48344, 48344, 48372, 48372, 48400, 48400, 48428, 48428, 48456, 48456, 48484, 48484, 48512, 48512, 48540, 48540, 48568, 48568, 48596, 48596, 48624, 48624, 48652, 48652, 48680, 48680, 48708, 48708, 48736, 48736, 48764, 48764, 48792, 48792, 48820, 48820, 48848, 48848, 48876, 48876, 48904, 48904, 48932, 48932, 48960, 48960, 48988, 48988, 49016, 49016, 49044, 49044, 49072, 49072, 49100, 49100, 49128, 49128, 49156, 49156, 49184, 49184, 49212, 49212, 49240, 49240, 49268, 49268, 49296, 49296, 49324, 49324, 49352, 49352, 49380, 49380, 49408, 49408, 49436, 49436, 49464, 49464, 49492, 49492, 49520, 49520, 49548, 49548, 49576, 49576, 49604, 49604, 49632, 49632, 49660, 49660, 49688, 49688, 49716, 49716, 49744, 49744, 49772, 49772, 49800, 49800, 49828, 49828, 49856, 49856, 49884, 49884, 49912, 49912, 49940, 49940, 49968, 49968, 49996, 49996, 50024, 50024, 50052, 50052, 50080, 50080, 50108, 50108, 50136, 50136, 50164, 50164, 50192, 50192, 50220, 50220, 50248, 50248, 50276, 50276, 50304, 50304, 50332, 50332, 50360, 50360, 50388, 50388, 50416, 50416, 50444, 50444, 50472, 50472, 50500, 50500, 50528, 50528, 50556, 50556, 50584, 50584, 50612, 50612, 50640, 50640, 50668, 50668, 50696, 50696, 50724, 50724, 50752, 50752, 50780, 50780, 50808, 50808, 50836, 50836, 50864, 50864, 50892, 50892, 50920, 50920, 50948, 50948, 50976, 50976, 51004, 51004, 51032, 51032, 51060, 51060, 51088, 51088, 51116, 51116, 51144, 51144, 51172, 51172, 51200, 51200, 51228, 51228, 51256, 51256, 51284, 51284, 51312, 51312, 51340, 51340, 51368, 51368, 51396, 51396, 51424, 51424, 51452, 51452, 51480, 51480, 51508, 51508, 51536, 51536, 51564, 51564, 51592, 51592, 51620, 51620, 51648, 51648, 51676, 51676, 51704, 51704, 51732, 51732, 51760, 51760, 51788, 51788, 51816, 51816, 51844, 51844, 51872, 51872, 51900, 51900, 51928, 51928, 51956, 51956, 51984, 51984, 52012, 52012, 52040, 52040, 52068, 52068, 52096, 52096, 52124, 52124, 52152, 52152, 52180, 52180, 52208, 52208, 52236, 52236, 52264, 52264, 52292, 52292, 52320, 52320, 52348, 52348, 52376, 52376, 52404, 52404, 52432, 52432, 52460, 52460, 52488, 52488, 52516, 52516, 52544, 52544, 52572, 52572, 52600, 52600, 52628, 52628, 52656, 52656, 52684, 52684, 52712, 52712, 52740, 52740, 52768, 52768, 52796, 52796, 52824, 52824, 52852, 52852, 52880, 52880, 52908, 52908, 52936, 52936, 52964, 52964, 52992, 52992, 53020, 53020, 53048, 53048, 53076, 53076, 53104, 53104, 53132, 53132, 53160, 53160, 53188, 53188, 53216, 53216, 53244, 53244, 53272, 53272, 53300, 53300, 53328, 53328, 53356, 53356, 53384, 53384, 53412, 53412, 53440, 53440, 53468, 53468, 53496, 53496, 53524, 53524, 53552, 53552, 53580, 53580, 53608, 53608, 53636, 53636, 53664, 53664, 53692, 53692, 53720, 53720, 53748, 53748, 53776, 53776, 53804, 53804, 53832, 53832, 53860, 53860, 53888, 53888, 53916, 53916, 53944, 53944, 53972, 53972, 54e3, 54e3, 54028, 54028, 54056, 54056, 54084, 54084, 54112, 54112, 54140, 54140, 54168, 54168, 54196, 54196, 54224, 54224, 54252, 54252, 54280, 54280, 54308, 54308, 54336, 54336, 54364, 54364, 54392, 54392, 54420, 54420, 54448, 54448, 54476, 54476, 54504, 54504, 54532, 54532, 54560, 54560, 54588, 54588, 54616, 54616, 54644, 54644, 54672, 54672, 54700, 54700, 54728, 54728, 54756, 54756, 54784, 54784, 54812, 54812, 54840, 54840, 54868, 54868, 54896, 54896, 54924, 54924, 54952, 54952, 54980, 54980, 55008, 55008, 55036, 55036, 55064, 55064, 55092, 55092, 55120, 55120, 55148, 55148, 55176, 55176]);
    GB_LVT = Object.freeze([44033, 44059, 44061, 44087, 44089, 44115, 44117, 44143, 44145, 44171, 44173, 44199, 44201, 44227, 44229, 44255, 44257, 44283, 44285, 44311, 44313, 44339, 44341, 44367, 44369, 44395, 44397, 44423, 44425, 44451, 44453, 44479, 44481, 44507, 44509, 44535, 44537, 44563, 44565, 44591, 44593, 44619, 44621, 44647, 44649, 44675, 44677, 44703, 44705, 44731, 44733, 44759, 44761, 44787, 44789, 44815, 44817, 44843, 44845, 44871, 44873, 44899, 44901, 44927, 44929, 44955, 44957, 44983, 44985, 45011, 45013, 45039, 45041, 45067, 45069, 45095, 45097, 45123, 45125, 45151, 45153, 45179, 45181, 45207, 45209, 45235, 45237, 45263, 45265, 45291, 45293, 45319, 45321, 45347, 45349, 45375, 45377, 45403, 45405, 45431, 45433, 45459, 45461, 45487, 45489, 45515, 45517, 45543, 45545, 45571, 45573, 45599, 45601, 45627, 45629, 45655, 45657, 45683, 45685, 45711, 45713, 45739, 45741, 45767, 45769, 45795, 45797, 45823, 45825, 45851, 45853, 45879, 45881, 45907, 45909, 45935, 45937, 45963, 45965, 45991, 45993, 46019, 46021, 46047, 46049, 46075, 46077, 46103, 46105, 46131, 46133, 46159, 46161, 46187, 46189, 46215, 46217, 46243, 46245, 46271, 46273, 46299, 46301, 46327, 46329, 46355, 46357, 46383, 46385, 46411, 46413, 46439, 46441, 46467, 46469, 46495, 46497, 46523, 46525, 46551, 46553, 46579, 46581, 46607, 46609, 46635, 46637, 46663, 46665, 46691, 46693, 46719, 46721, 46747, 46749, 46775, 46777, 46803, 46805, 46831, 46833, 46859, 46861, 46887, 46889, 46915, 46917, 46943, 46945, 46971, 46973, 46999, 47001, 47027, 47029, 47055, 47057, 47083, 47085, 47111, 47113, 47139, 47141, 47167, 47169, 47195, 47197, 47223, 47225, 47251, 47253, 47279, 47281, 47307, 47309, 47335, 47337, 47363, 47365, 47391, 47393, 47419, 47421, 47447, 47449, 47475, 47477, 47503, 47505, 47531, 47533, 47559, 47561, 47587, 47589, 47615, 47617, 47643, 47645, 47671, 47673, 47699, 47701, 47727, 47729, 47755, 47757, 47783, 47785, 47811, 47813, 47839, 47841, 47867, 47869, 47895, 47897, 47923, 47925, 47951, 47953, 47979, 47981, 48007, 48009, 48035, 48037, 48063, 48065, 48091, 48093, 48119, 48121, 48147, 48149, 48175, 48177, 48203, 48205, 48231, 48233, 48259, 48261, 48287, 48289, 48315, 48317, 48343, 48345, 48371, 48373, 48399, 48401, 48427, 48429, 48455, 48457, 48483, 48485, 48511, 48513, 48539, 48541, 48567, 48569, 48595, 48597, 48623, 48625, 48651, 48653, 48679, 48681, 48707, 48709, 48735, 48737, 48763, 48765, 48791, 48793, 48819, 48821, 48847, 48849, 48875, 48877, 48903, 48905, 48931, 48933, 48959, 48961, 48987, 48989, 49015, 49017, 49043, 49045, 49071, 49073, 49099, 49101, 49127, 49129, 49155, 49157, 49183, 49185, 49211, 49213, 49239, 49241, 49267, 49269, 49295, 49297, 49323, 49325, 49351, 49353, 49379, 49381, 49407, 49409, 49435, 49437, 49463, 49465, 49491, 49493, 49519, 49521, 49547, 49549, 49575, 49577, 49603, 49605, 49631, 49633, 49659, 49661, 49687, 49689, 49715, 49717, 49743, 49745, 49771, 49773, 49799, 49801, 49827, 49829, 49855, 49857, 49883, 49885, 49911, 49913, 49939, 49941, 49967, 49969, 49995, 49997, 50023, 50025, 50051, 50053, 50079, 50081, 50107, 50109, 50135, 50137, 50163, 50165, 50191, 50193, 50219, 50221, 50247, 50249, 50275, 50277, 50303, 50305, 50331, 50333, 50359, 50361, 50387, 50389, 50415, 50417, 50443, 50445, 50471, 50473, 50499, 50501, 50527, 50529, 50555, 50557, 50583, 50585, 50611, 50613, 50639, 50641, 50667, 50669, 50695, 50697, 50723, 50725, 50751, 50753, 50779, 50781, 50807, 50809, 50835, 50837, 50863, 50865, 50891, 50893, 50919, 50921, 50947, 50949, 50975, 50977, 51003, 51005, 51031, 51033, 51059, 51061, 51087, 51089, 51115, 51117, 51143, 51145, 51171, 51173, 51199, 51201, 51227, 51229, 51255, 51257, 51283, 51285, 51311, 51313, 51339, 51341, 51367, 51369, 51395, 51397, 51423, 51425, 51451, 51453, 51479, 51481, 51507, 51509, 51535, 51537, 51563, 51565, 51591, 51593, 51619, 51621, 51647, 51649, 51675, 51677, 51703, 51705, 51731, 51733, 51759, 51761, 51787, 51789, 51815, 51817, 51843, 51845, 51871, 51873, 51899, 51901, 51927, 51929, 51955, 51957, 51983, 51985, 52011, 52013, 52039, 52041, 52067, 52069, 52095, 52097, 52123, 52125, 52151, 52153, 52179, 52181, 52207, 52209, 52235, 52237, 52263, 52265, 52291, 52293, 52319, 52321, 52347, 52349, 52375, 52377, 52403, 52405, 52431, 52433, 52459, 52461, 52487, 52489, 52515, 52517, 52543, 52545, 52571, 52573, 52599, 52601, 52627, 52629, 52655, 52657, 52683, 52685, 52711, 52713, 52739, 52741, 52767, 52769, 52795, 52797, 52823, 52825, 52851, 52853, 52879, 52881, 52907, 52909, 52935, 52937, 52963, 52965, 52991, 52993, 53019, 53021, 53047, 53049, 53075, 53077, 53103, 53105, 53131, 53133, 53159, 53161, 53187, 53189, 53215, 53217, 53243, 53245, 53271, 53273, 53299, 53301, 53327, 53329, 53355, 53357, 53383, 53385, 53411, 53413, 53439, 53441, 53467, 53469, 53495, 53497, 53523, 53525, 53551, 53553, 53579, 53581, 53607, 53609, 53635, 53637, 53663, 53665, 53691, 53693, 53719, 53721, 53747, 53749, 53775, 53777, 53803, 53805, 53831, 53833, 53859, 53861, 53887, 53889, 53915, 53917, 53943, 53945, 53971, 53973, 53999, 54001, 54027, 54029, 54055, 54057, 54083, 54085, 54111, 54113, 54139, 54141, 54167, 54169, 54195, 54197, 54223, 54225, 54251, 54253, 54279, 54281, 54307, 54309, 54335, 54337, 54363, 54365, 54391, 54393, 54419, 54421, 54447, 54449, 54475, 54477, 54503, 54505, 54531, 54533, 54559, 54561, 54587, 54589, 54615, 54617, 54643, 54645, 54671, 54673, 54699, 54701, 54727, 54729, 54755, 54757, 54783, 54785, 54811, 54813, 54839, 54841, 54867, 54869, 54895, 54897, 54923, 54925, 54951, 54953, 54979, 54981, 55007, 55009, 55035, 55037, 55063, 55065, 55091, 55093, 55119, 55121, 55147, 55149, 55175, 55177, 55203]);
    GB_EXTPICT = EMOJI_EXTPICT;
  }
});

// src/unicode/emoji.ts
function inTable(t, cp) {
  let lo = 0;
  let hi = t.length / 2 - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const base = mid * 2;
    if (cp < t[base]) hi = mid - 1;
    else if (cp > t[base + 1]) lo = mid + 1;
    else return true;
  }
  return false;
}
function isEmojiCodePoint(cp) {
  return inTable(EMOJI_HAS_EMOJI, cp);
}
function isEmojiPresentation(cp) {
  return inTable(EMOJI_PRESENTATION, cp);
}
function isExtendedPictographic(cp) {
  return inTable(EMOJI_EXTPICT, cp);
}
function isEmojiModifier(cp) {
  return inTable(EMOJI_MODIFIER, cp);
}
function isRegionalIndicator(cp) {
  return cp >= 127462 && cp <= 127487;
}
function isKeycapBase(cp) {
  return cp === 35 || cp === 42 || cp >= 48 && cp <= 57;
}
function isGcb(cp, t) {
  return inTable(t, cp);
}
function segmentGraphemes(text) {
  const cps = [...text].map((c) => c.codePointAt(0));
  const breaks = new Array(cps.length + 1).fill(false);
  breaks[0] = true;
  breaks[cps.length] = true;
  const g = (cp) => ({
    cr: isGcb(cp, GB_CR),
    lf: isGcb(cp, GB_LF),
    ctl: isGcb(cp, GB_CONTROL),
    ext: isGcb(cp, GB_EXTEND),
    zwj: isGcb(cp, GB_ZWJ),
    ri: isGcb(cp, GB_RI),
    pre: isGcb(cp, GB_PREPEND),
    sm: isGcb(cp, GB_SPACINGMARK),
    l: isGcb(cp, GB_L),
    v: isGcb(cp, GB_V),
    t: isGcb(cp, GB_T),
    lv: isGcb(cp, GB_LV),
    lvt: isGcb(cp, GB_LVT),
    pict: isGcb(cp, GB_EXTPICT)
  });
  const props = cps.map(g);
  for (let i = 1; i < cps.length; i++) {
    const p = props[i - 1];
    const c = props[i];
    if (p.cr && c.lf) continue;
    if (p.ctl || p.cr || p.lf) {
      breaks[i] = true;
      continue;
    }
    if (c.ctl || c.cr || c.lf) {
      breaks[i] = true;
      continue;
    }
    if (p.l && (c.l || c.v || c.lv || c.lvt)) continue;
    if ((p.lv || p.v) && (c.v || c.t)) continue;
    if ((p.lvt || p.t) && c.t) continue;
    if (c.ext || c.zwj) continue;
    if (c.sm) continue;
    if (p.pre) continue;
    if (p.zwj && c.pict) {
      let j = i - 2;
      let ok = false;
      while (j >= 0) {
        if (props[j].ext) {
          j--;
          continue;
        }
        if (props[j].pict) ok = true;
        break;
      }
      if (ok) continue;
    }
    if (p.ri && c.ri) {
      let count = 1;
      let j = i - 2;
      while (j >= 0 && props[j].ri) {
        count++;
        j--;
      }
      if (count % 2 === 1) continue;
    }
    breaks[i] = true;
  }
  const clusters = [];
  let start = 0;
  for (let i = 1; i <= cps.length; i++) {
    if (breaks[i]) {
      clusters.push(cps.slice(start, i).map((cp) => String.fromCodePoint(cp)).join(""));
      start = i;
    }
  }
  return clusters;
}
function classifyEmoji(cluster) {
  const cps = [...cluster].map((c) => c.codePointAt(0));
  if (cps.length === 0) return null;
  if (!isEmojiCodePoint(cps[0]) && !isExtendedPictographic(cps[0]) && !isRegionalIndicator(cps[0]) && !isKeycapBase(cps[0])) return null;
  let kind = "simple";
  if (isRegionalIndicator(cps[0])) kind = "flag";
  else if (cps.length === 2 && cps[1] === VS16) kind = "emoji_presentation";
  else if (cps.length === 2 && cps[1] === VS15) kind = "emoji_text_presentation";
  else if (cps.length === 2 && isEmojiModifier(cps[1])) kind = "skin_tone";
  else if (cps.includes(8419)) kind = "keycap";
  else if (cps.some((cp) => cp === 8205)) kind = "zwj_sequence";
  else if (cps.length === 1 && isEmojiPresentation(cps[0])) kind = "emoji_presentation";
  return { cluster, kind, codePoints: cps };
}
function findEmoji(text) {
  const out = [];
  for (const cluster of segmentGraphemes(text)) {
    const info = classifyEmoji(cluster);
    if (info) out.push(info);
  }
  return out;
}
var VS15, VS16;
var init_emoji = __esm({
  "src/unicode/emoji.ts"() {
    "use strict";
    init_emoji_data();
    VS15 = 65038;
    VS16 = 65039;
  }
});

// src/unicode/diagnostics.ts
function analyzeText(text) {
  const scriptCounts = detectScripts(text);
  const emoji = findEmoji(text);
  const runs = splitIntoScriptRuns(text);
  const graphemes = emoji.length > 0 || /[^\x00-\x7f]/.test(text) ? countGraphemes(text) : [...text].length;
  const scripts = [...scriptCounts.entries()].filter(([s]) => s !== "Common" && s !== "Inherited" && s !== "Unknown").map(([script, charCount]) => ({
    script,
    name: SCRIPT_NAMES[script] ?? script,
    charCount,
    direction: runs.find((r) => r.script === script)?.direction ?? "ltr"
  })).sort((a, b) => b.charCount - a.charCount);
  const directions = new Set(runs.map((r) => r.direction));
  return {
    codePoints: [...text].length,
    graphemes,
    scripts,
    emoji: emoji.map((e) => ({ cluster: e.cluster, kind: e.kind, codePoints: e.codePoints })),
    runs: runs.map((r) => ({ script: r.script, direction: r.direction, text: text.slice(...indexRange(text, r.start, r.end)) })),
    hasMixedDirection: directions.has("ltr") && directions.has("rtl")
  };
}
function countGraphemes(text) {
  return segmentGraphemes(text).length;
}
function indexRange(text, cpStart, cpEnd) {
  let start = 0;
  let i = 0;
  while (i < cpStart) {
    start += text.codePointAt(start) > 65535 ? 2 : 1;
    i++;
  }
  let end = start;
  while (i < cpEnd) {
    end += text.codePointAt(end) > 65535 ? 2 : 1;
    i++;
  }
  return [start, end];
}
var init_diagnostics = __esm({
  "src/unicode/diagnostics.ts"() {
    "use strict";
    init_scripts();
    init_emoji();
  }
});

// src/unicode/index.ts
var init_unicode = __esm({
  "src/unicode/index.ts"() {
    "use strict";
    init_scripts();
    init_emoji();
    init_diagnostics();
  }
});

// src/merge/index.ts
function mergePdfs(inputs, opts = {}) {
  if (inputs.length === 0) throw new Error("mergePdfs requires at least one input");
  const parsedDocs = inputs.map((b) => parsePdf(b));
  const objects = /* @__PURE__ */ new Map();
  let next = 3;
  const pageCount = inputs.length;
  const kids = [];
  let realPageCount = 0;
  parsedDocs.forEach((parsed, docIdx) => {
    const mapping = /* @__PURE__ */ new Map();
    for (const num of parsed.objects.keys()) {
      mapping.set(num, next++);
    }
    const mapObj = (obj, depth = 0) => {
      if (depth > 100 || obj === void 0 || obj === null) return obj;
      if (isRef(obj)) {
        const to = mapping.get(obj.num);
        return to !== void 0 ? ref(to, 0) : obj;
      }
      if (isDict(obj)) {
        const m = /* @__PURE__ */ new Map();
        for (const [k, v] of obj.map) m.set(k, mapObj(v, depth + 1));
        return dict(m);
      }
      if (isArray(obj)) return array(obj.items.map((v) => mapObj(v, depth + 1)));
      if (isStream(obj)) {
        const m = /* @__PURE__ */ new Map();
        for (const [k, v] of obj.dict.map) m.set(k, mapObj(v, depth + 1));
        return { ...obj, dict: dict(m) };
      }
      return obj;
    };
    for (const [num, io] of parsed.objects) {
      if (io.object === null) continue;
      const newNum = mapping.get(num);
      objects.set(newNum, { num: newNum, gen: 0, object: mapObj(io.object) });
    }
    const root = parsed.trailer.map.get("Root");
    const rootObj = isRef(root) ? parsed.objects.get(root.num)?.object : root;
    const catalog = isDict(rootObj) ? rootObj : void 0;
    if (!catalog) throw new Error(`Input ${docIdx + 1} has no document catalog`);
    const pagesRef = catalog.map.get("Pages");
    const pagesObj = isRef(pagesRef) ? parsed.objects.get(pagesRef.num)?.object : pagesRef;
    if (!isDict(pagesObj)) throw new Error(`Input ${docIdx + 1} has no page tree`);
    const collect = (node, depth) => {
      if (depth > 50) return;
      const kidsArr = node.map.get("Kids");
      const kidsResolved = isRef(kidsArr) ? parsed.objects.get(kidsArr.num)?.object : kidsArr;
      if (isArray(kidsResolved)) {
        for (const kid of kidsResolved.items) {
          const k = isRef(kid) ? parsed.objects.get(kid.num)?.object : kid;
          if (isDict(k)) collect(k, depth + 1);
        }
      } else {
        const m = new Map(node.map);
        m.set("Parent", ref(2, 0));
        const newNum = mapping.get(node.__num ?? 0);
        let origNum = -1;
        for (const [on, io] of parsed.objects) {
          if (io.object === node) {
            origNum = on;
            break;
          }
        }
        const target = origNum >= 0 ? mapping.get(origNum) : next++;
        objects.set(target, { num: target, gen: 0, object: dict(m) });
        kids.push(ref(target, 0));
        realPageCount++;
      }
    };
    collect(pagesObj, 0);
  });
  objects.set(1, {
    num: 1,
    gen: 0,
    object: dict(/* @__PURE__ */ new Map([
      ["Type", name("Catalog")],
      ["Pages", ref(2, 0)]
    ]))
  });
  objects.set(2, {
    num: 2,
    gen: 0,
    object: dict(/* @__PURE__ */ new Map([
      ["Type", name("Pages")],
      ["Count", realPageCount],
      ["Kids", array(kids)]
    ]))
  });
  const infoNum = next++;
  objects.set(infoNum, {
    num: infoNum,
    gen: 0,
    object: dict(new Map([
      ["Producer", textString("ONEX pdf")],
      ...opts.title ? [["Title", textString(opts.title)]] : []
    ]))
  });
  const working = {
    objects,
    trailer: dict(/* @__PURE__ */ new Map([
      ["Root", ref(1, 0)],
      ["Info", ref(infoNum, 0)],
      ["Size", next]
    ])),
    bytes: Buffer.from("%PDF-1.7\n"),
    maxObjNum: next - 1,
    startXref: 0
  };
  const written = writePdf(working, { objectStreams: true, compressionLevel: 6 });
  return {
    bytes: written.bytes,
    pageCount: realPageCount,
    documentCount: inputs.length
  };
}
var init_merge = __esm({
  "src/merge/index.ts"() {
    "use strict";
    init_objects();
    init_parser2();
    init_writer();
  }
});

// src/index.ts
var src_exports = {};
__export(src_exports, {
  ONEX: () => ONEX,
  ONEXDocument: () => ONEXDocument,
  ONEXEngine: () => ONEXEngine,
  PAGE_FORMATS: () => PAGE_FORMATS,
  SecurityError: () => SecurityError,
  VERSION: () => VERSION,
  analyzeText: () => analyzeText,
  extractText: () => extractText,
  inspectFont: () => inspectFont,
  inspectPdf: () => inspectPdf,
  mergePdfs: () => mergePdfs,
  optimizePdf: () => optimizePdf,
  parsePdf: () => parsePdf,
  validatePdf: () => validatePdf
});
function validateArgs(args, allowNoSandbox = false) {
  for (const a of args) {
    const key = a.split("=")[0];
    if (FORBIDDEN_SWITCHES.has(key)) {
      if (allowNoSandbox && key === "--no-sandbox") continue;
      throw new SecurityError(
        `Refusing to launch Chromium with ${key}: it disables browser security. ONEX never disables the sandbox by default (see SECURITY.md).`,
        "ONEX_UNSAFE_BROWSER_ARG"
      );
    }
  }
  return args;
}
function isRoot() {
  return typeof process.getuid === "function" && process.getuid() === 0;
}
async function findChromium(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.ONEX_CHROME_PATH) candidates.push(process.env.ONEX_CHROME_PATH);
  const { existsSync: existsSync2, readdirSync } = await import("node:fs");
  if (process.env.HOME) {
    try {
      for (const cacheDir of [`${process.env.HOME}/.cache/ms-playwright`, `${process.env.HOME}/.cache/puppeteer`]) {
        if (!existsSync2(cacheDir)) continue;
        for (const entry of readdirSync(cacheDir)) {
          const isPw = entry.startsWith("chromium");
          const isPp = cacheDir.endsWith("puppeteer");
          if (isPw) {
            for (const sub of [
              "chrome-linux64/chrome",
              "chrome-linux/chrome",
              "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
              "chrome-win/chrome.exe"
            ]) {
              const p = `${cacheDir}/${entry}/${sub}`;
              if (existsSync2(p)) candidates.push(p);
            }
          } else if (isPp) {
            for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
              const p = `${cacheDir}/${entry}/${sub}`;
              if (existsSync2(p)) candidates.push(p);
            }
          }
        }
      }
    } catch {
    }
  }
  candidates.push(
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/local/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  );
  for (const c of candidates) {
    if (existsSync2(c)) return c;
  }
  return null;
}
function stripHtml(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)));
}
function ensureHtmlDoc(html, lang) {
  if (/<html[\s>]/i.test(html)) {
    if (lang && !/<html[^>]*\slang=/i.test(html)) {
      return html.replace(/<html/i, `<html lang="${lang}"`);
    }
    return html;
  }
  return `<!DOCTYPE html><html${lang ? ` lang="${lang}"` : ""}><head><meta charset="utf-8"></head><body>${html}</body></html>`;
}
function toChromiumLength(v, fallbackPt) {
  if (v === void 0 || v === null) return ptToInches(fallbackPt);
  if (typeof v === "number") return ptToInches(v);
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(pt|px|in|mm|cm|pc)?\s*$/.exec(v);
  if (!m) throw new Error(`Invalid CSS length: "${v}" (use e.g. "10mm", "36pt", "1in", "96px" or a number)`);
  const n = parseFloat(m[1]);
  const unit = m[2] ?? "pt";
  if (unit === "px") return `${n}px`;
  return ptToInches(n * LENGTH_UNITS[unit]);
}
function ptToInches(pt) {
  if (pt === 0) return "0";
  return `${(pt / 72).toFixed(3)}in`;
}
function countPageObjects(bytes) {
  const s = bytes.toString("latin1");
  const m = s.match(/\/Type\s*\/Page[^s]/g);
  return m ? m.length : 0;
}
async function inspectFont(pathOrBuffer) {
  const fm = new FontManager();
  return fm.inspectFontFile(pathOrBuffer);
}
var import_promises2, import_node_path4, import_playwright_core, VERSION, PAGE_FORMATS, FORBIDDEN_SWITCHES, Limiter, ONEXDocument, ONEXEngine, LENGTH_UNITS, ONEX;
var init_src = __esm({
  "src/index.ts"() {
    "use strict";
    import_promises2 = require("node:fs/promises");
    import_node_path4 = require("node:path");
    import_playwright_core = require("playwright-core");
    init_fonts();
    init_runtime_fonts();
    init_page_pool();
    init_security();
    init_optimize();
    init_inspect();
    init_unicode();
    init_merge();
    init_parser2();
    VERSION = "1.1.0";
    PAGE_FORMATS = {
      A3: { width: 842, height: 1191 },
      A4: { width: 595, height: 842 },
      A5: { width: 420, height: 595 },
      Letter: { width: 612, height: 792 },
      Legal: { width: 612, height: 1008 },
      Tabloid: { width: 792, height: 1224 }
    };
    FORBIDDEN_SWITCHES = /* @__PURE__ */ new Set([
      "--no-sandbox",
      "--disable-web-security",
      "--allow-file-access-from-files",
      "--remote-debugging-port",
      "--remote-allow-origins",
      "--disable-site-isolation-trials",
      "--no-zygote"
    ]);
    Limiter = class {
      constructor(max) {
        this.max = max;
      }
      active = 0;
      queue = [];
      async acquire() {
        if (this.active < this.max) {
          this.active++;
          return;
        }
        await new Promise((res) => this.queue.push(res));
        this.active++;
      }
      release() {
        this.active--;
        const next = this.queue.shift();
        if (next) next();
      }
    };
    ONEXDocument = class {
      constructor(engine, security) {
        this.engine = engine;
        this.security = security;
      }
      html = null;
      url = null;
      language = null;
      metadata = {};
      renderOptions = {};
      contentSet = false;
      rawBytes = null;
      optimizedBytes = null;
      optReport = null;
      closed = false;
      /** Provide full HTML content. */
      async setContent(html) {
        this.assertOpen();
        if (typeof html !== "string") throw new TypeError("setContent expects an HTML string");
        checkInputSize(Buffer.byteLength(html, "utf8"), this.security);
        this.html = html;
        this.url = null;
        this.contentSet = true;
        return this;
      }
      /** Alias of setContent. */
      async setHTML(html) {
        return this.setContent(html);
      }
      /** Render from a URL (subject to the security policy). */
      async setURL(url) {
        this.assertOpen();
        if (typeof url !== "string") throw new TypeError("setURL expects a string");
        checkUrl(url, this.security, "document");
        this.url = url;
        this.html = null;
        this.contentSet = true;
        return this;
      }
      /** Declare the document language (affects hyphenation/shaping defaults). */
      async setLanguage(lang) {
        this.assertOpen();
        this.language = lang;
        return this;
      }
      /** Set document metadata. */
      async setMetadata(meta) {
        this.assertOpen();
        this.metadata = { ...this.metadata, ...meta };
        return this;
      }
      /** Set default page margins (CSS units or points; 0 = full-bleed). */
      async setMargins(margins) {
        this.assertOpen();
        this.renderOptions.margins = margins;
        return this;
      }
      /** Set page size by named format or explicit dimensions. */
      async setPageSize(size) {
        this.assertOpen();
        if (typeof size === "string") {
          const f = PAGE_FORMATS[size];
          if (!f) throw new Error(`Unknown page format: ${size}`);
          this.renderOptions.format = size;
          this.renderOptions.size = void 0;
        } else {
          this.renderOptions.size = size;
          this.renderOptions.format = void 0;
        }
        return this;
      }
      /** Configure render options in one call. */
      async setOptions(opts) {
        this.assertOpen();
        this.renderOptions = { ...this.renderOptions, ...opts };
        return this;
      }
      /** Render and return the optimized PDF bytes. */
      async toBuffer(opts = {}) {
        this.assertOpen();
        this.assertContent();
        const merged = { ...this.renderOptions, ...opts };
        const level = merged.optimize ?? "balanced";
        const bytes = await this.engine.renderInternal(this, merged);
        this.rawBytes = bytes;
        if (level === "none") {
          this.optimizedBytes = bytes;
          this.optReport = null;
          return bytes;
        }
        const { bytes: optimized, report } = optimizePdf(bytes, { level });
        this.optimizedBytes = optimized;
        this.optReport = report;
        return optimized;
      }
      /** Render and write the PDF to a file. */
      async save(path, opts = {}) {
        this.assertOpen();
        const buf = await this.toBuffer(opts);
        const abs = (0, import_node_path4.resolve)(path);
        await (0, import_promises2.mkdir)((0, import_node_path4.dirname)(abs), { recursive: true });
        await (0, import_promises2.writeFile)(abs, buf);
        return this;
      }
      /** Diagnostics on the current content: scripts, emoji, fonts. */
      async inspect() {
        this.assertOpen();
        if (!this.optimizedBytes && !this.rawBytes) {
          const source2 = this.html ?? "";
          const diagnostics = source2 ? analyzeText(stripHtml(source2)) : null;
          return {
            byteLength: 0,
            pageCount: 0,
            fonts: [],
            images: [],
            diagnostics,
            optimization: null
          };
        }
        const bytes = this.optimizedBytes ?? this.rawBytes;
        const insp = inspectPdf(bytes);
        const source = this.html ?? "";
        return {
          byteLength: bytes.length,
          pageCount: insp.pageCount,
          fonts: insp.fonts,
          images: insp.images,
          diagnostics: source ? analyzeText(stripHtml(source)) : null,
          optimization: this.optReport
        };
      }
      /** Validate the rendered PDF structure. */
      async validate() {
        this.assertOpen();
        const bytes = this.optimizedBytes ?? this.rawBytes;
        if (!bytes) {
          throw new Error("Nothing rendered yet \u2014 call toBuffer()/save() first");
        }
        return validatePdf(bytes);
      }
      /** Extract text (integrity verification). */
      async extractText() {
        this.assertOpen();
        const bytes = this.optimizedBytes ?? this.rawBytes;
        if (!bytes) throw new Error("Nothing rendered yet \u2014 call toBuffer()/save() first");
        return extractText(bytes);
      }
      /** Release per-document resources (including the live page, if any). */
      async close() {
        this.closed = true;
        this.html = null;
        this.rawBytes = null;
        this.optimizedBytes = null;
        await this.engine.pagePool.release(this);
      }
      assertOpen() {
        if (this.closed) throw new Error("Document is closed");
      }
      assertContent() {
        if (!this.contentSet) throw new Error("No content \u2014 call setContent()/setURL() first");
      }
      getHtml() {
        return this.html;
      }
      getUrl() {
        return this.url;
      }
      getLanguage() {
        return this.language;
      }
      getMetadata() {
        return { ...this.metadata };
      }
      // ───────────────────────────────────────────────────────────────────────
      // Live-page API (Puppeteer parity). Each method acquires the document's
      // persistent page (creating or crash-recovering it as needed), applies
      // the operation, and keeps the page alive for the next call. toBuffer()
      // renders THIS page, so anything done here is what lands in the PDF.
      // ───────────────────────────────────────────────────────────────────────
      /** The live page handle backing this document (created on first use). */
      async livePage() {
        if (this.closed) throw new Error("Document is closed");
        const { live, recovered } = await this.engine.pagePool.acquire(this);
        if (recovered) this.recoveredOnce = true;
        live.page.setDefaultTimeout(this.security.timeoutMs);
        return live;
      }
      recoveredOnce = false;
      /** True when a browser crash was transparently recovered for this doc. */
      get wasRecovered() {
        return this.recoveredOnce;
      }
      /** Navigate the live page to a URL (Puppeteer page.goto). */
      async goto(url, opts = {}) {
        this.assertOpen();
        if (typeof url !== "string") throw new TypeError("goto expects a URL string");
        checkUrl(url, this.security, "document");
        const live = await this.livePage();
        const extra = await this.applyHttpHeaders(live.page, opts.headers);
        await live.page.goto(url, {
          waitUntil: opts.waitUntil ?? "load",
          timeout: opts.timeout ?? this.security.timeoutMs
        });
        if (extra) await this.engine.pagePool.setOrigin(this, { kind: "url", url, waitUntil: opts.waitUntil });
        this.url = url;
        this.html = null;
        this.contentSet = true;
        return this;
      }
      /** Replace the page content (Puppeteer page.setContent). */
      async setContentLive(html, opts = {}) {
        this.assertOpen();
        if (typeof html !== "string") throw new TypeError("setContentLive expects an HTML string");
        checkInputSize(Buffer.byteLength(html, "utf8"), this.security);
        const live = await this.livePage();
        await live.page.setContent(ensureHtmlDoc(html, this.language), {
          waitUntil: opts.waitUntil ?? "load",
          timeout: this.security.timeoutMs
        });
        this.engine.pagePool.setOrigin(this, { kind: "html", html });
        this.html = html;
        this.url = null;
        this.contentSet = true;
        return this;
      }
      /** Click an element or point (Puppeteer page.click / page.mouse.click). */
      async click(selector, opts = {}) {
        const live = await this.livePage();
        if (typeof selector === "string") {
          await live.page.click(selector, {
            button: opts.button,
            clickCount: opts.clickCount,
            delay: opts.delay,
            timeout: opts.timeout ?? this.security.timeoutMs
          });
        } else {
          await live.page.mouse.click(selector.x, selector.y, {
            button: opts.button,
            clickCount: opts.clickCount,
            delay: opts.delay
          });
        }
        return this;
      }
      /** Type text into a focused element (Puppeteer page.type). */
      async type(selector, text, opts = {}) {
        const live = await this.livePage();
        await live.page.type(selector, text, {
          delay: opts.delay,
          timeout: opts.timeout ?? this.security.timeoutMs
        });
        return this;
      }
      /** Set an input's value directly (Puppeteer page.fill). */
      async fill(selector, value, opts = {}) {
        const live = await this.livePage();
        await live.page.fill(selector, value, { timeout: opts.timeout ?? this.security.timeoutMs });
        return this;
      }
      /** Focus an element (Puppeteer page.focus). */
      async focus(selector, opts = {}) {
        const live = await this.livePage();
        await live.page.focus(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
        return this;
      }
      /** Hover an element (Puppeteer page.hover). */
      async hover(selector, opts = {}) {
        const live = await this.livePage();
        await live.page.hover(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
        return this;
      }
      /** Select option(s) in a <select> (Puppeteer page.select). */
      async select(selector, ...values) {
        const live = await this.livePage();
        return live.page.selectOption(selector, values.length === 1 ? values[0] : values);
      }
      /** Check / uncheck a checkbox or radio (Puppeteer page.check/uncheck). */
      async check(selector, checked = true, opts = {}) {
        const live = await this.livePage();
        if (checked) await live.page.check(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
        else await live.page.uncheck(selector, { timeout: opts.timeout ?? this.security.timeoutMs });
        return this;
      }
      /** Press a key or key combo, e.g. 'Enter', 'Control+A' (Puppeteer page.press). */
      async press(key, opts = {}) {
        const live = await this.livePage();
        await live.page.keyboard.press(key, { delay: opts.delay });
        return this;
      }
      /** Press-and-hold, move, release (Puppeteer page.mouse API). */
      async mouseMove(x, y) {
        const live = await this.livePage();
        await live.page.mouse.move(x, y);
        return this;
      }
      async mouseDown() {
        const live = await this.livePage();
        await live.page.mouse.down();
        return this;
      }
      async mouseUp() {
        const live = await this.livePage();
        await live.page.mouse.up();
        return this;
      }
      async mouseWheel(deltaX, deltaY) {
        const live = await this.livePage();
        await live.page.mouse.wheel(deltaX, deltaY);
        return this;
      }
      /** Scroll the page (window.scrollBy). */
      async scrollBy(x, y) {
        const live = await this.livePage();
        await live.page.evaluate(([dx, dy]) => window.scrollBy(dx, dy), [x, y]);
        return this;
      }
      /** Run a function in the page (Puppeteer page.evaluate). */
      async evaluate(fn, arg) {
        const live = await this.livePage();
        if (typeof fn === "string") return live.page.evaluate(fn);
        return live.page.evaluate(fn, arg);
      }
      /** Evaluate inside an element's context (Puppeteer page.$eval). */
      async evalOnSelector(selector, fn, arg) {
        const live = await this.livePage();
        if (typeof fn === "string") return live.page.$eval(selector, fn, arg);
        return live.page.$eval(selector, fn, arg);
      }
      /** Wait for a selector to reach a state (Puppeteer page.waitForSelector). */
      async waitForSelector(selector, opts = {}) {
        const live = await this.livePage();
        await live.page.waitForSelector(selector, {
          state: opts.state,
          timeout: opts.timeout ?? this.security.timeoutMs
        });
        return this;
      }
      /** Wait until the predicate is truthy in the page (Puppeteer page.waitForFunction). */
      async waitForFunction(fn, opts = {}, arg) {
        const live = await this.livePage();
        await live.page.waitForFunction(fn, arg, {
          polling: opts.polling,
          timeout: opts.timeout ?? this.security.timeoutMs
        });
        return this;
      }
      /** Wait for a navigation (Puppeteer page.waitForNavigation). */
      async waitForNavigation(opts = {}) {
        const live = await this.livePage();
        await live.page.waitForNavigation({
          timeout: opts.timeout ?? this.security.timeoutMs,
          waitUntil: opts.waitUntil ?? "load"
        });
        return this;
      }
      /** Wait for a request matching a URL pattern (Puppeteer page.waitForRequest). */
      async waitForRequest(pattern, opts = {}) {
        const live = await this.livePage();
        const req = await live.page.waitForRequest(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
        return { url: req.url(), method: req.method() };
      }
      /** Wait for a response matching a URL pattern (Puppeteer page.waitForResponse). */
      async waitForResponse(pattern, opts = {}) {
        const live = await this.livePage();
        const res = await live.page.waitForResponse(pattern, { timeout: opts.timeout ?? this.security.timeoutMs });
        return { url: res.url(), status: res.status(), body: () => res.body().then((b) => b.toString("utf8")) };
      }
      /** Take a screenshot of the live page (Puppeteer page.screenshot). */
      async screenshot(opts = {}) {
        const live = await this.livePage();
        const buf = await live.page.screenshot({
          fullPage: opts.fullPage,
          type: opts.type,
          quality: opts.quality,
          clip: opts.clip,
          omitBackground: opts.omitBackground
        });
        return Buffer.from(buf);
      }
      /** Current DOM serialization (Puppeteer page.content). */
      async content() {
        const live = await this.livePage();
        return live.page.content();
      }
      /** Document title (Puppeteer page.title). */
      async title() {
        const live = await this.livePage();
        return live.page.title();
      }
      /** Visible body text (Puppeteer-adjacent; handy for assertions). */
      async textContent() {
        const live = await this.livePage();
        return live.page.evaluate(() => document.body?.innerText ?? "");
      }
      /** Inject a <style> tag (Puppeteer page.addStyleTag). */
      async addStyleTag(css) {
        const live = await this.livePage();
        const content = typeof css === "string" ? css : css.content;
        const url = typeof css === "string" ? void 0 : css.url;
        if (content !== void 0) await live.page.addStyleTag({ content });
        else if (url) await live.page.addStyleTag({ url });
        return this;
      }
      /** Inject a <script> tag (Puppeteer page.addScriptTag). */
      async addScriptTag(js) {
        const live = await this.livePage();
        const content = typeof js === "string" ? js : js.content;
        const url = typeof js === "string" ? void 0 : js.url;
        if (content !== void 0) await live.page.addScriptTag({ content });
        else if (url) await live.page.addScriptTag({ url });
        return this;
      }
      /** Set the viewport (Puppeteer page.setViewport). */
      async setViewport(viewport) {
        const live = await this.livePage();
        await live.page.setViewportSize({
          width: viewport.width,
          height: viewport.height
        });
        return this;
      }
      /** Override the user agent (Puppeteer page.setUserAgent). */
      async setUserAgent(ua) {
        const live = await this.livePage();
        await live.page.setExtraHTTPHeaders({ "user-agent": ua }).catch(() => void 0);
        await live.context.setExtraHTTPHeaders({ "User-Agent": ua });
        return this;
      }
      /** Emulate a locale and timezone (Puppeteer page.emulate). */
      async emulate(options) {
        const live = await this.livePage();
        if (options.locale) {
          await live.page.addInitScript(
            (locale) => {
              try {
                Object.defineProperty(navigator, "language", { get: () => locale });
              } catch {
              }
            },
            options.locale
          ).catch(() => void 0);
        }
        if (options.timezoneId) {
          try {
            const cdp = await live.context.newCDPSession(live.page);
            await cdp.send("Emulation.setTimezoneOverride", { timezoneId: options.timezoneId });
            await cdp.detach();
          } catch {
          }
        }
        if (options.media) await live.page.emulateMedia({ media: options.media });
        return this;
      }
      /** Go offline / online (Puppeteer page.setOfflineMode). */
      async setOffline(offline) {
        const live = await this.livePage();
        await live.context.setOffline(offline);
        return this;
      }
      /** Set extra HTTP headers for every request (Puppeteer page.setExtraHTTPHeaders). */
      async setExtraHTTPHeaders(headers) {
        const live = await this.livePage();
        await live.context.setExtraHTTPHeaders(headers);
        return this;
      }
      /** Apply headers to a single navigation when the pool page is fresh. */
      async applyHttpHeaders(page, headers) {
        if (!headers) return false;
        await page.setExtraHTTPHeaders(headers);
        return true;
      }
      /** Cookies (Puppeteer page.cookies / page.setCookie). */
      async cookies(urls) {
        const live = await this.livePage();
        const cookies = await live.context.cookies(urls ? Array.isArray(urls) ? urls : [urls] : void 0);
        return cookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite
        }));
      }
      async setCookies(cookies) {
        const live = await this.livePage();
        await live.context.addCookies(
          cookies.map((c) => ({
            name: c.name,
            value: c.value,
            url: c.url,
            domain: c.domain,
            path: c.path
          }))
        );
        return this;
      }
      async clearCookies() {
        const live = await this.livePage();
        await live.context.clearCookies();
        return this;
      }
      /** HTTP basic authentication for the next navigation (Puppeteer page.authenticate). */
      async authenticate(credentials) {
        const live = await this.livePage();
        await live.context.setHTTPCredentials(credentials ?? null).catch(() => void 0);
        return this;
      }
      /** Block URL patterns at the network layer (ad/analytics/asset filtering). */
      async blockUrls(patterns) {
        const live = await this.livePage();
        await live.page.unroute("**/*").catch(() => void 0);
        await live.page.route("**/*", (route) => {
          const url = route.request().url();
          const blocked = patterns.some((p) => typeof p === "string" ? url.includes(p) : p.test(url));
          if (blocked) return route.abort();
          return route.continue();
        });
        return this;
      }
      /** Intercept and rewrite requests matching patterns (Puppeteer page.setRequestInterception). */
      async interceptRequests(patterns, handler) {
        const live = await this.livePage();
        await live.page.unroute("**/*").catch(() => void 0);
        await live.page.route("**/*", (route) => {
          const url = route.request().url();
          const matched = patterns.some((p) => typeof p === "string" ? url.includes(p) : p.test(url));
          if (matched) {
            const result = handler(url, route.request().method());
            if (result) {
              return route.fulfill({
                status: result.status ?? 200,
                contentType: result.contentType ?? "application/json",
                body: result.body ?? ""
              });
            }
          }
          return route.continue();
        });
        return this;
      }
      /** Captured console messages since listening started. */
      async startConsoleCapture() {
        const live = await this.livePage();
        if (this.consoleCapture) return this;
        this.consoleCapture = { messages: [], requestLog: [] };
        live.page.on("console", (msg) => {
          this.consoleCapture?.messages.push({
            type: msg.type(),
            text: msg.text(),
            location: msg.location()
          });
        });
        live.page.on("request", (req) => {
          this.consoleCapture?.requestLog.push({
            url: req.url(),
            method: req.method(),
            resourceType: req.resourceType(),
            status: null,
            failure: null
          });
        });
        live.page.on("requestfailed", (req) => {
          const entry = this.consoleCapture?.requestLog.find((r) => r.url === req.url() && r.status === null);
          if (entry) entry.failure = req.failure()?.errorText ?? "failed";
        });
        live.page.on("response", (res) => {
          const entry = this.consoleCapture?.requestLog.find((r) => r.url === res.url() && r.status === null);
          if (entry) entry.status = res.status();
        });
        return this;
      }
      /** Snapshot of captured console messages and network requests. */
      getConsoleCapture() {
        if (!this.consoleCapture) return { messages: [], requests: [] };
        return { messages: [...this.consoleCapture.messages], requests: [...this.consoleCapture.requestLog] };
      }
      /** Expose a Node callback to the page as window[name] (Puppeteer page.exposeFunction). */
      async exposeFunction(name2, callback) {
        const live = await this.livePage();
        await live.page.exposeFunction(name2, (...args) => callback(...args));
        return this;
      }
      /** Open a file chooser on the live page (Puppeteer page.waitForFileChooser). */
      async setInputFiles(selector, files) {
        const live = await this.livePage();
        await live.page.setInputFiles(
          selector,
          files.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: f.buffer }))
        );
        return this;
      }
      /** Emulate print media before the next toBuffer() ( Puppeteer page.emulateMediaType('print')). */
      async emulateMediaType(media) {
        const live = await this.livePage();
        await live.page.emulateMedia({ media: media ?? void 0 });
        return this;
      }
      /** Current page URL after live navigation. */
      async currentUrl() {
        const live = await this.livePage();
        return live.page.url();
      }
      /** Reload the live page (Puppeteer page.reload). */
      async reload(opts = {}) {
        const live = await this.livePage();
        await live.page.reload({ waitUntil: opts.waitUntil ?? "load" });
        return this;
      }
      /** Go back in history (Puppeteer page.goBack). */
      async goBack(opts = {}) {
        const live = await this.livePage();
        await live.page.goBack({ waitUntil: opts.waitUntil ?? "load" });
        return this;
      }
      /** Go forward in history (Puppeteer page.goForward). */
      async goForward(opts = {}) {
        const live = await this.livePage();
        await live.page.goForward({ waitUntil: opts.waitUntil ?? "load" });
        return this;
      }
      /** Bring the page to front (multi-document setups). */
      async bringToFront() {
        const live = await this.livePage();
        await live.page.bringToFront();
        return this;
      }
      /** Puppeteer-style alias of toBuffer(). */
      async pdf(opts = {}) {
        return this.toBuffer(opts);
      }
      consoleCapture = null;
    };
    ONEXEngine = class _ONEXEngine {
      browser = null;
      launching = null;
      limiter;
      closed = false;
      fonts;
      security;
      backend;
      /** Launch configuration, kept so the browser can be relaunched after a crash. */
      executablePath = null;
      launchArgs = [];
      headless = true;
      /** Count of crash-triggered relaunches (diagnostics). */
      relaunchCount = 0;
      /** Monotonic browser generation; bumped on every (re)launch. */
      epochValue = 0;
      /** Live pages for documents using the interactive API. */
      pagePool;
      /**
       * Kill the browser process (test/diagnostic hook). The next render
       * relaunches it transparently via ensureBrowser().
       */
      async killBrowserForTest() {
        try {
          await this.browser?.close();
        } catch {
        }
        this.browser = null;
      }
      constructor(backend, security) {
        this.backend = backend;
        this.security = security;
        this.fonts = new FontManager();
        this.limiter = new Limiter(security.maxConcurrency);
        const engine = this;
        this.pagePool = new PagePool({
          get epoch() {
            return engine.epochValue;
          },
          ensureBrowser: () => engine.ensureBrowser(),
          newDocumentContext: () => engine.newDocumentContext()
        });
      }
      /** Current browser generation (bumped on every relaunch). */
      get epoch() {
        return this.epochValue;
      }
      /** Fresh, isolated context for a document (resource policy installed). */
      async newDocumentContext() {
        await this.ensureBrowser();
        const context = await this.browser.newContext();
        this.installResourcePolicy(context, this.security);
        return context;
      }
      /**
       * Start the browser if it is not running. Called at launch and again after
       * a crash: Chromium processes die in long-lived servers, and a render
       * should never fail permanently because one browser instance did.
       */
      async ensureBrowser() {
        if (this.browser?.isConnected()) return;
        if (!this.executablePath) throw new Error("Engine has no executable configured");
        if (this.launching) return this.launching;
        this.launching = (async () => {
          const hadCrash = this.browser !== null;
          this.browser = await import_playwright_core.chromium.launch({
            executablePath: this.executablePath ?? void 0,
            headless: this.headless,
            args: this.launchArgs
          });
          this.epochValue++;
          this.browser.on("disconnected", () => {
            if (!this.closed) this.relaunchCount++;
          });
          if (hadCrash) this.relaunchCount++;
        })();
        try {
          await this.launching;
        } finally {
          this.launching = null;
        }
      }
      static async launch(opts = {}) {
        const backend = opts.backend ?? "chromium";
        if (backend !== "chromium") {
          throw new Error(`Unknown backend '${backend}'. ONEX currently supports: chromium.`);
        }
        const security = resolveSecurity(opts.security);
        const engine = new _ONEXEngine(backend, security);
        const exe = await findChromium(opts.executablePath);
        if (!exe) {
          throw new Error(
            "No Chromium executable found. Install one and either pass executablePath, set ONEX_CHROME_PATH, or install a system Chrome/Chromium. ONEX deliberately does not download browsers on install."
          );
        }
        const rootNoSandbox = opts.allowInsecureSandboxForRoot === true && isRoot();
        if (opts.allowInsecureSandboxForRoot === true && !isRoot()) {
          throw new SecurityError(
            "allowInsecureSandboxForRoot was set but the process is not running as root. Run the service as a non-root user instead (see SECURITY.md).",
            "ONEX_INSECURE_SANDBOX_MISUSE"
          );
        }
        const safeArgs = validateArgs(opts.args ?? [], rootNoSandbox);
        const defaultArgs = ["--disable-dev-shm-usage"];
        if (rootNoSandbox) safeArgs.push("--no-sandbox");
        engine.executablePath = exe;
        engine.launchArgs = [...defaultArgs, ...safeArgs];
        engine.headless = opts.headless ?? true;
        engine.security = security;
        await engine.ensureBrowser();
        return engine;
      }
      /** Create a new document bound to this engine. */
      async createDocument() {
        this.assertOpen();
        return new ONEXDocument(this, this.security);
      }
      /** Package version. */
      getVersion() {
        return VERSION;
      }
      /** What this engine instance can do. */
      async getCapabilities() {
        this.assertOpen();
        return {
          backend: this.backend,
          chromiumVersion: this.browser?.version() ?? null,
          features: {
            html5: true,
            css3: true,
            flexbox: true,
            grid: true,
            printBackground: true,
            pageBreakCSS: true,
            taggedPDF: true,
            fontSubsetting: true,
            colorEmoji: true,
            rightToLeft: true,
            verticalWriting: true
          },
          notes: [
            "Chromium shapes text with HarfBuzz: Indic conjuncts, Arabic joining and emoji ZWJ sequences render natively.",
            "Color emoji (CBDT/COLR) are embedded as Type3 glyphs by Chromium; extraction keeps the original Unicode via ActualText.",
            "HTML/CSS support is exactly Chromium print rendering; unsupported features are Chromium bugs, not ONEX ones."
          ]
        };
      }
      /** Inspect a font file (engine convenience). */
      async inspectFontFile(pathOrBuffer) {
        this.assertOpen();
        let input = pathOrBuffer;
        if (typeof pathOrBuffer === "string") {
          input = checkFilePath(pathOrBuffer, this.security, process.cwd());
        }
        return this.fonts.inspectFontFile(input);
      }
      /** List fonts registered in the engine's font manager. */
      listFonts() {
        return this.fonts.list();
      }
      /** Render a document (internal; called by ONEXDocument.toBuffer). */
      async renderInternal(doc, opts) {
        this.assertOpen();
        await this.limiter.acquire();
        let ownedContext = null;
        let reusedLive = false;
        let renderPage = null;
        const timeout = this.security.timeoutMs;
        try {
          const pooled = this.pagePool.peek(doc);
          let page;
          if (pooled && pooled.epoch === this.epochValue) {
            page = pooled.page;
            reusedLive = true;
          } else {
            await this.ensureBrowser();
            ownedContext = await this.browser.newContext();
            this.installResourcePolicy(ownedContext, this.security);
            page = await ownedContext.newPage();
            page.setDefaultTimeout(timeout);
          }
          renderPage = page;
          const url = doc.getUrl();
          const waitUntil = opts.waitUntil ?? "load";
          if (reusedLive) {
            if (url && page.url() === "about:blank") {
              await page.goto(url, { waitUntil, timeout });
            }
          } else if (url) {
            await page.goto(url, { waitUntil, timeout });
          } else {
            const html2 = doc.getHtml() ?? "";
            const lang = doc.getLanguage();
            const wrapped = ensureHtmlDoc(html2, lang);
            await page.setContent(wrapped, { waitUntil, timeout });
          }
          if (opts.emulateMedia) {
            await page.emulateMedia({ media: opts.emulateMedia });
          }
          if (opts.waitForSelector) {
            await page.waitForSelector(opts.waitForSelector, { timeout });
          }
          const html = doc.getHtml() ?? "";
          let wantFallback = opts.fallbackFonts !== false && opts.injectFonts !== false && needsDevanagariFallback(html);
          if (!wantFallback && opts.fallbackFonts !== false && opts.injectFonts !== false) {
            const liveText = await page.evaluate(() => document.body?.innerText ?? "");
            wantFallback = needsDevanagariFallback(liveText);
          }
          if (opts.injectFonts !== false || wantFallback) {
            const registered = this.fonts.list().map((f) => ({
              family: f.family,
              weight: f.weight,
              italic: f.italic,
              bytes: this.fonts.fontBytes(f.id),
              format: f.format
            })).filter((f) => f.bytes);
            const css = buildFontInjectionCss(registered, {
              devanagariFallback: wantFallback,
              skipFallback: !wantFallback
            });
            if (css) {
              await page.addStyleTag({ content: css });
              await page.evaluate(buildFallbackStackScript());
            }
          }
          const meta = doc.getMetadata();
          if (meta.title) {
            await page.evaluate((title) => {
              document.title = title;
            }, meta.title);
          }
          if (opts.waitForImages !== false) {
            await page.evaluate(async () => {
              const imgs = Array.from(document.images);
              await Promise.all(
                imgs.map(
                  (img) => img.complete && img.naturalWidth > 0 ? void 0 : new Promise((res) => {
                    img.addEventListener("load", () => res(), { once: true });
                    img.addEventListener("error", () => res(), { once: true });
                  })
                )
              );
            });
          }
          const maxDpi = opts.maxImageDpi ?? 200;
          const quality = opts.imageQuality ?? 0.82;
          if (maxDpi > 0) {
            await page.evaluate(
              async ({ dpi, q }) => {
                const jobs = [];
                for (const img of Array.from(document.images)) {
                  const w = img.naturalWidth;
                  const h = img.naturalHeight;
                  if (!w || !h) continue;
                  const rect = img.getBoundingClientRect();
                  if (rect.width < 1 || rect.height < 1) continue;
                  const maxW = Math.ceil(rect.width * (dpi / 96) * 1.25);
                  const maxH = Math.ceil(rect.height * (dpi / 96) * 1.25);
                  if (w <= maxW && h <= maxH) continue;
                  const scale = Math.min(maxW / w, maxH / h);
                  const isPng = (img.currentSrc || img.src || "").includes("image/png") || img.src.startsWith("data:image/png");
                  jobs.push(
                    (async () => {
                      try {
                        const c = document.createElement("canvas");
                        c.width = Math.max(1, Math.round(w * scale));
                        c.height = Math.max(1, Math.round(h * scale));
                        const ctx = c.getContext("2d");
                        if (!ctx) return;
                        ctx.drawImage(img, 0, 0, c.width, c.height);
                        const type = isPng ? "image/png" : "image/jpeg";
                        const url2 = c.toDataURL(type, type === "image/jpeg" ? q : void 0);
                        img.src = url2;
                        if (typeof img.decode === "function") {
                          await img.decode().catch(() => void 0);
                        }
                      } catch {
                      }
                    })()
                  );
                }
                await Promise.all(jobs);
              },
              { dpi: maxDpi, q: quality }
            );
          }
          if (!wantFallback && opts.fallbackFonts !== false && opts.injectFonts !== false) {
            const lateText = await page.evaluate(() => document.body?.innerText ?? "");
            if (needsDevanagariFallback(lateText)) {
              const css = buildFontInjectionCss([], { devanagariFallback: true });
              if (css) {
                await page.addStyleTag({ content: css });
                await page.evaluate(buildFallbackStackScript());
              }
            }
          }
          await page.evaluate(() => document.fonts?.ready);
          if (opts.extraWaitMs && opts.extraWaitMs > 0) {
            await page.waitForTimeout(opts.extraWaitMs);
          }
          const format = opts.format ?? "A4";
          const size = opts.size ?? PAGE_FORMATS[format];
          const landscape = opts.landscape ?? false;
          const margins = opts.margins ?? { top: 0, bottom: 0, left: 0, right: 0 };
          const pdfBuffer = await page.pdf({
            // Chromium accepts in/mm/px but rejects 'pt'; convert points → inches.
            width: `${(size.width / 72).toFixed(3)}in`,
            height: `${(size.height / 72).toFixed(3)}in`,
            landscape,
            margin: {
              top: toChromiumLength(margins.top, 0),
              bottom: toChromiumLength(margins.bottom, 0),
              left: toChromiumLength(margins.left, 0),
              right: toChromiumLength(margins.right, 0)
            },
            printBackground: opts.printBackground ?? true,
            preferCSSPageSize: opts.preferCSSPageSize ?? true,
            displayHeaderFooter: Boolean(opts.headerTemplate || opts.footerTemplate),
            headerTemplate: opts.headerTemplate,
            footerTemplate: opts.footerTemplate,
            tagged: opts.tagged ?? false,
            scale: opts.scale && opts.scale > 0 && opts.scale <= 2 ? opts.scale : 1
          });
          const bytes = Buffer.from(pdfBuffer);
          const pageMarkers = countPageObjects(bytes);
          if (pageMarkers > this.security.maxPages) {
            throw new SecurityError(
              `Document has ${pageMarkers} pages (limit ${this.security.maxPages})`,
              "ONEX_TOO_MANY_PAGES"
            );
          }
          return bytes;
        } finally {
          if (!reusedLive) {
            if (renderPage) {
              try {
                await renderPage.close();
              } catch {
              }
            }
            if (ownedContext) {
              try {
                await ownedContext.close();
              } catch {
              }
            }
          }
          this.limiter.release();
        }
      }
      /** Block network requests per the security policy (defense in depth). */
      installResourcePolicy(context, security) {
        void context.route("**/*", (route) => {
          const url = route.request().url();
          const decide = () => {
            try {
              if (url.startsWith("about:") || url.startsWith("data:")) return "continue";
              if (url.startsWith("file:")) return security.allowFileAccess ? "continue" : "abort";
              const parsed = new URL(url);
              if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "abort";
              const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
              if (security.blockedHosts.includes(h)) return "abort";
              if (security.allowedHosts && !security.allowedHosts.includes(h)) return "abort";
              if (security.blockPrivateNetwork) {
                if (h === "localhost" || h.endsWith(".localhost") || h === "0.0.0.0" || h === "[::1]" || h === "::1" || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h)) {
                  return "abort";
                }
              }
              return "continue";
            } catch {
              return "abort";
            }
          };
          return decide() === "continue" ? route.continue() : route.abort();
        });
      }
      /** Close the browser and free resources. Idempotent. */
      async close() {
        if (this.closed) return;
        this.closed = true;
        await this.pagePool.releaseAll();
        try {
          await this.browser?.close();
        } catch {
        }
        this.browser = null;
      }
      assertOpen() {
        if (this.closed) throw new Error("Engine is closed");
      }
    };
    LENGTH_UNITS = {
      pt: 1,
      px: 0.75,
      // 96 CSS px per inch
      in: 72,
      mm: 72 / 25.4,
      cm: 72 / 2.54,
      pc: 12
    };
    ONEX = {
      launch: ONEXEngine.launch,
      version: VERSION
    };
  }
});

// src/cli.ts
var import_promises3 = require("node:fs/promises");
var import_node_path5 = require("node:path");
var EXIT_OK = 0;
var EXIT_ERROR = 1;
var EXIT_USAGE = 2;
var EXIT_SECURITY = 3;
function parseArgs(argv) {
  const positional = [];
  const flags = /* @__PURE__ */ new Map();
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq >= 0) {
        flags.set(a.slice(2, eq), a.slice(eq + 1));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        flags.set(a.slice(2), argv[i + 1]);
        i++;
      } else {
        flags.set(a.slice(2), true);
      }
    } else {
      positional.push(a);
    }
    i++;
  }
  return { command: positional[0] ?? "", positional: positional.slice(1), flags };
}
function usage() {
  return `ONEX \u2014 universal multilingual PDF engine

Usage:
  onex render <input.html> <output.pdf> [--optimize none|fast|balanced|maximum]
                                      [--format A4|A3|A5|Letter|Legal]
                                      [--landscape] [--no-background] [--timeout <ms>]
  onex inspect <file.pdf>
  onex optimize <in.pdf> <out.pdf> [--level none|fast|balanced|maximum]
  onex validate <file.pdf>
  onex fonts [<font-file>]
  onex version
`;
}
async function main() {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));
  if (!command || command === "help" || flags.get("help") === true) {
    process.stdout.write(usage());
    return command ? EXIT_OK : EXIT_USAGE;
  }
  switch (command) {
    case "version": {
      const { VERSION: VERSION2 } = await Promise.resolve().then(() => (init_src(), src_exports));
      process.stdout.write(`onex ${VERSION2}
`);
      return EXIT_OK;
    }
    case "render": {
      if (positional.length < 2) {
        process.stderr.write("render requires <input.html> and <output.pdf>\n");
        return EXIT_USAGE;
      }
      const [input, output] = positional;
      const { ONEXEngine: ONEXEngine2 } = await Promise.resolve().then(() => (init_src(), src_exports));
      const html = await (0, import_promises3.readFile)((0, import_node_path5.resolve)(input), "utf8");
      const engine = await ONEXEngine2.launch({
        security: { allowFileAccess: true, timeoutMs: Number(flags.get("timeout") ?? 3e4) }
      });
      try {
        const doc = await engine.createDocument();
        await doc.setContent(html);
        const optimizeLevel = flags.get("optimize") ?? "balanced";
        if (!["none", "fast", "balanced", "maximum"].includes(optimizeLevel)) {
          process.stderr.write(`Unknown optimize level: ${optimizeLevel}
`);
          return EXIT_USAGE;
        }
        await doc.save(output, {
          optimize: optimizeLevel,
          format: flags.get("format") ?? "A4",
          landscape: flags.get("landscape") === true,
          printBackground: flags.get("no-background") !== true
        });
        const report = await doc.inspect();
        const opt = report.optimization;
        process.stdout.write(
          `rendered ${output}: ${report.byteLength} bytes, ${report.pageCount} page(s)` + (opt ? `, optimized from ${opt.originalBytes} bytes (-${opt.savedPercent.toFixed(1)}%)` : "") + "\n"
        );
      } finally {
        await engine.close();
      }
      return EXIT_OK;
    }
    case "inspect": {
      if (positional.length < 1) {
        process.stderr.write("inspect requires <file.pdf>\n");
        return EXIT_USAGE;
      }
      const { inspectPdf: inspectPdf2 } = await Promise.resolve().then(() => (init_inspect(), inspect_exports));
      const bytes = await (0, import_promises3.readFile)((0, import_node_path5.resolve)(positional[0]));
      const info = inspectPdf2(bytes);
      const lines = [
        `File:         ${positional[0]}`,
        `Pages:        ${info.pageCount}`,
        `PDF version:  ${info.pdfVersion}`,
        `Page size:    ${info.pageSize ? `${info.pageSize.width} x ${info.pageSize.height} pt` : "n/a"}`,
        `Objects:      ${info.objects} (${info.streams} streams)`,
        `File size:    ${info.fileSize} bytes`,
        `Encrypted:    ${info.encrypted}`,
        `Fonts (${info.fonts.length}):`,
        ...info.fonts.map(
          (f) => `  ${f.baseName} [${f.subtype}] embedded=${f.embedded} subset=${f.subset} toUnicode=${f.toUnicode}${f.type3 ? " (color-glyph Type3)" : ""}`
        )
      ];
      if (info.images.length > 0) {
        lines.push(`Images (${info.images.length}):`);
        for (const im of info.images) {
          lines.push(`  ${im.width}x${im.height} ${im.filter} ${im.colorSpace} (${im.bytes} bytes)`);
        }
      }
      if (Object.keys(info.metadata).length > 0) {
        lines.push("Metadata:");
        for (const [k, v] of Object.entries(info.metadata)) lines.push(`  ${k}: ${v}`);
      }
      process.stdout.write(lines.join("\n") + "\n");
      return EXIT_OK;
    }
    case "optimize": {
      if (positional.length < 2) {
        process.stderr.write("optimize requires <in.pdf> <out.pdf>\n");
        return EXIT_USAGE;
      }
      const { optimizePdf: optimizePdf2 } = await Promise.resolve().then(() => (init_optimize(), optimize_exports));
      const bytes = await (0, import_promises3.readFile)((0, import_node_path5.resolve)(positional[0]));
      const level = flags.get("level") ?? "balanced";
      if (!["none", "fast", "balanced", "maximum"].includes(level)) {
        process.stderr.write(`Unknown level: ${level}
`);
        return EXIT_USAGE;
      }
      const { bytes: out, report } = optimizePdf2(bytes, { level });
      await (0, import_promises3.writeFile)((0, import_node_path5.resolve)(positional[1]), out);
      process.stdout.write(
        `${positional[0]} -> ${positional[1]}: ${report.originalBytes} -> ${report.optimizedBytes} bytes (-${report.savedPercent.toFixed(1)}%), objects ${report.objectsBefore} -> ${report.objectsAfter}, duplicate streams removed: ${report.duplicateStreamsRemoved}
`
      );
      return EXIT_OK;
    }
    case "validate": {
      if (positional.length < 1) {
        process.stderr.write("validate requires <file.pdf>\n");
        return EXIT_USAGE;
      }
      const { validatePdf: validatePdf2 } = await Promise.resolve().then(() => (init_inspect(), inspect_exports));
      const bytes = await (0, import_promises3.readFile)((0, import_node_path5.resolve)(positional[0]));
      const result = validatePdf2(bytes);
      for (const issue of result.issues) {
        const tag = issue.level === "error" ? "ERROR" : issue.level === "warning" ? "WARNING" : "INFO";
        process.stdout.write(`${tag}: ${issue.message}
`);
      }
      process.stdout.write(result.valid ? "valid\n" : `invalid (${result.errors} errors, ${result.warnings} warnings)
`);
      return result.valid ? EXIT_OK : EXIT_ERROR;
    }
    case "fonts": {
      const target = positional[0];
      if (target) {
        const { inspectFont: inspectFont2 } = await Promise.resolve().then(() => (init_src(), src_exports));
        const report = await inspectFont2((0, import_node_path5.resolve)(target));
        const lines = [
          `Font:         ${report.family} ${report.subfamily}`,
          `PS name:      ${report.postScriptName}`,
          `Format:       ${report.format}`,
          `Weight:       ${report.weight}${report.italic ? " italic" : ""}`,
          `Glyphs:       ${report.totalGlyphs}`,
          `Code points:  ${report.coveredCodePoints}`,
          `Source:       ${report.source}`,
          `Tables:       ${report.tables.join(" ")}`,
          `Color tables: ${report.colorSupport.length ? report.colorSupport.join(" ") : "none"}`,
          `Scripts with coverage:`
        ];
        for (const s of report.supportedScripts) {
          lines.push(`  ${s.script}: ${(s.coverage * 100).toFixed(0)}% of sample`);
        }
        process.stdout.write(lines.join("\n") + "\n");
      } else {
        const { FontManager: FontManager2 } = await Promise.resolve().then(() => (init_fonts(), fonts_exports));
        const fm = new FontManager2();
        process.stdout.write(
          'No fonts registered. Register fonts in code:\n  await engine.fonts.register("./my-font.ttf")\nInspect a font file directly:\n  onex fonts ./my-font.ttf\n'
        );
      }
      return EXIT_OK;
    }
    default:
      process.stderr.write(`Unknown command: ${command}

${usage()}`);
      return EXIT_USAGE;
  }
}
main().catch((err) => {
  const e = err;
  if (e?.name === "SecurityError" || e?.code?.startsWith("ONEX_")) {
    process.stderr.write(`security error: ${e.message}
`);
    process.exit(EXIT_SECURITY);
  }
  process.stderr.write(`error: ${e?.message ?? String(err)}
`);
  process.exit(EXIT_ERROR);
}).then((code) => {
  if (code !== void 0 && code !== 0) process.exit(code);
});
