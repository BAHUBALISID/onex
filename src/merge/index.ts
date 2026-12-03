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
  str,
  textString,
  type IndirectObject,
  type PdfDict,
  type PdfObject,
  type ParsedPdf,
} from '../pdf/objects.js';
import { parsePdf, deref } from '../pdf/parser.js';
import { writePdf } from '../pdf/writer.js';
import { optimizePdf } from '../optimize/index.js';
import { assertNotSignedForMutation } from '../pdf/signature-guard.js';

export interface MergeOptions {
  title?: string;
  deduplicateResources?: boolean;
  allowModifySigned?: boolean;
}

export interface MergeResult {
  bytes: Buffer;
  pageCount: number;
  documentCount: number;
  duplicateStreamsRemoved: number;
  duplicateObjectsRemoved: number;
}

export interface ExtractPagesResult {
  bytes: Buffer;
  pageCount: number;
}

export interface SplitOptions {
  chunkSize?: number;
  ranges?: Array<string | number[]>;
}

export interface WatermarkOptions {
  text: string;
  opacity?: number;
  fontSize?: number;
  angle?: number;
  color?: [number, number, number];
  position?: 'diagonal' | 'center' | 'top' | 'bottom';
  pages?: number[] | 'all';
  allowModifySigned?: boolean;
}

interface LeafPageEntry {
  origObjNum: number;
  dict: PdfDict;
  inheritedMediaBox?: PdfObject;
  inheritedCropBox?: PdfObject;
  inheritedResources?: PdfObject;
  inheritedRotate?: PdfObject;
}

function findObjNum(parsed: ParsedPdf, target: PdfDict): number {
  for (const [num, io] of parsed.objects) {
    if (io.object === target) return num;
  }
  return -1;
}

function collectLeafPages(parsed: ParsedPdf): LeafPageEntry[] {
  const root = deref(parsed, parsed.trailer.map.get('Root'));
  const catalog = isDict(root) ? root : undefined;
  const pagesRef = catalog?.map.get('Pages');
  const pagesObj = deref(parsed, pagesRef);
  if (!isDict(pagesObj)) return [];

  const leaves: LeafPageEntry[] = [];
  const walk = (
    node: PdfDict,
    inherited: { mediaBox?: PdfObject; cropBox?: PdfObject; resources?: PdfObject; rotate?: PdfObject },
    depth: number,
  ): void => {
    if (depth > 50) return;
    const mediaBox = node.map.get('MediaBox') ?? inherited.mediaBox;
    const cropBox = node.map.get('CropBox') ?? inherited.cropBox;
    const resources = node.map.get('Resources') ?? inherited.resources;
    const rotate = node.map.get('Rotate') ?? inherited.rotate;

    const kidsRaw = deref(parsed, node.map.get('Kids'));
    if (isArray(kidsRaw)) {
      for (const kidRef of kidsRaw.items) {
        const kid = deref(parsed, kidRef);
        if (isDict(kid)) {
          walk(kid, { mediaBox, cropBox, resources, rotate }, depth + 1);
        }
      }
      return;
    }

    const type = node.map.get('Type');
    if (isName(type) && type.name === 'Pages') return;
    leaves.push({
      origObjNum: findObjNum(parsed, node),
      dict: node,
      inheritedMediaBox: mediaBox,
      inheritedCropBox: cropBox,
      inheritedResources: resources,
      inheritedRotate: rotate,
    });
  };

  walk(pagesObj, {}, 0);
  return leaves;
}

function remapObjectRefs(obj: PdfObject | undefined, mapping: Map<number, number>, depth = 0): PdfObject | undefined {
  if (depth > 100 || obj === undefined || obj === null) return obj;
  if (isRef(obj)) {
    const to = mapping.get(obj.num);
    return to !== undefined ? ref(to, 0) : obj;
  }
  if (isDict(obj)) {
    const m = new Map<string, PdfObject>();
    for (const [k, v] of obj.map) m.set(k, remapObjectRefs(v, mapping, depth + 1) as PdfObject);
    return dict(m);
  }
  if (isArray(obj)) return array(obj.items.map((v) => remapObjectRefs(v, mapping, depth + 1) as PdfObject));
  if (isStream(obj)) {
    const m = new Map<string, PdfObject>();
    for (const [k, v] of obj.dict.map) m.set(k, remapObjectRefs(v, mapping, depth + 1) as PdfObject);
    return { ...obj, dict: dict(m) };
  }
  return obj;
}

