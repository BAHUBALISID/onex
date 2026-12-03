import {
  isArray,
  isDict,
  isName,
  isStream,
  type PdfDict,
  type PdfObject,
  type PdfStream,
  type ParsedPdf,
} from '../pdf/objects.js';
import { parsePdf, decodeStream, deref } from '../pdf/parser.js';

export interface PositionedTextRun {
  page: number;
  text: string;
  x: number;
  endX: number;
  y: number;
  topY: number;
  fontSize: number;
}

export interface ExtractedTable {
  pageStart: number;
  pageEnd: number;
  pages: number[];
  headers: string[];
  rows: string[][];
  columnCenters: number[];
}

export interface TableExtractionOptions {
  rowTolerancePt?: number;
  minColumns?: number;
  mergeMultiPage?: boolean;
  cellGapFactor?: number;
}

export interface ExtractedInvoiceItem {
  description: string;
  hsn?: string;
  quantity?: number;
  rate?: number;
  tax?: number;
  amount?: number;
  rawRow: string[];
}

export interface ExtractedInvoiceData {
  invoiceNumber?: string;
  poNumber?: string;
  date?: string;
  gstins: { value: string; validChecksum: boolean }[];
  currency?: string;
  subtotal?: number;
  cgst?: number;
  sgst?: number;
  igst?: number;
  taxTotal?: number;
  grandTotal?: number;
  lineItems: ExtractedInvoiceItem[];
  tables: ExtractedTable[];
}

export type Matrix6 = [number, number, number, number, number, number];

export function mulMatrix(a: Matrix6, b: Matrix6): Matrix6 {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

function decodeUtf16Hex(hex: string): string {
  const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
  let out = '';
  for (let i = 0; i + 3 < clean.length; i += 4) {
    out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16));
  }
  if (!out && clean.length === 2) out = String.fromCharCode(parseInt(clean, 16));
  return out;
}

export function parseCMap(data: Buffer): Map<number, string> {
  const text = data.toString('latin1');
  const map = new Map<number, string>();
  const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRe.exec(text))) {
    const entryRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g;
    let e: RegExpExecArray | null;
    while ((e = entryRe.exec(m[1]))) {
      map.set(parseInt(e[1], 16), decodeUtf16Hex(e[2]));
    }
  }
  const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfrangeRe.exec(text))) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const rangeArr = line.match(/^\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*)\]/);
      if (rangeArr) {
        const start = parseInt(rangeArr[1], 16);
        const end = parseInt(rangeArr[2], 16);
        const items = [...rangeArr[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => x[1]);
        for (let code = start, idx = 0; code <= end && idx < items.length && idx < 4096; code++, idx++) {
          map.set(code, decodeUtf16Hex(items[idx]));
        }
        continue;
      }
      const rangeBase = line.match(/^\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
      if (rangeBase) {
        const start = parseInt(rangeBase[1], 16);
        const end = parseInt(rangeBase[2], 16);
        let dst = parseInt(rangeBase[3], 16);
        for (let code = start; code <= end && code - start < 4096; code++, dst++) {
          map.set(code, String.fromCodePoint(dst));
        }
      }
    }
  }
  return map;
}

function decodePdfStr(raw: Buffer): string {
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < raw.length; i += 2) out += String.fromCharCode((raw[i] << 8) | raw[i + 1]);
    return out;
  }
  return raw.toString('latin1');
}

export function decodeWithFontMap(raw: Buffer, cmap: Map<number, string> | null): string {
  if (cmap && cmap.size > 0) {
    if (raw.length % 2 === 0 && raw.length > 0) {
      let two = 0;
      let one = 0;
      for (let k = 0; k < raw.length; k += 2) {
        if (cmap.has((raw[k] << 8) | raw[k + 1])) two++;
      }
      for (let k = 0; k < raw.length; k++) {
        if (cmap.has(raw[k])) one++;
      }
      if (two >= one && two > 0) {
        let s = '';
        for (let k = 0; k < raw.length; k += 2) {
          s += cmap.get((raw[k] << 8) | raw[k + 1]) ?? '';
        }
        return s;
      }
    }
    let s = '';
    for (let k = 0; k < raw.length; k++) {
      s += cmap.get(raw[k]) ?? '';
    }
    return s;
  }
  return decodePdfStr(raw);
}

