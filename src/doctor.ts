import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLED_FONTS } from './fonts/runtime-fonts.js';

export interface DoctorReport {
  version: string;
  nodeVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  chromiumPath: string | null;
  chromiumFound: boolean;
  isRoot: boolean;
  appArmorUsernsRestricted: boolean | null;
  bundledFontsDir: string | null;
  bundledFontsPresent: string[];
  bundledFontsMissing: string[];
  warnings: string[];
  ok: boolean;
}

const PLAYWRIGHT_SUBPATHS = [
  'chrome-linux64/chrome',
  'chrome-linux/chrome',
  'chrome-headless-shell-linux64/chrome-headless-shell',
  'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-win/chrome.exe',
  'chrome-win64/chrome.exe',
];

const PUPPETEER_SUBPATHS = [
  'chrome-linux64/chrome',
  'chrome-linux/chrome',
  'chrome-headless-shell-linux64/chrome-headless-shell',
  'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-headless-shell-mac-arm64/chrome-headless-shell',
  'chrome-headless-shell-mac-x64/chrome-headless-shell',
  'chrome-win64/chrome.exe',
  'chrome-win/chrome.exe',
  'chrome-headless-shell-win64/chrome-headless-shell.exe',
];

function collectSubpaths(baseDir: string, subpaths: string[], candidates: string[]): void {
  for (const sub of subpaths) {
    const p = join(baseDir, sub);
    if (existsSync(p)) candidates.push(p);
  }
}

function readdirSortedDesc(dir: string): string[] {
  return readdirSync(dir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

function scanPlaywrightCache(cacheDir: string, candidates: string[]): void {
  if (!cacheDir || !existsSync(cacheDir)) return;
  try {
    for (const entry of readdirSortedDesc(cacheDir)) {
      if (entry.startsWith('chromium')) {
        collectSubpaths(join(cacheDir, entry), PLAYWRIGHT_SUBPATHS, candidates);
      }
    }
  } catch {
  }
}

function scanPuppeteerCache(cacheDir: string, candidates: string[]): void {
  if (!cacheDir || !existsSync(cacheDir)) return;
  try {
    const entries = readdirSortedDesc(cacheDir);
    const ordered = [
      ...entries.filter((e) => e === 'chrome'),
      ...entries.filter((e) => e === 'chrome-headless-shell'),
      ...entries.filter((e) => e !== 'chrome' && e !== 'chrome-headless-shell'),
    ];
    for (const entry of ordered) {
      const entryDir = join(cacheDir, entry);
      if (entry === 'chrome' || entry === 'chrome-headless-shell') {
        try {
          for (const nested of readdirSortedDesc(entryDir)) {
            collectSubpaths(join(entryDir, nested), PUPPETEER_SUBPATHS, candidates);
          }
        } catch {
        }
      } else {
        collectSubpaths(entryDir, PUPPETEER_SUBPATHS, candidates);
      }
    }
  } catch {
  }
}

export async function findChromium(explicit?: string): Promise<string | null> {
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  if (process.env.ONEX_CHROME_PATH) candidates.push(process.env.ONEX_CHROME_PATH);
  if (process.env.PUPPETEER_EXECUTABLE_PATH) candidates.push(process.env.PUPPETEER_EXECUTABLE_PATH);

  if (process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== '0') {
    scanPlaywrightCache(process.env.PLAYWRIGHT_BROWSERS_PATH, candidates);
  }
  if (process.env.PUPPETEER_CACHE_DIR) {
    scanPuppeteerCache(process.env.PUPPETEER_CACHE_DIR, candidates);
  }

  const homeDirs = [process.env.HOME, process.env.USERPROFILE].filter(Boolean) as string[];
  for (const home of homeDirs) {
    scanPlaywrightCache(join(home, '.cache', 'ms-playwright'), candidates);
    scanPuppeteerCache(join(home, '.cache', 'puppeteer'), candidates);
  }

  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      scanPlaywrightCache(join(process.env.LOCALAPPDATA, 'ms-playwright'), candidates);
    }
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ...(process.env.LOCALAPPDATA
        ? [join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')]
        : []),
    );
  }

  candidates.push(
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/local/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  );

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function locateBundledFontsDir(): string | null {
  const here = typeof __dirname !== 'undefined' ? __dirname : dirname(fileURLToPath(import.meta.url));
  for (const cand of [
    join(here, '..', 'fonts', 'assets'),
    join(here, 'fonts', 'assets'),
    join(here, '..', 'fonts'),
    join(here, 'fonts'),
  ]) {
    if (existsSync(join(cand, BUNDLED_FONTS[0].file))) return cand;
  }
  return null;
}

export async function runDoctor(version: string, explicitChromePath?: string): Promise<DoctorReport> {
  const chromiumPath = await findChromium(explicitChromePath);
  const root = typeof process.getuid === 'function' && process.getuid() === 0;
  let appArmorUsernsRestricted: boolean | null = null;
  if (process.platform === 'linux') {
    try {
      const val = readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim();
      appArmorUsernsRestricted = val === '1';
    } catch {
      appArmorUsernsRestricted = null;
    }
  }

  const fontsDir = locateBundledFontsDir();
  const bundledFontsPresent: string[] = [];
  const bundledFontsMissing: string[] = [];
  for (const file of new Set(BUNDLED_FONTS.map((bf) => bf.file))) {
    if (fontsDir && existsSync(join(fontsDir, file))) bundledFontsPresent.push(file);
    else bundledFontsMissing.push(file);
  }

  const warnings: string[] = [];
  if (!chromiumPath) {
    warnings.push('No Chrome/Chromium found. Set ONEX_CHROME_PATH or run `npx playwright install chromium`.');
  }
  if (root && appArmorUsernsRestricted) {
    warnings.push(
      'Running as root with AppArmor userns restriction enabled: Chromium sandbox will fail unless run as a non-root user (recommended) or with allowInsecureSandboxForRoot: true.',
    );
  }
  if (bundledFontsMissing.length > 0) {
    warnings.push(`Missing bundled fonts: ${bundledFontsMissing.join(', ')}`);
  }

  return {
    version,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    chromiumPath,
    chromiumFound: Boolean(chromiumPath),
    isRoot: root,
    appArmorUsernsRestricted,
    bundledFontsDir: fontsDir,
    bundledFontsPresent,
    bundledFontsMissing,
    warnings,
    ok: Boolean(chromiumPath) && bundledFontsMissing.length === 0,
  };
}
