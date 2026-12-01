// Debug harness 4: call the exact internal flow with inline copies of the
// built functions, to find where entries get lost.
import fs from 'node:fs';
import { parseObject, decodeStream, Lexer } from '../dist/esm/pdf/parser.js';
import { isArray, isStream } from '../dist/esm/pdf/objects.js';

const buf = fs.readFileSync('/tmp/opt-balanced.pdf');
const pos = 52285;
const lex = new Lexer(buf, pos);
const tok = lex.readToken();
console.log('tok:', JSON.stringify(tok), 'is xref?', tok === 'xref', 'is digits?', /^\d+$/.test(tok || ''));

// replicate the branch
lex.pos = pos;
const numTok = lex.readToken();
const genTok = lex.readToken();
const objTok = lex.readToken();
console.log('header:', numTok, genTok, objTok);
const obj = parseObject(lex, 0);
console.log('isStream:', isStream(obj));
if (isStream(obj)) {
  const data = decodeStream(obj.raw, obj.dict);
  console.log('data:', data.length, 'W:', JSON.stringify(obj.dict.map.get('W')), 'Size:', obj.dict.map.get('Size'), 'Index:', JSON.stringify(obj.dict.map.get('Index')));
  // now replicate parseXrefStreamEntries inline
  const W = obj.dict.map.get('W');
  const w = W.items.filter((x) => typeof x === 'number');
  const size = typeof obj.dict.map.get('Size') === 'number' ? obj.dict.map.get('Size') : 0;
  const index = obj.dict.map.get('Index');
  let pairs = [[0, size]];
  if (isArray(index)) {
    const it = index.items.filter((x) => typeof x === 'number');
    pairs = [];
    for (let i = 0; i + 1 < it.length; i += 2) pairs.push([it[i], it[i + 1]]);
    console.log('Index pairs:', JSON.stringify(pairs));
  }
  const rowLen = w[0] + w[1] + w[2];
  console.log('rowLen:', rowLen, 'rows available:', Math.floor(data.length / rowLen), 'pairs:', JSON.stringify(pairs));
  let entries = 0;
  let p = 0;
  for (const [start, count] of pairs) {
    console.log('pair start=' + start + ' count=' + count);
    for (let i = 0; i < count; i++) {
      if (p + rowLen > data.length) { console.log('  break: p=' + p + ' exceeds ' + data.length); break; }
      const type = w[0] === 0 ? 1 : readUIntBE(data, p, w[0]);
      p += rowLen;
      if (type === 1 || type === 2) entries++;
    }
  }
  console.log('entries recorded:', entries);
}

function readUIntBE(b, off, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + b[off + i];
  return v;
}
