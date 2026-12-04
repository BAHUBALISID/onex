import { lookup } from 'node:dns/promises';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { isIP } from 'node:net';
import { basename, isAbsolute, resolve, relative, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export interface SecurityOptions {
  allowFileAccess?: boolean;
  fileAccessRoot?: string;
  allowedSchemes?: string[];
  allowedHosts?: string[];
  blockedHosts?: string[];
  blockPrivateNetwork?: boolean;
  maxPages?: number;
  maxInputBytes?: number;
  timeoutMs?: number;
  maxConcurrency?: number;
}

export interface ResolvedSecurity {
  allowFileAccess: boolean;
  fileAccessRoot: string | null;
  allowedSchemes: string[];
  allowedHosts: string[] | null;
  blockedHosts: string[];
  blockPrivateNetwork: boolean;
  maxPages: number;
  maxInputBytes: number;
  timeoutMs: number;
  maxConcurrency: number;
}

export const DEFAULT_SECURITY: ResolvedSecurity = Object.freeze({
  allowFileAccess: false,
  fileAccessRoot: null,
  allowedSchemes: ['https:', 'http:'],
  allowedHosts: null,
  blockedHosts: [],
  blockPrivateNetwork: true,
  maxPages: 1000,
  maxInputBytes: 10 * 1024 * 1024,
  timeoutMs: 30_000,
  maxConcurrency: 4,
});

export class SecurityError extends Error {
  readonly code: string;
  constructor(message: string, code = 'ONEX_SECURITY') {
    super(message);
    this.name = 'SecurityError';
    this.code = code;
  }
}

function normalizeHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    .replace(/\.+$/, '');
}

export function resolveSecurity(opts: SecurityOptions = {}): ResolvedSecurity {
  return {
    allowFileAccess: opts.allowFileAccess ?? DEFAULT_SECURITY.allowFileAccess,
    fileAccessRoot: opts.fileAccessRoot ? resolve(opts.fileAccessRoot) : null,
    allowedSchemes: opts.allowedSchemes ?? DEFAULT_SECURITY.allowedSchemes,
    allowedHosts: opts.allowedHosts && opts.allowedHosts.length > 0 ? opts.allowedHosts.map(normalizeHost) : null,
    blockedHosts: (opts.blockedHosts ?? []).map(normalizeHost),
    blockPrivateNetwork: opts.blockPrivateNetwork ?? DEFAULT_SECURITY.blockPrivateNetwork,
    maxPages: opts.maxPages ?? DEFAULT_SECURITY.maxPages,
    maxInputBytes: opts.maxInputBytes ?? DEFAULT_SECURITY.maxInputBytes,
    timeoutMs: opts.timeoutMs ?? DEFAULT_SECURITY.timeoutMs,
    maxConcurrency: opts.maxConcurrency ?? DEFAULT_SECURITY.maxConcurrency,
  };
}

function canonicalizePath(targetPath: string): string {
  let cur = resolve(targetPath);
  const tail: string[] = [];
  for (;;) {
    if (existsSync(cur)) {
      try {
        return resolve(realpathSync(cur), ...tail);
      } catch {
        return resolve(cur, ...tail);
      }
    }
    const parent = dirname(cur);
    if (parent === cur) {
      return resolve(targetPath);
    }
    tail.unshift(basename(cur));
    cur = parent;
  }
}