export interface ResourceFontsAndForms {
  fonts: Map<string, Map<number, string> | null>;
  forms: Map<string, PdfStream>;
}

export function loadResources(parsed: ParsedPdf, resObj: PdfObject | undefined): ResourceFontsAndForms {
  const fonts = new Map<string, Map<number, string> | null>();
  const forms = new Map<string, PdfStream>();
  const res = deref(parsed, resObj);
  if (!isDict(res)) return { fonts, forms };

  const fontDict = deref(parsed, res.map.get('Font'));
  if (isDict(fontDict)) {
    for (const [name, f] of fontDict.map) {
      const fd = deref(parsed, f);
      if (!isDict(fd)) continue;
      const tou = deref(parsed, fd.map.get('ToUnicode'));
      if (isStream(tou)) {
        try {
          fonts.set(name, parseCMap(decodeStream(tou.raw, tou.dict)));
        } catch {
          fonts.set(name, null);
        }
      } else {
        fonts.set(name, null);
      }
    }
  }

  const xo = deref(parsed, res.map.get('XObject'));
  if (isDict(xo)) {
    for (const [name, x] of xo.map) {
      const xs = deref(parsed, x);
      if (isStream(xs)) {
        const sub = xs.dict.map.get('Subtype');
        if (isName(sub) && sub.name === 'Form') forms.set(name, xs);
      }
    }
  }

  return { fonts, forms };
}

export type StreamToken =
  | { kind: 'num'; val: number }
  | { kind: 'str'; raw: Buffer }
  | { kind: 'name'; val: string }
  | { kind: 'op'; val: string }
  | { kind: 'arr'; items: StreamToken[] }
  | { kind: 'dict' };

function readLiteralBytes(buf: Buffer, startIdx: number): { raw: Buffer; next: number } {
  let depth = 1;
  const parts: number[] = [];
  let j = startIdx + 1;
  while (j < buf.length) {
    const c = buf[j];
    if (c === 0x5c) {
      const e = buf[j + 1];
      if (e === 0x6e) parts.push(0x0a);
      else if (e === 0x72) parts.push(0x0d);
      else if (e === 0x74) parts.push(0x09);
      else if (e === 0x62) parts.push(0x08);
      else if (e === 0x66) parts.push(0x0c);
      else if (e === 0x28 || e === 0x29 || e === 0x5c) parts.push(e);
      else if (e >= 0x30 && e <= 0x37) {
        let val = 0;
        let digits = 0;
        while (digits < 3 && buf[j + 1] >= 0x30 && buf[j + 1] <= 0x37) {
          j++;
          val = val * 8 + (buf[j] - 0x30);
          digits++;
        }
        parts.push(val & 0xff);
      } else if (e === 0x0d || e === 0x0a) {
        if (e === 0x0d && buf[j + 2] === 0x0a) j++;
      } else if (e !== undefined) {
        parts.push(e);
      }
      j += 2;
      continue;
    }
    if (c === 0x28) {
      depth++;
      parts.push(c);
      j++;
      continue;
    }
    if (c === 0x29) {
      depth--;
      j++;
      if (depth === 0) break;
      parts.push(c);
      continue;
    }
    parts.push(c);
    j++;
  }
  return { raw: Buffer.from(parts), next: j };
}

function readHexBytes(buf: Buffer, startIdx: number): { raw: Buffer; next: number } {
  let j = startIdx + 1;
  while (j < buf.length && buf[j] !== 0x3e) j++;
  const hex = buf.toString('latin1', startIdx + 1, j).replace(/[^0-9A-Fa-f]/g, '');
  const padded = hex.length % 2 === 1 ? hex + '0' : hex;
  const raw = Buffer.alloc(padded.length >> 1);
  for (let k = 0; k + 1 < padded.length; k += 2) raw[k >> 1] = parseInt(padded.slice(k, k + 2), 16);
  return { raw, next: Math.min(buf.length, j + 1) };
}

