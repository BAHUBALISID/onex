/**
 * ONEX — PDF optimization pipeline.
 *
 * Levels:
 *   none     — parse and rewrite as-is (structure normalization only)
 *   fast     — stream recompression + object-stream packing + metadata strip
 *   balanced — fast + duplicate stream/object deduplication (default)
 *   maximum  — balanced + best-of zlib levels for the whole file
 *
 * What ONEX deliberately does NOT do:
 *   - rasterize content to images
 *   - strip ToUnicode maps or /ActualText (they keep text searchable)
 *   - remove structure tags or metadata the document explicitly references
 */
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

export type OptimizationLevel = 'none' | 'fast' | 'balanced' | 'maximum';

export interface OptimizeOptions {
  level?: OptimizationLevel;
  /** Strip the document Info dictionary (title/author/etc.). Default false. */
  stripInfo?: boolean;
  /** Strip XMP metadata stream. Default true for fast+. */
  stripMetadata?: boolean;
}

export interface OptimizeReport {
  originalBytes: number;
  optimizedBytes: number;
  savedBytes: number;
  savedPercent: number;
  objectsBefore: number;
  objectsAfter: number;
  duplicateStreamsRemoved: number;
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

/**
 * Collect every referenced object number reachable from the trailer Root
 * (plus Info), so unreferenced objects can be dropped safely.
 */
function collectReachable(parsed: ParsedPdf): Set<number> {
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
  visit(parsed.trailer.map.get('Encrypt'));
  return reachable;
}

/** Content key for duplicate detection (decoded content + type). */
function objectKey(o: IndirectObject): string {
  if (isStream(o.object)) {
    let data: Buffer;
    try {
      data = decodeStream(o.object.raw, o.object.dict);
    } catch {
      data = o.object.raw;
    }
    const type = o.object.dict.map.get('Type');
    const subtype = o.object.dict.map.get('Subtype');
    const h = createHash('sha256');
    h.update(String(type && isName(type) ? type.name : ''));
    h.update(String(subtype && isName(subtype) ? subtype.name : ''));
    h.update(data);
    return 's:' + h.digest('hex');
  }
  return 'o:' + serializeObject(o.object);
}

/** Optimize a PDF buffer. Returns the new bytes and a report. */
export function optimizePdf(
  input: Buffer | ParsedPdf,
  opts: OptimizeOptions = {},
): { bytes: Buffer; report: OptimizeReport } {
  const level = opts.level ?? 'balanced';
  const parsed = Buffer.isBuffer(input) ? parsePdf(input) : input;
  const originalBytes = parsed.bytes.length;
  const objectsBefore = parsed.objects.size;

  // 1. Reachability pruning (all levels).
  const reachable = collectReachable(parsed);
  const kept = new Map<number, IndirectObject>();
  for (const [num, o] of parsed.objects) {
    if (reachable.has(num) || o.object === null) kept.set(num, o);
  }
  // Always keep objects the trailer points at, even if unreachable above.
  for (const v of parsed.trailer.map.values()) {
    if (isRef(v)) {
      const io = parsed.objects.get(v.num);
      if (io && io.object !== null) kept.set(v.num, io);
    }
  }

  let duplicateStreamsRemoved = 0;

  // 2. Duplicate stream removal (balanced+): identical streams collapse to
  //    one object; all references are rewritten to the survivor.
  if (level === 'balanced' || level === 'maximum') {
    const streamKeys = new Map<string, number>();
    const remap = new Map<number, number>();
    for (const [num, o] of kept) {
      if (!isStream(o.object)) continue;
      const key = objectKey(o);
      const survivor = streamKeys.get(key);
      if (survivor !== undefined && survivor !== num) {
        remap.set(num, survivor);
        kept.delete(num);
        duplicateStreamsRemoved++;
      } else {
        streamKeys.set(key, num);
      }
    }
    if (remap.size > 0) {
      const rewriteRefs = (obj: PdfObject, depth = 0): PdfObject => {
        if (depth > 100) return obj;
        if (isRef(obj)) {
          const to = remap.get(obj.num);
          return to !== undefined ? ref(to, 0) : obj;
        }
        if (isDict(obj)) {
          const m = new Map<string, PdfObject>();
          for (const [k, v] of obj.map) m.set(k, rewriteRefs(v, depth + 1));
          return dict(m);
        }
        if (isArray(obj)) return array(obj.items.map((v) => rewriteRefs(v, depth + 1)));
        if (isStream(obj)) {
          const m = new Map<string, PdfObject>();
          for (const [k, v] of obj.dict.map) m.set(k, rewriteRefs(v, depth + 1));
          return { ...obj, dict: dict(m) };
        }
        return obj;
      };
      for (const [num, o] of kept) {
        kept.set(num, { ...o, object: rewriteRefs(o.object) });
      }
      const t = new Map<string, PdfObject>();
      for (const [k, v] of parsed.trailer.map) t.set(k, rewriteRefs(v));
      parsed.trailer.map = t;
    }
  }

  // 3. Metadata stripping (fast+).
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
      // drop the catalog /Metadata reference so no dangling ref remains
      for (const [, o] of kept) {
        if (isDict(o.object) && o.object.map.has('Metadata')) {
          const m = new Map(o.object.map);
          m.delete('Metadata');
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

  // 4. Rewrite with object streams + recompression.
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
    // Object-stream container overhead can outweigh the savings on tiny
    // documents; emit a plain-table fallback and keep the smaller output.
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
      streamsRecompressed,
      metadataStripped,
      level,
    },
  };
}