function buildPageDictWithInherited(
  leaf: LeafPageEntry,
  parentRef: PdfObject,
  mapFn: (o: PdfObject | undefined) => PdfObject | undefined,
): PdfDict {
  const m = new Map<string, PdfObject>();
  for (const [k, v] of leaf.dict.map) {
    m.set(k, mapFn(v) as PdfObject);
  }
  m.set('Parent', parentRef);
  if (!m.has('MediaBox') && leaf.inheritedMediaBox !== undefined) {
    m.set('MediaBox', mapFn(leaf.inheritedMediaBox) as PdfObject);
  }
  if (!m.has('CropBox') && leaf.inheritedCropBox !== undefined) {
    m.set('CropBox', mapFn(leaf.inheritedCropBox) as PdfObject);
  }
  if (!m.has('Resources') && leaf.inheritedResources !== undefined) {
    m.set('Resources', mapFn(leaf.inheritedResources) as PdfObject);
  }
  if (!m.has('Rotate') && leaf.inheritedRotate !== undefined) {
    m.set('Rotate', mapFn(leaf.inheritedRotate) as PdfObject);
  }
  return dict(m);
}

export function mergePdfs(inputs: Buffer[], opts: MergeOptions = {}): MergeResult {
  if (inputs.length === 0) throw new Error('mergePdfs requires at least one input');
  const parsedDocs = inputs.map((b) => parsePdf(b));
  for (const pd of parsedDocs) {
    assertNotSignedForMutation(pd, 'merge signed PDFs', opts.allowModifySigned);
  }

  const objects = new Map<number, IndirectObject>();
  let next = 3;
  const kids: PdfObject[] = [];
  let realPageCount = 0;

  for (const parsed of parsedDocs) {
    const mapping = new Map<number, number>();
    for (const num of parsed.objects.keys()) {
      mapping.set(num, next++);
    }
    for (const [num, io] of parsed.objects) {
      if (io.object === null) continue;
      const newNum = mapping.get(num)!;
      objects.set(newNum, { num: newNum, gen: 0, object: remapObjectRefs(io.object, mapping)! });
    }

    const leaves = collectLeafPages(parsed);
    for (const leaf of leaves) {
      const target = leaf.origObjNum >= 0 ? mapping.get(leaf.origObjNum)! : next++;
      const pageDict = buildPageDictWithInherited(leaf, ref(2, 0), (o) => remapObjectRefs(o, mapping));
      objects.set(target, { num: target, gen: 0, object: pageDict });
      kids.push(ref(target, 0));
      realPageCount++;
    }
  }

  objects.set(1, {
    num: 1,
    gen: 0,
    object: dict(new Map<string, PdfObject>([
      ['Type', name('Catalog')],
      ['Pages', ref(2, 0)],
    ])),
  });
  objects.set(2, {
    num: 2,
    gen: 0,
    object: dict(new Map<string, PdfObject>([
      ['Type', name('Pages')],
      ['Count', realPageCount],
      ['Kids', array(kids)],
    ])),
  });

  const infoNum = next++;
  objects.set(infoNum, {
    num: infoNum,
    gen: 0,
    object: dict(new Map<string, PdfObject>([
      ['Producer', textString('ONEX pdf')],
      ...(opts.title ? ([['Title', textString(opts.title)]] as [string, PdfObject][]) : []),
    ])),
  });

  const working: ParsedPdf = {
    objects,
    trailer: dict(new Map<string, PdfObject>([
      ['Root', ref(1, 0)],
      ['Info', ref(infoNum, 0)],
      ['Size', next],
    ])),
    bytes: Buffer.from('%PDF-1.7\n'),
    maxObjNum: next - 1,
    startXref: 0,
  };

  if (opts.deduplicateResources !== false) {
    const opt = optimizePdf(working, { level: 'balanced', stripMetadata: false, allowModifySigned: opts.allowModifySigned });
    return {
      bytes: opt.bytes,
      pageCount: realPageCount,
      documentCount: inputs.length,
      duplicateStreamsRemoved: opt.report.duplicateStreamsRemoved,
      duplicateObjectsRemoved: opt.report.duplicateObjectsRemoved,
    };
  }

  const written = writePdf(working, { objectStreams: true, compressionLevel: 6 });
  return {
    bytes: written.bytes,
    pageCount: realPageCount,
    documentCount: inputs.length,
    duplicateStreamsRemoved: 0,
    duplicateObjectsRemoved: 0,
  };
}

