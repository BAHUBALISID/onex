import { describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { inflateSync } from 'node:zlib';

vi.mock('node:dns/promises', async () => {
  const actual = await vi.importActual<typeof import('node:dns/promises')>('node:dns/promises');
  return {
    ...actual,
    lookup: vi.fn(async (hostname: string, options?: unknown) => {
      if (hostname === 'evil-rebind.example.test') {
        return [{ address: '127.0.0.1', family: 4 }];
      }
      if (hostname === 'evil-mapped.example.test') {
        return [{ address: '::ffff:127.0.0.1', family: 6 }];
      }
      if (hostname === 'safe-public.example.test') {
        return [{ address: '93.184.216.34', family: 4 }];
      }
      return actual.lookup(hostname, options as never);
    }),
  };
});

import {
  ONEX,
  extractText,
  inspectPdf,
  validatePdf,
  watermarkPdf,
} from '../src/index.js';
import { createLazyEngine } from '../src/engine/lazy-engine.js';
import { findChromium } from '../src/doctor.js';
import puppeteer from '../src/puppeteer/index.js';
import { startServer } from '../src/server/index.js';
import { handleMcpRequest } from '../src/mcp/index.js';
import {
  DEFAULT_SECURITY,
  SecurityError,
  checkUrlAsync,
  isSubresourceUrlPermittedAsync,
  resolveSecurity,
  resolvesToPrivateIp,
} from '../src/security.js';
import {
  buildFallbackStackScript,
  buildFontInjectionCss,
  needsDevanagariFallback,
} from '../src/fonts/runtime-fonts.js';

function makeRotatedSamplePdf(rotations: number[]): Buffer {
  const objects: string[] = [];
  const kidsRefs: string[] = [];
  let nextNum = 4;
  const fontNum = nextNum++;
  objects.push(`${fontNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj`);

  for (let i = 0; i < rotations.length; i++) {
    const contentNum = nextNum++;
    const pageNum = nextNum++;
    const body = `BT /F1 12 Tf 72 720 Td (Page ${i + 1}) Tj ET`;
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj`,
    );
    const rotEntry = rotations[i] ? ` /Rotate ${rotations[i]}` : '';
    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]${rotEntry} /Contents ${contentNum} 0 R /Resources << /Font << /F1 ${fontNum} 0 R >> >> >>\nendobj`,
    );
    kidsRefs.push(`${pageNum} 0 R`);
  }

  const header = [
    '%PDF-1.4',
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    `2 0 obj\n<< /Type /Pages /Kids [${kidsRefs.join(' ')}] /Count ${rotations.length} >>\nendobj`,
  ].join('\n');

  const body = `${header}\n${objects.join('\n')}\ntrailer\n<< /Size ${nextNum} /Root 1 0 R >>\nstartxref\n9\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

async function withHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  fn: (baseUrl: string, port: number) => Promise<void>,
): Promise<void> {
  const srv = createServer(handler);
  await new Promise<void>((resolvePromise) => srv.listen(0, '127.0.0.1', () => resolvePromise()));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`, port);
  } finally {
    await new Promise<void>((resolvePromise) => srv.close(() => resolvePromise()));
  }
}

