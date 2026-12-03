import {
  isArray,
  isDict,
  isName,
  isRef,
  isStream,
  isString,
  dict,
  type PdfDict,
  type PdfObject,
  type PdfStream,
  type ParsedPdf,
} from '../pdf/objects.js';
import { parsePdf, decodeStream, deref, getStreamData } from '../pdf/parser.js';

export interface FontEntry {
  baseName: string;
  subtype: string;
  embedded: boolean;
  subset: boolean;
  toUnicode: boolean;
  type3: boolean;
}

export interface ImageEntry {
  width: number;
  height: number;
  filter: string;
  colorSpace: string;
  bytes: number;
}

export interface PageEntry {
  number: number;
  width: number;
  height: number;
  rotation: number;
  textLength: number;
}

export interface PdfInspection {
  pageCount: number;
  pdfVersion: string;
  pageSize: { width: number; height: number } | null;
  fileSize: number;
  objects: number;
  streams: number;
  fonts: FontEntry[];
  images: ImageEntry[];
  pages: PageEntry[];
  metadata: Record<string, string>;
  encrypted: boolean;
  hasXrefStream: boolean;
  hasObjectStreams: boolean;
}

export function inspectPdf(input: Buffer | ParsedPdf): PdfInspection {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const root = deref(parsed, parsed.trailer.map.get('Root'));
  const catalog = isDict(root) ? root : dict({});

  const fonts: FontEntry[] = [];
  const images: ImageEntry[] = [];
  const pages: PageEntry[] = [];

  const pagesRoot = deref(parsed, catalog.map.get('Pages'));
  let pageSize: { width: number; height: number } | null = null;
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
      const t = o.object.dict.map.get('Type');
      if (isName(t) && t.name === 'ObjStm') hasObjStm = true;
    }
  }

  const info = deref(parsed, parsed.trailer.map.get('Info'));
  const metadata: Record<string, string> = {};
  if (isDict(info)) {
    for (const [k, v] of info.map) {
      if (isString(v)) metadata[k] = decodePdfText(v.raw);
      else if (typeof v === 'string') metadata[k] = v;
    }
  }

  return {
    pageCount: pages.length,
    pdfVersion: parsed.bytes.toString('latin1', 0, 16).match(/%PDF-(\d+\.\d+)/)?.[1] ?? '1.4',
    pageSize,
    fileSize: parsed.bytes.length,
    objects: parsed.objects.size,
    streams: streamCount,
    fonts: dedupeFonts(fonts),
    images,
    pages,
    metadata,
    encrypted: parsed.trailer.map.has('Encrypt'),
    hasXrefStream: parsed.bytes.includes(Buffer.from('/Type/XRef')),
    hasObjectStreams: hasObjStm,
  };
}

