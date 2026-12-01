/**
 * Security tests: URL policy, SSRF protection, path traversal, size limits,
 * unsafe browser switch rejection.
 */
import { describe, expect, it } from 'vitest';
import {
  checkUrl,
  checkFilePath,
  checkInputSize,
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
    expect(() => checkUrl('file:///etc/passwd', sec)).toThrow(SecurityError);
    try {
      checkUrl('file:///etc/passwd', sec);
    } catch (e) {
      expect((e as SecurityError).code).toBe('ONEX_FILE_ACCESS_DISABLED');
    }
  });

  it('rejects non-http schemes', () => {
    expect(() => checkUrl('ftp://example.com', sec)).toThrow(SecurityError);
    expect(() => checkUrl('chrome://settings', sec)).toThrow(SecurityError);
    expect(() => checkUrl('javascript:alert(1)', sec)).toThrow(SecurityError);
  });

  it('blocks private networks (SSRF)', () => {
    for (const url of [
      'http://localhost/admin',
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://172.16.0.1/',
      'http://169.254.169.254/latest/meta-data', // cloud metadata
      'http://[::1]/',
      'http://0.0.0.0/',
    ]) {
      expect(() => checkUrl(url, sec), url).toThrow(SecurityError);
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

  it('confines file:// to a root when configured', () => {
    const sec2 = resolveSecurity({ allowFileAccess: true, fileAccessRoot: '/srv/docs' });
    expect(() => checkUrl('file:///srv/docs/a.html', sec2)).not.toThrow();
    expect(() => checkUrl('file:///etc/passwd', sec2)).toThrow(SecurityError);
  });

  it('rejects malformed URLs', () => {
    expect(() => checkUrl('not a url', sec)).toThrow(SecurityError);
  });
});

describe('path policy', () => {
  it('denies paths outside trusted roots when file access is off', () => {
    const sec = resolveSecurity({});
    expect(() => checkFilePath('/etc/passwd', sec, '/tmp/safe')).toThrow(SecurityError);
    expect(() => checkFilePath('../../etc/passwd', sec, '/tmp/safe')).toThrow(SecurityError);
    expect(checkFilePath('/tmp/safe/font.ttf', sec, '/tmp/safe')).toBe('/tmp/safe/font.ttf');
  });

  it('blocks traversal via ..', () => {
    const sec = resolveSecurity({});
    expect(() => checkFilePath('/tmp/safe/../../../etc/passwd', sec, '/tmp/safe')).toThrow(SecurityError);
  });
});

describe('input limits', () => {
  it('enforces the size cap', () => {
    const sec = resolveSecurity({ maxInputBytes: 100 });
    expect(() => checkInputSize(50, sec)).not.toThrow();
    expect(() => checkInputSize(200, sec)).toThrow(SecurityError);
  });
});
