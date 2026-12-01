import { statSync } from "node:fs";
import { isAbsolute, resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
const DEFAULT_SECURITY = Object.freeze({
  allowFileAccess: false,
  fileAccessRoot: null,
  allowedSchemes: ["https:", "http:"],
  allowedHosts: null,
  blockedHosts: [],
  blockPrivateNetwork: true,
  maxPages: 1e3,
  maxInputBytes: 10 * 1024 * 1024,
  timeoutMs: 3e4,
  maxConcurrency: 4
});
class SecurityError extends Error {
  code;
  constructor(message, code = "ONEX_SECURITY") {
    super(message);
    this.name = "SecurityError";
    this.code = code;
  }
}
function resolveSecurity(opts = {}) {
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
    maxConcurrency: opts.maxConcurrency ?? DEFAULT_SECURITY.maxConcurrency
  };
}
function isPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "0.0.0.0" || h === "::" || h === "::1") return true;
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
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true;
  return false;
}
function checkUrl(url, sec, purpose = "load") {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new SecurityError(`Invalid URL: ${url}`, "ONEX_INVALID_URL");
  }
  if (parsed.protocol === "file:") {
    if (!sec.allowFileAccess) {
      throw new SecurityError(
        `file:// access is disabled (set allowFileAccess to enable it)`,
        "ONEX_FILE_ACCESS_DISABLED"
      );
    }
    if (sec.fileAccessRoot) {
      const p = fileURLToPath(parsed);
      const root = resolve(sec.fileAccessRoot);
      if (!p.startsWith(root + "/") && p !== root) {
        throw new SecurityError(
          `File access outside allowed root: ${p} (root: ${root})`,
          "ONEX_PATH_TRAVERSAL"
        );
      }
    }
    return parsed;
  }
  if (!sec.allowedSchemes.includes(parsed.protocol)) {
    throw new SecurityError(
      `Scheme ${parsed.protocol} not allowed for ${purpose} (allowed: ${sec.allowedSchemes.join(", ")})`,
      "ONEX_SCHEME_BLOCKED"
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (sec.blockedHosts.includes(host)) {
    throw new SecurityError(`Host ${host} is blocked`, "ONEX_HOST_BLOCKED");
  }
  if (sec.allowedHosts && !sec.allowedHosts.includes(host)) {
    throw new SecurityError(`Host ${host} is not in the allowlist`, "ONEX_HOST_NOT_ALLOWED");
  }
  if (sec.blockPrivateNetwork && isPrivateHost(host)) {
    throw new SecurityError(
      `Private network host ${host} is blocked (SSRF protection)`,
      "ONEX_PRIVATE_NETWORK"
    );
  }
  return parsed;
}
function checkFilePath(path, sec, ...roots) {
  const abs = resolve(path);
  if (sec.allowFileAccess && (!sec.fileAccessRoot || abs.startsWith(resolve(sec.fileAccessRoot)))) {
    return abs;
  }
  for (const root of roots) {
    const r = resolve(root);
    if (abs === r || abs.startsWith(r + "/")) return abs;
  }
  throw new SecurityError(
    `File access denied: ${abs} (not within trusted roots and file access is disabled)`,
    "ONEX_PATH_TRAVERSAL"
  );
}
function checkInputSize(bytes, sec) {
  if (bytes > sec.maxInputBytes) {
    throw new SecurityError(
      `Input too large: ${bytes} bytes (limit ${sec.maxInputBytes})`,
      "ONEX_INPUT_TOO_LARGE"
    );
  }
}
function statFile(path) {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new SecurityError(`Cannot stat ${path}`, "ONEX_FILE_NOT_FOUND");
  }
  if (!st.isFile()) {
    throw new SecurityError(`Not a regular file: ${path}`, "ONEX_NOT_A_FILE");
  }
  return { size: st.size };
}
function pathToConfinedFileUrl(path, sec, ...roots) {
  const abs = checkFilePath(path, sec, ...roots);
  return pathToFileURL(abs);
}
export {
  DEFAULT_SECURITY,
  SecurityError,
  checkFilePath,
  checkInputSize,
  checkUrl,
  dirname,
  pathToConfinedFileUrl,
  resolveSecurity,
  statFile
};
