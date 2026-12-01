/**
 * ONEX — security policy for untrusted rendering.
 *
 * ONEX is designed to run on servers that render user-supplied documents.
 * This module centralizes every security-relevant decision:
 *
 *   - which URLs may be fetched (scheme, host allow/deny lists)
 *   - whether local files may be loaded at all
 *   - path-traversal containment for file access
 *   - hard limits: page count, content size, timeouts, concurrency
 *
 * Fail-closed: anything not explicitly allowed is denied.
 */
import { statSync } from 'node:fs';
import { isAbsolute, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export interface SecurityOptions {
  /** Allow loading local file:// content. Default false. */
  allowFileAccess?: boolean;
  /** Directory that local file loads are confined to (requires allowFileAccess). */
  fileAccessRoot?: string;
  /** Allowed URL schemes. Default ['https:', 'http:']. */
  allowedSchemes?: string[];
  /** Host allowlist; when set, only these hosts may be fetched. */
  allowedHosts?: string[];
  /** Host denylist, checked before the allowlist. */
  blockedHosts?: string[];
  /** Private/loopback network hosts. Default true (blocks SSRF). */
  blockPrivateNetwork?: boolean;
  /** Maximum number of PDF pages per document. Default 1000. */
  maxPages?: number;
  /** Maximum input HTML size in bytes. Default 10 MiB. */
  maxInputBytes?: number;
  /** Rendering timeout per document in ms. Default 30000. */
  timeoutMs?: number;
  /** Maximum concurrent renders per engine. Default 4. */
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

/** Merge user options over the defaults. */
export function resolveSecurity(opts: SecurityOptions = {}): ResolvedSecurity {
  return {
    allowFileAccess: opts.allowFileAccess ?? DEFAULT_SECURITY.allowFileAccess,
    fileAccessRoot: opts.fileAccessRoot ? resolve(opts.fileAccessRoot) : null,
    allowedSchemes: opts.allowedSchemes ?? DEFAULT_SECURITY.allowedSchemes,
    allowedHosts: opts.allowedHosts && opts.allowedHosts.length > 0 ? opts.allowedHosts : null,
    blockedHosts: opts.blockedHosts ?? [],
    blockPrivateNetwork: opts.blockPrivateNetwork ?? DEFAULT_SECURITY.blockPrivateNetwork,
    maxPages: opts.maxPages ?? DEFAULT_SECURITY.maxPages,
    maxInputBytes: opts.maxInputBytes ?? DEFAULT_SECURITY.maxInputBytes,
    timeoutMs: opts.timeoutMs ?? DEFAULT_SECURITY.timeoutMs,
    maxConcurrency: opts.maxConcurrency ?? DEFAULT_SECURITY.maxConcurrency,
  };
}

/** Hostnames and IP literals that point at private networks. */
function isPrivateHost(hostname: string): boolean {
  // new URL('http://[::1]/').hostname keeps the brackets; strip them.
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '0.0.0.0' || h === '::' || h === '::1') return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    if (a === 10 || a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 0) return true;
  }
  // IPv6 unique-local and link-local
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  return false;
}

/**
 * Validate a URL for fetching. Throws SecurityError when denied.
 * Used for `setURL` targets and for remote resource policies.
 */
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
      const p = fileURLToPath(parsed);
      const root = resolve(sec.fileAccessRoot);
      if (!p.startsWith(root + '/') && p !== root) {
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
  const host = parsed.hostname.toLowerCase();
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

/**
 * Validate a filesystem path for reading (fonts, HTML inputs). When
 * allowFileAccess is off, only paths inside `roots` (caller-designated
 * trusted directories) are permitted.
 */
export function checkFilePath(path: string, sec: ResolvedSecurity, ...roots: string[]): string {
  // resolve() normalizes '..' segments, so traversal collapses before comparison.
  const abs = resolve(path);
  if (sec.allowFileAccess && (!sec.fileAccessRoot || abs.startsWith(resolve(sec.fileAccessRoot)))) {
    return abs; // broadly allowed
  }
  for (const root of roots) {
    const r = resolve(root);
    if (abs === r || abs.startsWith(r + '/')) return abs;
  }
  throw new SecurityError(
    `File access denied: ${abs} (not within trusted roots and file access is disabled)`,
    'ONEX_PATH_TRAVERSAL',
  );
}

/** Enforce the input size cap on raw HTML content. */
export function checkInputSize(bytes: number, sec: ResolvedSecurity): void {
  if (bytes > sec.maxInputBytes) {
    throw new SecurityError(
      `Input too large: ${bytes} bytes (limit ${sec.maxInputBytes})`,
      'ONEX_INPUT_TOO_LARGE',
  );
  }
}

/** Verify a file exists and is a regular file, returning its size. */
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

/** Convert a local path to a file:// URL honoring the security root. */
export function pathToConfinedFileUrl(path: string, sec: ResolvedSecurity, ...roots: string[]): URL {
  const abs = checkFilePath(path, sec, ...roots);
  return pathToFileURL(abs);
}

export { dirname };
