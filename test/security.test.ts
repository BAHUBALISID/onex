import { describe, expect, it } from 'vitest';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkUrl,
  checkFilePath,
  checkInputSize,
  isSubresourceUrlPermitted,
  resolveSecurity,
  SecurityError,
  DEFAULT_SECURITY,
} from '../src/security.js';

describe('security defaults', () => {
  it('fails closed', () => {
    expect(DEFAULT_SECURITY.allowFileAccess).toBe(false);
    expect(DEFAULT_SECURITY.allowedSchemes).toEqual(['https:', 'http:']);
    expect(DEFAULT_SECURITY.blockPrivateNetwork).toBe(true);
    expect(DEFAULT_SECURITY.maxPages).toBe(1000);
    expect(DEFAULT_SECURITY.timeoutMs).toBe(30_000);
    expect(DEFAULT_SECURITY.maxConcurrency).toBe(4);
  });
});

describe('URL policy', () => {
  const sec = resolveSecurity({});

  it('allows public https/http URLs', () => {
    expect(() => checkUrl('https://example.com/page', sec)).not.toThrow();
    expect(() => checkUrl('http://example.com', sec)).not.toThrow();
  });

  it('rejects file:// by default', () => {
    const fileUrl = pathToFileURL(resolve('/etc/passwd')).href;
    expect(() => checkUrl(fileUrl, sec)).toThrow(SecurityError);
    try {
      checkUrl(fileUrl, sec);
    } catch (e) {
      expect((e as SecurityError).code).toBe('ONEX_FILE_ACCESS_DISABLED');
    }
  });

  it('rejects non-http schemes', () => {
    expect(() => checkUrl('ftp://example.com', sec)).toThrow(SecurityError);
    expect(() => checkUrl('chrome://settings', sec)).toThrow(SecurityError);
    expect(() => checkUrl('javascript:alert(1)', sec)).toThrow(SecurityError);
  });

  it('blocks private networks including IPv4-mapped IPv6 (SSRF)', () => {
    for (const url of [
      'http://localhost/admin',
      'http://sub.localhost/admin',
      'http://internal.local/',
      'http://metadata.internal/',
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://172.16.0.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://100.64.0.1/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[fe80::1]/',
      'http://[fd00::1]/',
      'http://0.0.0.0/',
    ]) {
      expect(() => checkUrl(url, sec), url).toThrow(SecurityError);
      expect(isSubresourceUrlPermitted(url, sec), url).toBe(false);
    }
  });

  it('honors host allowlists and denylists', () => {
    const allowSec = resolveSecurity({ allowedHosts: ['trusted.example'] });
    expect(() => checkUrl('https://trusted.example/x', allowSec)).not.toThrow();
    expect(() => checkUrl('https://other.example/x', allowSec)).toThrow(SecurityError);

    const denySec = resolveSecurity({ blockedHosts: ['bad.example'] });
    expect(() => checkUrl('https://bad.example/x', denySec)).toThrow(SecurityError);
    expect(() => checkUrl('https://good.example/x', denySec)).not.toThrow();
  });

  it('confines file:// to a root without prefix-collision bypass', () => {
    const root = resolve('/srv/docs');
    const sec2 = resolveSecurity({ allowFileAccess: true, fileAccessRoot: root });
    const inside = pathToFileURL(join(root, 'a.html')).href;
    const siblingPrefix = pathToFileURL(resolve('/srv/docs-secret/secret.html')).href;
    const outside = pathToFileURL(resolve('/etc/passwd')).href;

    expect(() => checkUrl(inside, sec2)).not.toThrow();
    expect(isSubresourceUrlPermitted(inside, sec2)).toBe(true);
    expect(() => checkUrl(siblingPrefix, sec2)).toThrow(SecurityError);
    expect(isSubresourceUrlPermitted(siblingPrefix, sec2)).toBe(false);
    expect(() => checkUrl(outside, sec2)).toThrow(SecurityError);
  });

  it('rejects malformed URLs', () => {
    expect(() => checkUrl('not a url', sec)).toThrow(SecurityError);
  });
});

describe('path policy', () => {
  it('denies paths outside trusted roots when file access is off', () => {
    const safeRoot = resolve('/tmp/safe');
    const sec = resolveSecurity({});
    expect(() => checkFilePath(resolve('/etc/passwd'), sec, safeRoot)).toThrow(SecurityError);
    expect(() => checkFilePath('../../etc/passwd', sec, safeRoot)).toThrow(SecurityError);
    expect(() => checkFilePath(resolve('/tmp/safe-other/font.ttf'), sec, safeRoot)).toThrow(SecurityError);
    const valid = join(safeRoot, 'font.ttf');
    expect(checkFilePath(valid, sec, safeRoot)).toBe(valid);
  });

  it('blocks traversal via ..', () => {
    const safeRoot = resolve('/tmp/safe');
    const sec = resolveSecurity({});
    expect(() => checkFilePath(join(safeRoot, '..', '..', '..', 'etc', 'passwd'), sec, safeRoot)).toThrow(SecurityError);
  });
});

describe('input limits', () => {
  it('enforces the size cap', () => {
    const sec = resolveSecurity({ maxInputBytes: 100 });
    expect(() => checkInputSize(50, sec)).not.toThrow();
    expect(() => checkInputSize(200, sec)).toThrow(SecurityError);
  });
});