export function parsePageSelection(selection: string | number[], totalPages: number): number[] {
  if (Array.isArray(selection)) {
    const out: number[] = [];
    for (const p of selection) {
      if (!Number.isInteger(p) || p < 1 || p > totalPages) {
        throw new Error(`Invalid page number ${p} (document has ${totalPages} pages)`);
      }
      out.push(p);
    }
    if (out.length === 0) throw new Error('At least one page must be selected');
    return out;
  }

  const trimmed = selection.trim();
  if (!trimmed) throw new Error('Page range string cannot be empty');
  const out: number[] = [];
  for (const part of trimmed.split(',')) {
    const seg = part.trim();
    const rangeMatch = seg.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = parseInt(rangeMatch[1], 10);
      const end = parseInt(rangeMatch[2], 10);
      if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
        throw new Error(`Page range "${seg}" out of bounds (1..${totalPages})`);
      }
      const step = start <= end ? 1 : -1;
      for (let i = start; step > 0 ? i <= end : i >= end; i += step) out.push(i);
    } else if (/^\d+$/.test(seg)) {
      const p = parseInt(seg, 10);
      if (p < 1 || p > totalPages) {
        throw new Error(`Page ${p} out of bounds (1..${totalPages})`);
      }
      out.push(p);
    } else {
      throw new Error(`Invalid page selector token: "${seg}"`);
    }
  }
  if (out.length === 0) throw new Error('No pages selected');
  return out;
}

export function extractPages(
  input: Buffer,
  pages: number[] | string,
  opts: { allowModifySigned?: boolean } = {},
): ExtractPagesResult {
  const parsed = parsePdf(input);
  assertNotSignedForMutation(parsed, 'extract pages from signed PDF', opts.allowModifySigned);
  const leaves = collectLeafPages(parsed);
  if (leaves.length === 0) throw new Error('Input PDF has no pages');
  const selectedNums = parsePageSelection(pages, leaves.length);

  const objects = new Map<number, IndirectObject>();
  let next = 3;
  const mapping = new Map<number, number>();
  for (const num of parsed.objects.keys()) {
    mapping.set(num, next++);
  }
  for (const [num, io] of parsed.objects) {
    if (io.object === null) continue;
    const newNum = mapping.get(num)!;
    objects.set(newNum, { num: newNum, gen: 0, object: remapObjectRefs(io.object, mapping)! });
  }

  const kids: PdfObject[] = [];
  for (const oneBased of selectedNums) {
    const leaf = leaves[oneBased - 1];
    const pageObjNum = next++;
    const pageDict = buildPageDictWithInherited(leaf, ref(2, 0), (o) => remapObjectRefs(o, mapping));
    objects.set(pageObjNum, { num: pageObjNum, gen: 0, object: pageDict });
    kids.push(ref(pageObjNum, 0));
  }

  objects.set(1, {
    num: 1,
    gen: 0,
    object: dict(new Map<string, PdfObject>([
      ['Type', name('Catalog')],
      ['Pages', ref(2, 0)],
    ])),
  });
  objects.set(2, {
    num: 2,
    gen: 0,
    object: dict(new Map<string, PdfObject>([
      ['Type', name('Pages')],
      ['Count', kids.length],
      ['Kids', array(kids)],
    ])),
  });

  const working: ParsedPdf = {
    objects,
    trailer: dict(new Map<string, PdfObject>([
      ['Root', ref(1, 0)],
      ['Size', next],
    ])),
    bytes: input,
    maxObjNum: next - 1,
    startXref: 0,
  };

  const opt = optimizePdf(working, { level: 'balanced', stripMetadata: false, allowModifySigned: opts.allowModifySigned });
  return {
    bytes: opt.bytes,
    pageCount: kids.length,
  };
}

export function splitPdf(input: Buffer, opts: SplitOptions = {}): Buffer[] {
  const parsed = parsePdf(input);
  const leaves = collectLeafPages(parsed);
  if (leaves.length === 0) throw new Error('Input PDF has no pages');

  if (opts.ranges && opts.ranges.length > 0) {
    return opts.ranges.map((r) => extractPages(input, r).bytes);
  }

  const chunkSize = Math.max(1, Math.floor(opts.chunkSize ?? 1));
  const out: Buffer[] = [];
  for (let i = 1; i <= leaves.length; i += chunkSize) {
    const end = Math.min(leaves.length, i + chunkSize - 1);
    const nums: number[] = [];
    for (let p = i; p <= end; p++) nums.push(p);
    out.push(extractPages(input, nums).bytes);
  }
  return out;
}