describe('v1.3.1 bug fixes and security hardening', () => {
  it('resets failed launch latch and closes mid-flight engine in createLazyEngine', async () => {
    const closeSpy = vi.fn(async () => undefined);
    const fakeEngine = { close: closeSpy } as unknown as Awaited<ReturnType<typeof ONEX.launch>>;
    const launchSpy = vi
      .spyOn(ONEX, 'launch')
      .mockRejectedValueOnce(new Error('transient launch failure'))
      .mockResolvedValueOnce(fakeEngine);

    try {
      const ctrl = createLazyEngine();
      await expect(ctrl.getEngine()).rejects.toThrow('transient launch failure');
      const recovered = await ctrl.getEngine();
      expect(recovered).toBe(fakeEngine);
      await ctrl.close();
      expect(closeSpy).toHaveBeenCalledTimes(1);
    } finally {
      launchSpy.mockRestore();
    }

    let resolveDeferred!: (eng: Awaited<ReturnType<typeof ONEX.launch>>) => void;
    const inflightCloseSpy = vi.fn(async () => undefined);
    const inflightFake = { close: inflightCloseSpy } as unknown as Awaited<ReturnType<typeof ONEX.launch>>;
    const raceSpy = vi.spyOn(ONEX, 'launch').mockImplementation(
      () =>
        new Promise((res) => {
          resolveDeferred = res;
        }),
    );

    try {
      const ctrl = createLazyEngine();
      const pending = ctrl.getEngine();
      const closing = ctrl.close();
      resolveDeferred(inflightFake);
      await expect(pending).rejects.toThrow('closed during launch');
      await closing;
      expect(inflightCloseSpy).toHaveBeenCalledTimes(1);
    } finally {
      raceSpy.mockRestore();
    }
  });

  it('finds nested Puppeteer cache binaries in findChromium', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'onex-pup-cache-'));
    const saved = {
      ONEX_CHROME_PATH: process.env.ONEX_CHROME_PATH,
      PUPPETEER_EXECUTABLE_PATH: process.env.PUPPETEER_EXECUTABLE_PATH,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      PUPPETEER_CACHE_DIR: process.env.PUPPETEER_CACHE_DIR,
    };

    try {
      const binDir = join(tmp, 'chrome', 'linux-131.0.6778.204', 'chrome-linux64');
      mkdirSync(binDir, { recursive: true });
      const fakeBin = join(binDir, 'chrome');
      writeFileSync(fakeBin, '');

      delete process.env.ONEX_CHROME_PATH;
      delete process.env.PUPPETEER_EXECUTABLE_PATH;
      delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      process.env.PUPPETEER_CACHE_DIR = tmp;

      const found = await findChromium();
      expect(found).toBe(fakeBin);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('supports Puppeteer networkidle0/2, element handles, multi-arg evaluate, and interception', async () => {
    await withHttpServer(
      (req, res) => {
        if (req.url === '/blocked.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript' });
          res.end('window.wasBlocked = false;');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body>
          <h1 id="title">Bill ₹500</h1>
          <button id="btn" onclick="window.clicked = (window.clicked || 0) + 1">Apply</button>
          <script src="/blocked.js"></script>
        </body></html>`);
      },
      async (baseUrl, port) => {
        const browser = await puppeteer.launch({
          security: {
            blockPrivateNetwork: false,
            allowedHosts: ['127.0.0.1'],
          },
        });
        try {
          const page = await browser.newPage();
          await page.setContent('<p id="inline">Inline Ready</p>', { waitUntil: 'networkidle0' });
          await page.waitForTimeout(15);

          await page.setRequestInterception(true);
          page.on('request', (req) => {
            if (req.url().endsWith('/blocked.js')) {
              void req.abort('blockedbyclient');
            } else {
              void req.continue();
            }
          });

          await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle2' });
          const btn = await page.$('#btn');
          expect(btn).not.toBeNull();
          await btn!.click();
          const allNodes = await page.$$('h1, button');
          expect(allNodes).toHaveLength(2);

          const sum = await page.evaluate((a: number, b: number) => a + b, 40, 2);
          expect(sum).toBe(42);
          const headingText = await page.$eval('#title', (el, suffix) => `${el.textContent}${suffix}`, '!');
          expect(headingText).toBe('Bill ₹500!');
          const wasClicked = await page.evaluate(() => (window as unknown as { clicked?: number; wasBlocked?: boolean }).clicked);
          const wasBlocked = await page.evaluate(() => (window as unknown as { wasBlocked?: boolean }).wasBlocked);
          expect(wasClicked).toBe(1);
          expect(wasBlocked).toBeUndefined();

          const pdf = await page.pdf({ format: 'A4', printBackground: true });
          expect(validatePdf(pdf).valid).toBe(true);
          expect(extractText(pdf).join(' ')).toContain('Bill');
        } finally {
          await browser.close();
        }
      },
    );
  }, 30000);

  it('handles standalone Rupee (₹) fallback without Devanagari and loads bold fonts', async () => {
    expect(needsDevanagariFallback('<p>Total: ₹1,250.00</p>')).toBe(true);
    const css = buildFontInjectionCss([], { devanagariFallback: true });
    expect(css).toContain('Noto Sans');
    const stackScript = buildFallbackStackScript();
    expect(stackScript).toContain("'Noto Sans Devanagari'");
    expect(stackScript).toContain("'liberation sans'");

    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setContent('<p style="font-family: Arial, sans-serif;">Price: <strong>₹999</strong></p>');
      const pdf = await doc.toBuffer({ format: 'A4', optimize: 'balanced' });
      expect(validatePdf(pdf).valid).toBe(true);
      const txt = extractText(pdf).join(' ');
      expect(txt).toContain('Price:');
      expect(txt).toContain('₹999');
    } finally {
      await engine.close();
    }
  }, 30000);

  it('adjusts watermarkPdf for page /Rotate and maps Rupee/WinAnsi symbols', () => {
    const sample = makeRotatedSamplePdf([0, 90, 180, 270]);
    const stamped = watermarkPdf(sample, {
      text: '₹500 — Paid • €99',
      position: 'top',
      opacity: 0.25,
      fontSize: 24,
    });
    expect(validatePdf(stamped).valid).toBe(true);
    expect(inspectPdf(stamped).pageCount).toBe(4);
    const rawLatin = stamped.toString('latin1');
    const decompressedStreams: string[] = [];
    let pos = 0;
    while ((pos = rawLatin.indexOf('stream\n', pos)) >= 0) {
      const end = rawLatin.indexOf('endstream', pos);
      if (end < 0) break;
      try {
        decompressedStreams.push(inflateSync(stamped.subarray(pos + 7, end - 1)).toString('latin1'));
      } catch {
      }
      pos = end + 9;
    }
    const allStreams = decompressedStreams.join('\n');
    expect(allStreams).toContain('Rs.500 \\227 Paid \\225 \\20099');
    expect(decompressedStreams.some((s) => s.includes('0.00000 1.00000 -1.00000 0.00000'))).toBe(true);
    expect(decompressedStreams.some((s) => s.includes('-1.00000 0.00000 -0.00000 -1.00000') || s.includes('-1.00000 0.00000 0.00000 -1.00000'))).toBe(true);
    const txt = extractText(stamped).join(' ');
    expect(txt).toContain('Rs.500');
  });

  it('supports POST /split chunkSize and MCP onex_split_pdf chunking', async () => {
    const fourPage = makeRotatedSamplePdf([0, 0, 0, 0]);
    const srv = await startServer({ port: 0, host: '127.0.0.1' });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pdfBase64: fourPage.toString('base64'), chunkSize: 2 }),
      });
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { count: number; chunksBase64: string[] };
      expect(payload.count).toBe(2);
      expect(payload.chunksBase64).toHaveLength(2);
      expect(inspectPdf(Buffer.from(payload.chunksBase64[0], 'base64')).pageCount).toBe(2);
      expect(inspectPdf(Buffer.from(payload.chunksBase64[1], 'base64')).pageCount).toBe(2);
    } finally {
      await srv.close();
    }

    const workTmp = mkdtempSync(join(process.cwd(), '.tmp-onex-mcp-split-'));
    try {
      const ctx = {
        security: resolveSecurity({ allowFileAccess: false }),
        getEngine: () => ONEX.launch(),
      };
      const outDir = join(workTmp, 'chunks');
      const mcpRes = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: {
            name: 'onex_split_pdf',
            arguments: {
              pdfBase64: fourPage.toString('base64'),
              chunkSize: 2,
              outputDir: outDir,
            },
          },
        },
        ctx,
      );
      const resultText = (mcpRes?.result as { content: Array<{ text: string }> }).content[0].text;
      const parsed = JSON.parse(resultText) as { count: number; savedPaths: string[] };
      expect(parsed.count).toBe(2);
      expect(parsed.savedPaths).toHaveLength(2);
      expect(existsSync(parsed.savedPaths[0])).toBe(true);
      expect(inspectPdf(readFileSync(parsed.savedPaths[0])).pageCount).toBe(2);
    } finally {
      rmSync(workTmp, { recursive: true, force: true });
    }
  });

  it('blocks DNS-to-loopback / IPv4-mapped IPv6 SSRF and subresources', async () => {
    await expect(resolvesToPrivateIp('evil-rebind.example.test')).resolves.toBe(true);
    await expect(resolvesToPrivateIp('evil-mapped.example.test')).resolves.toBe(true);
    await expect(resolvesToPrivateIp('safe-public.example.test')).resolves.toBe(false);

    await expect(checkUrlAsync('http://evil-rebind.example.test/invoice', DEFAULT_SECURITY)).rejects.toThrow(
      SecurityError,
    );
    await expect(checkUrlAsync('https://evil-mapped.example.test/invoice', DEFAULT_SECURITY)).rejects.toThrow(
      SecurityError,
    );
    await expect(checkUrlAsync('https://safe-public.example.test/invoice', DEFAULT_SECURITY)).resolves.toBeInstanceOf(
      URL,
    );
    await expect(
      isSubresourceUrlPermittedAsync('https://evil-rebind.example.test/pixel.png', DEFAULT_SECURITY),
    ).resolves.toBe(false);
    await expect(
      isSubresourceUrlPermittedAsync('https://safe-public.example.test/logo.png', DEFAULT_SECURITY),
    ).resolves.toBe(true);
  });

  it('parses CLI boolean flags before positional args and supports split --chunk-size', () => {
    const cliPath = resolve('dist/cli.cjs');
    if (!existsSync(cliPath)) {
      throw new Error('dist/cli.cjs missing — run npm run build before vitest');
    }

    const tmp = mkdtempSync(join(tmpdir(), 'onex-cli-v131-'));
    try {
      const htmlPath = join(tmp, 'sample.html');
      const outPdf = join(tmp, 'landscape.pdf');
      writeFileSync(htmlPath, '<h1>CLI Boolean Order Test</h1>', 'utf8');

      const renderRun = spawnSync(process.execPath, [cliPath, 'render', '--landscape', htmlPath, outPdf], {
        encoding: 'utf8',
      });
      expect(renderRun.status).toBe(0);
      const rendered = readFileSync(outPdf);
      expect(validatePdf(rendered).valid).toBe(true);
      const meta = inspectPdf(rendered);
      expect(meta.pageCount).toBe(1);
      expect(meta.pageSize?.width ?? 0).toBeGreaterThan(meta.pageSize?.height ?? 0);

      const multiPdf = join(tmp, 'multi.pdf');
      const splitDir = join(tmp, 'split-out');
      writeFileSync(multiPdf, makeRotatedSamplePdf([0, 0, 0, 0]));
      const splitRun = spawnSync(
        process.execPath,
        [cliPath, 'split', multiPdf, splitDir, '--chunk-size', '2'],
        { encoding: 'utf8' },
      );
      expect(splitRun.status).toBe(0);
      expect(existsSync(join(splitDir, 'part-1.pdf'))).toBe(true);
      expect(existsSync(join(splitDir, 'part-2.pdf'))).toBe(true);
      expect(inspectPdf(readFileSync(join(splitDir, 'part-1.pdf'))).pageCount).toBe(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30000);

  it('keeps package.json metadata ASCII-safe and credits contributors', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
      description: string;
      contributors?: Array<{ name: string; url?: string }>;
    };
    expect(/^[\x20-\x7e]+$/.test(pkg.description)).toBe(true);
    expect(pkg.description).not.toContain('â');
    expect(pkg.contributors?.some((c) => c.name.includes('@c0d3d3m0n'))).toBe(true);
  });
});
