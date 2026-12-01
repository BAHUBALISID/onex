import { lookup } from 'node:dns/promises';
import { statSync } from 'node:fs';
import { isIP } from 'node:net';
import { isAbsolute, resolve, relative, dirname } from 'node:path';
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

export function resolveSecurity(opts: SecurityOptions = {}): ResolvedSecurity {
  return {
    allowFileAccess: opts.allowFileAccess ?? DEFAULT_SECURITY.allowFileAccess,
    fileAccessRoot: opts.fileAccessRoot ? resolve(opts.fileAccessRoot) : null,
    allowedSchemes: opts.allowedSchemes ?? DEFAULT_SECURITY.allowedSchemes,
    allowedHosts: opts.allowedHosts && opts.allowedHosts.length > 0 ? opts.allowedHosts.map((h) => h.toLowerCase()) : null,
    blockedHosts: (opts.blockedHosts ?? []).map((h) => h.toLowerCase()),
    blockPrivateNetwork: opts.blockPrivateNetwork ?? DEFAULT_SECURITY.blockPrivateNetwork,
    maxPages: opts.maxPages ?? DEFAULT_SECURITY.maxPages,
    maxInputBytes: opts.maxInputBytes ?? DEFAULT_SECURITY.maxInputBytes,
    timeoutMs: opts.timeoutMs ?? DEFAULT_SECURITY.timeoutMs,
    maxConcurrency: opts.maxConcurrency ?? DEFAULT_SECURITY.maxConcurrency,
  };
}

function isPathInsideRoot(absTarget: string, absRoot: string): boolean {
  const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = relative(norm(resolve(absRoot)), norm(resolve(absTarget)));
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

export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '0.0.0.0' || h === '::' || h === '::1') return true;

  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    return isPrivateIpv4Octets(parseInt(ipv4[1], 10), parseInt(ipv4[2], 10));
  }

  const mappedDotted = h.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (mappedDotted) {
    return isPrivateIpv4Octets(parseInt(mappedDotted[1], 10), parseInt(mappedDotted[2], 10));
  }

  const mappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    return isPrivateIpv4Octets(a, b);
  }

  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  return false;
}

const dnsCache = new Map<string, { resolvedToPrivate: boolean; expiresAt: number }>();

export async function resolvesToPrivateIp(hostname: string): Promise<boolean> {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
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
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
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
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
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

export function pathToConfinedFileUrl(path: string, sec: ResolvedSecurity, ...roots: string[]): URL {
  const abs = checkFilePath(path, sec, ...roots);
  return pathToFileURL(abs);
}

export { dirname };
