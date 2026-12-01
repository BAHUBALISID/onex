// Spike 1: does cached Playwright Chromium launch and print a multilingual page to PDF?
// Decides the whole architecture; keep minimal.
import { chromium } from 'playwright-core';

const exe = '/home/z/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome';
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="font-family: sans-serif">
<h1>माँ गायत्री ज्वेलर्स</h1>
<p>Invoice ₹१२,३४५.५० — مرحبا — こんにちは — 😀 👨‍👩‍👧‍👦 🇮🇳</p>
</body></html>`;

const browser = await chromium.launch({
  executablePath: exe,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setContent(html, { waitUntil: 'load' });
await page.pdf({ path: '/tmp/spike1.pdf', format: 'A4', printBackground: true });
await browser.close();
const fs = await import('node:fs');
const st = fs.statSync('/tmp/spike1.pdf');
console.log('PDF bytes:', st.size, 'header:', fs.readFileSync('/tmp/spike1.pdf').subarray(0, 8).toString());
