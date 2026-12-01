import { dirname } from 'node:path';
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
export declare const DEFAULT_SECURITY: ResolvedSecurity;
export declare class SecurityError extends Error {
    readonly code: string;
    constructor(message: string, code?: string);
}
/** Merge user options over the defaults. */
export declare function resolveSecurity(opts?: SecurityOptions): ResolvedSecurity;
/**
 * Validate a URL for fetching. Throws SecurityError when denied.
 * Used for `setURL` targets and for remote resource policies.
 */
export declare function checkUrl(url: string, sec: ResolvedSecurity, purpose?: string): URL;
/**
 * Validate a filesystem path for reading (fonts, HTML inputs). When
 * allowFileAccess is off, only paths inside `roots` (caller-designated
 * trusted directories) are permitted.
 */
export declare function checkFilePath(path: string, sec: ResolvedSecurity, ...roots: string[]): string;
/** Enforce the input size cap on raw HTML content. */
export declare function checkInputSize(bytes: number, sec: ResolvedSecurity): void;
/** Verify a file exists and is a regular file, returning its size. */
export declare function statFile(path: string): {
    size: number;
};
/** Convert a local path to a file:// URL honoring the security root. */
export declare function pathToConfinedFileUrl(path: string, sec: ResolvedSecurity, ...roots: string[]): URL;
export { dirname };
//# sourceMappingURL=security.d.ts.map