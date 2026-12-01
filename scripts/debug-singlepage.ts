/** Try neutralizing @page via injected override for singlePage. */
import { inspectPdf } from '../src/inspect/index.js';
import { ONEX } from '../src/index.js';

const rows = Array.from({ length: 30 }, (_, i) => `<li>Row ${i + 1}</li>`).join('\n');
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 0; }
  body { margin: 0; font-family: sans-serif; }
  li { height: 50px; border-bottom: 1px solid #eee; list-style: none; }
</style></head><body><ul>${rows}</ul></body></html>`;

const engine = await ONEX.launch({});
const doc = await engine.createDocument();
await doc.setContent(html);
// Mimic what renderPdf would inject for singlePage: neutralize the CSS page
// size so fragmentation follows the explicit pdf() height instead of A4.
await (doc as unknown as { live?: unknown }).live; // no-op typing aid
const bytes = await doc.toBuffer({
  optimize: 'fast',
  singlePage: true,
  margins: { top: '10mm', bottom: '10mm' },
});
console.log('current build:', inspectPdf(bytes).pageCount, 'page(s)');
await doc.close();
await engine.close();