export function tokenizeContentStream(buf: Buffer): StreamToken[] {
  const tokens: StreamToken[] = [];
  const stackArr: StreamToken[][] = [];
  const target = (): StreamToken[] => (stackArr.length > 0 ? stackArr[stackArr.length - 1] : tokens);
  const n = buf.length;
  let i = 0;

  while (i < n) {
    const c = buf[i];
    if (c <= 0x20) {
      i++;
      continue;
    }
    if (c === 0x25) {
      while (i < n && buf[i] !== 0x0a && buf[i] !== 0x0d) i++;
      continue;
    }
    if (c === 0x28) {
      const { raw, next } = readLiteralBytes(buf, i);
      target().push({ kind: 'str', raw });
      i = next;
      continue;
    }
    if (c === 0x3c) {
      if (buf[i + 1] === 0x3c) {
        let depth = 1;
        i += 2;
        while (i < n && depth > 0) {
          if (buf[i] === 0x3c && buf[i + 1] === 0x3c) {
            depth++;
            i += 2;
          } else if (buf[i] === 0x3e && buf[i + 1] === 0x3e) {
            depth--;
            i += 2;
          } else if (buf[i] === 0x28) {
            i = readLiteralBytes(buf, i).next;
          } else {
            i++;
          }
        }
        target().push({ kind: 'dict' });
        continue;
      }
      const { raw, next } = readHexBytes(buf, i);
      target().push({ kind: 'str', raw });
      i = next;
      continue;
    }
    if (c === 0x5b) {
      stackArr.push([]);
      i++;
      continue;
    }
    if (c === 0x5d) {
      const items = stackArr.pop();
      if (items) target().push({ kind: 'arr', items });
      i++;
      continue;
    }
    if (c === 0x2f) {
      let j = i + 1;
      while (j < n && buf[j] > 0x20 && !'()<>[]{}/%'.includes(String.fromCharCode(buf[j]))) j++;
      target().push({ kind: 'name', val: buf.toString('latin1', i + 1, j) });
      i = j;
      continue;
    }
    let j = i;
    while (j < n && buf[j] > 0x20 && !'()<>[]{}/%'.includes(String.fromCharCode(buf[j]))) j++;
    const word = buf.toString('latin1', i, j);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      target().push({ kind: 'num', val: parseFloat(word) });
    } else if (word) {
      target().push({ kind: 'op', val: word });
    }
    i = j;
  }

  return tokens;
}

export function collectLeafPages(
  parsed: ParsedPdf,
  node: PdfDict,
  inherited: { mediaBox?: PdfObject; resources?: PdfObject },
  out: Array<{ dict: PdfDict; mediaBox?: PdfObject; resources?: PdfObject }>,
  depth: number,
): void {
  if (depth > 50) return;
  const mediaBox = node.map.get('MediaBox') ?? inherited.mediaBox;
  const resources = node.map.get('Resources') ?? inherited.resources;
  const kids = deref(parsed, node.map.get('Kids'));
  if (isArray(kids)) {
    for (const kid of kids.items) {
      const k = deref(parsed, kid);
      if (isDict(k)) collectLeafPages(parsed, k, { mediaBox, resources }, out, depth + 1);
    }
  } else {
    out.push({ dict: node, mediaBox, resources });
  }
}

