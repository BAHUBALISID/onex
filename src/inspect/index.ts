/**
 * ONEX — PDF inspection and text extraction.
 *
 * `inspectPdf` walks the document structure (catalog → pages → resources)
 * and reports pages, fonts, images, and sizes.
 *
 * `extractText` decodes content streams and reconstructs text from
 * Tj/TJ/'/" operators, resolving ToUnicode CMaps for non-ASCII fonts —
 * the same mechanism pdftotext uses, implemented locally so ONEX can
 * verify text integrity without external tools.
 */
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

/** Inspect a PDF buffer (or pre-parsed document). */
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

/** Recursively walk a page tree node, collecting pages and resources. */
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
        // ignore undecodable content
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
      // Embedded = the font program (FontFile/2/3) exists, either directly or
      // in the Type0 DescendantFonts' FontDescriptor.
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

/** Decode a PDF text string (PDFDocEncoding or UTF-16BE with BOM). */
export function decodePdfText(raw: Buffer): string {
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < raw.length; i += 2) out += String.fromCharCode((raw[i] << 8) | raw[i + 1]);
    return out;
  }
  return raw.toString('latin1');
}

/** Parse a ToUnicode CMap stream into a cid→string map. */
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

/** Extract text from a parsed PDF, one string per page. */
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

/** Decode content-stream text operators of one page. */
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

  // Resource name -> ToUnicode map (null when the font has none).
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
  // Chromium emits one Tj per glyph run with Td moves between them; the
  // newline separators would shatter words. For integrity verification the
  // character *content* matters, not layout: drop NULs and collapse
  // whitespace. Presentation-form glyphs (Arabic shaped forms) are kept
  // as-is; `normalizeForCompare` handles folding for comparisons.
  return result
    .replace(/\u0000/g, '')
    .replace(/[\n\r\t]|\s{2,}/g, ' ')
    .replace(/\s+([.,—₹])/g, '$1')
    .replace(/([।,])\s+/g, '$1 ')
    .trim();
}

/**
 * Normalize extracted text for comparison with source text: NFKC folds
 * Arabic/Indic presentation forms to logical code points, and all
 * whitespace is removed so glyph-run splits cannot break matching.
 */
export function normalizeForCompare(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\s+/g, '');
}

/**
 * Tolerant content-stream text scanner: handles Tf, Tj, ', " and the
 * string parts of TJ arrays; ignores positioning. Sufficient for text
 * integrity verification, not a layout engine.
 */
function runContentStream(data: Buffer, fonts: Map<string, Map<number, string> | null>): string {
  const text = data.toString('latin1');
  let out = '';
  let i = 0;
  const n = text.length;
  let currentMap: Map<number, string> | null = null;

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
          // line continuation: swallow an optional \n after \r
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
      // CID (Type0) fonts encode 2 bytes per code; simple/Type3 fonts use
      // 1 byte. Decide per string: if every 2-byte pairing hits the map and
      // the length is even, use 2-byte decoding; else fall back to 1-byte.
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
    // Marked-content span with /ActualText: authoritative Unicode for the
    // glyphs it encloses. Chromium wraps complex-script runs in these.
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
      // End of marked-content span: emit its ActualText (glyphs inside were
      // suppressed) and pop.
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
      // string inside a TJ array (operator comes after the array closes)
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
      // Hex string: <4hefds> Tj — find the closing '>' first. '<' may also
      // start a '<<' dict; those contain no '>' before many tokens, and the
      // operator check below rejects them safely.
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
      // hex string inside a TJ array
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
        // another string begins before an operator: don't cross it
        if ((ch === '(' || ch === '<') && k > close + 1) break;
        k++;
      }
      if (!emitted && (k >= n || depthArr !== 0)) i = close + 1;
      if (!emitted && k < n && depthArr === 0) i = close + 1;
      continue;
    }
    if (c === 'T' && text[i + 1] === 'f') {
      const before = text.slice(Math.max(0, i - 128), i);
      const nm = before.match(/\/([^\s\/<>\[\]()]+)\s+[\d.]+\s*$/);
      if (nm) currentMap = fonts.get('/' + nm[1]) ?? fonts.get(nm[1]) ?? null;
      i += 2;
      continue;
    }
    if (c === 'T' && (text[i + 1] === 'd' || text[i + 1] === 'D' || text[i + 1] === '*')) {
      out += '\n';
      i += 2;
      continue;
    }
    if (c === 'E' && text.startsWith('TD', i)) {
      out += '\n';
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

/** Structural validation result. */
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
  // Walk the object graph with a visited set: PDF page trees are cyclic by
  // design (Page /Parent -> Pages /Kids -> Page), so an unvisited recursive
  // walk revisits shared objects exponentially many times.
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

export { parsePdf, decodeStream, deref, getStreamData };
