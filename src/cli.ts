import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_USAGE = 2;
const EXIT_SECURITY = 3;

const BOOLEAN_FLAGS = new Set([
  'help',
  'landscape',
  'no-background',
  'single-page',
  'json',
  'allow-file-access',
  'report',
  'page-numbers',
  'grayscale',
  'invoice',
  'enforce',
  'allow-modify-signed',
  'burn-in',
  'scrub-metadata',
]);

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Map<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        const key = a.slice(2, eq);
        const val = a.slice(eq + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          flags.set(key, val !== 'false' && val !== '0');
        } else {
          flags.set(key, val);
        }
      } else {
        const key = a.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags.set(key, true);
        } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
          flags.set(key, argv[i + 1]);
          i++;
        } else {
          flags.set(key, true);
        }
      }
    } else {
      positional.push(a);
    }
    i++;
  }
  return { command: positional[0] ?? '', positional: positional.slice(1), flags };
}

function usage(): string {
  return `ONEX — universal multilingual PDF engine

Usage:
  onex render <input.html> <output.pdf> [--optimize none|fast|balanced|maximum]
                                      [--format A4|A3|A5|Letter|Legal|Tabloid|80mm|58mm]
                                      [--landscape] [--no-background] [--timeout <ms>]
                                      [--single-page] [--report] [--page-numbers]
                                      [--max-bytes <bytes>] [--grayscale]
                                      [--pdfa PDF/A-1b|PDF/A-2b]
  onex inspect <file.pdf>
  onex tables <file.pdf> [--invoice]
  onex scan-quality <file.pdf>
  onex verify-signatures <file.pdf>
  onex pdfa <in.pdf> [<out.pdf>] [--level PDF/A-1b|PDF/A-2b|PDF/A-3b] [--enforce]
  onex sign <in.pdf> <out.pdf> --p12 <cert.p12> | --key <k.pem> --cert <c.pem> [--passphrase "..."]
  onex redact <in.pdf> <out.pdf> [--detect aadhaar,pan,gstin,phone] [--search "secret"]
  onex diff <old.pdf> <new.pdf> [--redline <redline.pdf>] [--granularity word|char|line]
  onex render-verified <in.html> <out.pdf> [--expect <expectations.json>]
  onex einvoice <in.html> <out.pdf> --invoice-json <invoice.json> [--irp-qr "..."]
  onex convert-legacy <text|in.html> [--encoding auto|krutidev|chanakya]
  onex optimize <in.pdf> <out.pdf> [--level none|fast|balanced|maximum]
  onex validate <file.pdf>
  onex merge <out.pdf> <in1.pdf> <in2.pdf> [...] [--title "..."]
  onex split <in.pdf> <out.pdf|out-dir> [--pages <1-3,5> | --chunk-size <n>]
  onex watermark <in.pdf> <out.pdf> --text "PAID" [--opacity 0.18] [--angle 45]
                                    [--font-size 48] [--position diagonal|center|top|bottom]
  onex fonts [<font-file>]
  onex doctor [--json]
  onex serve [--port 3000] [--host 127.0.0.1] [--api-key <key>]
  onex mcp [--allow-file-access] [--file-access-root <dir>]
  onex version
`;
}