export function extractPositionedText(input: Buffer | ParsedPdf): PositionedTextRun[] {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const root = deref(parsed, parsed.trailer.map.get('Root'));
  const catalog = isDict(root) ? root : undefined;
  const pagesRoot = deref(parsed, catalog?.map.get('Pages'));
  if (!isDict(pagesRoot)) return [];

  const leaves: Array<{ dict: PdfDict; mediaBox?: PdfObject; resources?: PdfObject }> = [];
  collectLeafPages(parsed, pagesRoot, {}, leaves, 0);

  const runs: PositionedTextRun[] = [];

  for (let pageIdx = 0; pageIdx < leaves.length; pageIdx++) {
    const pageNum = pageIdx + 1;
    const leaf = leaves[pageIdx];
    const mb = deref(parsed, leaf.dict.map.get('MediaBox') ?? leaf.mediaBox);
    let pageHeight = 842;
    if (isArray(mb) && mb.items.length >= 4) {
      const n = mb.items.filter((v): v is number => typeof v === 'number');
      if (n.length >= 4) pageHeight = Math.abs(n[3] - n[1]);
    }

    const streams: Buffer[] = [];
    const contents = deref(parsed, leaf.dict.map.get('Contents'));
    if (isStream(contents)) {
      try {
        streams.push(decodeStream(contents.raw, contents.dict));
      } catch {
      }
    } else if (isArray(contents)) {
      for (const item of contents.items) {
        const s = deref(parsed, item);
        if (isStream(s)) {
          try {
            streams.push(decodeStream(s.raw, s.dict));
          } catch {
          }
        }
      }
    }
    if (streams.length === 0) continue;

    const topRes = loadResources(parsed, leaf.dict.map.get('Resources') ?? leaf.resources);
    const ctmStack: Matrix6[] = [];
    let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
    let tm: Matrix6 = [1, 0, 0, 1, 0, 0];
    let tlm: Matrix6 = [1, 0, 0, 1, 0, 0];
    let leading = 14;
    let fontSize = 12;
    let currentMap: Map<number, string> | null = null;

    const emitSegment = (decoded: string): void => {
      const clean = decoded.replace(/[\u0000-\u001f]/g, ' ');
      const world = mulMatrix(tm, ctm);
      const scaleX = Math.hypot(world[0], world[1]) || 1;
      const scaleY = Math.hypot(world[2], world[3]) || 1;
      const worldFontSize = fontSize * scaleY;
      const advanceText = Math.max(fontSize * 0.35, clean.length * fontSize * 0.52);
      const advanceWorld = advanceText * scaleX;
      if (clean.trim()) {
        runs.push({
          page: pageNum,
          text: clean,
          x: world[4],
          endX: world[4] + advanceWorld,
          y: world[5],
          topY: pageHeight - world[5],
          fontSize: worldFontSize,
        });
      }
      tm = mulMatrix([1, 0, 0, 1, advanceText, 0], tm);
    };

    const runTokens = (tokens: StreamToken[], res: ResourceFontsAndForms, depth: number): void => {
      if (depth > 8) return;
      const operands: StreamToken[] = [];
      const popNums = (count: number): number[] | null => {
        if (operands.length < count) return null;
        const slice = operands.slice(operands.length - count);
        if (slice.some((t) => t.kind !== 'num')) return null;
        return slice.map((t) => (t as { kind: 'num'; val: number }).val);
      };

      for (const tok of tokens) {
        if (tok.kind !== 'op') {
          operands.push(tok);
          continue;
        }
        const op = tok.val;
        if (op === 'q') {
          ctmStack.push([...ctm]);
        } else if (op === 'Q') {
          const prev = ctmStack.pop();
          if (prev) ctm = prev;
        } else if (op === 'cm') {
          const m = popNums(6);
          if (m) ctm = mulMatrix([m[0], m[1], m[2], m[3], m[4], m[5]], ctm);
        } else if (op === 'BT') {
          tm = [1, 0, 0, 1, 0, 0];
          tlm = [1, 0, 0, 1, 0, 0];
        } else if (op === 'ET') {
        } else if (op === 'TL') {
          const v = popNums(1);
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
          const m = popNums(6);
          if (m) {
            tm = [m[0], m[1], m[2], m[3], m[4], m[5]];
            tlm = [...tm];
          }
        } else if (op === 'Td' || op === 'TD') {
          const d = popNums(2);
          if (d) {
            if (op === 'TD') leading = -d[1];
            tlm = mulMatrix([1, 0, 0, 1, d[0], d[1]], tlm);
            tm = [...tlm];
          }
        } else if (op === 'T*') {
          tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
          tm = [...tlm];
        } else if (op === 'Tj' || op === "'" || op === '"') {
          if (op === "'" || op === '"') {
            tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
            tm = [...tlm];
          }
          const last = operands[operands.length - 1];
          if (last && last.kind === 'str') {
            emitSegment(decodeWithFontMap(last.raw, currentMap));
          }
        } else if (op === 'TJ') {
          const last = operands[operands.length - 1];
          if (last && last.kind === 'arr') {
            let groupBuf = '';
            const flushGroup = (): void => {
              if (groupBuf) {
                emitSegment(groupBuf);
                groupBuf = '';
              }
            };
            for (const item of last.items) {
              if (item.kind === 'str') {
                groupBuf += decodeWithFontMap(item.raw, currentMap);
              } else if (item.kind === 'num') {
                if (Math.abs(item.val) >= 350) {
                  flushGroup();
                  const shiftText = (-item.val / 1000) * fontSize;
                  tm = mulMatrix([1, 0, 0, 1, shiftText, 0], tm);
                }
              }
            }
            flushGroup();
          }
        } else if (op === 'Do') {
          const last = operands[operands.length - 1];
          if (last && last.kind === 'name') {
            const form = res.forms.get(last.val);
            if (form) {
              try {
                const fData = decodeStream(form.raw, form.dict);
                const fRes = form.dict.map.has('Resources')
                  ? loadResources(parsed, form.dict.map.get('Resources'))
                  : res;
                const savedCtm: Matrix6 = [...ctm];
                const formM = deref(parsed, form.dict.map.get('Matrix'));
                if (isArray(formM) && formM.items.length >= 6) {
                  const fm = formM.items.map((x) => (typeof x === 'number' ? x : 0));
                  ctm = mulMatrix([fm[0], fm[1], fm[2], fm[3], fm[4], fm[5]], ctm);
                }
                runTokens(tokenizeContentStream(fData), fRes, depth + 1);
                ctm = savedCtm;
              } catch {
              }
            }
          }
        }
        operands.length = 0;
      }
    };

    for (const s of streams) {
      runTokens(tokenizeContentStream(s), topRes, 0);
    }
  }

  return runs;
}

