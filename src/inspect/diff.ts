import {
  array,
  dict,
  isArray,
  isDict,
  name,
  type PdfDict,
  type PdfObject,
  type ParsedPdf,
} from '../pdf/objects.js';
import { deref, parsePdf } from '../pdf/parser.js';
import { assertNotSignedForMutation } from '../pdf/signature-guard.js';
import { writePdf } from '../pdf/writer.js';
import { inspectPdf, extractText } from './index.js';
import { collectLeafPages, extractPositionedText, type PositionedTextRun } from '../extract/tables.js';

export type DiffGranularity = 'word' | 'char' | 'line';

export interface DiffPdfOptions {
  granularity?: DiffGranularity;
  ignore?: {
    whitespace?: boolean;
    metadata?: boolean;
  };
  moveThresholdPt?: number;
}

export interface PdfDiffChange {
  page: number;
  type: 'added' | 'removed' | 'moved';
  text: string;
  bbox?: { x: number; y: number; width: number; height: number };
  previousBbox?: { x: number; y: number; width: number; height: number };
}

export interface PdfResourceDiffItem {
  kind: 'pageCount' | 'font' | 'image' | 'metadata';
  change: 'added' | 'removed' | 'modified';
  detail: string;
}

export interface PdfPageTextDiff {
  page: number;
  addedWords: number;
  removedWords: number;
  segments: Array<{ type: 'equal' | 'added' | 'removed'; text: string }>;
}

export interface PdfDiffResult {
  summary: {
    pagesOld: number;
    pagesNew: number;
    pagesAdded: number;
    pagesRemoved: number;
    wordsChanged: number;
    wordsAdded: number;
    wordsRemoved: number;
    blocksMoved: number;
    identical: boolean;
  };
  changes: PdfDiffChange[];
  resourceChanges: PdfResourceDiffItem[];
  textDiffByPage: PdfPageTextDiff[];
}

interface PositionedToken {
  text: string;
  bbox: { x: number; y: number; width: number; height: number };
}

function tokenizeRuns(runs: PositionedTextRun[], granularity: DiffGranularity, ignoreWs: boolean): PositionedToken[] {
  const out: PositionedToken[] = [];
  if (granularity === 'line') {
    const sorted = [...runs].sort((a, b) => a.topY - b.topY || a.x - b.x);
    let line: PositionedTextRun[] = [];
    for (const r of sorted) {
      if (line.length === 0 || Math.abs(r.topY - line[0].topY) <= 4) {
        line.push(r);
      } else {
        out.push(mergeRunsToken(line, ignoreWs));
        line = [r];
      }
    }
    if (line.length > 0) out.push(mergeRunsToken(line, ignoreWs));
    return out.filter((t) => t.text.length > 0);
  }

  for (const r of runs) {
    const rawText = ignoreWs ? r.text.replace(/\s+/g, ' ').trim() : r.text;
    if (!rawText) continue;
    const h = Math.max(8, r.fontSize * 1.15);
    const totalW = Math.max(4, r.endX - r.x);
    if (granularity === 'char') {
      const chW = totalW / Math.max(1, rawText.length);
      for (let i = 0; i < rawText.length; i++) {
        if (ignoreWs && /\s/.test(rawText[i])) continue;
        out.push({
          text: rawText[i],
          bbox: { x: r.x + i * chW, y: r.y - r.fontSize * 0.2, width: Math.max(3, chW), height: h },
        });
      }
    } else {
      const words = rawText.split(/\s+/).filter(Boolean);
      let cursor = 0;
      const lenTotal = Math.max(1, rawText.length);
      for (const w of words) {
        const idx = rawText.indexOf(w, cursor);
        const startRatio = (idx >= 0 ? idx : cursor) / lenTotal;
        const wRatio = w.length / lenTotal;
        out.push({
          text: w,
          bbox: {
            x: r.x + totalW * startRatio,
            y: r.y - r.fontSize * 0.2,
            width: Math.max(4, totalW * wRatio),
            height: h,
          },
        });
        cursor = (idx >= 0 ? idx : cursor) + w.length;
      }
    }
  }
  return out;
}

function mergeRunsToken(runs: PositionedTextRun[], ignoreWs: boolean): PositionedToken {
  const ordered = [...runs].sort((a, b) => a.x - b.x);
  const joined = ordered.map((r) => r.text).join(' ');
  const text = ignoreWs ? joined.replace(/\s+/g, ' ').trim() : joined;
  const minX = Math.min(...ordered.map((r) => r.x));
  const maxX = Math.max(...ordered.map((r) => r.endX));
  const minY = Math.min(...ordered.map((r) => r.y - r.fontSize * 0.2));
  const maxH = Math.max(...ordered.map((r) => r.fontSize * 1.15));
  return {
    text,
    bbox: { x: minX, y: minY, width: Math.max(6, maxX - minX), height: Math.max(8, maxH) },
  };
}