const WIN_ANSI_EXTRAS: Record<string, number> = {
  '\u20ac': 0x80,
  '\u2018': 0x91,
  '\u2019': 0x92,
  '\u201c': 0x93,
  '\u201d': 0x94,
  '\u2022': 0x95,
  '\u2013': 0x96,
  '\u2014': 0x97,
  '\u2122': 0x99,
};

function normalizeWatermarkDisplayText(raw: string): string {
  const clean = raw.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\u20b9/g, 'Rs.').trim();
  if (clean.length > 500) {
    throw new Error('Watermark text exceeds maximum length of 500 characters');
  }
  return clean;
}

function escapePdfLiteralText(clean: string): string {
  let out = '';
  for (const ch of clean) {
    const code = ch.charCodeAt(0);
    if (ch === '\\' || ch === '(' || ch === ')') {
      out += '\\' + ch;
    } else if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else if (WIN_ANSI_EXTRAS[ch] !== undefined) {
      out += '\\' + WIN_ANSI_EXTRAS[ch].toString(8).padStart(3, '0');
    } else if (code >= 0xa0 && code <= 0xff) {
      out += '\\' + code.toString(8).padStart(3, '0');
    } else {
      out += '?';
    }
  }
  return out;
}

function resolveMediaBoxRect(parsed: ParsedPdf, leaf: LeafPageEntry): [number, number, number, number] {
  const mb = deref(parsed, leaf.dict.map.get('MediaBox') ?? leaf.inheritedMediaBox);
  if (isArray(mb) && mb.items.length >= 4) {
    const nums = mb.items.slice(0, 4).map((x) => (typeof x === 'number' ? x : 0));
    if (nums[2] > nums[0] && nums[3] > nums[1]) {
      return [nums[0], nums[1], nums[2], nums[3]];
    }
  }
  return [0, 0, 595, 842];
}

function resolveLeafRotation(parsed: ParsedPdf, leaf: LeafPageEntry): number {
  const raw = deref(parsed, leaf.dict.map.get('Rotate') ?? leaf.inheritedRotate);
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const norm = ((Math.round(raw) % 360) + 360) % 360;
  return norm === 90 || norm === 180 || norm === 270 ? norm : 0;
}