interface VisualCell {
  text: string;
  x: number;
  endX: number;
}

interface VisualRow {
  page: number;
  topY: number;
  cells: VisualCell[];
}

function buildVisualRows(runs: PositionedTextRun[], rowTol: number, cellGapFactor: number): VisualRow[] {
  const byPage = new Map<number, PositionedTextRun[]>();
  for (const r of runs) {
    let list = byPage.get(r.page);
    if (!list) {
      list = [];
      byPage.set(r.page, list);
    }
    list.push(r);
  }

  const rows: VisualRow[] = [];
  for (const [page, pageRuns] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...pageRuns].sort((a, b) => a.topY - b.topY || a.x - b.x);
    const lineGroups: PositionedTextRun[][] = [];
    for (const r of sorted) {
      const lastGroup = lineGroups[lineGroups.length - 1];
      if (lastGroup && Math.abs(r.topY - lastGroup[0].topY) <= rowTol) {
        lastGroup.push(r);
      } else {
        lineGroups.push([r]);
      }
    }
    for (const group of lineGroups) {
      group.sort((a, b) => a.x - b.x);
      const cells: VisualCell[] = [];
      for (const seg of group) {
        const clean = seg.text.replace(/\s+/g, ' ').trim();
        if (!clean) continue;
        const prev = cells[cells.length - 1];
        const gap = prev ? seg.x - prev.endX : Infinity;
        const threshold = Math.max(8, seg.fontSize * cellGapFactor);
        if (prev && gap < threshold) {
          prev.text = gap > Math.max(1.5, seg.fontSize * 0.12) ? `${prev.text} ${clean}` : `${prev.text}${clean}`;
          prev.endX = Math.max(prev.endX, seg.endX);
        } else {
          cells.push({ text: clean, x: seg.x, endX: seg.endX });
        }
      }
      if (cells.length > 0) {
        rows.push({ page, topY: group[0].topY, cells });
      }
    }
  }
  return rows;
}

function alignRowToColumns(cells: VisualCell[], colCenters: number[]): string[] {
  const out = new Array<string>(colCenters.length).fill('');
  for (const cell of cells) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < colCenters.length; i++) {
      const dist = Math.abs(cell.x - colCenters[i]);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    out[bestIdx] = out[bestIdx] ? `${out[bestIdx]} ${cell.text}` : cell.text;
  }
  return out;
}

function normalizeHeaderKey(headers: string[]): string {
  return headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '')).join('|');
}

function looksLikeSameColumns(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > 24) return false;
  }
  return true;
}