function isPathInsideRoot(absTarget: string, absRoot: string): boolean {
  const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = relative(norm(canonicalizePath(absRoot)), norm(canonicalizePath(absTarget)));
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith('..' + '/') || rel.startsWith('..' + '\\')) return false;
  if (isAbsolute(rel)) return false;
  return true;
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function parseIpv4Parts(text: string): [number, number, number, number] | null {
  const m = text.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const nums = [m[1], m[2], m[3], m[4]].map((n) => parseInt(n, 10));
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIpv6Words(ip: string): number[] | null {
  let addr = ip;
  const lastColon = addr.lastIndexOf(':');
  let embeddedV4Words: number[] | null = null;
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Parts(addr.slice(lastColon + 1));
    if (!v4) return null;
    embeddedV4Words = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    addr = lastColon > 0 && addr[lastColon - 1] === ':' ? addr.slice(0, lastColon + 1) : addr.slice(0, lastColon);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseGroup = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };
  const left = parseGroup(halves[0]);
  if (!left) return null;
  const right = halves.length === 2 ? parseGroup(halves[1]) : [];
  if (!right) return null;
  const v4Len = embeddedV4Words ? 2 : 0;
  const totalProvided = left.length + right.length + v4Len;
  if (halves.length === 1 && totalProvided !== 8) return null;
  if (halves.length === 2 && totalProvided >= 8) return null;
  const missingZeros = halves.length === 2 ? 8 - totalProvided : 0;
  return [...left, ...new Array<number>(missingZeros).fill(0), ...right, ...(embeddedV4Words ?? [])];
}

function isPrivateIpv6Words(w: number[]): boolean {
  if (w.every((x) => x === 0)) return true;
  if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return true;
  if ((w[0] & 0xfe00) === 0xfc00) return true;
  if ((w[0] & 0xffc0) === 0xfe80) return true;
  if ((w[0] & 0xff00) === 0xff00) return true;
  if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && (w[5] === 0xffff || w[5] === 0)) {
    return isPrivateIpv4Octets((w[6] >> 8) & 0xff, w[6] & 0xff);
  }
  if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
    return isPrivateIpv4Octets((w[6] >> 8) & 0xff, w[6] & 0xff);
  }
  if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 1) return true;
  if (w[0] === 0x2002) {
    return isPrivateIpv4Octets((w[1] >> 8) & 0xff, w[1] & 0xff);
  }
  return false;
}

export function isPrivateHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '0.0.0.0' || h === '::' || h === '::1') return true;

  const ipv4 = parseIpv4Parts(h);
  if (ipv4) {
    return isPrivateIpv4Octets(ipv4[0], ipv4[1]);
  }

  if (h.includes(':')) {
    const words = parseIpv6Words(h);
    if (words) return isPrivateIpv6Words(words);
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) {
      return true;
    }
  }
  return false;
}

const dnsCache = new Map<string, { resolvedToPrivate: boolean; expiresAt: number }>();

export async function resolvesToPrivateIp(hostname: string): Promise<boolean> {
  const h = normalizeHost(hostname);
  if (!h) return true;
  if (isPrivateHost(h)) return true;
  if (isIP(h) !== 0) return false;

  const now = Date.now();
  const cached = dnsCache.get(h);
  if (cached && cached.expiresAt > now) {
    return cached.resolvedToPrivate;
  }

  let resolvedToPrivate = false;
  try {
    const records = await lookup(h, { all: true, verbatim: true });
    for (const rec of records) {
      if (isPrivateHost(rec.address)) {
        resolvedToPrivate = true;
        break;
      }
    }
  } catch {
    return false;
  }

  if (dnsCache.size >= 500) dnsCache.clear();
  dnsCache.set(h, { resolvedToPrivate, expiresAt: now + 30_000 });
  return resolvedToPrivate;
}

