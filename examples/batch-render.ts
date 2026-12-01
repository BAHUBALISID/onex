import { ONEX } from 'onex-pdf';

async function main() {
  const engine = await ONEX.launch();
  try {
    const jobs = [1, 2, 3, 4].map((n) => ({
      html: `<h1>Batch Invoice #${n}</h1><p>धन्यवाद!</p>`,
      options: { format: 'A4' as const, optimize: 'balanced' as const },
    }));
    const results = await engine.renderBatch(jobs, { concurrency: 4 });
    for (const r of results) {
      console.log(`Job ${r.index}: ok=${r.ok} bytes=${r.bytes?.length ?? 0}`);
    }
  } finally {
    await engine.close();
  }
}

main().catch(console.error);