export function extractTables(
  input: Buffer | ParsedPdf,
  opts: TableExtractionOptions = {},
): ExtractedTable[] {
  const rowTol = opts.rowTolerancePt ?? 3.5;
  const minColumns = opts.minColumns ?? 2;
  const mergeMultiPage = opts.mergeMultiPage !== false;
  const cellGapFactor = opts.cellGapFactor ?? 0.9;

  const runs = extractPositionedText(input);
  const rows = buildVisualRows(runs, rowTol, cellGapFactor);

  const pageTables: ExtractedTable[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].cells.length < minColumns) {
      i++;
      continue;
    }
    const page = rows[i].page;
    const block: VisualRow[] = [rows[i]];
    let j = i + 1;
    while (j < rows.length && rows[j].page === page && rows[j].cells.length >= minColumns) {
      block.push(rows[j]);
      j++;
    }
    if (block.length >= 2) {
      let anchorRow = block[0];
      for (const r of block) {
        if (r.cells.length > anchorRow.cells.length) anchorRow = r;
      }
      const colCenters = anchorRow.cells.map((c) => c.x);
      const headers = alignRowToColumns(block[0].cells, colCenters);
      const bodyRows = block.slice(1).map((r) => alignRowToColumns(r.cells, colCenters));
      pageTables.push({
        pageStart: page,
        pageEnd: page,
        pages: [page],
        headers,
        rows: bodyRows,
        columnCenters: colCenters,
      });
    }
    i = j;
  }

  if (!mergeMultiPage || pageTables.length <= 1) return pageTables;

  const merged: ExtractedTable[] = [];
  for (const tbl of pageTables) {
    const prev = merged[merged.length - 1];
    if (prev && tbl.pageStart === prev.pageEnd + 1) {
      const sameHeader = normalizeHeaderKey(prev.headers) === normalizeHeaderKey(tbl.headers);
      const sameCols = looksLikeSameColumns(prev.columnCenters, tbl.columnCenters);
      if (sameHeader) {
        prev.rows.push(...tbl.rows);
        prev.pageEnd = tbl.pageEnd;
        prev.pages.push(...tbl.pages);
        continue;
      }
      if (sameCols && !tbl.headers.some((h) => /^(item|desc|particular|qty|amount|total|hsn|sr)/i.test(h))) {
        prev.rows.push(tbl.headers, ...tbl.rows);
        prev.pageEnd = tbl.pageEnd;
        prev.pages.push(...tbl.pages);
        continue;
      }
    }
    merged.push(tbl);
  }

  return merged;
}

const GSTIN_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function isValidGstin(gstin: string): boolean {
  const clean = gstin.trim().toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(clean)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const code = GSTIN_CHARSET.indexOf(clean[i]);
    if (code < 0) return false;
    const factor = (i % 2) + 1;
    const prod = code * factor;
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  const checkCode = (36 - (sum % 36)) % 36;
  return clean[14] === GSTIN_CHARSET[checkCode];
}

function parseAmount(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/[₹$€£,\s]/g, '').replace(/[^0-9.-]/g, '');
  if (!clean) return undefined;
  const n = parseFloat(clean);
  return Number.isFinite(n) ? n : undefined;
}

