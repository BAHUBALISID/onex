// Debug harness: patch built parser to surface swallowed exceptions.
import fs from 'node:fs';

let src = fs.readFileSync('dist/esm/pdf/parser.js', 'utf8');
src = src.replace('from "./objects.js"', 'from "/home/z/my-project/onex/dist/esm/pdf/objects.js"');
src = src.replace(
  '      parseXrefTable(lex, entries);',
  '      try { parseXrefTable(lex, entries); } catch(e) { console.error("[dbg] parseXrefTable threw:", e.message, e.stack.split("\\n")[1]); throw e; }',
);
fs.writeFileSync('/tmp/dbg-parser.mjs', src);
const M = await import('/tmp/dbg-parser.mjs');
const buf = fs.readFileSync('/tmp/spike1.pdf');
try {
  const parsed = M.parsePdf(buf);
  console.log('objects:', parsed.objects.size);
} catch (e) {
  console.error('parsePdf threw:', e.message);
}
