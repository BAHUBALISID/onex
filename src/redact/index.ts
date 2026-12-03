import {
  array,
  dict,
  isArray,
  isDict,
  isName,
  isStream,
  name,
  type PdfDict,
  type PdfObject,
  type PdfStream,
  type ParsedPdf,
} from '../pdf/objects.js';
import { decodeStream, deref, parsePdf } from '../pdf/parser.js';
import { assertNotSignedForMutation } from '../pdf/signature-guard.js';
import { writePdf } from '../pdf/writer.js';
import { optimizePdf } from '../optimize/index.js';
import { SecurityError } from '../security.js';
import { extractText } from '../inspect/index.js';
import {
  collectLeafPages,
  decodeWithFontMap,
  isValidGstin,
  loadResources,
  mulMatrix,
  tokenizeContentStream,
  type Matrix6,
  type ResourceFontsAndForms,
  type StreamToken,
} from '../extract/tables.js';

export type PiiCategory = 'aadhaar' | 'pan' | 'gstin' | 'phone' | 'ifsc' | 'email' | 'creditCard';

export interface RedactionRegion {
  page: number;
  x: number;
  y: number;
  w?: number;
  h?: number;
  width?: number;
  height?: number;
}

export interface RedactPdfOptions {
  detect?: PiiCategory[];
  search?: Array<string | RegExp>;
  regions?: RedactionRegion[];
  burnIn?: boolean;
  burnColor?: [number, number, number];
  scrubMetadata?: boolean;
  verify?: boolean;
  allowModifySigned?: boolean;
}

export interface RedactMatchRecord {
  page: number;
  category: string;
  preview: string;
  bbox: { x: number; y: number; width: number; height: number };
}

export interface RedactReport {
  redactions: number;
  verified: boolean;
  leaks: string[];
  matches: RedactMatchRecord[];
}

export interface RedactPdfResult {
  bytes: Buffer;
  report: RedactReport;
}

function isValidLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function findPatternMatchesInText(
  text: string,
  detect: PiiCategory[],
  search: Array<string | RegExp>,
): Array<{ start: number; end: number; category: string; matched: string }> {
  const hits: Array<{ start: number; end: number; category: string; matched: string }> = [];

  const scanRegex = (re: RegExp, category: string, filter?: (val: string) => boolean): void => {
    const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
    const r = new RegExp(re.source, flags);
    let m: RegExpExecArray | null;
    while ((m = r.exec(text))) {
      if (m[0].length === 0) {
        r.lastIndex++;
        continue;
      }
      if (!filter || filter(m[0])) {
        hits.push({ start: m.index, end: m.index + m[0].length, category, matched: m[0] });
      }
    }
  };

  for (const cat of detect) {
    if (cat === 'aadhaar') {
      scanRegex(/(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, 'aadhaar');
    } else if (cat === 'pan') {
      scanRegex(/\b[A-Z]{5}\d{4}[A-Z]\b/g, 'pan');
    } else if (cat === 'gstin') {
      scanRegex(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, 'gstin', (v) => isValidGstin(v));
    } else if (cat === 'phone') {
      scanRegex(/(?<!\d)(?:\+91[\s-]?)?[6-9]\d{9}(?!\d)/g, 'phone');
    } else if (cat === 'ifsc') {
      scanRegex(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, 'ifsc');
    } else if (cat === 'email') {
      scanRegex(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, 'email');
    } else if (cat === 'creditCard') {
      scanRegex(/(?<!\d)(?:\d[\s-]?){13,19}(?!\d)/g, 'creditCard', (v) => isValidLuhn(v.replace(/[\s-]/g, '')));
    }
  }

  for (const term of search) {
    if (typeof term === 'string') {
      if (!term) continue;
      let idx = 0;
      while ((idx = text.indexOf(term, idx)) >= 0) {
        hits.push({ start: idx, end: idx + term.length, category: 'search', matched: term });
        idx += term.length;
      }
    } else if (term instanceof RegExp) {
      scanRegex(term, 'search');
    }
  }

  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  return hits;
}

function serializeHexBytes(raw: Buffer): string {
  return '<' + raw.toString('hex') + '>';
}

function serializeStreamToken(tok: StreamToken): string {
  if (tok.kind === 'num') {
    return Number.isInteger(tok.val) ? String(tok.val) : String(parseFloat(tok.val.toFixed(4)));
  }
  if (tok.kind === 'str') return serializeHexBytes(tok.raw);
  if (tok.kind === 'name') return '/' + tok.val;
  if (tok.kind === 'op') return tok.val;
  if (tok.kind === 'arr') return '[' + tok.items.map(serializeStreamToken).join(' ') + ']';
  return '<<>>';
}

interface CharMapSegment {
  byteStart: number;
  byteLen: number;
  text: string;
}

function decodeCharSegments(raw: Buffer, cmap: Map<number, string> | null): CharMapSegment[] {
  const out: CharMapSegment[] = [];
  if (cmap && cmap.size > 0) {
    let useTwo = false;
    if (raw.length % 2 === 0 && raw.length > 0) {
      let two = 0;
      let one = 0;
      for (let k = 0; k < raw.length; k += 2) {
        if (cmap.has((raw[k] << 8) | raw[k + 1])) two++;
      }
      for (let k = 0; k < raw.length; k++) {
        if (cmap.has(raw[k])) one++;
      }
      if (two >= one && two > 0) useTwo = true;
    }
    const stride = useTwo ? 2 : 1;
    for (let k = 0; k + stride <= raw.length; k += stride) {
      const code = stride === 2 ? (raw[k] << 8) | raw[k + 1] : raw[k];
      out.push({ byteStart: k, byteLen: stride, text: cmap.get(code) ?? '' });
    }
    return out;
  }
  const s = decodeWithFontMap(raw, null);
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    for (let k = 2, ci = 0; k + 1 < raw.length && ci < s.length; k += 2, ci++) {
      out.push({ byteStart: k, byteLen: 2, text: s[ci] });
    }
    return out;
  }
  for (let k = 0; k < raw.length; k++) {
    out.push({ byteStart: k, byteLen: 1, text: s[k] ?? '' });
  }
  return out;
}