function lcsDiff<T>(
  a: T[],
  b: T[],
  keyFn: (item: T) => string,
): Array<{ kind: 'equal' | 'removed' | 'added'; oldItem?: T; newItem?: T }> {
  const n = a.length;
  const m = b.length;
  if (n * m > 400_000) {
    const out: Array<{ kind: 'equal' | 'removed' | 'added'; oldItem?: T; newItem?: T }> = [];
    const maxLen = Math.max(n, m);
    for (let i = 0; i < maxLen; i++) {
      if (i < n && i < m && keyFn(a[i]) === keyFn(b[i])) {
        out.push({ kind: 'equal', oldItem: a[i], newItem: b[i] });
      } else {
        if (i < n) out.push({ kind: 'removed', oldItem: a[i] });
        if (i < m) out.push({ kind: 'added', newItem: b[i] });
      }
    }
    return out;
  }

  const dp = new Int32Array((n + 1) * (m + 1));
  const cols = m + 1;
  for (let i = n - 1; i >= 0; i--) {
    const ka = keyFn(a[i]);
    for (let j = m - 1; j >= 0; j--) {
      if (ka === keyFn(b[j])) {
        dp[i * cols + j] = 1 + dp[(i + 1) * cols + (j + 1)];
      } else {
        dp[i * cols + j] = Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
      }
    }
  }

  const res: Array<{ kind: 'equal' | 'removed' | 'added'; oldItem?: T; newItem?: T }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (keyFn(a[i]) === keyFn(b[j])) {
      res.push({ kind: 'equal', oldItem: a[i], newItem: b[j] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      res.push({ kind: 'removed', oldItem: a[i] });
      i++;
    } else {
      res.push({ kind: 'added', newItem: b[j] });
      j++;
    }
  }
  while (i < n) res.push({ kind: 'removed', oldItem: a[i++] });
  while (j < m) res.push({ kind: 'added', newItem: b[j++] });
  return res;
}

export function diffPdfs(
  oldInput: Buffer | ParsedPdf,
  newInput: Buffer | ParsedPdf,
  opts: DiffPdfOptions = {},
): PdfDiffResult {
  const granularity: DiffGranularity = opts.granularity ?? 'word';
  const ignoreWs = opts.ignore?.whitespace !== false;
  const ignoreMeta = opts.ignore?.metadata === true;
  const moveThresh = opts.moveThresholdPt ?? 15;

  const oldParsed = Buffer.isBuffer(oldInput) ? parsePdf(oldInput) : oldInput;
  const newParsed = Buffer.isBuffer(newInput) ? parsePdf(newInput) : newInput;

  const oldInsp = inspectPdf(oldParsed);
  const newInsp = inspectPdf(newParsed);
  const oldRuns = extractPositionedText(oldParsed);
  const newRuns = extractPositionedText(newParsed);

  const oldByPage = new Map<number, PositionedTextRun[]>();
  const newByPage = new Map<number, PositionedTextRun[]>();
  for (const r of oldRuns) {
    const arr = oldByPage.get(r.page) ?? [];
    arr.push(r);
    oldByPage.set(r.page, arr);
  }
  for (const r of newRuns) {
    const arr = newByPage.get(r.page) ?? [];
    arr.push(r);
    newByPage.set(r.page, arr);
  }

  const maxPages = Math.max(oldInsp.pageCount, newInsp.pageCount);
  const changes: PdfDiffChange[] = [];
  const textDiffByPage: PdfPageTextDiff[] = [];
  let wordsAdded = 0;
  let wordsRemoved = 0;
  let blocksMoved = 0;

  for (let p = 1; p <= maxPages; p++) {
    let oldToks = tokenizeRuns(oldByPage.get(p) ?? [], granularity, ignoreWs);
    let newToks = tokenizeRuns(newByPage.get(p) ?? [], granularity, ignoreWs);

    if (oldToks.length === 0 && newToks.length === 0) {
      const oldRaw = extractText(oldParsed)[p - 1] ?? '';
      const newRaw = extractText(newParsed)[p - 1] ?? '';
      oldToks = oldRaw.split(/\s+/).filter(Boolean).map((t) => ({ text: t, bbox: { x: 40, y: 720, width: 40, height: 10 } }));
      newToks = newRaw.split(/\s+/).filter(Boolean).map((t) => ({ text: t, bbox: { x: 40, y: 720, width: 40, height: 10 } }));
    }

    const diffOps = lcsDiff(oldToks, newToks, (t) => (ignoreWs ? t.text.trim() : t.text));
    const segments: Array<{ type: 'equal' | 'added' | 'removed'; text: string }> = [];
    let pAdded = 0;
    let pRemoved = 0;
    const removedBucket: Array<{ idx: number; tok: PositionedToken }> = [];
    const addedBucket: Array<{ idx: number; tok: PositionedToken }> = [];

    for (const op of diffOps) {
      if (op.kind === 'equal' && op.oldItem && op.newItem) {
        segments.push({ type: 'equal', text: op.newItem.text });
        const dist = Math.hypot(op.newItem.bbox.x - op.oldItem.bbox.x, op.newItem.bbox.y - op.oldItem.bbox.y);
        if (dist >= moveThresh) {
          blocksMoved++;
          changes.push({
            page: p,
            type: 'moved',
            text: op.newItem.text,
            bbox: op.newItem.bbox,
            previousBbox: op.oldItem.bbox,
          });
        }
      } else if (op.kind === 'removed' && op.oldItem) {
        pRemoved++;
        wordsRemoved++;
        segments.push({ type: 'removed', text: op.oldItem.text });
        removedBucket.push({ idx: changes.length, tok: op.oldItem });
        changes.push({ page: p, type: 'removed', text: op.oldItem.text, bbox: op.oldItem.bbox });
      } else if (op.kind === 'added' && op.newItem) {
        pAdded++;
        wordsAdded++;
        segments.push({ type: 'added', text: op.newItem.text });
        addedBucket.push({ idx: changes.length, tok: op.newItem });
        changes.push({ page: p, type: 'added', text: op.newItem.text, bbox: op.newItem.bbox });
      }
    }

    const matchedAdded = new Set<number>();
    for (const rem of removedBucket) {
      const match = addedBucket.find(
        (add) => !matchedAdded.has(add.idx) && add.tok.text === rem.tok.text,
      );
      if (match) {
        matchedAdded.add(match.idx);
        const dist = Math.hypot(match.tok.bbox.x - rem.tok.bbox.x, match.tok.bbox.y - rem.tok.bbox.y);
        if (dist >= moveThresh) {
          changes[match.idx] = {
            page: p,
            type: 'moved',
            text: match.tok.text,
            bbox: match.tok.bbox,
            previousBbox: rem.tok.bbox,
          };
          blocksMoved++;
        }
      }
    }

    textDiffByPage.push({
      page: p,
      addedWords: pAdded,
      removedWords: pRemoved,
      segments,
    });
  }

  const resourceChanges: PdfResourceDiffItem[] = [];
  if (oldInsp.pageCount !== newInsp.pageCount) {
    resourceChanges.push({
      kind: 'pageCount',
      change: 'modified',
      detail: `${oldInsp.pageCount} -> ${newInsp.pageCount}`,
    });
  }
  const oldFonts = new Set(oldInsp.fonts.map((f) => f.baseName));
  const newFonts = new Set(newInsp.fonts.map((f) => f.baseName));
  for (const f of newFonts) {
    if (!oldFonts.has(f)) resourceChanges.push({ kind: 'font', change: 'added', detail: f });
  }
  for (const f of oldFonts) {
    if (!newFonts.has(f)) resourceChanges.push({ kind: 'font', change: 'removed', detail: f });
  }
  if (oldInsp.images.length !== newInsp.images.length) {
    resourceChanges.push({
      kind: 'image',
      change: 'modified',
      detail: `${oldInsp.images.length} -> ${newInsp.images.length} images`,
    });
  }
  if (!ignoreMeta) {
    const keys = new Set([...Object.keys(oldInsp.metadata), ...Object.keys(newInsp.metadata)]);
    for (const k of keys) {
      if (oldInsp.metadata[k] !== newInsp.metadata[k]) {
        resourceChanges.push({
          kind: 'metadata',
          change: 'modified',
          detail: `${k}: "${oldInsp.metadata[k] ?? ''}" -> "${newInsp.metadata[k] ?? ''}"`,
        });
      }
    }
  }

  const pagesAdded = Math.max(0, newInsp.pageCount - oldInsp.pageCount);
  const pagesRemoved = Math.max(0, oldInsp.pageCount - newInsp.pageCount);
  const wordsChanged = wordsAdded + wordsRemoved;
  const identical = wordsChanged === 0 && blocksMoved === 0 && resourceChanges.length === 0;

  return {
    summary: {
      pagesOld: oldInsp.pageCount,
      pagesNew: newInsp.pageCount,
      pagesAdded,
      pagesRemoved,
      wordsChanged,
      wordsAdded,
      wordsRemoved,
      blocksMoved,
      identical,
    },
    changes,
    resourceChanges,
    textDiffByPage,
  };
}

export function buildRedlinePdf(
  oldInput: Buffer,
  newInput: Buffer,
  opts: DiffPdfOptions & { allowModifySigned?: boolean } = {},
): Buffer {
  const diff = diffPdfs(oldInput, newInput, opts);
  const newParsed = parsePdf(newInput);
  assertNotSignedForMutation(newParsed, 'build redline PDF from signed document', opts.allowModifySigned);

  const root = deref(newParsed, newParsed.trailer.map.get('Root'));
  if (!isDict(root)) throw new Error('Invalid PDF Catalog');
  const pagesRoot = deref(newParsed, root.map.get('Pages'));
  if (!isDict(pagesRoot)) throw new Error('Invalid PDF Pages tree');

  const leaves: Array<{ dict: PdfDict; mediaBox?: PdfObject; resources?: PdfObject }> = [];
  collectLeafPages(newParsed, pagesRoot, {}, leaves, 0);

  let nextNum = newParsed.maxObjNum + 1;
  const gsNum = nextNum++;
  newParsed.objects.set(gsNum, {
    num: gsNum,
    gen: 0,
    object: dict({ Type: name('ExtGState'), ca: 0.28, CA: 0.6 }),
  });
  const qSaveNum = nextNum++;
  newParsed.objects.set(qSaveNum, {
    num: qSaveNum,
    gen: 0,
    object: { kind: 'stream', dict: dict({ Length: 2 }), raw: Buffer.from('q\n', 'latin1') },
  });
  const qRestoreNum = nextNum++;
  newParsed.objects.set(qRestoreNum, {
    num: qRestoreNum,
    gen: 0,
    object: { kind: 'stream', dict: dict({ Length: 3 }), raw: Buffer.from('\nQ\n', 'latin1') },
  });

  const changesByPage = new Map<number, PdfDiffChange[]>();
  for (const ch of diff.changes) {
    if (!ch.bbox) continue;
    const arr = changesByPage.get(ch.page) ?? [];
    arr.push(ch);
    changesByPage.set(ch.page, arr);
  }

  for (let i = 0; i < leaves.length; i++) {
    const pageNum = i + 1;
    const pageChanges = changesByPage.get(pageNum);
    if (!pageChanges || pageChanges.length === 0) continue;
    const leaf = leaves[i];

    const resObj = deref(newParsed, leaf.dict.map.get('Resources') ?? leaf.resources);
    const resMap = new Map(isDict(resObj) ? resObj.map : undefined);
    const gsRaw = deref(newParsed, resMap.get('ExtGState'));
    const gsMap = new Map(isDict(gsRaw) ? gsRaw.map : undefined);
    gsMap.set('ONEXDiffGS', { kind: 'ref', num: gsNum, gen: 0 });
    resMap.set('ExtGState', dict(gsMap));
    leaf.dict.map.set('Resources', dict(resMap));

    const lines = ['q', '/ONEXDiffGS gs'];
    for (const ch of pageChanges) {
      const b = ch.bbox!;
      if (ch.type === 'added') {
        lines.push(`0.08 0.72 0.28 rg ${b.x.toFixed(2)} ${b.y.toFixed(2)} ${b.width.toFixed(2)} ${b.height.toFixed(2)} re f`);
      } else if (ch.type === 'removed') {
        const midY = b.y + b.height * 0.45;
        lines.push(`0.85 0.14 0.14 rg ${b.x.toFixed(2)} ${b.y.toFixed(2)} ${b.width.toFixed(2)} ${b.height.toFixed(2)} re f`);
        lines.push(`0.85 0.14 0.14 RG 1.2 w ${b.x.toFixed(2)} ${midY.toFixed(2)} m ${(b.x + b.width).toFixed(2)} ${midY.toFixed(2)} l S`);
      } else if (ch.type === 'moved') {
        lines.push(`0.92 0.62 0.08 RG 1.0 w ${b.x.toFixed(2)} ${b.y.toFixed(2)} ${b.width.toFixed(2)} ${b.height.toFixed(2)} re S`);
      }
    }
    lines.push('Q');
    const ovRaw = Buffer.from(lines.join('\n'), 'latin1');
    const ovNum = nextNum++;
    newParsed.objects.set(ovNum, {
      num: ovNum,
      gen: 0,
      object: { kind: 'stream', dict: dict({ Length: ovRaw.length }), raw: ovRaw },
    });

    const qSRef: PdfObject = { kind: 'ref', num: qSaveNum, gen: 0 };
    const qRRef: PdfObject = { kind: 'ref', num: qRestoreNum, gen: 0 };
    const ovRef: PdfObject = { kind: 'ref', num: ovNum, gen: 0 };
    const cur = leaf.dict.map.get('Contents');
    if (isArray(cur)) {
      leaf.dict.map.set('Contents', array([qSRef, ...cur.items, qRRef, ovRef]));
    } else if (cur) {
      leaf.dict.map.set('Contents', array([qSRef, cur, qRRef, ovRef]));
    } else {
      leaf.dict.map.set('Contents', ovRef);
    }
  }

  newParsed.maxObjNum = nextNum - 1;
  return writePdf(newParsed, { objectStreams: true, compressionLevel: 9 }).bytes;
}
