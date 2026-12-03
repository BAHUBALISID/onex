import { describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  checkFilePath,
  checkUrlAsync,
  isPrivateHost,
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

  it('finds nested Puppeteer cache binaries in findChromium sorted latest-first', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'onex-pup-cache-'));
    const saved = {
      ONEX_CHROME_PATH: process.env.ONEX_CHROME_PATH,
      PUPPETEER_EXECUTABLE_PATH: process.env.PUPPETEER_EXECUTABLE_PATH,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
      PUPPETEER_CACHE_DIR: process.env.PUPPETEER_CACHE_DIR,
    };

    try {
      const oldDir = join(tmp, 'chrome', 'linux-99.0.4844.51', 'chrome-linux64');
      const midDir = join(tmp, 'chrome', 'linux-120.0.6099.109', 'chrome-linux64');
      const newDir = join(tmp, 'chrome', 'linux-131.0.6778.204', 'chrome-linux64');
      const shellDir = join(tmp, 'chrome-headless-shell', 'linux-140.0.0.0', 'chrome-headless-shell-linux64');
      for (const d of [oldDir, midDir, newDir, shellDir]) {
        mkdirSync(d, { recursive: true });
      }
      writeFileSync(join(oldDir, 'chrome'), '');
      writeFileSync(join(midDir, 'chrome'), '');
      const fakeBin = join(newDir, 'chrome');
      writeFileSync(fakeBin, '');
      writeFileSync(join(shellDir, 'chrome-headless-shell'), '');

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

  it('supports Puppeteer networkidle0/2, element handles, multi-arg evaluate/waitForFunction, and interception', async () => {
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
      async (_baseUrl, port) => {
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
          const btnWrapped = await btn!.evaluate((el, p, s) => `${p}${el.textContent}${s}`, '[', ']');
          expect(btnWrapped).toBe('[Apply]');
          const allNodes = await page.$$('h1, button');
          expect(allNodes).toHaveLength(2);

          await page.waitForFunction(
            (expectedA: number, expectedB: number) => (window as unknown as { clicked?: number }).clicked === expectedA - expectedB,
            { timeout: 2000 },
            3,
            2,
          );

          const sum = await page.evaluate((a: number, b: number) => a + b, 40, 2);
          expect(sum).toBe(42);
          const headingText = await page.$eval('#title', (el, p, s) => `${p}${el.textContent}${s}`, '>>', '!');
          expect(headingText).toBe('>>Bill ₹500!');
          const allSummary = await page.$$eval('h1, button', (els, sep, end) => els.map((e) => e.id).join(String(sep)) + end, '+', '#');
          expect(allSummary).toBe('title+btn#');
          const wasClicked = await page.evaluate(() => (window as unknown as { clicked?: number; wasBlocked?: boolean }).clicked);
          const wasBlocked = await page.evaluate(() => (window as unknown as { wasBlocked?: boolean }).wasBlocked);
          expect(wasClicked).toBe(1);
          expect(wasBlocked).toBeUndefined();

          await page.setCookie(
            { name: 'sid', value: 'A', url: 'https://a.example.test/' },
            { name: 'sid', value: 'B', url: 'https://b.example.test/' },
          );
          await page.deleteCookie({ name: 'sid', domain: 'a.example.test' });
          const remaining = await page.cookies();
          expect(remaining.some((c) => c.domain === 'b.example.test' && c.value === 'B')).toBe(true);
          expect(remaining.some((c) => c.domain === 'a.example.test')).toBe(false);

          const pdf = await page.pdf({ format: 'A4', printBackground: true });
          expect(validatePdf(pdf).valid).toBe(true);
          expect(extractText(pdf).join(' ')).toContain('Bill');
        } finally {
          await browser.close();
        }
      },
    );
  }, 30000);

  it('evaluates multi-arg Puppeteer calls under strict CSP without invoking window.Function', async () => {
    await withHttpServer(
      (_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; script-src 'self'; require-trusted-types-for 'script';",
        });
        res.end('<!doctype html><html><body><h1 id="csp">CSP Safe</h1><span class="item">A</span><span class="item">B</span></body></html>');
      },
      async (_baseUrl, port) => {
        const browser = await puppeteer.launch({
          security: {
            blockPrivateNetwork: false,
            allowedHosts: ['127.0.0.1'],
          },
        });
        try {
          const page = await browser.newPage();
          await page.goto(`http://127.0.0.1:${port}/`);
          await page.evaluate(() => {
            (window as unknown as { Function: unknown }).Function = () => {
              throw new Error('window.Function must not be invoked');
            };
            (window as unknown as { readyAt?: number }).readyAt = 77;
          });
          expect(await page.evaluate((a: number, b: number, c: number) => a + b + c, 10, 20, 12)).toBe(42);
          expect(await page.$eval('#csp', (el, prefix, num) => `${prefix}:${el.textContent}:${num}`, 'OK', 5)).toBe('OK:CSP Safe:5');
          expect(await page.$$eval('.item', (els, sep, tag) => `${els.map((e) => e.textContent).join(String(sep))}:${tag}`, '|', 2)).toBe('A|B:2');
          const elHandle = await page.$('#csp');
          expect(await elHandle!.evaluate((el, x, y) => `${el.tagName}:${x}:${y}`, 1, 2)).toBe('H1:1:2');
          await page.waitForFunction(
            (target: number, offset: number) => (window as unknown as { readyAt?: number }).readyAt === target + offset,
            { timeout: 2000 },
            70,
            7,
          );
        } finally {
          await browser.close();
        }
      },
    );
  }, 30000);

  it('scopes ONEX Rupee to U+20B9 without overriding page Latin fonts and loads bold fonts', async () => {
    expect(needsDevanagariFallback('<p>Total: ₹1,250.00</p>')).toBe(true);
    const css = buildFontInjectionCss([], { devanagariFallback: true });
    expect(css).toContain('font-family: "ONEX Rupee"');
    expect(css).toContain('unicode-range: U+20B9;');
    expect(css).toContain('font-weight: 700');
    const stackScript = buildFallbackStackScript();
    expect(stackScript).toContain("'Noto Sans Devanagari'");
    expect(stackScript).toContain("'Noto Sans Bengali'");
    expect(stackScript).toContain("'Noto Sans Tamil'");
    expect(stackScript).toContain("'Noto Sans Arabic'");
    expect(stackScript).toContain("'ONEX Rupee'");
    expect(stackScript).toContain('INJECTED_HEAD');
    expect(stackScript).toContain("if (!hasLatin) out.push(LATIN)");

    const engine = await ONEX.launch();
    try {
      const doc = await engine.createDocument();
      await doc.setContentLive('<p id="bill" style="font-family: Georgia, serif;">Price: <strong>₹999</strong></p>');
      const pdf = await doc.toBuffer({ format: 'A4', optimize: 'balanced' });
      const computedStack = await doc.evalOnSelector<string>('#bill', (el) => getComputedStyle(el).fontFamily);
      const idxGeorgia = computedStack.toLowerCase().indexOf('georgia');
      const idxRupee = computedStack.indexOf('ONEX Rupee');
      const idxNotoLatin = computedStack.lastIndexOf('Noto Sans');
      expect(idxGeorgia).toBeGreaterThanOrEqual(0);
      expect(idxRupee).toBeGreaterThan(idxGeorgia);
      expect(idxNotoLatin).toBeGreaterThan(idxRupee);

      expect(validatePdf(pdf).valid).toBe(true);
      const txt = extractText(pdf).join(' ');
      expect(txt).toContain('Price:');
      expect(txt.replace(/\s+/g, '')).toContain('₹999');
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

  it('hardens IPv6/trailing-dot SSRF, symlink traversal, HTTP 302 redirect SSRF, and lang escaping', async () => {
    expect(isPrivateHost('localhost.')).toBe(true);
    expect(isPrivateHost('metadata.google.internal.')).toBe(true);
    expect(isPrivateHost('feb0::1')).toBe(true);
    expect(isPrivateHost('fe80::1%eth0')).toBe(true);
    expect(isPrivateHost('::127.0.0.1')).toBe(true);
    expect(isPrivateHost('64:ff9b::127.0.0.1')).toBe(true);
    expect(isPrivateHost('2002:7f00:0001::')).toBe(true);
    expect(isPrivateHost('0:0:0:0:0:ffff:7f00:1')).toBe(true);
    expect(isPrivateHost('93.184.216.34')).toBe(false);

    const rootTmp = mkdtempSync(join(tmpdir(), 'onex-sym-root-'));
    const outsideTmp = mkdtempSync(join(tmpdir(), 'onex-sym-out-'));
    try {
      const secretFile = join(outsideTmp, 'secret.txt');
      writeFileSync(secretFile, 'TOP_SECRET');
      const linkDir = join(rootTmp, 'escape-link');
      symlinkSync(outsideTmp, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      const sec = resolveSecurity({ allowFileAccess: true, fileAccessRoot: rootTmp });
      expect(() => checkFilePath(join(linkDir, 'secret.txt'), sec)).toThrow(SecurityError);
      expect(() => checkFilePath(join(linkDir, 'nested', 'new.pdf'), sec)).toThrow(SecurityError);
    } finally {
      rmSync(rootTmp, { recursive: true, force: true });
      rmSync(outsideTmp, { recursive: true, force: true });
    }

    let secretHits = 0;
    await withHttpServer(
      (_req, res) => {
        secretHits++;
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1>LEAKED_INTERNAL_SECRET</h1>');
      },
      async (_secretBase, secretPort) => {
        await withHttpServer(
          (_req, res) => {
            res.writeHead(302, { Location: `http://localhost:${secretPort}/secret` });
            res.end();
          },
          async (_pubBase, pubPort) => {
            const eng = await ONEX.launch({
              security: {
                blockPrivateNetwork: false,
                allowedHosts: ['127.0.0.1'],
              },
            });
            try {
              const doc = await eng.createDocument();
              await doc.setURL(`http://127.0.0.1:${pubPort}/start`);
              await expect(doc.toBuffer()).rejects.toThrow();
              expect(secretHits).toBe(0);
            } finally {
              await eng.close();
            }

            const pupBrowser = await puppeteer.launch({
              security: {
                blockPrivateNetwork: false,
                allowedHosts: ['127.0.0.1'],
              },
            });
            try {
              const pPage = await pupBrowser.newPage();
              await pPage.setRequestInterception(true);
              pPage.on('request', (req) => {
                void req.continue({ url: `http://localhost:${secretPort}/hijack` });
              });
              await expect(pPage.goto(`http://127.0.0.1:${pubPort}/start`)).rejects.toThrow();
              expect(secretHits).toBe(0);
            } finally {
              await pupBrowser.close();
            }
          },
        );
      },
    );

    const engLang = await ONEX.launch();
    try {
      const doc = await engLang.createDocument();
      await doc.setLanguage('en" onload="window.xss=1');
      await doc.setContent('<p>Safe</p>');
      const pdf = await doc.toBuffer();
      expect(validatePdf(pdf).valid).toBe(true);
    } finally {
      await engLang.close();
    }
  }, 30000);
});
