import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import {
  ONEX,
  ONEXEngine,
  VERSION,
  chanakyaToUnicode,
  enforcePdfA,
  extractInvoiceData,
  extractPages,
  extractTables,
  extractText,
  inspectPdf,
  inspectScanQuality,
  krutiDevToUnicode,
  mergePdfs,
  normalizeLegacyIndicHtml,
  optimizePdf,
  splitPdf,
  validatePdfA,
  verifyPdfSignatures,
  watermarkPdf,
  type LegacyFontEncoding,
  type OptimizationLevel,
  type PdfALevel,
  type RenderOptions,
  type WatermarkOptions,
} from '../index.js';
import { createLazyEngine } from '../engine/lazy-engine.js';
import { checkFilePath, resolveSecurity, type ResolvedSecurity, type SecurityOptions } from '../security.js';

export interface McpServerOptions {
  security?: SecurityOptions;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface McpContext {
  security: ResolvedSecurity;
  getEngine: () => Promise<ONEXEngine>;
}

const TOOLS = [
  {
    name: 'onex_doctor',
    description: 'Check Chromium binary availability, bundled Noto fonts, and Linux sandbox status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'onex_render_pdf',
    description: 'Render HTML or a permitted URL to an optimized PDF file or base64 buffer.',
    inputSchema: {
      type: 'object',
      properties: {
        html: { type: 'string' },
        url: { type: 'string' },
        outputPath: { type: 'string' },
        format: { type: 'string', enum: ['A3', 'A4', 'A5', 'Letter', 'Legal', 'Tabloid', '80mm', '58mm'] },
        singlePage: { type: 'boolean' },
        optimize: { type: 'string', enum: ['none', 'fast', 'balanced', 'maximum'] },
      },
    },
  },
  {
    name: 'onex_inspect_pdf',
    description: 'Inspect PDF metadata, page count, dimensions, embedded fonts, and images.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        pdfBase64: { type: 'string' },
      },
    },
  },
  {
    name: 'onex_extract_text',
    description: 'Extract text from each page of a PDF for content verification.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        pdfBase64: { type: 'string' },
      },
    },
  },
  {
    name: 'onex_optimize_pdf',
    description: 'Recompress and deduplicate streams in an existing PDF file.',
    inputSchema: {
      type: 'object',
      required: ['inputPath', 'outputPath'],
      properties: {
        inputPath: { type: 'string' },
        outputPath: { type: 'string' },
        level: { type: 'string', enum: ['none', 'fast', 'balanced', 'maximum'] },
      },
    },
  },
  {
    name: 'onex_merge_pdfs',
    description: 'Merge multiple PDF files with automatic font/image resource deduplication.',
    inputSchema: {
      type: 'object',
      required: ['inputPaths', 'outputPath'],
      properties: {
        inputPaths: { type: 'array', items: { type: 'string' } },
        outputPath: { type: 'string' },
        title: { type: 'string' },
      },
    },
  },
  {
    name: 'onex_split_pdf',
    description: 'Extract pages (pages="1-3,5" -> outputPath) or split into chunks (chunkSize -> outputDir).',
    inputSchema: {
      type: 'object',
      required: ['inputPath'],
      properties: {
        inputPath: { type: 'string' },
        outputPath: { type: 'string' },
        outputDir: { type: 'string' },
        pages: { type: 'string' },
        chunkSize: { type: 'number' },
      },
    },
  },
  {
    name: 'onex_watermark_pdf',
    description: 'Overlay a diagonal or positioned text watermark onto a PDF.',
    inputSchema: {
      type: 'object',
      required: ['inputPath', 'outputPath', 'text'],
      properties: {
        inputPath: { type: 'string' },
        outputPath: { type: 'string' },
        text: { type: 'string' },
        opacity: { type: 'number' },
        fontSize: { type: 'number' },
        angle: { type: 'number' },
        position: { type: 'string', enum: ['diagonal', 'center', 'top', 'bottom'] },
      },
    },
  },
  {
    name: 'onex_extract_tables',
    description: 'Extract structured multi-page tables or invoice/PO fields and GSTINs from a PDF.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        pdfBase64: { type: 'string' },
        invoice: { type: 'boolean' },
      },
    },
  },
  {
    name: 'onex_inspect_scan',
    description: 'Analyze scanned vs searchable PDF pages, estimated DPI, blurry low-res pages, and 200 KB readiness.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        pdfBase64: { type: 'string' },
      },
    },
  },
  {
    name: 'onex_verify_signatures',
    description: 'Cryptographically verify PDF PKCS#7 / DSC / Aadhaar e-Sign signatures and detect post-sign tampering.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        pdfBase64: { type: 'string' },
      },
    },
  },
  {
    name: 'onex_pdfa',
    description: 'Validate or enforce PDF/A-1b / PDF/A-2b archival compliance on a PDF.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        pdfBase64: { type: 'string' },
        outputPath: { type: 'string' },
        action: { type: 'string', enum: ['validate', 'enforce'] },
        level: { type: 'string', enum: ['PDF/A-1b', 'PDF/A-2b'] },
      },
    },
  },
  {
    name: 'onex_convert_legacy',
    description: 'Convert Kruti Dev 010 or Chanakya legacy Hindi strings/HTML to NFC Unicode UTF-8.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        html: { type: 'string' },
        encoding: { type: 'string', enum: ['auto', 'krutidev', 'chanakya'] },
      },
    },
  },
];

