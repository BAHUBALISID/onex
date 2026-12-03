import { createHash } from 'node:crypto';
import {
  array,
  dict,
  isArray,
  isDict,
  isName,
  isRef,
  isStream,
  ref,
  type IndirectObject,
  type PdfObject,
  type ParsedPdf,
} from '../pdf/objects.js';
import { parsePdf, decodeStream } from '../pdf/parser.js';
import { writePdf, serializeObject } from '../pdf/writer.js';
import { assertNotSignedForMutation } from '../pdf/signature-guard.js';

export type OptimizationLevel = 'none' | 'fast' | 'balanced' | 'maximum';

export interface OptimizeOptions {
  level?: OptimizationLevel;
  stripInfo?: boolean;
  stripMetadata?: boolean;
  allowModifySigned?: boolean;
}

export interface OptimizeReport {
  originalBytes: number;
  optimizedBytes: number;
  savedBytes: number;
  savedPercent: number;
  objectsBefore: number;
  objectsAfter: number;
  duplicateStreamsRemoved: number;
  duplicateObjectsRemoved: number;
  streamsRecompressed: number;
  metadataStripped: boolean;
  level: OptimizationLevel;
}

const zlibLevels: Record<OptimizationLevel, number> = {
  none: 6,
  fast: 6,
  balanced: 6,
  maximum: 9,
};

