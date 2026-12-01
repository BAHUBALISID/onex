/**
 * ONEX — command-line interface.
 *
 * Commands:
 *   onex render <input.html> <output.pdf>  render HTML to PDF
 *   onex inspect <file.pdf>                 document structure report
 *   onex optimize <in.pdf> <out.pdf>        re-optimize a PDF
 *   onex validate <file.pdf>               structural validation
 *   onex fonts [file]                      list/inspect fonts
 *   onex version                           package version
 *
 * Exit codes: 0 success, 1 runtime error, 2 usage error, 3 security error.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_USAGE = 2;
const EXIT_SECURITY = 3;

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
        flags.set(a.slice(2, eq), a.slice(eq + 1));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags.set(a.slice(2), argv[i + 1]);
        i++;
      } else {
        flags.set(a.slice(2), true);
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
                                      [--format A4|A3|A5|Letter|Legal]
                                      [--landscape] [--no-background] [--timeout <ms>]
                                      [--single-page]
  onex inspect <file.pdf>
  onex optimize <in.pdf> <out.pdf> [--level none|fast|balanced|maximum]
  onex validate <file.pdf>
  onex fonts [<font-file>]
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

    case 'render': {
      if (positional.length < 2) {
        process.stderr.write('render requires <input.html> and <output.pdf>\n');
        return EXIT_USAGE;
      }
      const [input, output] = positional;
      const { ONEXEngine } = await import('./index.js');
      const html = await readFile(resolve(input), 'utf8');
      const engine = await ONEXEngine.launch({
        security: { allowFileAccess: true, timeoutMs: Number(flags.get('timeout') ?? 30000) },
      });
      try {
        const doc = await engine.createDocument();
        await doc.setContent(html);
        const optimizeLevel = (flags.get('optimize') as string) ?? 'balanced';
        if (!['none', 'fast', 'balanced', 'maximum'].includes(optimizeLevel)) {
          process.stderr.write(`Unknown optimize level: ${optimizeLevel}\n`);
          return EXIT_USAGE;
        }
        await doc.save(output, {
          optimize: optimizeLevel as 'none' | 'fast' | 'balanced' | 'maximum',
          format: (flags.get('format') as 'A4') ?? 'A4',
          landscape: flags.get('landscape') === true,
          printBackground: flags.get('no-background') !== true,
          singlePage: flags.get('single-page') === true,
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
      const { bytes: out, report } = optimizePdf(bytes, { level: level as 'balanced' });
      await writeFile(resolve(positional[1]), out);
      process.stdout.write(
        `${positional[0]} -> ${positional[1]}: ${report.originalBytes} -> ${report.optimizedBytes} bytes ` +
          `(-${report.savedPercent.toFixed(1)}%), objects ${report.objectsBefore} -> ${report.objectsAfter}, ` +
          `duplicate streams removed: ${report.duplicateStreamsRemoved}\n`,
      );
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
        const { FontManager } = await import('./fonts/index.js');
        const fm = new FontManager();
        process.stdout.write(
          'No fonts registered. Register fonts in code:\n' +
            '  await engine.fonts.register("./my-font.ttf")\n' +
            'Inspect a font file directly:\n' +
            '  onex fonts ./my-font.ttf\n',
        );
        void fm;
      }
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