async function main(): Promise<number> {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));

  if (!command || command === 'help' || flags.get('help') === true) {
    process.stdout.write(usage());
    return command ? EXIT_OK : EXIT_USAGE;
  }

  switch (command) {
    case 'version': {
      const { VERSION } = await import('./index.js');
      process.stdout.write(`onex ${VERSION}\n`);
      return EXIT_OK;
    }

    case 'doctor': {
      const { ONEX } = await import('./index.js');
      const report = await ONEX.doctor();
      if (flags.get('json') === true) {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      } else {
        const lines = [
          `ONEX version:       ${report.version}`,
          `Node.js:            ${report.nodeVersion} (${report.platform}/${report.arch})`,
          `Chromium found:     ${report.chromiumFound ? 'yes' : 'NO'}`,
          `Chromium path:      ${report.chromiumPath ?? 'not found'}`,
          `Running as root:    ${report.isRoot}`,
          ...(report.appArmorUsernsRestricted !== null
            ? [`AppArmor userns:    ${report.appArmorUsernsRestricted ? 'restricted' : 'open'}`]
            : []),
          `Bundled fonts dir:  ${report.bundledFontsDir ?? 'missing'}`,
          `Bundled fonts:      ${report.bundledFontsPresent.join(', ') || 'none'}`,
        ];
        if (report.warnings.length > 0) {
          lines.push('Warnings:');
          for (const w of report.warnings) lines.push(`  - ${w}`);
        }
        process.stdout.write(lines.join('\n') + '\n');
      }
      return report.ok ? EXIT_OK : EXIT_ERROR;
    }

    case 'render': {
      if (positional.length < 2) {
        process.stderr.write('render requires <input.html> and <output.pdf>\n');
        return EXIT_USAGE;
      }
      const [input, output] = positional;
      const { ONEXEngine } = await import('./index.js');
      const html = await readFile(resolve(input), 'utf8');
      const optimizeLevel = (flags.get('optimize') as string) ?? 'balanced';
      if (!['none', 'fast', 'balanced', 'maximum'].includes(optimizeLevel)) {
        process.stderr.write(`Unknown optimize level: ${optimizeLevel}\n`);
        return EXIT_USAGE;
      }
      const timeoutFlag = flags.get('timeout');
      const timeoutMs = typeof timeoutFlag === 'string' ? Number(timeoutFlag) : undefined;
      const maxBytesFlag = flags.get('max-bytes');
      const maxBytes = typeof maxBytesFlag === 'string' ? Number(maxBytesFlag) : undefined;
      const pdfaFlag = typeof flags.get('pdfa') === 'string' ? String(flags.get('pdfa')) : undefined;
      const engine = await ONEXEngine.launch({ security: timeoutMs ? { timeoutMs } : undefined });
      try {
        const doc = await engine.createDocument();
        await doc.setContent(html);
        await doc.save(resolve(output), {
          optimize: optimizeLevel as 'none' | 'fast' | 'balanced' | 'maximum',
          format: (flags.get('format') as 'A4') ?? 'A4',
          landscape: flags.get('landscape') === true,
          printBackground: flags.get('no-background') !== true,
          singlePage: flags.get('single-page') === true ? true : undefined,
          reportMode: flags.get('report') === true ? true : undefined,
          pageNumbers: flags.get('page-numbers') === true ? true : undefined,
          grayscaleImages: flags.get('grayscale') === true ? true : undefined,
          maxBytes: maxBytes && Number.isFinite(maxBytes) ? maxBytes : undefined,
          pdfA:
            pdfaFlag === 'PDF/A-1b' || pdfaFlag === 'PDF/A-2b' || pdfaFlag === 'PDF/A-3b' ? pdfaFlag : undefined,
        });
        const report = await doc.inspect();
        const opt = report.optimization;
        process.stdout.write(
          `rendered ${output}: ${report.byteLength} bytes, ${report.pageCount} page(s)` +
            (opt ? `, optimized from ${opt.originalBytes} bytes (-${opt.savedPercent.toFixed(1)}%)` : '') +
            '\n',
        );
      } finally {
        await engine.close();
      }
      return EXIT_OK;
    }

    case 'inspect': {
      if (positional.length < 1) {
        process.stderr.write('inspect requires <file.pdf>\n');
        return EXIT_USAGE;
      }
      const { inspectPdf } = await import('./inspect/index.js');
      const bytes = await readFile(resolve(positional[0]));
      const info = inspectPdf(bytes);
      const lines = [
        `File:         ${positional[0]}`,
        `Pages:        ${info.pageCount}`,
        `PDF version:  ${info.pdfVersion}`,
        `Page size:    ${info.pageSize ? `${info.pageSize.width} x ${info.pageSize.height} pt` : 'n/a'}`,
        `Objects:      ${info.objects} (${info.streams} streams)`,
        `File size:    ${info.fileSize} bytes`,
        `Encrypted:    ${info.encrypted}`,
        `Fonts (${info.fonts.length}):`,
        ...info.fonts.map(
          (f) => `  ${f.baseName} [${f.subtype}] embedded=${f.embedded} subset=${f.subset} toUnicode=${f.toUnicode}${f.type3 ? ' (color-glyph Type3)' : ''}`,
        ),
      ];
      if (info.images.length > 0) {
        lines.push(`Images (${info.images.length}):`);
        for (const im of info.images) {
          lines.push(`  ${im.width}x${im.height} ${im.filter} ${im.colorSpace} (${im.bytes} bytes)`);
        }
      }
      if (Object.keys(info.metadata).length > 0) {
        lines.push('Metadata:');
        for (const [k, v] of Object.entries(info.metadata)) lines.push(`  ${k}: ${v}`);
      }
      process.stdout.write(lines.join('\n') + '\n');
      return EXIT_OK;
    }

    case 'optimize': {
      if (positional.length < 2) {
        process.stderr.write('optimize requires <in.pdf> <out.pdf>\n');
        return EXIT_USAGE;
      }
      const { optimizePdf } = await import('./optimize/index.js');
      const bytes = await readFile(resolve(positional[0]));
      const level = (flags.get('level') as string) ?? 'balanced';
      if (!['none', 'fast', 'balanced', 'maximum'].includes(level)) {
        process.stderr.write(`Unknown level: ${level}\n`);
        return EXIT_USAGE;
      }
      const { bytes: out, report } = optimizePdf(bytes, {
        level: level as 'balanced',
        allowModifySigned: flags.get('allow-modify-signed') === true,
      });
      await writeFile(resolve(positional[1]), out);
      process.stdout.write(
        `${positional[0]} -> ${positional[1]}: ${report.originalBytes} -> ${report.optimizedBytes} bytes ` +
          `(-${report.savedPercent.toFixed(1)}%), objects ${report.objectsBefore} -> ${report.objectsAfter}, ` +
          `duplicate streams removed: ${report.duplicateStreamsRemoved}\n`,
      );
      return EXIT_OK;
    }

    case 'merge': {
      if (positional.length < 2) {
        process.stderr.write('merge requires <out.pdf> <in1.pdf> [<in2.pdf> ...]\n');
        return EXIT_USAGE;
      }
      const [outFile, ...inFiles] = positional;
      const { mergePdfs } = await import('./merge/index.js');
      const inputs = await Promise.all(inFiles.map((f) => readFile(resolve(f))));
      const title = typeof flags.get('title') === 'string' ? String(flags.get('title')) : undefined;
      const res = mergePdfs(inputs, {
        title,
        allowModifySigned: flags.get('allow-modify-signed') === true,
      });
      await writeFile(resolve(outFile), res.bytes);
      process.stdout.write(
        `merged ${res.documentCount} files -> ${outFile}: ${res.pageCount} pages, ${res.bytes.length} bytes ` +
          `(dedup streams: ${res.duplicateStreamsRemoved}, objects: ${res.duplicateObjectsRemoved})\n`,
      );
      return EXIT_OK;
    }

    case 'split': {
      if (positional.length < 2) {
        process.stderr.write('split requires <in.pdf> <out.pdf|out-dir> [--pages 1-3,5 | --chunk-size 1]\n');
        return EXIT_USAGE;
      }
      const chunkFlag = flags.get('chunk-size');
      if (typeof chunkFlag === 'string') {
        const chunkSize = Number(chunkFlag);
        if (!Number.isFinite(chunkSize) || chunkSize < 1) {
          process.stderr.write('--chunk-size must be a positive integer\n');
          return EXIT_USAGE;
        }
        const { splitPdf } = await import('./merge/index.js');
        const buf = await readFile(resolve(positional[0]));
        const outDir = resolve(positional[1]);
        await mkdir(outDir, { recursive: true });
        const parts = splitPdf(buf, { chunkSize });
        for (let idx = 0; idx < parts.length; idx++) {
          await writeFile(join(outDir, `part-${idx + 1}.pdf`), parts[idx]);
        }
        process.stdout.write(`split into ${parts.length} file(s) inside ${positional[1]}\n`);
        return EXIT_OK;
      }
      const pages = flags.get('pages');
      if (typeof pages !== 'string' || !pages.trim()) {
        process.stderr.write('split requires --pages (e.g. --pages 1-3,5) or --chunk-size <n>\n');
        return EXIT_USAGE;
      }
      const { extractPages } = await import('./merge/index.js');
      const buf = await readFile(resolve(positional[0]));
      const res = extractPages(buf, pages, {
        allowModifySigned: flags.get('allow-modify-signed') === true,
      });
      await writeFile(resolve(positional[1]), res.bytes);
      process.stdout.write(`extracted ${res.pageCount} page(s) -> ${positional[1]} (${res.bytes.length} bytes)\n`);
      return EXIT_OK;
    }

    case 'watermark': {
      if (positional.length < 2) {
        process.stderr.write('watermark requires <in.pdf> <out.pdf> --text "..."\n');
        return EXIT_USAGE;
      }
      const text = flags.get('text');
      if (typeof text !== 'string' || !text.trim()) {
        process.stderr.write('watermark requires --text "..."\n');
        return EXIT_USAGE;
      }
      const { watermarkPdf } = await import('./merge/index.js');
      const buf = await readFile(resolve(positional[0]));
      const opacity = typeof flags.get('opacity') === 'string' ? Number(flags.get('opacity')) : undefined;
      const angle = typeof flags.get('angle') === 'string' ? Number(flags.get('angle')) : undefined;
      const fontSize = typeof flags.get('font-size') === 'string' ? Number(flags.get('font-size')) : undefined;
      const position = typeof flags.get('position') === 'string' ? (String(flags.get('position')) as 'diagonal') : undefined;
      const out = watermarkPdf(buf, {
        text,
        opacity,
        angle,
        fontSize,
        position,
        allowModifySigned: flags.get('allow-modify-signed') === true,
      });
      await writeFile(resolve(positional[1]), out);
      process.stdout.write(`watermarked ${positional[0]} -> ${positional[1]} (${out.length} bytes)\n`);
      return EXIT_OK;
    }

    case 'validate': {
      if (positional.length < 1) {
        process.stderr.write('validate requires <file.pdf>\n');
        return EXIT_USAGE;
      }
      const { validatePdf } = await import('./inspect/index.js');
      const bytes = await readFile(resolve(positional[0]));
      const result = validatePdf(bytes);
      for (const issue of result.issues) {
        const tag = issue.level === 'error' ? 'ERROR' : issue.level === 'warning' ? 'WARNING' : 'INFO';
        process.stdout.write(`${tag}: ${issue.message}\n`);
      }
      process.stdout.write(result.valid ? 'valid\n' : `invalid (${result.errors} errors, ${result.warnings} warnings)\n`);
      return result.valid ? EXIT_OK : EXIT_ERROR;
    }

    case 'tables': {
      if (positional.length < 1) {
        process.stderr.write('tables requires <file.pdf> [--invoice]\n');
        return EXIT_USAGE;
      }
      const { extractTables, extractInvoiceData } = await import('./extract/tables.js');
      const bytes = await readFile(resolve(positional[0]));
      const out = flags.get('invoice') === true ? extractInvoiceData(bytes) : extractTables(bytes);
      process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      return EXIT_OK;
    }

    case 'scan-quality': {
      if (positional.length < 1) {
        process.stderr.write('scan-quality requires <file.pdf>\n');
        return EXIT_USAGE;
      }
      const { inspectScanQuality } = await import('./inspect/index.js');
      const bytes = await readFile(resolve(positional[0]));
      process.stdout.write(JSON.stringify(inspectScanQuality(bytes), null, 2) + '\n');
      return EXIT_OK;
    }

    case 'verify-signatures': {
      if (positional.length < 1) {
        process.stderr.write('verify-signatures requires <file.pdf>\n');
        return EXIT_USAGE;
      }
      const { verifyPdfSignatures } = await import('./compliance/index.js');
      const bytes = await readFile(resolve(positional[0]));
      const res = verifyPdfSignatures(bytes);
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return res.signed && !res.allValid ? EXIT_ERROR : EXIT_OK;
    }

    case 'pdfa': {
      if (positional.length < 1) {
        process.stderr.write('pdfa requires <in.pdf> [<out.pdf>] [--level PDF/A-1b|PDF/A-2b|PDF/A-3b] [--enforce]\n');
        return EXIT_USAGE;
      }
      const { validatePdfA, enforcePdfA } = await import('./compliance/index.js');
      const bytes = await readFile(resolve(positional[0]));
      const level =
        flags.get('level') === 'PDF/A-1b'
          ? 'PDF/A-1b'
          : flags.get('level') === 'PDF/A-3b'
            ? 'PDF/A-3b'
            : 'PDF/A-2b';
      if (flags.get('enforce') === true || positional.length >= 2) {
        const res = enforcePdfA(bytes, {
          level,
          allowModifySigned: flags.get('allow-modify-signed') === true,
        });
        if (positional[1]) {
          await writeFile(resolve(positional[1]), res.bytes);
        }
        process.stdout.write(JSON.stringify(res.validation, null, 2) + '\n');
        return res.validation.compliant ? EXIT_OK : EXIT_ERROR;
      }
      const val = validatePdfA(bytes, level);
      process.stdout.write(JSON.stringify(val, null, 2) + '\n');
      return val.compliant ? EXIT_OK : EXIT_ERROR;
    }

    case 'convert-legacy': {
      if (positional.length < 1) {
        process.stderr.write('convert-legacy requires <text-or-file> [--encoding auto|krutidev|chanakya]\n');
        return EXIT_USAGE;
      }
      const { krutiDevToUnicode, chanakyaToUnicode, normalizeLegacyIndicHtml } = await import('./unicode/legacy-indic.js');
      const encRaw = String(flags.get('encoding') ?? 'auto');
      const target = positional[0];
      if (target.endsWith('.html') || target.endsWith('.htm')) {
        const html = await readFile(resolve(target), 'utf8');
        const out = normalizeLegacyIndicHtml(html, encRaw === 'krutidev' || encRaw === 'chanakya' ? encRaw : 'auto');
        process.stdout.write(out);
      } else {
        const converted = encRaw === 'chanakya' ? chanakyaToUnicode(target) : krutiDevToUnicode(target);
        process.stdout.write(converted + '\n');
      }
      return EXIT_OK;
    }

    case 'sign': {
      if (positional.length < 2) {
        process.stderr.write('sign requires <in.pdf> <out.pdf> --p12 <file.p12> | --key <k.pem> --cert <c.pem>\n');
        return EXIT_USAGE;
      }
      const { signPdf } = await import('./compliance/index.js');
      const pdfIn = await readFile(resolve(positional[0]));
      const p12 = flags.get('p12');
      const keyP = flags.get('key');
      const certP = flags.get('cert');
      const passphrase = typeof flags.get('passphrase') === 'string' ? String(flags.get('passphrase')) : undefined;
      let signer: Parameters<typeof signPdf>[1]['signer'];
      if (typeof p12 === 'string') {
        signer = { p12Path: resolve(p12), passphrase };
      } else if (typeof keyP === 'string' && typeof certP === 'string') {
        signer = {
          keyPem: await readFile(resolve(keyP), 'utf8'),
          certPem: await readFile(resolve(certP), 'utf8'),
          passphrase,
        };
      } else {
        process.stderr.write('Provide --p12 <file.p12> or --key <key.pem> --cert <cert.pem>\n');
        return EXIT_USAGE;
      }
      const outBytes = await signPdf(pdfIn, {
        signer,
        reason: typeof flags.get('reason') === 'string' ? String(flags.get('reason')) : undefined,
        location: typeof flags.get('location') === 'string' ? String(flags.get('location')) : undefined,
      });
      await writeFile(resolve(positional[1]), outBytes);
      process.stdout.write(`signed ${positional[0]} -> ${positional[1]} (${outBytes.length} bytes)\n`);
      return EXIT_OK;
    }

    case 'redact': {
      if (positional.length < 2) {
        process.stderr.write('redact requires <in.pdf> <out.pdf> [--detect aadhaar,pan,gstin,phone] [--search "..."]\n');
        return EXIT_USAGE;
      }
      const { redactPdf } = await import('./redact/index.js');
      const pdfIn = await readFile(resolve(positional[0]));
      const detRaw = typeof flags.get('detect') === 'string' ? String(flags.get('detect')) : '';
      const searchRaw = typeof flags.get('search') === 'string' ? String(flags.get('search')) : '';
      const detect = detRaw ? (detRaw.split(',').map((s) => s.trim()).filter(Boolean) as never[]) : [];
      const search = searchRaw ? [searchRaw] : [];
      const res = redactPdf(pdfIn, {
        detect,
        search,
        allowModifySigned: flags.get('allow-modify-signed') === true,
      });
      await writeFile(resolve(positional[1]), res.bytes);
      process.stdout.write(JSON.stringify(res.report, null, 2) + '\n');
      return EXIT_OK;
    }

    case 'diff': {
      if (positional.length < 2) {
        process.stderr.write('diff requires <old.pdf> <new.pdf> [--redline <out.pdf>]\n');
        return EXIT_USAGE;
      }
      const { diffPdfs, buildRedlinePdf } = await import('./inspect/diff.js');
      const oldBuf = await readFile(resolve(positional[0]));
      const newBuf = await readFile(resolve(positional[1]));
      const granularity = (
        flags.get('granularity') === 'char' || flags.get('granularity') === 'line'
          ? flags.get('granularity')
          : 'word'
      ) as 'word' | 'char' | 'line';
      const diff = diffPdfs(oldBuf, newBuf, { granularity });
      const redlineOut = flags.get('redline');
      if (typeof redlineOut === 'string') {
        const redBytes = buildRedlinePdf(oldBuf, newBuf, { granularity });
        await writeFile(resolve(redlineOut), redBytes);
      }
      process.stdout.write(JSON.stringify(diff, null, 2) + '\n');
      return EXIT_OK;
    }

    case 'render-verified': {
      if (positional.length < 2) {
        process.stderr.write('render-verified requires <in.html> <out.pdf> [--expect <expectations.json>]\n');
        return EXIT_USAGE;
      }
      const { ONEX } = await import('./index.js');
      const html = await readFile(resolve(positional[0]), 'utf8');
      const expectFile = flags.get('expect');
      const expectJson =
        typeof expectFile === 'string'
          ? (JSON.parse(await readFile(resolve(expectFile), 'utf8')) as Record<string, unknown>)
          : {};
      const engine = await ONEX.launch();
      try {
        const res = await engine.renderVerified(expectJson, html, { expectations: expectJson as never });
        await writeFile(resolve(positional[1]), res.bytes);
        process.stdout.write(JSON.stringify({ verification: res.verification, manifest: res.manifest }, null, 2) + '\n');
        return EXIT_OK;
      } finally {
        await engine.close();
      }
    }

    case 'einvoice': {
      if (positional.length < 2 || typeof flags.get('invoice-json') !== 'string') {
        process.stderr.write('einvoice requires <in.html> <out.pdf> --invoice-json <invoice.json> [--irp-qr "..."]\n');
        return EXIT_USAGE;
      }
      const { ONEX } = await import('./index.js');
      const html = await readFile(resolve(positional[0]), 'utf8');
      const invoiceData = JSON.parse(await readFile(resolve(String(flags.get('invoice-json'))), 'utf8'));
      const irpQrRaw = flags.get('irp-qr');
      const engine = await ONEX.launch();
      try {
        const res = await engine.renderEInvoice(invoiceData, html, {
          indiaQr: typeof irpQrRaw === 'string' ? { irpPayload: irpQrRaw } : undefined,
        });
        await writeFile(resolve(positional[1]), res.bytes);
        process.stdout.write(JSON.stringify({ validation: res.validation, roundTrip: res.roundTrip }, null, 2) + '\n');
        return EXIT_OK;
      } finally {
        await engine.close();
      }
    }

    case 'fonts': {
      const target = positional[0];
      if (target) {
        const { inspectFont } = await import('./index.js');
        const report = await inspectFont(resolve(target));
        const lines = [
          `Font:         ${report.family} ${report.subfamily}`,
          `PS name:      ${report.postScriptName}`,
          `Format:       ${report.format}`,
          `Weight:       ${report.weight}${report.italic ? ' italic' : ''}`,
          `Glyphs:       ${report.totalGlyphs}`,
          `Code points:  ${report.coveredCodePoints}`,
          `Source:       ${report.source}`,
          `Tables:       ${report.tables.join(' ')}`,
          `Color tables: ${report.colorSupport.length ? report.colorSupport.join(' ') : 'none'}`,
          `Scripts with coverage:`,
        ];
        for (const s of report.supportedScripts) {
          lines.push(`  ${s.script}: ${(s.coverage * 100).toFixed(0)}% of sample`);
        }
        process.stdout.write(lines.join('\n') + '\n');
      } else {
        process.stdout.write(
          'No fonts registered. Register fonts in code:\n' +
            '  await engine.fonts.register("./my-font.ttf")\n' +
            'Inspect a font file directly:\n' +
            '  onex fonts ./my-font.ttf\n',
        );
      }
      return EXIT_OK;
    }

    case 'serve': {
      const { startServer } = await import('./server/index.js');
      const port = typeof flags.get('port') === 'string' ? Number(flags.get('port')) : Number(process.env.ONEX_PORT ?? 3000);
      const host = typeof flags.get('host') === 'string' ? String(flags.get('host')) : process.env.ONEX_HOST ?? '127.0.0.1';
      const apiKey = typeof flags.get('api-key') === 'string' ? String(flags.get('api-key')) : process.env.ONEX_API_KEY;
      const srv = await startServer({ host, port, apiKey });
      process.stdout.write(`ONEX HTTP microservice listening on http://${srv.host}:${srv.port}\n`);
      await new Promise<void>((resolveStop) => {
        const stop = () => {
          void srv.close().then(resolveStop);
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return EXIT_OK;
    }

    case 'mcp': {
      const { startMcpServer } = await import('./mcp/index.js');
      const allowFileAccess = flags.get('allow-file-access') === true;
      const fileAccessRoot = typeof flags.get('file-access-root') === 'string' ? String(flags.get('file-access-root')) : undefined;
      await startMcpServer({ security: { allowFileAccess, fileAccessRoot } });
      return EXIT_OK;
    }

    default:
      process.stderr.write(`Unknown command: ${command}\n\n${usage()}`);
      return EXIT_USAGE;
  }
}

main().catch((err: unknown) => {
  const e = err as { name?: string; message: string; code?: string };
  if (e?.name === 'SecurityError' || e?.code?.startsWith('ONEX_')) {
    process.stderr.write(`security error: ${e.message}\n`);
    process.exit(EXIT_SECURITY);
  }
  process.stderr.write(`error: ${e?.message ?? String(err)}\n`);
  process.exit(EXIT_ERROR);
}).then((code) => {
  if (code !== undefined && code !== 0) process.exit(code);
});