async function readConfinedInput(
  args: Record<string, unknown>,
  sec: ResolvedSecurity,
  pathKey = 'filePath',
): Promise<Buffer> {
  if (typeof args.pdfBase64 === 'string' && args.pdfBase64.trim()) {
    return Buffer.from(args.pdfBase64.trim(), 'base64');
  }
  const p = args[pathKey];
  if (typeof p !== 'string' || !p.trim()) {
    throw new Error(`Provide "${pathKey}" or "pdfBase64"`);
  }
  const abs = checkFilePath(p, sec, process.cwd());
  return readFile(abs);
}

async function writeConfinedOutput(filePath: string, bytes: Buffer, sec: ResolvedSecurity): Promise<string> {
  const abs = checkFilePath(filePath, sec, process.cwd());
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, bytes);
  return abs;
}

async function executeTool(name: string, args: Record<string, unknown>, ctx: McpContext): Promise<unknown> {
  switch (name) {
    case 'onex_doctor':
      return ONEX.doctor();

    case 'onex_render_pdf': {
      const eng = await ctx.getEngine();
      const doc = await eng.createDocument();
      try {
        if (typeof args.url === 'string' && args.url.trim()) await doc.setURL(args.url);
        else if (typeof args.html === 'string') await doc.setContent(args.html);
        else throw new Error('Provide "html" or "url"');

        const opts: RenderOptions = {
          format: args.format as RenderOptions['format'],
          singlePage: typeof args.singlePage === 'boolean' ? args.singlePage : undefined,
          optimize: (args.optimize as OptimizationLevel) ?? 'balanced',
        };
        const bytes = await doc.toBuffer(opts);
        if (typeof args.outputPath === 'string' && args.outputPath.trim()) {
          const saved = await writeConfinedOutput(args.outputPath, bytes, ctx.security);
          const insp = await doc.inspect();
          return { savedPath: saved, byteLength: bytes.length, pageCount: insp.pageCount };
        }
        return { byteLength: bytes.length, pdfBase64: bytes.toString('base64') };
      } finally {
        await doc.close();
      }
    }

    case 'onex_inspect_pdf': {
      const buf = await readConfinedInput(args, ctx.security);
      return inspectPdf(buf);
    }

    case 'onex_extract_text': {
      const buf = await readConfinedInput(args, ctx.security);
      return { pages: extractText(buf) };
    }

    case 'onex_optimize_pdf': {
      const buf = await readConfinedInput(args, ctx.security, 'inputPath');
      const level = (typeof args.level === 'string' ? args.level : 'balanced') as OptimizationLevel;
      const { bytes, report } = optimizePdf(buf, { level });
      const saved = await writeConfinedOutput(String(args.outputPath), bytes, ctx.security);
      return { savedPath: saved, report };
    }

    case 'onex_merge_pdfs': {
      if (!Array.isArray(args.inputPaths) || args.inputPaths.length === 0) {
        throw new Error('Provide non-empty "inputPaths" array');
      }
      if (args.inputPaths.length > 100) {
        throw new Error('Too many PDFs in one merge request (max 100)');
      }
      const inputs = await Promise.all(
        args.inputPaths.map((p) => readFile(checkFilePath(String(p), ctx.security, process.cwd()))),
      );
      const res = mergePdfs(inputs, {
        title: typeof args.title === 'string' ? args.title : undefined,
      });
      const saved = await writeConfinedOutput(String(args.outputPath), res.bytes, ctx.security);
      return {
        savedPath: saved,
        pageCount: res.pageCount,
        documentCount: res.documentCount,
        duplicateStreamsRemoved: res.duplicateStreamsRemoved,
      };
    }

    case 'onex_split_pdf': {
      const buf = await readConfinedInput(args, ctx.security, 'inputPath');
      if (typeof args.chunkSize === 'number') {
        if (!Number.isInteger(args.chunkSize) || args.chunkSize < 1 || args.chunkSize > 1000) {
          throw new Error('"chunkSize" must be an integer between 1 and 1000');
        }
        const chunks = splitPdf(buf, { chunkSize: args.chunkSize });
        if (typeof args.outputDir === 'string' && args.outputDir.trim()) {
          const outDirAbs = checkFilePath(args.outputDir, ctx.security, process.cwd());
          const savedPaths: string[] = [];
          for (let i = 0; i < chunks.length; i++) {
            const outFile = join(outDirAbs, `part-${i + 1}.pdf`);
            savedPaths.push(await writeConfinedOutput(outFile, chunks[i], ctx.security));
          }
          return { count: chunks.length, savedPaths };
        }
        return { count: chunks.length, chunksBase64: chunks.map((c) => c.toString('base64')) };
      }
      if (typeof args.pages !== 'string' || !args.pages.trim()) {
        throw new Error('Provide "pages" (e.g. "1-3,5") or "chunkSize"');
      }
      const res = extractPages(buf, args.pages);
      if (typeof args.outputPath === 'string' && args.outputPath.trim()) {
        const saved = await writeConfinedOutput(args.outputPath, res.bytes, ctx.security);
        return { savedPath: saved, pageCount: res.pageCount };
      }
      return { pageCount: res.pageCount, pdfBase64: res.bytes.toString('base64') };
    }

    case 'onex_watermark_pdf': {
      const buf = await readConfinedInput(args, ctx.security, 'inputPath');
      const bytes = watermarkPdf(buf, {
        text: String(args.text),
        opacity: typeof args.opacity === 'number' ? args.opacity : undefined,
        fontSize: typeof args.fontSize === 'number' ? args.fontSize : undefined,
        angle: typeof args.angle === 'number' ? args.angle : undefined,
        position: typeof args.position === 'string' ? (args.position as WatermarkOptions['position']) : undefined,
        allowModifySigned: args.allowModifySigned === true,
      });
      const saved = await writeConfinedOutput(String(args.outputPath), bytes, ctx.security);
      return { savedPath: saved, byteLength: bytes.length };
    }

    case 'onex_extract_tables': {
      const buf = await readConfinedInput(args, ctx.security);
      if (args.invoice === true) return extractInvoiceData(buf);
      return { tables: extractTables(buf) };
    }

    case 'onex_inspect_scan': {
      const buf = await readConfinedInput(args, ctx.security);
      return inspectScanQuality(buf);
    }

    case 'onex_verify_signatures': {
      const buf = await readConfinedInput(args, ctx.security);
      return verifyPdfSignatures(buf);
    }

    case 'onex_pdfa': {
      const buf = await readConfinedInput(args, ctx.security);
      const level = (args.level === 'PDF/A-1b' ? 'PDF/A-1b' : 'PDF/A-2b') as PdfALevel;
      if (args.action === 'enforce') {
        const res = enforcePdfA(buf, {
          level,
          allowModifySigned: args.allowModifySigned === true,
        });
        if (typeof args.outputPath === 'string' && args.outputPath.trim()) {
          const savedPath = await writeConfinedOutput(args.outputPath, res.bytes, ctx.security);
          return { savedPath, validation: res.validation, strippedActions: res.strippedActions };
        }
        return {
          pdfBase64: res.bytes.toString('base64'),
          validation: res.validation,
          strippedActions: res.strippedActions,
        };
      }
      return validatePdfA(buf, level);
    }

    case 'onex_convert_legacy': {
      const enc = (args.encoding === 'krutidev' || args.encoding === 'chanakya' ? args.encoding : 'auto') as LegacyFontEncoding;
      if (typeof args.html === 'string') return { html: normalizeLegacyIndicHtml(args.html, enc) };
      if (typeof args.text === 'string') {
        return { text: enc === 'chanakya' ? chanakyaToUnicode(args.text) : krutiDevToUnicode(args.text) };
      }
      throw new Error('Provide "text" or "html"');
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleMcpRequest(req: JsonRpcRequest, ctx: McpContext): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;

  if (req.method === 'notifications/initialized') {
    return null;
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'onex-pdf', version: VERSION },
      },
    };
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }

  if (req.method === 'tools/call') {
    const params = req.params ?? {};
    const toolName = String(params.name ?? '');
    const toolArgs =
      params.arguments && typeof params.arguments === 'object'
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const output = await executeTool(toolName, toolArgs, ctx);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }

  if (id === null) return null;
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

export async function startMcpServer(opts: McpServerOptions = {}): Promise<void> {
  const security = resolveSecurity(opts.security);
  const lazy = createLazyEngine({ security: opts.security });
  const ctx: McpContext = { security, getEngine: lazy.getEngine };

  try {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        process.stdout.write(
          JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n',
        );
        continue;
      }
      const resp = await handleMcpRequest(parsed, ctx);
      if (resp) {
        process.stdout.write(JSON.stringify(resp) + '\n');
      }
    }
  } finally {
    await lazy.close();
  }
}

export { resolve };