function dedupeFonts(fonts: FontEntry[]): FontEntry[] {
  const seen = new Set<string>();
  const out: FontEntry[] = [];
  for (const f of fonts) {
    const key = `${f.baseName}|${f.subtype}|${f.embedded}|${f.toUnicode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

function walkPageTree(
  parsed: ParsedPdf,
  node: PdfDict,
  pages: PageEntry[],
  fonts: FontEntry[],
  images: ImageEntry[],
  depth: number,
): void {
  if (depth > 50) return;
  const type = node.map.get('Type');
  const kids = deref(parsed, node.map.get('Kids'));
  if ((isName(type) && type.name === 'Page') || !kids) {
    const mbox = deref(parsed, node.map.get('MediaBox'));
    let width = 595;
    let height = 842;
    if (isArray(mbox)) {
      const n = mbox.items.filter((x): x is number => typeof x === 'number');
      if (n.length === 4) {
        width = Math.abs(n[2] - n[0]);
        height = Math.abs(n[3] - n[1]);
      }
    }
    const rotate = deref(parsed, node.map.get('Rotate'));
    const contents = node.map.get('Contents');
    let textLength = 0;
    const contentStreams: PdfStream[] = [];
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
      rotation: typeof rotate === 'number' ? rotate : 0,
      textLength,
    });
    const res = deref(parsed, node.map.get('Resources'));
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

function collectResources(parsed: ParsedPdf, res: PdfDict, fonts: FontEntry[], images: ImageEntry[]): void {
  const fontDict = deref(parsed, res.map.get('Font'));
  if (isDict(fontDict)) {
    for (const f of fontDict.map.values()) {
      const fd = deref(parsed, f);
      if (!isDict(fd)) continue;
      const subtype = fd.map.get('Subtype');
      const base = fd.map.get('BaseFont');
      const name = isName(base) ? base.name : '(unnamed)';
      const isType3 = isName(subtype) && subtype.name === 'Type3';
      const hasProgram = (d: PdfDict): boolean => {
        if (['FontFile', 'FontFile2', 'FontFile3'].some((k) => d.map.has(k))) return true;
        const desc = deref(parsed, d.map.get('FontDescriptor'));
        if (isDict(desc) && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => desc.map.has(k))) return true;
        const dfs = deref(parsed, d.map.get('DescendantFonts'));
        if (isArray(dfs)) {
          for (const df of dfs.items) {
            const dd = deref(parsed, df);
            if (!isDict(dd)) continue;
            const ddesc = deref(parsed, dd.map.get('FontDescriptor'));
            if (isDict(ddesc) && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => ddesc.map.has(k))) return true;
          }
        }
        return false;
      };
      fonts.push({
        baseName: name,
        subtype: isName(subtype) ? subtype.name : '',
        embedded: isType3 || hasProgram(fd),
        subset: /^[A-Z]{6}\+/.test(name),
        toUnicode: fd.map.has('ToUnicode'),
        type3: isType3,
      });
    }
  }
  const xo = deref(parsed, res.map.get('XObject'));
  if (isDict(xo)) {
    for (const x of xo.map.values()) {
      const xd = deref(parsed, x);
      if (!isStream(xd)) continue;
      const subtype = xd.dict.map.get('Subtype');
      if (isName(subtype) && subtype.name === 'Image') {
        const w = xd.dict.map.get('Width');
        const h = xd.dict.map.get('Height');
        const filter = xd.dict.map.get('Filter');
        const cs = xd.dict.map.get('ColorSpace');
        images.push({
          width: typeof w === 'number' ? w : 0,
          height: typeof h === 'number' ? h : 0,
          filter: isName(filter) ? filter.name : isArray(filter) ? 'chain' : '',
          colorSpace: isName(cs) ? cs.name : isArray(cs) ? 'array' : '',
          bytes: xd.raw.length,
        });
      }
    }
  }
}

export function decodePdfText(raw: Buffer): string {
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < raw.length; i += 2) out += String.fromCharCode((raw[i] << 8) | raw[i + 1]);
    return out;
  }
  return raw.toString('latin1');
}

function parseToUnicode(data: Buffer): Map<number, string> {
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
    const entryRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let e: RegExpExecArray | null;
    while ((e = entryRe.exec(m[1]))) {
      const lo = parseInt(e[1], 16);
      const hi = parseInt(e[2], 16);
      const start = parseInt(e[3], 16);
      for (let c = lo; c <= hi && c - lo < 0x10000; c++) {
        map.set(c, String.fromCharCode(start + (c - lo)));
      }
    }
  }
  return map;
}

function decodeUtf16Hex(hex: string): string {
  let s = '';
  for (let i = 0; i + 3 < hex.length + 1; i += 4) {
    const code = parseInt(hex.slice(i, i + 4), 16);
    if (!Number.isNaN(code)) s += String.fromCharCode(code);
  }
  return s || String.fromCharCode(parseInt(hex, 16));
}

export function extractText(input: Buffer | ParsedPdf): string[] {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const root = deref(parsed, parsed.trailer.map.get('Root'));
  const catalog = isDict(root) ? root : dict({});
  const pagesRoot = deref(parsed, catalog.map.get('Pages'));
  const out: string[] = [];
  if (!isDict(pagesRoot)) return out;

  const pages: PdfDict[] = [];
  collectLeafPages(parsed, pagesRoot, pages, 0);
  for (const page of pages) {
    out.push(extractPageText(parsed, page));
  }
  return out;
}

function collectLeafPages(parsed: ParsedPdf, node: PdfDict, out: PdfDict[], depth: number): void {
  if (depth > 50) return;
  const kids = deref(parsed, node.map.get('Kids'));
  if (isArray(kids)) {
    for (const kid of kids.items) {
      const k = deref(parsed, kid);
      if (isDict(k)) collectLeafPages(parsed, k, out, depth + 1);
    }
  } else {
    out.push(node);
  }
}

function extractPageText(parsed: ParsedPdf, page: PdfDict): string {
  const streams: PdfStream[] = [];
  const contents = deref(parsed, page.map.get('Contents'));
  if (isStream(contents)) streams.push(contents);
  else if (isArray(contents)) {
    for (const item of contents.items) {
      const s = deref(parsed, item);
      if (isStream(s)) streams.push(s);
    }
  }
  if (streams.length === 0) return '';

  const fonts = new Map<string, Map<number, string> | null>();
  const res = deref(parsed, page.map.get('Resources'));
  if (isDict(res)) {
    const fontDict = deref(parsed, res.map.get('Font'));
    if (isDict(fontDict)) {
      for (const [name, f] of fontDict.map) {
        const fd = deref(parsed, f);
        if (!isDict(fd)) continue;
        const tou = deref(parsed, fd.map.get('ToUnicode'));
        if (isStream(tou)) {
          try {
            fonts.set(name, parseToUnicode(decodeStream(tou.raw, tou.dict)));
          } catch {
            fonts.set(name, null);
          }
        } else {
          fonts.set(name, null);
        }
      }
    }
  }

  let result = '';
  for (const s of streams) {
    let data: Buffer;
    try {
      data = decodeStream(s.raw, s.dict);
    } catch {
      continue;
    }
    result += runContentStream(data, fonts);
  }
  return result
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/[\n\r\t]|\s{2,}/g, ' ')
    .replace(/\s+([.,—₹])/g, '$1')
    .replace(/([।,])\s+/g, '$1 ')
    .trim();
}

export function normalizeForCompare(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\s\u0000-\u001f]+/g, '');
}

function runContentStream(data: Buffer, fonts: Map<string, Map<number, string> | null>): string {
  const text = data.toString('latin1');
  let out = '';
  let i = 0;
  const n = text.length;
  let currentMap: Map<number, string> | null = null;
  let currentFontSize = 12;

  const readString = (start: number): { raw: Buffer; next: number } => {
    let depth = 1;
    const parts: number[] = [];
    let j = start + 1;
    while (j < n) {
      const c = text.charCodeAt(j);
      if (c === 0x5c) {
        const e = text.charCodeAt(j + 1);
        if (e === 0x6e) parts.push(0x0a);
        else if (e === 0x72) parts.push(0x0d);
        else if (e === 0x74) parts.push(0x09);
        else if (e === 0x62) parts.push(0x08);
        else if (e === 0x66) parts.push(0x0c);
        else if (e === 0x28 || e === 0x29 || e === 0x5c) parts.push(e);
        else if (e >= 0x30 && e <= 0x37) {
          let val = 0;
          let digits = 0;
          while (digits < 3 && text.charCodeAt(j + 1) >= 0x30 && text.charCodeAt(j + 1) <= 0x37) {
            j++;
            val = val * 8 + (text.charCodeAt(j) - 0x30);
            digits++;
          }
          parts.push(val & 0xff);
        } else if (e === 0x0d || e === 0x0a) {
          if (e === 0x0d && text.charCodeAt(j + 2) === 0x0a) j++;
        } else parts.push(e);
        j += 2;
        continue;
      }
      if (c === 0x28) { depth++; parts.push(c); j++; continue; }
      if (c === 0x29) {
        depth--;
        if (depth === 0) { j++; break; }
        parts.push(c); j++; continue;
      }
      parts.push(c);
      j++;
    }
    return { raw: Buffer.from(parts), next: j };
  };

  const actualTextStack: string[] = [];
  const decodeWithMap = (raw: Buffer): string => {
    if (currentMap && currentMap.size > 0) {
      if (raw.length % 2 === 0 && raw.length > 0) {
        let two = 0;
        let one = 0;
        for (let k = 0; k < raw.length; k += 2) {
          if (currentMap.has((raw[k] << 8) | raw[k + 1])) two++;
        }
        for (let k = 0; k < raw.length; k++) {
          if (currentMap.has(raw[k])) one++;
        }
        if (two >= one && two > 0) {
          let s = '';
          for (let k = 0; k < raw.length; k += 2) {
            const cid = (raw[k] << 8) | raw[k + 1];
            s += currentMap.get(cid) ?? '';
          }
          return s;
        }
      }
      let s = '';
      for (let k = 0; k < raw.length; k++) {
        s += currentMap.get(raw[k]) ?? '';
      }
      return s;
    }
    return decodePdfText(raw);
  };

  while (i < n) {
    const c = text[i];
    if (c === '/' && text.startsWith('/Span', i)) {
      const atIdx = text.indexOf('/ActualText', i);
      if (atIdx >= 0 && atIdx < i + 200) {
        const lt = text.indexOf('<', atIdx);
        if (lt >= 0 && text[lt + 1] !== '<') {
          const gt = text.indexOf('>', lt);
          if (gt > lt) {
            const hex = text.slice(lt + 1, gt).replace(/[^0-9A-Fa-f]/g, '');
            const raw = Buffer.alloc(hex.length >> 1);
            for (let k = 0; k + 1 < hex.length; k += 2) raw[k >> 1] = parseInt(hex.slice(k, k + 2), 16);
            actualTextStack.push(decodePdfText(raw));
            i = text.indexOf('BDC', atIdx);
            i = i >= 0 ? i + 3 : gt + 1;
            continue;
          }
        }
      }
    }
    if (c === 'E' && text.startsWith('EMC', i)) {
      const span = actualTextStack.pop();
      if (span !== undefined) out += span;
      i += 3;
      continue;
    }
    if (c === '(') {
      const { raw, next } = readString(i);
      let j = next;
      while (j < n && text[j] === ' ') j++;
      const two = text.slice(j, j + 2);
      if (two === 'Tj') {
        if (actualTextStack.length === 0) out += decodeWithMap(raw);
        i = j + 2;
        continue;
      }
      if (two === "'" || two === '"') {
        if (actualTextStack.length === 0) out += '\n' + decodeWithMap(raw);
        i = j + 2;
        continue;
      }
      let k = next;
      let depthArr = 0;
      while (k < n) {
        const ch = text[k];
        if (ch === '[') depthArr++;
        if (ch === ']') depthArr--;
        if (ch === 'T' && text[k + 1] === 'J' && depthArr === 0) {
          if (actualTextStack.length === 0) out += decodeWithMap(raw);
          i = k + 2;
          break;
        }
        if (ch === 'T' && text[k + 1] === 'j') { i = k + 2; break; }
        k++;
      }
      if (k >= n || depthArr !== 0) i = next;
      continue;
    }
    if (c === '<') {
      const close = text.indexOf('>', i);
      if (close < 0) { i++; continue; }
      const hex = text.slice(i + 1, close).replace(/[^0-9A-Fa-f]/g, '');
      if (hex.length === 0 || hex.length % 2 !== 0) { i = close + 1; continue; }
      const bytes = Buffer.alloc(hex.length >> 1);
      for (let k = 0; k + 1 < hex.length; k += 2) bytes[k >> 1] = parseInt(hex.slice(k, k + 2), 16);
      let j = close + 1;
      while (j < n && text[j] === ' ') j++;
      const two = text.slice(j, j + 2);
      if (two === 'Tj') {
        if (actualTextStack.length === 0) out += decodeWithMap(bytes);
        i = j + 2;
        continue;
      }
      if (two === "'") {
        if (actualTextStack.length === 0) out += '\n' + decodeWithMap(bytes);
        i = j + 1;
        continue;
      }
      let k = close + 1;
      let depthArr = 0;
      let emitted = false;
      while (k < n) {
        const ch = text[k];
        if (ch === '[') depthArr++;
        if (ch === ']') depthArr--;
        if (ch === 'T' && text[k + 1] === 'J' && depthArr === 0) {
          if (actualTextStack.length === 0) out += decodeWithMap(bytes);
          emitted = true;
          i = k + 2;
          break;
        }
        if (ch === 'T' && text[k + 1] === 'j') { i = k + 2; emitted = true; break; }
        if ((ch === '(' || ch === '<') && k > close + 1) break;
        k++;
      }
      if (!emitted && (k >= n || depthArr !== 0)) i = close + 1;
      if (!emitted && k < n && depthArr === 0) i = close + 1;
      continue;
    }
    if (c === 'T' && text[i + 1] === 'f') {
      const before = text.slice(Math.max(0, i - 128), i);
      const nm = before.match(/\/([^\s\/<>\[\]()]+)\s+([\d.]+)\s*$/);
      if (nm) {
        currentMap = fonts.get('/' + nm[1]) ?? fonts.get(nm[1]) ?? null;
        const sz = parseFloat(nm[2]);
        if (Number.isFinite(sz) && sz > 0) currentFontSize = sz;
      }
      i += 2;
      continue;
    }
    if (c === 'T' && text[i + 1] === '*') {
      out += '\n';
      i += 2;
      continue;
    }
    if (c === 'T' && (text[i + 1] === 'd' || text[i + 1] === 'D')) {
      const before = text.slice(Math.max(0, i - 64), i);
      const coords = before.match(/([+-]?(?:\d+\.?\d*|\.\d+))\s+([+-]?(?:\d+\.?\d*|\.\d+))\s*$/);
      if (coords) {
        const dx = parseFloat(coords[1]);
        const dy = parseFloat(coords[2]);
        if (Math.abs(dy) > 0.5) {
          out += '\n';
        } else if (dx < -currentFontSize * 0.5 || dx > currentFontSize * 4) {
          if (out.length > 0 && !/\s$/.test(out)) out += ' ';
        }
      } else {
        out += '\n';
      }
      i += 2;
      continue;
    }
    if (c === 'E' && text.startsWith('ET', i)) {
      out += '\n';
      i += 2;
      continue;
    }
    i++;
  }
  return out;
}

export interface ValidationIssue {
  level: 'error' | 'warning' | 'info';
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: number;
  warnings: number;
  issues: ValidationIssue[];
}

export function validatePdf(input: Buffer | ParsedPdf): ValidationResult {
  const issues: ValidationIssue[] = [];
  let parsed: ParsedPdf;
  try {
    parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  } catch (e) {
    return {
      valid: false,
      errors: 1,
      warnings: 0,
      issues: [{ level: 'error', message: `Parse failed: ${(e as Error).message}` }],
    };
  }
  if (!parsed.bytes.toString('latin1', 0, 5).startsWith('%PDF-')) {
    issues.push({ level: 'error', message: 'Missing %PDF- header' });
  }
  if (!parsed.bytes.subarray(parsed.bytes.length - 64).toString('latin1').includes('%%EOF')) {
    issues.push({ level: 'error', message: 'Missing %%EOF marker' });
  }
  const root = deref(parsed, parsed.trailer.map.get('Root'));
  if (!isDict(root)) {
    issues.push({ level: 'error', message: 'Document catalog (Root) missing or invalid' });
  } else {
    const pagesRoot = deref(parsed, root.map.get('Pages'));
    if (!isDict(pagesRoot)) {
      issues.push({ level: 'error', message: 'Page tree (Pages) missing or invalid' });
    } else {
      const count = deref(parsed, pagesRoot.map.get('Count'));
      if (typeof count !== 'number' || count < 1) {
        issues.push({ level: 'error', message: 'Page tree Count missing or zero' });
      }
    }
  }
  if (parsed.trailer.map.has('Encrypt')) {
    issues.push({ level: 'warning', message: 'Document is encrypted; ONEX cannot process encrypted files' });
  }
  let dangling = 0;
  const visited = new Set<number>();
  const checkRefs = (obj: PdfObject | undefined, depth = 0): void => {
    if (depth > 100 || obj === undefined || obj === null) return;
    if (isRef(obj)) {
      const target = parsed.objects.get(obj.num);
      if (!target || target.object === null) dangling++;
      else if (!visited.has(obj.num)) {
        visited.add(obj.num);
        checkRefs(target.object, depth + 1);
      }
      return;
    }
    if (isDict(obj)) { for (const v of obj.map.values()) checkRefs(v, depth + 1); return; }
    if (isArray(obj)) { for (const v of obj.items) checkRefs(v, depth + 1); return; }
    if (isStream(obj)) { for (const v of obj.dict.map.values()) checkRefs(v, depth + 1); }
  };
  checkRefs(parsed.trailer.map.get('Root'));
  if (dangling > 0) {
    issues.push({ level: 'warning', message: `${dangling} dangling object references` });
  }
  const errors = issues.filter((x) => x.level === 'error').length;
  const warnings = issues.filter((x) => x.level === 'warning').length;
  if (errors === 0 && warnings === 0) {
    issues.push({ level: 'info', message: `Structure OK: ${parsed.objects.size} objects, header/trailer/page tree present` });
  }
  return { valid: errors === 0, errors, warnings, issues };
}

export interface ScanPageQuality {
  page: number;
  textChars: number;
  imageCount: number;
  estimatedDpi: number | null;
  lowResolution: boolean;
  oversizedImageBytes: number;
}

export interface ScanQualityReport {
  classification: 'searchable' | 'scanned' | 'hybrid' | 'empty';
  pageCount: number;
  fileSizeBytes: number;
  under200Kb: boolean;
  averageDpi: number | null;
  pages: ScanPageQuality[];
  warnings: string[];
}

export function inspectScanQuality(input: Buffer | ParsedPdf): ScanQualityReport {
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const info = inspectPdf(parsed);
  const root = deref(parsed, parsed.trailer.map.get('Root'));
  const catalog = isDict(root) ? root : dict({});
  const pagesRoot = deref(parsed, catalog.map.get('Pages'));
  const pageDicts: PdfDict[] = [];
  if (isDict(pagesRoot)) {
    collectLeafPages(parsed, pagesRoot, pageDicts, 0);
  }

  const pageReports: ScanPageQuality[] = [];
  const dpis: number[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < pageDicts.length; i++) {
    const pDict = pageDicts[i];
    const meta = info.pages[i];
    const widthPt = meta?.width ?? 595;
    const heightPt = meta?.height ?? 842;
    const txt = extractPageText(parsed, pDict);
    const textChars = txt.replace(/\s+/g, '').length;

    const imgs: ImageEntry[] = [];
    const res = deref(parsed, pDict.map.get('Resources'));
    if (isDict(res)) {
      const dummyFonts: FontEntry[] = [];
      collectResources(parsed, res, dummyFonts, imgs);
    }

    let minDpi: number | null = null;
    let oversizedBytes = 0;
    for (const im of imgs) {
      if (im.width > 0 && im.height > 0) {
        const dpiX = im.width / Math.max(1, widthPt / 72);
        const dpiY = im.height / Math.max(1, heightPt / 72);
        const est = Math.round(Math.min(dpiX, dpiY));
        minDpi = minDpi === null ? est : Math.min(minDpi, est);
      }
      if (im.bytes > 300 * 1024 || (im.filter === 'FlateDecode' && im.bytes > 100 * 1024)) {
        oversizedBytes += im.bytes;
      }
    }

    const lowRes = minDpi !== null && minDpi < 150;
    if (minDpi !== null) dpis.push(minDpi);
    if (lowRes) {
      warnings.push(`Page ${i + 1}: low estimated scan DPI (${minDpi} DPI < 150 DPI); text may be blurry`);
    }
    if (oversizedBytes > 0) {
      warnings.push(`Page ${i + 1}: large uncompressed/heavy image streams (${Math.round(oversizedBytes / 1024)} KB)`);
    }

    pageReports.push({
      page: i + 1,
      textChars,
      imageCount: imgs.length,
      estimatedDpi: minDpi,
      lowResolution: lowRes,
      oversizedImageBytes: oversizedBytes,
    });
  }

  const totalText = pageReports.reduce((s, p) => s + p.textChars, 0);
  const totalImages = pageReports.reduce((s, p) => s + p.imageCount, 0);
  let classification: ScanQualityReport['classification'] = 'empty';
  if (totalText >= 20 && totalImages === 0) classification = 'searchable';
  else if (totalText < 20 && totalImages > 0) classification = 'scanned';
  else if (totalText >= 20 && totalImages > 0) classification = 'hybrid';

  if (parsed.bytes.length > 200 * 1024) {
    warnings.push(`File size (${Math.round(parsed.bytes.length / 1024)} KB) exceeds 200 KB GovTech upload target`);
  }

  const averageDpi = dpis.length > 0 ? Math.round(dpis.reduce((a, b) => a + b, 0) / dpis.length) : null;

  return {
    classification,
    pageCount: pageReports.length,
    fileSizeBytes: parsed.bytes.length,
    under200Kb: parsed.bytes.length <= 200 * 1024,
    averageDpi,
    pages: pageReports,
    warnings,
  };
}

export { parsePdf, decodeStream, deref, getStreamData };
export {
  extractPositionedText,
  extractTables,
  extractInvoiceData,
  isValidGstin,
  type PositionedTextRun,
  type ExtractedTable,
  type TableExtractionOptions,
  type ExtractedInvoiceItem,
  type ExtractedInvoiceData,
} from '../extract/tables.js';
export {
  diffPdfs,
  buildRedlinePdf,
  type DiffGranularity,
  type DiffPdfOptions,
  type PdfDiffChange,
  type PdfResourceDiffItem,
  type PdfPageTextDiff,
  type PdfDiffResult,
} from './diff.js';
