import { readFile, writeFile } from 'node:fs/promises';
import { mergePdfs, extractPages, watermarkPdf, inspectPdf } from 'onex-pdf';

async function main() {
  const a = await readFile('invoice-1.pdf');
  const b = await readFile('invoice-2.pdf');

  const merged = mergePdfs([a, b], { title: 'Monthly Invoices', deduplicateResources: true });
  const stamped = watermarkPdf(merged.bytes, { text: 'PAID', opacity: 0.2, angle: 45 });
  const firstPage = extractPages(stamped, '1');

  await writeFile('combined-paid.pdf', stamped);
  await writeFile('page-1.pdf', firstPage.bytes);
  console.log('Merged pages:', merged.pageCount, 'dedup streams:', merged.duplicateStreamsRemoved);
  console.log('Page 1 inspection:', inspectPdf(firstPage.bytes).pageCount);
}

main().catch(console.error);
