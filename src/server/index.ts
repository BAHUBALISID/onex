import { createHash, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  SecurityError,
  VERSION,
  attachEInvoice,
  buildCiiXml,
  buildRedlinePdf,
  chanakyaToUnicode,
  diffPdfs,
  enforcePdfA,
  extractInvoiceData,
  extractPages,
  extractTables,
  inspectPdf,
  inspectScanQuality,
  krutiDevToUnicode,
  mergePdfs,
  normalizeLegacyIndicHtml,
  optimizePdf,
  redactPdf,
  signPdf,
  splitPdf,
  validatePdfA,
  verifyPdfSignatures,
  watermarkPdf,
  type CiiInvoiceInput,
  type DiffGranularity,
  type DocumentMetadata,
  type DocMdpLevel,
  type LaunchOptions,
  type LegacyFontEncoding,
  type OptimizationLevel,
  type PdfALevel,
  type PiiCategory,
  type RedactionRegion,
  type RenderOptions,
  type RenderVerificationExpectations,
  type WatermarkOptions,
} from '../index.js';
import { createLazyEngine } from '../engine/lazy-engine.js';

export interface ServerOptions {
  host?: string;
  port?: number;
  apiKey?: string;
  maxBodyBytes?: number;
  launchOptions?: LaunchOptions;
}

export interface RunningServer {
  server: http.Server;
  host: string;
  port: number;
  close: () => Promise<void>;
}

