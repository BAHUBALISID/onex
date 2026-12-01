// End-to-end engine test: the full public API against the real Chromium.
import { ONEX } from '../dist/esm/index.js';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../test/fixtures/invoice.html', import.meta.url), 'utf8');

console.log('launching engine...');
const engine = await ONEX.launch({ backend: 'chromium' });

try {
  console.log('version:', engine.getVersion());
  const caps = await engine.getCapabilities();
  console.log('chromium:', caps.chromiumVersion);

  const document = await engine.createDocument();
  await document.setContent(html);
  await document.setLanguage('hi');
  await document.setMetadata({ title: 'माँ गायत्री ज्वेलर्स Invoice', author: 'ONEX test' });

  const buffer = await document.toBuffer({ format: 'A4', optimize: 'balanced' });
  console.log('rendered:', buffer.length, 'bytes, header:', buffer.subarray(0, 8).toString());

  const report = await document.inspect();
  console.log('pages:', report.pageCount, 'fonts:', report.fonts.length, 'size:', report.byteLength);
  console.log('optimization:', report.optimization ? `${report.optimization.originalBytes} -> ${report.optimization.optimizedBytes} (-${report.optimization.savedPercent.toFixed(1)}%)` : 'none');
  console.log('diagnostics scripts:', report.diagnostics?.scripts.map((s) => s.script).join(', '));
  console.log('diagnostics emoji:', report.diagnostics?.emoji.map((e) => e.kind).join(', '));

  const validation = await document.validate();
  console.log('valid:', validation.valid, validation.issues.map((i) => i.message).join(' | ').slice(0, 100));

  const text = (await document.extractText()).join('\n');
  console.log('extracted (first 200):', JSON.stringify(text.slice(0, 200)));

  await document.save('/tmp/onex-e2e.pdf');
  await document.close();
  console.log('saved /tmp/onex-e2e.pdf');
} finally {
  await engine.close();
  console.log('engine closed');
}
