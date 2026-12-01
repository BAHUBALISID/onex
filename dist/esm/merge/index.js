import {
  array,
  dict,
  isArray,
  isDict,
  isRef,
  isStream,
  name,
  ref,
  textString
} from "../pdf/objects.js";
import { parsePdf } from "../pdf/parser.js";
import { writePdf } from "../pdf/writer.js";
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
export {
  mergePdfs
};
