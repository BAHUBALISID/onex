// Debug harness 2: instrument materialize in the built parser.
import fs from 'node:fs';

let src = fs.readFileSync('dist/esm/pdf/parser.js', 'utf8');
src = src.replace('from "./objects.js"', 'from "/home/z/my-project/onex/dist/esm/pdf/objects.js"');
src = src.replace(
  'const materialize = (e) => {',
  'const materialize = (e) => {\n    console.error(`[mat] num=${e.num} off=${e.offset} objStm=${e.objStmNum}`);',
);
src = src.replace(
  '        objects.set(e.num, { num: e.num, gen, object: obj, offset: e.offset });',
  '        objects.set(e.num, { num: e.num, gen, object: obj, offset: e.offset });\n        console.error(`[mat] set num=${e.num} kind=${obj && obj.kind}`);',
);
src = src.replace(
  '    } catch {\n    }\n  };',
  '    } catch (err) {\n      console.error(`[mat] num=${e.num} THREW: ${err.message}`);\n    }\n  };',
);
fs.writeFileSync('/tmp/dbg2.mjs', src);
const M = await import('/tmp/dbg2.mjs');
const buf = fs.readFileSync('/tmp/spike1.pdf');
const parsed = M.parsePdf(buf);
console.log('objects:', parsed.objects.size);
const o2 = parsed.objects.get(2);
console.log('o2 keys:', o2 && o2.object && o2.object.kind === 'dict' ? [...o2.object.map.keys()].join(',') : o2 && o2.object && o2.object.kind);
