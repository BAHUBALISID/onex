/**
 * ONEX — PDF merging.
 *
 * Merges two or more PDFs by concatenating their page trees under a new
 * Pages root. Objects are renumbered into a fresh, collision-free space;
 * resource dictionaries (fonts, xobjects) stay per-document since they
 * carry document-local references.
 */
import {
  array,
  dict,
  isArray,
  isDict,
  isRef,
  isStream,
  name,
  ref,
  textString,
  type IndirectObject,
  type PdfDict,
  type PdfObject,
  type ParsedPdf,
} from '../pdf/objects.js';
import { parsePdf } from '../pdf/parser.js';
import { writePdf } from '../pdf/writer.js';

export interface MergeOptions {
  /** Title for the merged document Info dictionary. */
  title?: string;
}

export interface MergeResult {
  bytes: Buffer;
  pageCount: number;
  documentCount: number;
}

/**
 * Merge PDF buffers. Pages appear in argument order.
 */
export function mergePdfs(inputs: Buffer[], opts: MergeOptions = {}): MergeResult {
  if (inputs.length === 0) throw new Error('mergePdfs requires at least one input');
  const parsedDocs = inputs.map((b) => parsePdf(b));

  // Fresh object numbering: new object 1 = catalog, 2 = Pages root,
  // then all carried-over objects per document.
  const objects = new Map<number, IndirectObject>();
  let next = 3;
  const pageCount = inputs.length; // replaced below with true count
  void pageCount;

  const kids: PdfObject[] = [];
  let realPageCount = 0;

  parsedDocs.forEach((parsed, docIdx) => {
    // Renumber this document's objects into the merged space.
    const mapping = new Map<number, number>();
    for (const num of parsed.objects.keys()) {
      mapping.set(num, next++);
    }
    const mapObj = (obj: PdfObject | undefined, depth = 0): PdfObject | undefined => {
      if (depth > 100 || obj === undefined || obj === null) return obj;
      if (isRef(obj)) {
        const to = mapping.get(obj.num);
        return to !== undefined ? ref(to, 0) : obj;
      }
      if (isDict(obj)) {
        const m = new Map<string, PdfObject>();
        for (const [k, v] of obj.map) m.set(k, mapObj(v, depth + 1) as PdfObject);
        return dict(m);
      }
      if (isArray(obj)) return array(obj.items.map((v) => mapObj(v, depth + 1) as PdfObject));
      if (isStream(obj)) {
        const m = new Map<string, PdfObject>();
        for (const [k, v] of obj.dict.map) m.set(k, mapObj(v, depth + 1) as PdfObject);
        return { ...obj, dict: dict(m) };
      }
      return obj;
    };
    // copy renumbered objects
    for (const [num, io] of parsed.objects) {
      if (io.object === null) continue;
      const newNum = mapping.get(num)!;
      objects.set(newNum, { num: newNum, gen: 0, object: mapObj(io.object)! });
    }

    // collect this document's leaf pages
    const root = parsed.trailer.map.get('Root');
    const rootObj = isRef(root) ? parsed.objects.get(root.num)?.object : root;
    const catalog = isDict(rootObj) ? rootObj : undefined;
    if (!catalog) throw new Error(`Input ${docIdx + 1} has no document catalog`);
    const pagesRef = catalog.map.get('Pages');
    const pagesObj = isRef(pagesRef)
      ? parsed.objects.get(pagesRef.num)?.object
      : pagesRef;
    if (!isDict(pagesObj)) throw new Error(`Input ${docIdx + 1} has no page tree`);

    const collect = (node: PdfDict, depth: number): void => {
      if (depth > 50) return;
      const kidsArr = node.map.get('Kids');
      const kidsResolved = isRef(kidsArr)
        ? parsed.objects.get(kidsArr.num)?.object
        : kidsArr;
      if (isArray(kidsResolved)) {
        for (const kid of kidsResolved.items) {
          const k = isRef(kid) ? parsed.objects.get(kid.num)?.object : kid;
          if (isDict(k)) collect(k, depth + 1);
        }
      } else {
        // leaf: rewrite its /Parent to the merged root and add to Kids
        const m = new Map(node.map);
        m.set('Parent', ref(2, 0));
        const newNum = mapping.get((node as unknown as { __num?: number }).__num ?? 0);
        void newNum;
        // find this leaf's original number via reverse mapping
        let origNum = -1;
        for (const [on, io] of parsed.objects) {
          if (io.object === node) { origNum = on; break; }
        }
        const target = origNum >= 0 ? mapping.get(origNum)! : next++;
        objects.set(target, { num: target, gen: 0, object: dict(m) });
        kids.push(ref(target, 0));
        realPageCount++;
      }
    };
    collect(pagesObj, 0);
  });

  // merged catalog + pages root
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
      ['Producer', textString('ONEX ' + 'pdf')],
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
  const written = writePdf(working, { objectStreams: true, compressionLevel: 6 });
  return {
    bytes: written.bytes,
    pageCount: realPageCount,
    documentCount: inputs.length,
  };
}
