// Debug harness 3: instrument parsePdf's readXref call in the built parser.
import fs from 'node:fs';

let src = fs.readFileSync('dist/esm/pdf/parser.js', 'utf8');
src = src.replace('from "./objects.js"', 'from "/home/z/my-project/onex/dist/esm/pdf/objects.js"');
src = src.replace('function readXref(buf, pos) {', 'function readXref(buf, pos) {\n  console.error("[dbg] ENTER readXref pos=" + pos);');
src = src.replace(
  'const index = readXref(buf, xrefPos);',
  `console.error("[dbg] parsePdf calling readXref with xrefPos=", xrefPos, "buf.length=", buf.length);
    let index;
    try { index = readXref(buf, xrefPos); console.error("[dbg] readXref ok:", index.entries.size, "entries; trailer keys:", [...index.trailer.map.keys()]); }
    catch (e) { console.error("[dbg] readXref THREW:", e.message); throw e; }`,
);
fs.writeFileSync('/tmp/dbg3.mjs', src);
const M = await import('/tmp/dbg3.mjs');
const buf = fs.readFileSync('/tmp/opt-balanced.pdf');
try {
  const parsed = M.parsePdf(buf);
  console.log('objects:', parsed.objects.size, 'trailer keys:', [...parsed.trailer.map.keys()].join(','));
} catch (e) {
  console.error('parsePdf threw:', e.message);
}