function normRect(r: RedactionRegion): { x1: number; y1: number; x2: number; y2: number } {
  const w = r.w ?? r.width ?? 0;
  const h = r.h ?? r.height ?? 0;
  return {
    x1: Math.min(r.x, r.x + w),
    y1: Math.min(r.y, r.y + h),
    x2: Math.max(r.x, r.x + w),
    y2: Math.max(r.y, r.y + h),
  };
}

function rectsOverlap(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x1: number; y1: number; x2: number; y2: number },
): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

interface EmittedTextPart {
  opIdx: number;
  subIdx: number;
  raw: Buffer;
  cmap: Map<number, string> | null;
  text: string;
  segments: CharMapSegment[];
  bbox: { x: number; y: number; width: number; height: number };
  fontSize: number;
}

interface ParsedOp {
  op: string;
  operands: StreamToken[];
}

function groupStreamOps(tokens: StreamToken[]): ParsedOp[] {
  const ops: ParsedOp[] = [];
  let pending: StreamToken[] = [];
  for (const tok of tokens) {
    if (tok.kind === 'op') {
      ops.push({ op: tok.val, operands: pending });
      pending = [];
    } else {
      pending.push(tok);
    }
  }
  return ops;
}

function redactDecodedStream(
  rawStream: Buffer,
  res: ResourceFontsAndForms,
  pageNum: number,
  regions: RedactionRegion[],
  detect: PiiCategory[],
  search: Array<string | RegExp>,
  matchesOut: RedactMatchRecord[],
): { rewritten: Buffer; changed: boolean; droppedXObjects: string[]; keptXObjects: Set<string> } {
  const tokens = tokenizeContentStream(rawStream);
  const ops = groupStreamOps(tokens);

  const ctmStack: Matrix6[] = [];
  let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let tm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let tlm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let leading = 14;
  let fontSize = 12;
  let currentMap: Map<number, string> | null = null;

  const textLines: EmittedTextPart[][] = [];
  let activeLine: EmittedTextPart[] = [];
  let lastLineY: number | null = null;

  const flushLine = (): void => {
    if (activeLine.length > 0) {
      textLines.push(activeLine);
      activeLine = [];
    }
  };

  const regionBoxes = regions.filter((r) => r.page === pageNum).map(normRect);
  const dropImageOps = new Set<number>();
  const dropRegionTextOps = new Set<number>();
  const droppedXObjects: string[] = [];
  const keptXObjects = new Set<string>();

  const popNums = (operands: StreamToken[], count: number): number[] | null => {
    if (operands.length < count) return null;
    const slice = operands.slice(operands.length - count);
    if (slice.some((t) => t.kind !== 'num')) return null;
    return slice.map((t) => (t as { kind: 'num'; val: number }).val);
  };

  for (let opIdx = 0; opIdx < ops.length; opIdx++) {
    const { op, operands } = ops[opIdx];
    if (op === 'q') {
      ctmStack.push([...ctm]);
    } else if (op === 'Q') {
      const prev = ctmStack.pop();
      if (prev) ctm = prev;
    } else if (op === 'cm') {
      const m = popNums(operands, 6);
      if (m) ctm = mulMatrix([m[0], m[1], m[2], m[3], m[4], m[5]], ctm);
    } else if (op === 'BT') {
      flushLine();
      tm = [1, 0, 0, 1, 0, 0];
      tlm = [1, 0, 0, 1, 0, 0];
      lastLineY = null;
    } else if (op === 'ET') {
      flushLine();
      lastLineY = null;
    } else if (op === 'TL') {
      const v = popNums(operands, 1);
      if (v) leading = v[0];
    } else if (op === 'Tf') {
      if (operands.length >= 2) {
        const szTok = operands[operands.length - 1];
        const fnTok = operands[operands.length - 2];
        if (szTok.kind === 'num' && fnTok.kind === 'name') {
          fontSize = szTok.val || 12;
          currentMap = res.fonts.get(fnTok.val) ?? null;
        }
      }
    } else if (op === 'Tm') {
      const m = popNums(operands, 6);
      if (m) {
        tm = [m[0], m[1], m[2], m[3], m[4], m[5]];
        tlm = [...tm];
      }
    } else if (op === 'Td' || op === 'TD') {
      const d = popNums(operands, 2);
      if (d) {
        if (op === 'TD') leading = -d[1];
        tlm = mulMatrix([1, 0, 0, 1, d[0], d[1]], tlm);
        tm = [...tlm];
      }
    } else if (op === 'T*') {
      tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
      tm = [...tlm];
    } else if (op === 'Do') {
      const xName = operands[operands.length - 1];
      if (xName?.kind === 'name' && regionBoxes.length > 0) {
        const imgBox = {
          x1: Math.min(ctm[4], ctm[4] + ctm[0]),
          y1: Math.min(ctm[5], ctm[5] + ctm[3]),
          x2: Math.max(ctm[4], ctm[4] + ctm[0]),
          y2: Math.max(ctm[5], ctm[5] + ctm[3]),
        };
        if (regionBoxes.some((rb) => rectsOverlap(imgBox, rb))) {
          dropImageOps.add(opIdx);
          droppedXObjects.push(xName.val);
          matchesOut.push({
            page: pageNum,
            category: 'region-image',
            preview: `[/${xName.val}]`,
            bbox: { x: imgBox.x1, y: imgBox.y1, width: imgBox.x2 - imgBox.x1, height: imgBox.y2 - imgBox.y1 },
          });
        } else {
          keptXObjects.add(xName.val);
        }
      } else if (xName?.kind === 'name') {
        keptXObjects.add(xName.val);
      }
    } else if (op === 'Tj' || op === "'" || op === '"' || op === 'TJ') {
      if (op === "'") {
        tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
        tm = [...tlm];
      } else if (op === '"') {
        tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
        tm = [...tlm];
      }

      const emitChunk = (strTok: StreamToken, subIdx: number): void => {
        if (strTok.kind !== 'str') return;
        const segments = decodeCharSegments(strTok.raw, currentMap);
        const text = segments.map((s) => s.text).join('');
        const world = mulMatrix(tm, ctm);
        const scaleX = Math.hypot(world[0], world[1]) || 1;
        const scaleY = Math.hypot(world[2], world[3]) || 1;
        const worldFont = fontSize * scaleY;
        const advanceText = Math.max(fontSize * 0.35, text.length * fontSize * 0.52);
        const advanceWorld = advanceText * scaleX;
        const partBox = {
          x: world[4],
          y: world[5] - worldFont * 0.25,
          width: advanceWorld,
          height: worldFont * 1.2,
        };
        if (lastLineY !== null && Math.abs(world[5] - lastLineY) > Math.max(3, worldFont * 0.6)) {
          flushLine();
        }
        lastLineY = world[5];

        const partRect = {
          x1: partBox.x,
          y1: partBox.y,
          x2: partBox.x + partBox.width,
          y2: partBox.y + partBox.height,
        };
        if (regionBoxes.some((rb) => rectsOverlap(partRect, rb))) {
          dropRegionTextOps.add(opIdx);
          matchesOut.push({
            page: pageNum,
            category: 'region',
            preview: text.trim() || '[text]',
            bbox: partBox,
          });
        } else {
          activeLine.push({
            opIdx,
            subIdx,
            raw: strTok.raw,
            cmap: currentMap,
            text,
            segments,
            bbox: partBox,
            fontSize: worldFont,
          });
        }
        tm = mulMatrix([1, 0, 0, 1, advanceText, 0], tm);
      };

      const argTok = operands[operands.length - 1];
      if (op === 'TJ' && argTok?.kind === 'arr') {
        let subIdx = 0;
        for (const item of argTok.items) {
          if (item.kind === 'str') {
            emitChunk(item, subIdx);
          } else if (item.kind === 'num') {
            tm = mulMatrix([1, 0, 0, 1, (-item.val / 1000) * fontSize, 0], tm);
          }
          subIdx++;
        }
      } else if (argTok?.kind === 'str') {
        emitChunk(argTok, 0);
      }
    }
  }
  flushLine();

  const partMask = new Map<EmittedTextPart, boolean[]>();
  const hasPatternSearch = detect.length > 0 || search.length > 0;
  if (hasPatternSearch) {
    for (const line of textLines) {
      let concat = '';
      const charOwners: Array<{ part: EmittedTextPart; charIdx: number; segIdx: number }> = [];
      for (let pi = 0; pi < line.length; pi++) {
        const part = line[pi];
        if (pi > 0 && part.bbox.x - (line[pi - 1].bbox.x + line[pi - 1].bbox.width) > Math.max(2, part.fontSize * 0.25)) {
          concat += ' ';
          charOwners.push({ part, charIdx: -1, segIdx: -1 });
        }
        for (let si = 0; si < part.segments.length; si++) {
          const seg = part.segments[si];
          for (let ci = 0; ci < seg.text.length; ci++) {
            concat += seg.text[ci];
            charOwners.push({ part, charIdx: ci, segIdx: si });
          }
        }
      }
      if (!concat) continue;
      const lineHits = findPatternMatchesInText(concat, detect, search);
      for (const hit of lineHits) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let k = hit.start; k < hit.end && k < charOwners.length; k++) {
          const owner = charOwners[k];
          if (owner.segIdx < 0) continue;
          let mask = partMask.get(owner.part);
          if (!mask) {
            mask = new Array(owner.part.segments.length).fill(false);
            partMask.set(owner.part, mask);
          }
          mask[owner.segIdx] = true;
          minX = Math.min(minX, owner.part.bbox.x);
          minY = Math.min(minY, owner.part.bbox.y);
          maxX = Math.max(maxX, owner.part.bbox.x + owner.part.bbox.width);
          maxY = Math.max(maxY, owner.part.bbox.y + owner.part.bbox.height);
        }
        if (minX < Infinity) {
          matchesOut.push({
            page: pageNum,
            category: hit.category,
            preview: hit.matched,
            bbox: { x: minX, y: minY, width: Math.max(6, maxX - minX), height: Math.max(8, maxY - minY) },
          });
        }
      }
    }
  }

  const changed = dropImageOps.size > 0 || dropRegionTextOps.size > 0 || partMask.size > 0;
  if (!changed) return { rewritten: rawStream, changed: false, droppedXObjects: [], keptXObjects };

  const editsByOp = new Map<number, Map<number, { mask: boolean[]; part: EmittedTextPart }>>();
  for (const [part, mask] of partMask) {
    let m = editsByOp.get(part.opIdx);
    if (!m) {
      m = new Map();
      editsByOp.set(part.opIdx, m);
    }
    m.set(part.subIdx, { mask, part });
  }

  const outLines: string[] = [];
  for (let opIdx = 0; opIdx < ops.length; opIdx++) {
    if (dropImageOps.has(opIdx) || dropRegionTextOps.has(opIdx)) continue;
    const { op, operands } = ops[opIdx];
    const subEdits = editsByOp.get(opIdx);
    if (!subEdits) {
      outLines.push([...operands.map(serializeStreamToken), op].join(' '));
      continue;
    }
    if (op === 'TJ' && operands[0]?.kind === 'arr') {
      const nextItems: StreamToken[] = [];
      let allDropped = true;
      for (let si = 0; si < operands[0].items.length; si++) {
        const item = operands[0].items[si];
        const edit = subEdits.get(si);
        if (item.kind !== 'str' || !edit) {
          nextItems.push(item);
          if (item.kind === 'str') allDropped = false;
          continue;
        }
        const { mask, part } = edit;
        const keptBytes: Buffer[] = [];
        let droppedSegs = 0;
        for (let k = 0; k < part.segments.length; k++) {
          const seg = part.segments[k];
          if (mask[k]) {
            if (keptBytes.length > 0) {
              nextItems.push({ kind: 'str', raw: Buffer.concat(keptBytes) });
              keptBytes.length = 0;
              allDropped = false;
            }
            droppedSegs++;
          } else {
            if (droppedSegs > 0) {
              nextItems.push({ kind: 'num', val: -(droppedSegs * 520) });
              droppedSegs = 0;
            }
            keptBytes.push(part.raw.subarray(seg.byteStart, seg.byteStart + seg.byteLen));
          }
        }
        if (keptBytes.length > 0) {
          allDropped = false;
          nextItems.push({ kind: 'str', raw: Buffer.concat(keptBytes) });
        }
        if (droppedSegs > 0) {
          nextItems.push({ kind: 'num', val: -(droppedSegs * 520) });
        }
      }
      if (!allDropped && nextItems.some((it) => it.kind === 'str')) {
        outLines.push(`[${nextItems.map(serializeStreamToken).join(' ')}] TJ`);
      }
    } else {
      const edit = subEdits.get(0);
      const strTok = operands[operands.length - 1];
      if (edit && strTok?.kind === 'str') {
        const { mask, part } = edit;
        const keptParts: StreamToken[] = [];
        let bufChunks: Buffer[] = [];
        let droppedCount = 0;
        const flushChunk = (): void => {
          if (bufChunks.length > 0) {
            keptParts.push({ kind: 'str', raw: Buffer.concat(bufChunks) });
            bufChunks = [];
          }
          if (droppedCount > 0) {
            keptParts.push({ kind: 'num', val: -(droppedCount * 520) });
            droppedCount = 0;
          }
        };
        for (let k = 0; k < part.segments.length; k++) {
          const seg = part.segments[k];
          if (mask[k]) {
            if (bufChunks.length > 0) {
              keptParts.push({ kind: 'str', raw: Buffer.concat(bufChunks) });
              bufChunks = [];
            }
            droppedCount++;
          } else {
            if (droppedCount > 0) flushChunk();
            bufChunks.push(part.raw.subarray(seg.byteStart, seg.byteStart + seg.byteLen));
          }
        }
        flushChunk();
        if (keptParts.some((it) => it.kind === 'str')) {
          const prefix = operands.slice(0, -1).map(serializeStreamToken);
          outLines.push([...prefix, `[${keptParts.map(serializeStreamToken).join(' ')}]`, 'TJ'].join(' '));
        }
      }
    }
  }

  return { rewritten: Buffer.from(outLines.join('\n'), 'latin1'), changed: true, droppedXObjects, keptXObjects };
}

