import { ONEX } from 'onex-pdf';

async function main() {
  const engine = await ONEX.launch();
  try {
    const doc = await engine.createDocument();
    await doc.setContent(`
      <h1>माँ — GST Invoice</h1>
      <p>Customer: Aarav Sharma · Total: ₹१२,३४५.५० · धन्यवाद!</p>
      <p>Multilingual: مرحبا · こんにちは · 😀</p>
    `);
    await doc.save('invoice.pdf', {
      format: 'A4',
      optimize: 'balanced',
      singlePage: true,
    });
    const info = await doc.inspect();
    console.log('Generated invoice.pdf:', info.byteLength, 'bytes,', info.pageCount, 'page(s)');
  } finally {
    await engine.close();
  }
}

main().catch(console.error);
