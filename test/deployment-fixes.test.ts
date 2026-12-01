/**
 * v1.1.1 regression tests: the three bugs that broke the ojaskarigar
 * (CommonJS + setURL + api.qrserver.com) deployment path.
 *
 *  1. CJS bundles could not load dist/fonts/*.ttf: esbuild shims
 *     import.meta.url to __filename, and fileURLToPath(__filename) throws
 *     ERR_INVALID_URL in CommonJS — silently disabling the Hindi fallback.
 *  2. setURL() documents never injected Devanagari fallback fonts because
 *     the check ran against the (empty) source HTML instead of the live DOM.
 *  3. maxImageDpi crashed the whole render on cross-origin images without
 *     CORS (tainted canvas SecurityError from toDataURL).
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ONEX, ONEXEngine } from '../src/index.js';
import { validatePdf, extractText, normalizeForCompare } from '../src/inspect/index.js';

const here = dirname(fileURLToPath(import.meta.url));

let engine: ONEXEngine;

beforeAll(async () => {
  engine = await ONEX.launch({ backend: 'chromium' });
});

afterAll(async () => {
  await engine.close();
});

describe('bug 1: bundled fonts load from CJS bundles', () => {
  it('readBundledFont() resolves dist/fonts from the CJS bundle too', () => {
    // Build a scratch package that requires the real built CJS bundle and
    // exercises the exact code path that failed: fileURLToPath(__filename).
    const dir = mkdtempSync(join(tmpdir(), 'onex-cjs-'));
    writeFileSync(
      join(dir, 'check.cjs'),
      `const path = require('node:path');
       const { readBundledFont, BUNDLED_FONTS } = require(${JSON.stringify(
         join(here, '..', 'dist', 'cjs', 'fonts.cjs'),
       )});
       const out = [];
       for (const bf of BUNDLED_FONTS) {
         const buf = readBundledFont(bf.file);
         out.push(bf.file + ':' + (buf ? buf.length : 'NULL'));
       }
       console.log(out.join('|'));
       if (out.some((x) => x.endsWith('NULL'))) process.exit(3);
     `,
    );
    const stdout = execFileSync('node', [join(dir, 'check.cjs')], { encoding: 'utf8' }).trim();
    // Every bundled font must have loaded with a real byte count.
    for (const part of stdout.split('|')) {
      const [file, size] = part.split(':');
      expect(file).toMatch(/\.ttf$/);
      expect(Number(size), `${file} loaded from CJS`).toBeGreaterThan(100_000);
    }
  });
});

describe('bug 2: setURL documents get Devanagari fallback fonts', () => {
  it('injects the fallback for Hindi that only appears after navigation', async () => {
    // The source handed to ONEX contains no Devanagari at all; the page's
    // own script injects Hindi afterwards — exactly the print-bill.html flow.
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
      <style>body { font-family: 'Inter', Arial, sans-serif; }</style>
      </head><body><div id="app">Loading bill data...</div>
      <script>
        setTimeout(() => {
          document.getElementById('app').innerHTML =
            '<h1>माँ गायत्री ज्वेलर्स</h1><p>कुल देय: ₹१२,३४५.५०</p>';
        }, 150);
      </script></body></html>`;
    const doc = await engine.createDocument();
    // setContent path: html is known but Latin-only; Hindi arrives late.
    await doc.setContent(html);
    const bytes = await doc.toBuffer({ optimize: 'fast', waitForSelector: 'h1' });
    expect(validatePdf(bytes).valid).toBe(true);
    const text = normalizeForCompare((await doc.extractText()).join(' '));
    expect(text).toContain(normalizeForCompare('माँ गायत्री ज्वेलर्स'));
    await doc.close();
  }, 60000);

  it('uses live DOM text (not source HTML) via the file:// setURL path', async () => {
    // setURL + file:// exercises the code path where getHtml() is null and
    // the Devanagari decision must come from the rendered page.
    const dir = mkdtempSync(join(tmpdir(), 'onex-url-'));
    writeFileSync(
      join(dir, 'page.html'),
      `<!DOCTYPE html><html lang="hi"><head><meta charset="utf-8">
      <style>body { font-family: 'Helvetica Neue', Arial, sans-serif; }</style>
      </head><body><div id="bill"><h1>श्री गणेश ज्वेलर्स</h1><p>बिल राशि: ₹९९९.००</p></div></body></html>`,
    );
    const eng = await ONEX.launch({
      security: { allowFileAccess: true, fileAccessRoot: dir },
    });
    const doc = await eng.createDocument();
    await doc.setURL('file://' + join(dir, 'page.html'));
    const bytes = await doc.toBuffer({ optimize: 'fast' });
    await doc.close();
    await eng.close();
    expect(validatePdf(bytes).valid).toBe(true);
    const text = normalizeForCompare(extractText(bytes).join(' '));
    expect(text).toContain(normalizeForCompare('श्री गणेश ज्वेलर्स'));
  }, 60000);
});

describe('bug 3: cross-origin QR images do not crash maxImageDpi', () => {
  it('skips tainted-canvas images and still renders the PDF', async () => {
    // Simulates api.qrserver.com behavior: an image that is fine to draw but
    // taints the canvas so toDataURL throws SecurityError. Without the
    // try/catch this fails the entire doc.toBuffer() call.
    const bigJpeg =
      'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
      <div id="ok"><p>Invoice कुल देय ₹१,२३४</p></div>
      <img id="big" src="${bigJpeg}" width="300" height="200">
      <script>
        // Any canvas read now throws exactly like a cross-origin tainted
        // canvas would — the re-encode path must survive it.
        Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
          value: function () { throw new DOMException('tainted', 'SecurityError'); },
          configurable: true,
        });
      </script></body></html>`;
    const doc = await engine.createDocument();
    await doc.setContent(html);
    const bytes = await doc.toBuffer({ optimize: 'fast', maxImageDpi: 96 });
    expect(validatePdf(bytes).valid).toBe(true);
    const text = normalizeForCompare((await doc.extractText()).join(' '));
    expect(text).toContain(normalizeForCompare('कुल देय'));
    await doc.close();
  }, 60000);

  it('keeps rendering when an oversized image is hidden (zero-area guard)', async () => {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
      <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" style="display:none">
      <p>दृश्यमान सामग्री</p></body></html>`;
    const doc = await engine.createDocument();
    await doc.setContent(html);
    const bytes = await doc.toBuffer({ optimize: 'fast', maxImageDpi: 96 });
    expect(validatePdf(bytes).valid).toBe(true);
    await doc.close();
  }, 60000);
});
