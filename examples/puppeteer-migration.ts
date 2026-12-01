import puppeteer from 'onex-pdf/puppeteer';

async function main() {
  const browser = await puppeteer.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <h1>Puppeteer Drop-In Migration</h1>
      <p>Same API, smaller optimized PDFs + bundled Hindi fonts.</p>
    `);
    await page.pdf({
      path: 'migrated.pdf',
      format: 'A4',
      printBackground: true,
      optimize: 'balanced',
    });
  } finally {
    await browser.close();
  }
}

main().catch(console.error);