function buildBurnOverlayStream(
  boxes: Array<{ x: number; y: number; width: number; height: number }>,
  color: [number, number, number],
): Buffer {
  const [r, g, b] = color.map((c) => Math.max(0, Math.min(1, c)).toFixed(3));
  const lines = ['q', `${r} ${g} ${b} rg`];
  for (const bx of boxes) {
    lines.push(`${bx.x.toFixed(2)} ${bx.y.toFixed(2)} ${Math.max(4, bx.width).toFixed(2)} ${Math.max(6, bx.height).toFixed(2)} re f`);
  }
  lines.push('Q');
  return Buffer.from(lines.join('\n'), 'latin1');
}

export function redactPdf(input: Buffer, opts: RedactPdfOptions): RedactPdfResult {
  if (!Buffer.isBuffer(input) || input.length === 0) {
    throw new Error('redactPdf requires a non-empty PDF buffer');
  }
  const detect = opts.detect ?? [];
  const search = opts.search ?? [];
  const regions = opts.regions ?? [];
  if (detect.length === 0 && search.length === 0 && regions.length === 0) {
    throw new Error('redactPdf requires at least one of detect, search, or regions');
  }

  const parsed = parsePdf(input);
  assertNotSignedForMutation(parsed, 'redact digitally signed PDF', opts.allowModifySigned);

  const rootRef = parsed.trailer.map.get('Root');
  const root = deref(parsed, rootRef);
  if (!isDict(root)) throw new Error('Invalid PDF Catalog');
  const pagesRoot = deref(parsed, root.map.get('Pages'));
  if (!isDict(pagesRoot)) throw new Error('Missing PDF Pages tree');

  const leaves: Array<{ dict: PdfDict; mediaBox?: PdfObject; resources?: PdfObject }> = [];
  collectLeafPages(parsed, pagesRoot, {}, leaves, 0);

  const matches: RedactMatchRecord[] = [];
  let nextNum = parsed.maxObjNum + 1;

  for (let idx = 0; idx < leaves.length; idx++) {
    const pageNum = idx + 1;
    const leaf = leaves[idx];
    const pageRes = loadResources(parsed, leaf.dict.map.get('Resources') ?? leaf.resources);
    const burnBoxes: Array<{ x: number; y: number; width: number; height: number }> = [];

    for (const r of regions) {
      if (r.page === pageNum) {
        const nr = normRect(r);
        burnBoxes.push({ x: nr.x1, y: nr.y1, width: nr.x2 - nr.x1, height: nr.y2 - nr.y1 });
      }
    }

    const beforeMatchesLen = matches.length;
    const contentsVal = leaf.dict.map.get('Contents');
    const contentRefs: Array<{ refObj: PdfObject; stm: PdfStream }> = [];
    const direct = deref(parsed, contentsVal);
    if (isStream(direct)) {
      contentRefs.push({ refObj: contentsVal!, stm: direct });
    } else if (isArray(direct)) {
      for (const item of direct.items) {
        const s = deref(parsed, item);
        if (isStream(s)) contentRefs.push({ refObj: item, stm: s });
      }
    }

    const droppedOnPage = new Set<string>();
    const keptOnPage = new Set<string>();

    for (const entry of contentRefs) {
      let decoded: Buffer;
      try {
        decoded = decodeStream(entry.stm.raw, entry.stm.dict);
      } catch {
        continue;
      }
      const { rewritten, changed, droppedXObjects, keptXObjects } = redactDecodedStream(
        decoded,
        pageRes,
        pageNum,
        regions,
        detect,
        search,
        matches,
      );
      for (const d of droppedXObjects) droppedOnPage.add(d);
      for (const k of keptXObjects) keptOnPage.add(k);
      if (changed) {
        entry.stm.raw = rewritten;
        entry.stm.dict.map.delete('Filter');
        entry.stm.dict.map.delete('DecodeParms');
        entry.stm.dict.map.set('Length', rewritten.length);
      }
    }

    for (const formStm of pageRes.forms.values()) {
      let decoded: Buffer;
      try {
        decoded = decodeStream(formStm.raw, formStm.dict);
      } catch {
        continue;
      }
      const formRes = loadResources(parsed, formStm.dict.map.get('Resources') ?? leaf.dict.map.get('Resources'));
      const { rewritten, changed, droppedXObjects, keptXObjects } = redactDecodedStream(
        decoded,
        formRes,
        pageNum,
        regions,
        detect,
        search,
        matches,
      );
      for (const d of droppedXObjects) droppedOnPage.add(d);
      for (const k of keptXObjects) keptOnPage.add(k);
      if (changed) {
        formStm.raw = rewritten;
        formStm.dict.map.delete('Filter');
        formStm.dict.map.delete('DecodeParms');
        formStm.dict.map.set('Length', rewritten.length);
      }
    }

    if (droppedOnPage.size > 0) {
      const pageResDict = deref(parsed, leaf.dict.map.get('Resources'));
      if (isDict(pageResDict)) {
        const xobjDict = deref(parsed, pageResDict.map.get('XObject'));
        if (isDict(xobjDict)) {
          for (const dName of droppedOnPage) {
            if (!keptOnPage.has(dName)) xobjDict.map.delete(dName);
          }
          if (xobjDict.map.size === 0) pageResDict.map.delete('XObject');
        }
      }
    }

    for (let mi = beforeMatchesLen; mi < matches.length; mi++) {
      burnBoxes.push(matches[mi].bbox);
    }

    if (opts.burnIn !== false && burnBoxes.length > 0) {
      const qSaveNum = nextNum++;
      parsed.objects.set(qSaveNum, {
        num: qSaveNum,
        gen: 0,
        object: { kind: 'stream', dict: dict({ Length: 2 }), raw: Buffer.from('q\n', 'latin1') },
      });
      const qRestoreNum = nextNum++;
      parsed.objects.set(qRestoreNum, {
        num: qRestoreNum,
        gen: 0,
        object: { kind: 'stream', dict: dict({ Length: 3 }), raw: Buffer.from('\nQ\n', 'latin1') },
      });
      const overlayBytes = buildBurnOverlayStream(burnBoxes, opts.burnColor ?? [0, 0, 0]);
      const overlayNum = nextNum++;
      parsed.objects.set(overlayNum, {
        num: overlayNum,
        gen: 0,
        object: { kind: 'stream', dict: dict({ Length: overlayBytes.length }), raw: overlayBytes },
      });
      const qSRef: PdfObject = { kind: 'ref', num: qSaveNum, gen: 0 };
      const qRRef: PdfObject = { kind: 'ref', num: qRestoreNum, gen: 0 };
      const ovRef: PdfObject = { kind: 'ref', num: overlayNum, gen: 0 };
      const existingContents = leaf.dict.map.get('Contents');
      if (isArray(existingContents)) {
        leaf.dict.map.set('Contents', array([qSRef, ...existingContents.items, qRRef, ovRef]));
      } else if (existingContents) {
        leaf.dict.map.set('Contents', array([qSRef, existingContents, qRRef, ovRef]));
      }
    }
  }

  parsed.maxObjNum = nextNum - 1;

  if (opts.scrubMetadata !== false) {
    root.map.delete('Metadata');
    parsed.trailer.map.delete('Info');
  }

  const outWritten = writePdf(parsed, { objectStreams: true, compressionLevel: 9 });
  const finalBytes = optimizePdf(outWritten.bytes, {
    level: 'balanced',
    stripMetadata: opts.scrubMetadata !== false,
    stripInfo: opts.scrubMetadata !== false,
    allowModifySigned: opts.allowModifySigned,
  }).bytes;
  const postText = extractText(finalBytes).join('\n');

  const leaks: string[] = [];
  if (postText && (detect.length > 0 || search.length > 0)) {
    const remaining = findPatternMatchesInText(postText, detect, search);
    for (const r of remaining) {
      if (!leaks.includes(r.matched)) leaks.push(r.matched);
    }
  }

  const verified = leaks.length === 0;
  if (!verified && opts.verify !== false) {
    throw new SecurityError(
      `Redaction self-verification failed: ${leaks.length} target value(s) still detectable in extracted text`,
      'ONEX_REDACTION_VERIFICATION_FAILED',
    );
  }

  return {
    bytes: finalBytes,
    report: {
      redactions: matches.length,
      verified,
      leaks,
      matches,
    },
  };
}
