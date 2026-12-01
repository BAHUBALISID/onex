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

export async function findChromium(explicit?: string): Promise<string | null> {
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  if (process.env.ONEX_CHROME_PATH) candidates.push(process.env.ONEX_CHROME_PATH);

  const homeDirs = [process.env.HOME, process.env.USERPROFILE].filter(Boolean) as string[];
  for (const home of homeDirs) {
    try {
      for (const cacheDir of [join(home, '.cache', 'ms-playwright'), join(home, '.cache', 'puppeteer')]) {
        if (!existsSync(cacheDir)) continue;
        for (const entry of readdirSync(cacheDir)) {
          const isPw = entry.startsWith('chromium');
          const isPp = cacheDir.endsWith('puppeteer');
          if (isPw) {
            for (const sub of [
              'chrome-linux64/chrome',
              'chrome-linux/chrome',
              'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
              'chrome-win/chrome.exe',
              'chrome-win64/chrome.exe',
            ]) {
              const p = join(cacheDir, entry, sub);
              if (existsSync(p)) candidates.push(p);
            }
          } else if (isPp) {
            for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-win64/chrome.exe']) {
              const p = join(cacheDir, entry, sub);
              if (existsSync(p)) candidates.push(p);
            }
          }
        }
      }
    } catch {
    }
  }

  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      const pwWin = join(process.env.LOCALAPPDATA, 'ms-playwright');
      try {
        if (existsSync(pwWin)) {
          for (const entry of readdirSync(pwWin)) {
            if (!entry.startsWith('chromium')) continue;
            for (const sub of ['chrome-win/chrome.exe', 'chrome-win64/chrome.exe']) {
              const p = join(pwWin, entry, sub);
              if (existsSync(p)) candidates.push(p);
            }
          }
        }
      } catch {
      }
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
  for (const bf of BUNDLED_FONTS) {
    if (fontsDir && existsSync(join(fontsDir, bf.file))) bundledFontsPresent.push(bf.file);
    else bundledFontsMissing.push(bf.file);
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