class HttpBodyError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const h1 = createHash('sha256').update(provided, 'utf8').digest();
  const h2 = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(h1, h2);
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendPdf(res: ServerResponse, bytes: Buffer, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': bytes.length,
    'Content-Disposition': 'inline; filename="document.pdf"',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(bytes);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        reject(new HttpBodyError(413, `Request body exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({});
          return;
        }
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpBodyError(400, 'Expected a JSON object body'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new HttpBodyError(400, 'Invalid JSON body'));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new HttpBodyError(400, err.message));
    });
  });
}

function decodeBase64Pdf(val: unknown, fieldName = 'pdfBase64'): Buffer {
  if (typeof val !== 'string' || !val.trim()) {
    throw new HttpBodyError(400, `Missing or invalid "${fieldName}" string`);
  }
  const clean = val.replace(/^data:application\/pdf;base64,/i, '').trim();
  return Buffer.from(clean, 'base64');
}

export async function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 3000;
  const apiKey = opts.apiKey?.trim() || undefined;
  const maxBodyBytes = opts.maxBodyBytes ?? 20 * 1024 * 1024;
  const startMs = Date.now();
  const lazy = createLazyEngine(opts.launchOptions ?? {});

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const urlPath = (req.url ?? '/').split('?')[0];

    if (method === 'GET' && urlPath === '/health') {
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        uptimeSec: Math.floor((Date.now() - startMs) / 1000),
      });
      return;
    }

    if (apiKey) {
      const auth = String(req.headers.authorization ?? '');
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const headerKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
      const provided = bearer || headerKey;
      if (!provided || !constantTimeTokenMatch(provided, apiKey)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }
    }

    if (method !== 'POST') {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    try {
      const body = await readJsonBody(req, maxBodyBytes);

      if (urlPath === '/render') {
        const eng = await lazy.getEngine();
        const doc = await eng.createDocument();
        try {
          if (typeof body.language === 'string') await doc.setLanguage(body.language);
          if (body.metadata && typeof body.metadata === 'object') {
            await doc.setMetadata(body.metadata as DocumentMetadata);
          }
          if (typeof body.url === 'string' && body.url.trim()) {
            await doc.setURL(body.url);
          } else if (typeof body.html === 'string') {
            await doc.setContent(body.html);
          } else {
            throw new HttpBodyError(400, 'Provide "html" or "url"');
          }
          const renderOpts =
            body.options && typeof body.options === 'object' ? (body.options as RenderOptions) : {};
          const pdf = await doc.toBuffer(renderOpts);
          sendPdf(res, pdf);
        } finally {
          await doc.close();
        }
        return;
      }

      if (urlPath === '/optimize') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        const level = (typeof body.level === 'string' ? body.level : 'balanced') as OptimizationLevel;
        if (!['none', 'fast', 'balanced', 'maximum'].includes(level)) {
          throw new HttpBodyError(400, `Unknown optimization level: ${level}`);
        }
        const { bytes, report } = optimizePdf(raw, {
          level,
          allowModifySigned: body.allowModifySigned === true,
        });
        sendPdf(res, bytes, { 'X-ONEX-Saved-Percent': report.savedPercent.toFixed(1) });
        return;
      }

      if (urlPath === '/inspect') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        const info = inspectPdf(raw);
        sendJson(res, 200, info);
        return;
      }

      if (urlPath === '/tables') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        if (body.invoice === true) {
          sendJson(res, 200, extractInvoiceData(raw));
        } else {
          sendJson(res, 200, { tables: extractTables(raw) });
        }
        return;
      }

      if (urlPath === '/scan-quality') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        sendJson(res, 200, inspectScanQuality(raw));
        return;
      }

      if (urlPath === '/verify-signatures') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        sendJson(res, 200, verifyPdfSignatures(raw));
        return;
      }

      if (urlPath === '/pdfa') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        const level = (
          body.level === 'PDF/A-1b' ? 'PDF/A-1b' : body.level === 'PDF/A-3b' ? 'PDF/A-3b' : 'PDF/A-2b'
        ) as PdfALevel;
        if (body.action === 'enforce') {
          const out = enforcePdfA(raw, {
            level,
            title: typeof body.title === 'string' ? body.title : undefined,
            author: typeof body.author === 'string' ? body.author : undefined,
            allowModifySigned: body.allowModifySigned === true,
          });
          sendPdf(res, out.bytes, {
            'X-ONEX-PDFA-Level': level,
            'X-ONEX-PDFA-Compliant': String(out.validation.compliant),
          });
        } else {
          sendJson(res, 200, validatePdfA(raw, level));
        }
        return;
      }

      if (urlPath === '/convert-legacy') {
        const enc = (body.encoding === 'krutidev' || body.encoding === 'chanakya' ? body.encoding : 'auto') as LegacyFontEncoding;
        if (typeof body.html === 'string') {
          sendJson(res, 200, { html: normalizeLegacyIndicHtml(body.html, enc) });
          return;
        }
        if (typeof body.text === 'string') {
          const converted = enc === 'chanakya' ? chanakyaToUnicode(body.text) : krutiDevToUnicode(body.text);
          sendJson(res, 200, { text: converted });
          return;
        }
        throw new HttpBodyError(400, 'Provide "text" or "html"');
      }

      if (urlPath === '/merge') {
        if (!Array.isArray(body.pdfsBase64) || body.pdfsBase64.length === 0) {
          throw new HttpBodyError(400, 'Expected non-empty array "pdfsBase64"');
        }
        if (body.pdfsBase64.length > 100) {
          throw new HttpBodyError(400, 'Too many PDFs in one merge request (max 100)');
        }
        const inputs = body.pdfsBase64.map((item, idx) => decodeBase64Pdf(item, `pdfsBase64[${idx}]`));
        const result = mergePdfs(inputs, {
          title: typeof body.title === 'string' ? body.title : undefined,
          deduplicateResources: body.deduplicateResources !== false,
          allowModifySigned: body.allowModifySigned === true,
        });
        sendPdf(res, result.bytes, {
          'X-ONEX-Page-Count': String(result.pageCount),
          'X-ONEX-Dedup-Streams': String(result.duplicateStreamsRemoved),
        });
        return;
      }

      if (urlPath === '/split') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        if (typeof body.chunkSize === 'number' || Array.isArray(body.ranges)) {
          if (
            typeof body.chunkSize === 'number' &&
            (!Number.isInteger(body.chunkSize) || body.chunkSize < 1 || body.chunkSize > 1000)
          ) {
            throw new HttpBodyError(400, '"chunkSize" must be an integer between 1 and 1000');
          }
          if (Array.isArray(body.ranges) && body.ranges.length > 100) {
            throw new HttpBodyError(400, 'Too many ranges in one split request (max 100)');
          }
          const chunks = splitPdf(raw, {
            chunkSize: typeof body.chunkSize === 'number' ? body.chunkSize : undefined,
            ranges: Array.isArray(body.ranges) ? (body.ranges as Array<string | number[]>) : undefined,
          });
          sendJson(res, 200, {
            count: chunks.length,
            chunksBase64: chunks.map((c) => c.toString('base64')),
          });
          return;
        }
        const pages = body.pages;
        if (typeof pages !== 'string' && !Array.isArray(pages)) {
          throw new HttpBodyError(400, 'Provide "pages" (e.g. "1-3,5"), "chunkSize", or "ranges"');
        }
        const resSplit = extractPages(raw, pages as string | number[], {
          allowModifySigned: body.allowModifySigned === true,
        });
        sendPdf(res, resSplit.bytes, { 'X-ONEX-Page-Count': String(resSplit.pageCount) });
        return;
      }

      if (urlPath === '/watermark') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        if (typeof body.text !== 'string' || !body.text.trim()) {
          throw new HttpBodyError(400, 'Provide non-empty "text"');
        }
        const wmOpts: WatermarkOptions = {
          text: body.text,
          opacity: typeof body.opacity === 'number' ? body.opacity : undefined,
          fontSize: typeof body.fontSize === 'number' ? body.fontSize : undefined,
          angle: typeof body.angle === 'number' ? body.angle : undefined,
          position: typeof body.position === 'string' ? (body.position as WatermarkOptions['position']) : undefined,
          pages: Array.isArray(body.pages) ? (body.pages as number[]) : undefined,
          allowModifySigned: body.allowModifySigned === true,
        };
        const bytes = watermarkPdf(raw, wmOpts);
        sendPdf(res, bytes);
        return;
      }

      if (urlPath === '/sign') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        let signer: Parameters<typeof signPdf>[1]['signer'];
        if (typeof body.p12Base64 === 'string' && body.p12Base64.trim()) {
          signer = {
            p12Buffer: Buffer.from(body.p12Base64.trim(), 'base64'),
            passphrase: typeof body.passphrase === 'string' ? body.passphrase : undefined,
          };
        } else if (typeof body.keyPem === 'string' && typeof body.certPem === 'string') {
          signer = {
            keyPem: body.keyPem,
            certPem: body.certPem,
            chainPem: Array.isArray(body.chainPem) ? (body.chainPem as string[]) : undefined,
            passphrase: typeof body.passphrase === 'string' ? body.passphrase : undefined,
          };
        } else {
          throw new HttpBodyError(400, 'Provide "p12Base64" or both "keyPem" and "certPem"');
        }
        const signedBytes = await signPdf(raw, {
          signer,
          reason: typeof body.reason === 'string' ? body.reason : undefined,
          location: typeof body.location === 'string' ? body.location : undefined,
          signerName: typeof body.signerName === 'string' ? body.signerName : undefined,
          tsaUrl: typeof body.tsaUrl === 'string' ? body.tsaUrl : undefined,
          docMdp:
            body.docMdp === 'noChanges' || body.docMdp === 'formFillAndSign' || body.docMdp === 'annotate'
              ? (body.docMdp as DocMdpLevel)
              : undefined,
          appearance: body.appearance === false ? false : undefined,
          security: opts.launchOptions?.security,
        });
        sendPdf(res, signedBytes);
        return;
      }

      if (urlPath === '/redact') {
        const raw = decodeBase64Pdf(body.pdfBase64);
        const searchList: Array<string | RegExp> = Array.isArray(body.search)
          ? (body.search as unknown[]).filter((x): x is string => typeof x === 'string')
          : [];
        const result = redactPdf(raw, {
          detect: Array.isArray(body.detect) ? (body.detect as PiiCategory[]) : undefined,
          search: searchList.length > 0 ? searchList : undefined,
          regions: Array.isArray(body.regions) ? (body.regions as RedactionRegion[]) : undefined,
          burnIn: body.burnIn !== false,
          scrubMetadata: body.scrubMetadata !== false,
          allowModifySigned: body.allowModifySigned === true,
        });
        if (body.returnPdf === true) {
          sendPdf(res, result.bytes, { 'X-ONEX-Redactions': String(result.report.redactions) });
        } else {
          sendJson(res, 200, {
            pdfBase64: result.bytes.toString('base64'),
            report: result.report,
          });
        }
        return;
      }

      if (urlPath === '/diff') {
        const oldRaw = decodeBase64Pdf(body.oldPdfBase64, 'oldPdfBase64');
        const newRaw = decodeBase64Pdf(body.newPdfBase64, 'newPdfBase64');
        const granularity = (
          body.granularity === 'char' || body.granularity === 'line' ? body.granularity : 'word'
        ) as DiffGranularity;
        if (body.redline === true) {
          const redlineBytes = buildRedlinePdf(oldRaw, newRaw, {
            granularity,
            allowModifySigned: body.allowModifySigned === true,
          });
          sendPdf(res, redlineBytes);
        } else {
          sendJson(res, 200, diffPdfs(oldRaw, newRaw, { granularity }));
        }
        return;
      }

      if (urlPath === '/render-verified') {
        if (typeof body.html !== 'string') throw new HttpBodyError(400, 'Provide "html"');
        const eng = await lazy.getEngine();
        const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : {};
        const rOpts = body.options && typeof body.options === 'object' ? (body.options as RenderOptions) : {};
        const out = await eng.renderVerified(data, body.html, {
          ...rOpts,
          expectations:
            body.expectations && typeof body.expectations === 'object'
              ? (body.expectations as RenderVerificationExpectations)
              : undefined,
          hmacSecret: typeof body.hmacSecret === 'string' ? body.hmacSecret : undefined,
          language: typeof body.language === 'string' ? body.language : undefined,
          metadata: body.metadata && typeof body.metadata === 'object' ? (body.metadata as DocumentMetadata) : undefined,
        });
        sendJson(res, 200, {
          pdfBase64: out.bytes.toString('base64'),
          verification: out.verification,
          manifest: out.manifest,
        });
        return;
      }

      if (urlPath === '/einvoice') {
        if (typeof body.html !== 'string' || !body.invoiceData || typeof body.invoiceData !== 'object') {
          throw new HttpBodyError(400, 'Provide "invoiceData" and "html"');
        }
        const eng = await lazy.getEngine();
        const rOpts = body.options && typeof body.options === 'object' ? (body.options as RenderOptions) : {};
        const out = await eng.renderEInvoice(body.invoiceData as CiiInvoiceInput, body.html, {
          ...rOpts,
          cii: body.cii && typeof body.cii === 'object' ? (body.cii as { profile?: 'factur-x-minimum' | 'en16931' }) : undefined,
          indiaQr:
            body.indiaQr && typeof body.indiaQr === 'object'
              ? (body.indiaQr as { irpPayload: string; publicKeyPem?: string; verifySignature?: boolean })
              : undefined,
        });
        void attachEInvoice;
        void buildCiiXml;
        sendJson(res, 200, {
          pdfBase64: out.bytes.toString('base64'),
          xml: out.xml,
          validation: out.validation,
          qrDecoded: out.qrDecoded,
          roundTrip: out.roundTrip,
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof HttpBodyError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      const errCode = (err as { code?: string })?.code;
      if (errCode === 'ONEX_QUEUE_FULL' || errCode === 'ONEX_QUEUE_TIMEOUT') {
        sendJson(res, 503, { error: (err as Error).message, code: errCode }, { 'Retry-After': '5' });
        return;
      }
      if (err instanceof SecurityError || errCode?.startsWith('ONEX_')) {
        sendJson(res, 403, { error: (err as Error).message, code: errCode });
        return;
      }
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : port;

  return {
    server,
    host,
    port: actualPort,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await lazy.close();
    },
  };
}