export function extractInvoiceData(input: Buffer | ParsedPdf): ExtractedInvoiceData {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const runs = extractPositionedText(parsed);
  const fullText = buildVisualRows(runs, 3.5, 0.9)
    .map((r) => r.cells.map((c) => c.text).join('  '))
    .join('\n');

  const invMatch = fullText.match(/(?:Invoice\s*(?:No|Number|#)|Bill\s*(?:No|#))\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{1,30})/i);
  const poMatch = fullText.match(/(?:P\.?O\.?\s*(?:No|Number|#)|Purchase\s*Order)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{1,30})/i);
  const dateMatch = fullText.match(/(?:Date|Dated)\s*[:#-]?\s*(\d{1,4}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s]\d{2,4})/i);

  const gstinSeen = new Set<string>();
  const gstins: { value: string; validChecksum: boolean }[] = [];
  for (const m of fullText.matchAll(/\b(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/g)) {
    const val = m[1].toUpperCase();
    if (gstinSeen.has(val)) continue;
    gstinSeen.add(val);
    gstins.push({ value: val, validChecksum: isValidGstin(val) });
  }

  const currency = fullText.includes('₹') || /\bINR\b|\bRs\.?/i.test(fullText)
    ? 'INR'
    : fullText.includes('$') || /\bUSD\b/i.test(fullText)
      ? 'USD'
      : fullText.includes('€') || /\bEUR\b/i.test(fullText)
        ? 'EUR'
        : undefined;

  const findLabeledNum = (re: RegExp): number | undefined => {
    const m = fullText.match(re);
    return m ? parseAmount(m[1]) : undefined;
  };

  const subtotal = findLabeledNum(/(?:Sub\s*-?\s*Total|Taxable\s*(?:Amount|Value))\s*[:#-]?\s*[₹$€£]?\s*([0-9,]+\.?\d*)/i);
  const cgst = findLabeledNum(/\bCGST(?:\s*@?\s*\d+%?)?\s*[:#-]?\s*[₹$€£]?\s*([0-9,]+\.?\d*)/i);
  const sgst = findLabeledNum(/\bSGST(?:\s*@?\s*\d+%?)?\s*[:#-]?\s*[₹$€£]?\s*([0-9,]+\.?\d*)/i);
  const igst = findLabeledNum(/\bIGST(?:\s*@?\s*\d+%?)?\s*[:#-]?\s*[₹$€£]?\s*([0-9,]+\.?\d*)/i);
  const taxTotal = findLabeledNum(/(?:Total\s*Tax|GST\s*Total)\s*[:#-]?\s*[₹$€£]?\s*([0-9,]+\.?\d*)/i) ??
    (cgst !== undefined || sgst !== undefined || igst !== undefined ? (cgst ?? 0) + (sgst ?? 0) + (igst ?? 0) : undefined);
  const grandTotal =
    findLabeledNum(/(?:Grand\s*Total|Net\s*Payable|Total\s*Payable|Invoice\s*Total|Total\s*Amount)\s*[:#-]?\s*[₹$€£]?\s*([0-9,]+\.?\d*)/i) ??
    findLabeledNum(/(?<!Sub\s*-?\s*)(?<!Tax\s*)\bTotal\b(?!\s*Tax)\s*[:#-]?\s*[₹$€£]?\s*([0-9,]+\.?\d*)/i);

  const tables = extractTables(parsed);
  const lineItems: ExtractedInvoiceItem[] = [];
  for (const tbl of tables) {
    const hLow = tbl.headers.map((h) => h.toLowerCase());
    const idxDesc = hLow.findIndex((h) => /desc|item|particular|product|service|name/.test(h));
    const idxHsn = hLow.findIndex((h) => /hsn|sac|code/.test(h));
    const idxQty = hLow.findIndex((h) => /qty|quantity|units/.test(h));
    const idxRate = hLow.findIndex((h) => /rate|price|unit/.test(h));
    const idxTax = hLow.findIndex((h) => /tax|gst/.test(h));
    const idxAmt = hLow.findIndex((h) => /amount|total|value/.test(h));
    if (idxDesc < 0 && idxAmt < 0 && idxQty < 0) continue;

    for (const r of tbl.rows) {
      const desc = idxDesc >= 0 ? r[idxDesc] : r[0];
      if (!desc || /^(sub\s*total|grand\s*total|total|cgst|sgst|igst)$/i.test(desc.trim())) continue;
      lineItems.push({
        description: desc,
        hsn: idxHsn >= 0 && r[idxHsn] ? r[idxHsn] : undefined,
        quantity: idxQty >= 0 ? parseAmount(r[idxQty]) : undefined,
        rate: idxRate >= 0 ? parseAmount(r[idxRate]) : undefined,
        tax: idxTax >= 0 ? parseAmount(r[idxTax]) : undefined,
        amount: idxAmt >= 0 ? parseAmount(r[idxAmt]) : undefined,
        rawRow: r,
      });
    }
  }

  return {
    invoiceNumber: invMatch?.[1],
    poNumber: poMatch?.[1],
    date: dateMatch?.[1]?.trim(),
    gstins,
    currency,
    subtotal,
    cgst,
    sgst,
    igst,
    taxTotal,
    grandTotal,
    lineItems,
    tables,
  };
}