export function checkUrl(url: string, sec: ResolvedSecurity, purpose = 'load'): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SecurityError(`Invalid URL: ${url}`, 'ONEX_INVALID_URL');
  }
  if (parsed.protocol === 'file:') {
    if (!sec.allowFileAccess) {
      throw new SecurityError(
        `file:// access is disabled (set allowFileAccess to enable it)`,
        'ONEX_FILE_ACCESS_DISABLED',
      );
    }
    if (sec.fileAccessRoot) {
      let p: string;
      try {
        p = fileURLToPath(parsed);
      } catch {
        throw new SecurityError(`Invalid file URL: ${url}`, 'ONEX_INVALID_URL');
      }
      const root = resolve(sec.fileAccessRoot);
      if (!isPathInsideRoot(p, root)) {
        throw new SecurityError(
          `File access outside allowed root: ${p} (root: ${root})`,
          'ONEX_PATH_TRAVERSAL',
        );
      }
    }
    return parsed;
  }
  if (!sec.allowedSchemes.includes(parsed.protocol)) {
    throw new SecurityError(
      `Scheme ${parsed.protocol} not allowed for ${purpose} (allowed: ${sec.allowedSchemes.join(', ')})`,
      'ONEX_SCHEME_BLOCKED',
    );
  }
  const host = normalizeHost(parsed.hostname);
  if (sec.blockedHosts.includes(host)) {
    throw new SecurityError(`Host ${host} is blocked`, 'ONEX_HOST_BLOCKED');
  }
  if (sec.allowedHosts && !sec.allowedHosts.includes(host)) {
    throw new SecurityError(`Host ${host} is not in the allowlist`, 'ONEX_HOST_NOT_ALLOWED');
  }
  if (sec.blockPrivateNetwork && isPrivateHost(host)) {
    throw new SecurityError(
      `Private network host ${host} is blocked (SSRF protection)`,
      'ONEX_PRIVATE_NETWORK',
    );
  }
  return parsed;
}

export async function checkUrlAsync(url: string, sec: ResolvedSecurity, purpose = 'load'): Promise<URL> {
  const parsed = checkUrl(url, sec, purpose);
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && sec.blockPrivateNetwork) {
    const host = normalizeHost(parsed.hostname);
    if (await resolvesToPrivateIp(host)) {
      throw new SecurityError(
        `Host ${host} resolves to a private network IP (SSRF protection)`,
        'ONEX_PRIVATE_NETWORK',
      );
    }
  }
  return parsed;
}

export function isSubresourceUrlPermitted(url: string, sec: ResolvedSecurity): boolean {
  try {
    if (url.startsWith('about:') || url.startsWith('data:') || url.startsWith('blob:')) return true;
    checkUrl(url, sec, 'subresource');
    return true;
  } catch {
    return false;
  }
}

export async function isSubresourceUrlPermittedAsync(url: string, sec: ResolvedSecurity): Promise<boolean> {
  try {
    if (url.startsWith('about:') || url.startsWith('data:') || url.startsWith('blob:')) return true;
    await checkUrlAsync(url, sec, 'subresource');
    return true;
  } catch {
    return false;
  }
}

export function checkFilePath(path: string, sec: ResolvedSecurity, ...roots: string[]): string {
  const abs = resolve(path);
  if (sec.allowFileAccess && (!sec.fileAccessRoot || isPathInsideRoot(abs, sec.fileAccessRoot))) {
    return abs;
  }
  for (const root of roots) {
    if (isPathInsideRoot(abs, root)) return abs;
  }
  throw new SecurityError(
    `File access denied: ${abs} (not within trusted roots and file access is disabled)`,
    'ONEX_PATH_TRAVERSAL',
  );
}

export function checkInputSize(bytes: number, sec: ResolvedSecurity): void {
  if (bytes > sec.maxInputBytes) {
    throw new SecurityError(
      `Input too large: ${bytes} bytes (limit ${sec.maxInputBytes})`,
      'ONEX_INPUT_TOO_LARGE',
    );
  }
}

export function statFile(path: string): { size: number } {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new SecurityError(`Cannot stat ${path}`, 'ONEX_FILE_NOT_FOUND');
  }
  if (!st.isFile()) {
    throw new SecurityError(`Not a regular file: ${path}`, 'ONEX_NOT_A_FILE');
  }
  return { size: st.size };
}
//all security function
export function pathToConfinedFileUrl(path: string, sec: ResolvedSecurity, ...roots: string[]): URL {
  const abs = checkFilePath(path, sec, ...roots);
  return pathToFileURL(abs);
}

export { dirname };