export function collectReachable(parsed: ParsedPdf): Set<number> {
  const reachable = new Set<number>();
  const visit = (obj: PdfObject | undefined, depth = 0): void => {
    if (depth > 100 || obj === undefined || obj === null) return;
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
  visit(parsed.trailer.map.get('Root'));
  visit(parsed.trailer.map.get('Info'));
  return reachable;
}

function objectKey(o: IndirectObject): string {
  if (isStream(o.object)) {
    let decoded: Buffer | null = null;
    try {
      decoded = decodeStream(o.object.raw, o.object.dict);
    } catch {
      decoded = null;
    }
    const bytes = decoded ?? o.object.raw;
    const h = createHash('sha256').update(bytes).digest('hex');
    const dictMap = new Map(o.object.dict.map);
    dictMap.delete('Length');
    if (decoded !== null) dictMap.delete('Filter');
    return 's:' + h + ':' + serializeObject(dict(dictMap));
  }
  return 'o:' + serializeObject(o.object);
}

function rewriteRefs(obj: PdfObject, remap: Map<number, number>, depth = 0): PdfObject {
  if (depth > 100) return obj;
  if (isRef(obj)) {
    const to = remap.get(obj.num);
    return to !== undefined ? ref(to, 0) : obj;
  }
  if (isDict(obj)) {
    const m = new Map<string, PdfObject>();
    for (const [k, v] of obj.map) m.set(k, rewriteRefs(v, remap, depth + 1));
    return dict(m);
  }
  if (isArray(obj)) return array(obj.items.map((v) => rewriteRefs(v, remap, depth + 1)));
  if (isStream(obj)) {
    const m = new Map<string, PdfObject>();
    for (const [k, v] of obj.dict.map) m.set(k, rewriteRefs(v, remap, depth + 1));
    return { ...obj, dict: dict(m) };
  }
  return obj;
}

function applyRemap(kept: Map<number, IndirectObject>, trailer: ParsedPdf['trailer'], remap: Map<number, number>): void {
  if (remap.size === 0) return;
  for (const [num, o] of kept) {
    kept.set(num, { ...o, object: rewriteRefs(o.object, remap) });
  }
  const t = new Map<string, PdfObject>();
  for (const [k, v] of trailer.map) t.set(k, rewriteRefs(v, remap));
  trailer.map = t;
}

function isProtectedPageOrCatalog(obj: PdfObject): boolean {
  if (!isDict(obj)) return false;
  const t = obj.map.get('Type');
  if (isName(t) && (t.name === 'Page' || t.name === 'Pages' || t.name === 'Catalog')) return true;
  if (obj.map.has('Kids') && obj.map.has('Count')) return true;
  return false;
}

export function optimizePdf(
  input: Buffer | ParsedPdf,
  opts: OptimizeOptions = {},
): { bytes: Buffer; report: OptimizeReport } {
  const level = opts.level ?? 'balanced';
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  assertNotSignedForMutation(parsed, 'optimize PDF', opts.allowModifySigned);
  const originalBytes = parsed.bytes.length;
  const objectsBefore = parsed.objects.size;

  const reachable = collectReachable(parsed);
  const kept = new Map<number, IndirectObject>();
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
  let duplicateObjectsRemoved = 0;

  if (level === 'balanced' || level === 'maximum') {
    const streamKeys = new Map<string, number>();
    const streamRemap = new Map<number, number>();
    for (const [num, o] of kept) {
      if (!isStream(o.object)) continue;
      const key = objectKey(o);
      const survivor = streamKeys.get(key);
      if (survivor !== undefined && survivor !== num) {
        streamRemap.set(num, survivor);
        kept.delete(num);
        duplicateStreamsRemoved++;
      } else {
        streamKeys.set(key, num);
      }
    }
    applyRemap(kept, parsed.trailer, streamRemap);

    for (let pass = 0; pass < 3; pass++) {
      const objKeys = new Map<string, number>();
      const objRemap = new Map<number, number>();
      for (const [num, o] of kept) {
        if (o.object === null || isStream(o.object) || isProtectedPageOrCatalog(o.object)) continue;
        if (!isDict(o.object) && !isArray(o.object)) continue;
        const key = objectKey(o);
        const survivor = objKeys.get(key);
        if (survivor !== undefined && survivor !== num) {
          objRemap.set(num, survivor);
          kept.delete(num);
          duplicateObjectsRemoved++;
        } else {
          objKeys.set(key, num);
        }
      }
      if (objRemap.size === 0) break;
      applyRemap(kept, parsed.trailer, objRemap);
    }
  }

  let metadataStripped = false;
  if (level !== 'none') {
    const stripMeta = opts.stripMetadata !== false;
    const stripInfo = opts.stripInfo === true;
    if (stripMeta) {
      for (const [num, o] of kept) {
        if (isStream(o.object)) {
          const type = o.object.dict.map.get('Type');
          if (isName(type) && type.name === 'Metadata') {
            kept.delete(num);
            metadataStripped = true;
          }
        }
      }
      for (const [, o] of kept) {
        if (isDict(o.object) && (o.object.map.has('Metadata') || (level === 'maximum' && (o.object.map.has('Thumb') || o.object.map.has('PieceInfo'))))) {
          const m = new Map(o.object.map);
          m.delete('Metadata');
          if (level === 'maximum') {
            m.delete('Thumb');
            m.delete('PieceInfo');
          }
          kept.set(o.num, { ...o, object: dict(m) });
        }
      }
    }
    if (stripInfo) {
      const info = parsed.trailer.map.get('Info');
      if (isRef(info)) {
        kept.delete(info.num);
        parsed.trailer.map.delete('Info');
        metadataStripped = true;
      }
    }
  }

  const streamsRecompressed = level === 'none' ? 0 : [...kept.values()].filter((o) => isStream(o.object)).length;

  const working: ParsedPdf = {
    objects: kept,
    trailer: parsed.trailer,
    bytes: parsed.bytes,
    maxObjNum: parsed.maxObjNum,
    startXref: parsed.startXref,
  };
  const result = writePdf(working, {
    objectStreams: level !== 'none',
    compressionLevel: zlibLevels[level],
  });

  let bytes = result.bytes;
  if (level !== 'none') {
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
      savedPercent: originalBytes > 0 ? ((originalBytes - optimizedBytes) / originalBytes) * 100 : 0,
      objectsBefore,
      objectsAfter: kept.size,
      duplicateStreamsRemoved,
      duplicateObjectsRemoved,
      streamsRecompressed,
      metadataStripped,
      level,
    },
  };
}
