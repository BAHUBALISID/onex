import { ONEX } from 'onex-pdf';

async function main() {
  const engine = await ONEX.launch();
  try {
    const doc = await engine.createDocument();
    await doc.setContent(`
      <div style="font-family: monospace; font-size: 10px; padding: 6px;">
        <h3 style="text-align:center; margin:0;">ONEX MART</h3>
        <p style="text-align:center; margin:2px 0;">Bill #4092 · GSTIN 08ABCDE1234F1Z5</p>
        <hr />
        <p>1x Tea Masala ........ ₹120.00</p>
        <p>2x Desi Ghee ......... ₹1,200.00</p>
        <hr />
        <strong>TOTAL: ₹1,320.00</strong>
      </div>
    `);
    await doc.save('receipt-80mm.pdf', { format: '80mm', optimize: 'balanced' });
  } finally {
    await engine.close();
  }
}

main().catch(console.error);