export function watermarkPdf(input: Buffer, opts: WatermarkOptions): Buffer {
  if (!opts || typeof opts.text !== 'string' || !opts.text.trim()) {
    throw new Error('watermarkPdf requires non-empty text');
  }
  const displayText = normalizeWatermarkDisplayText(opts.text);
  const safeText = escapePdfLiteralText(displayText);
  const opacity = Math.min(1, Math.max(0.02, opts.opacity ?? 0.18));
  const fontSize = Math.min(300, Math.max(6, opts.fontSize ?? 48));
  const position = opts.position ?? 'diagonal';
  const angleDeg = opts.angle ?? (position === 'diagonal' ? 45 : 0);
  const color = opts.color ?? [0.55, 0.55, 0.55];
  const r = Math.min(1, Math.max(0, color[0]));
  const g = Math.min(1, Math.max(0, color[1]));
  const b = Math.min(1, Math.max(0, color[2]));

  const parsed = parsePdf(input);
  assertNotSignedForMutation(parsed, 'watermark signed PDF', opts.allowModifySigned);
  const leaves = collectLeafPages(parsed);
  if (leaves.length === 0) throw new Error('Input PDF has no pages');

  const targetSet =
    opts.pages && opts.pages !== 'all'
      ? new Set(parsePageSelection(opts.pages, leaves.length))
      : null;

  let next = parsed.maxObjNum + 1;
  const fontObjNum = next++;
  parsed.objects.set(fontObjNum, {
    num: fontObjNum,
    gen: 0,
    object: dict({
      Type: name('Font'),
      Subtype: name('Type1'),
      BaseFont: name('Helvetica-Bold'),
      Encoding: name('WinAnsiEncoding'),
    }),
  });

  const gsObjNum = next++;
  parsed.objects.set(gsObjNum, {
    num: gsObjNum,
    gen: 0,
    object: dict({
      Type: name('ExtGState'),
      ca: opacity,
      CA: opacity,
    }),
  });

  const qSaveNum = next++;
  parsed.objects.set(qSaveNum, {
    num: qSaveNum,
    gen: 0,
    object: { kind: 'stream', dict: dict({}), raw: Buffer.from('q\n', 'latin1') },
  });

  const qRestoreNum = next++;
  parsed.objects.set(qRestoreNum, {
    num: qRestoreNum,
    gen: 0,
    object: { kind: 'stream', dict: dict({}), raw: Buffer.from('\nQ\n', 'latin1') },
  });

  leaves.forEach((leaf, idx) => {
    const pageNum = idx + 1;
    if (targetSet && !targetSet.has(pageNum)) return;

    const [x0, y0, x1, y1] = resolveMediaBoxRect(parsed, leaf);
    const pw = x1 - x0;
    const ph = y1 - y0;
    const rot = resolveLeafRotation(parsed, leaf);
    let cx = x0 + pw / 2;
    let cy = y0 + ph / 2;
    const topOff = Math.max(24, fontSize * 1.4);
    const botOff = Math.max(20, fontSize * 0.9);
    if (position === 'top') {
      if (rot === 90) cx = x0 + topOff;
      else if (rot === 180) cy = y0 + topOff;
      else if (rot === 270) cx = x1 - topOff;
      else cy = y1 - topOff;
    } else if (position === 'bottom') {
      if (rot === 90) cx = x1 - botOff;
      else if (rot === 180) cy = y1 - botOff;
      else if (rot === 270) cx = x0 + botOff;
      else cy = y0 + botOff;
    }

    const rad = ((angleDeg + rot) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const approxWidth = displayText.length * fontSize * 0.52;
    const dx = -approxWidth / 2;
    const dy = -fontSize * 0.35;
    const tx = cx + dx * cos - dy * sin;
    const ty = cy + dx * sin + dy * cos;

    const streamOps = [
      'q',
      '/ONEXGS gs',
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
      'BT',
      `/ONEXWMF ${fontSize.toFixed(2)} Tf`,
      `${cos.toFixed(5)} ${sin.toFixed(5)} ${(-sin).toFixed(5)} ${cos.toFixed(5)} ${tx.toFixed(2)} ${ty.toFixed(2)} Tm`,
      `(${safeText}) Tj`,
      'ET',
      'Q',
      '',
    ].join('\n');

    const overlayNum = next++;
    parsed.objects.set(overlayNum, {
      num: overlayNum,
      gen: 0,
      object: { kind: 'stream', dict: dict({}), raw: Buffer.from(streamOps, 'latin1') },
    });

    const pageMap = new Map(leaf.dict.map);
    const existingContents = pageMap.get('Contents');
    const contentRefs: PdfObject[] = [ref(qSaveNum, 0)];
    if (isRef(existingContents)) {
      contentRefs.push(existingContents);
    } else if (isArray(existingContents)) {
      contentRefs.push(...existingContents.items);
    } else {
      const resolvedArr = deref(parsed, existingContents);
      if (isArray(resolvedArr)) contentRefs.push(...resolvedArr.items);
    }
    contentRefs.push(ref(qRestoreNum, 0), ref(overlayNum, 0));
    pageMap.set('Contents', array(contentRefs));

    const resRaw = deref(parsed, pageMap.get('Resources') ?? leaf.inheritedResources);
    const resMap = isDict(resRaw) ? new Map(resRaw.map) : new Map<string, PdfObject>();

    const fontDictRaw = deref(parsed, resMap.get('Font'));
    const fontMap = isDict(fontDictRaw) ? new Map(fontDictRaw.map) : new Map<string, PdfObject>();
    fontMap.set('ONEXWMF', ref(fontObjNum, 0));
    resMap.set('Font', dict(fontMap));

    const gsDictRaw = deref(parsed, resMap.get('ExtGState'));
    const gsMap = isDict(gsDictRaw) ? new Map(gsDictRaw.map) : new Map<string, PdfObject>();
    gsMap.set('ONEXGS', ref(gsObjNum, 0));
    resMap.set('ExtGState', dict(gsMap));

    pageMap.set('Resources', dict(resMap));

    if (leaf.origObjNum >= 0) {
      parsed.objects.set(leaf.origObjNum, { num: leaf.origObjNum, gen: 0, object: dict(pageMap) });
    }
  });

  parsed.maxObjNum = next - 1;
  const written = writePdf(parsed, { objectStreams: true, compressionLevel: 6 });
  return written.bytes;
}
