import { describe, expect, it } from 'vitest';
import { isHttps, isSameOrigin } from './navigation.ts';

const trusted = 'http://127.0.0.1:4870';

describe('isSameOrigin', () => {
  it('allows any path on the trusted origin', () => {
    expect(isSameOrigin(`${trusted}/repos/1?tab=review#diff`, trusted)).toBe(true);
  });

  it('rejects a host that merely starts with the trusted origin', () => {
    expect(isSameOrigin('http://127.0.0.1:4870.evil.com/', trusted)).toBe(false);
  });

  it('rejects a port that merely starts with the trusted port', () => {
    expect(isSameOrigin('http://127.0.0.1:48701/', trusted)).toBe(false);
  });

  it('rejects a different scheme on the same host and port', () => {
    expect(isSameOrigin('https://127.0.0.1:4870/', trusted)).toBe(false);
  });

  it('rejects invalid target and trusted URLs', () => {
    expect(isSameOrigin('not a URL', trusted)).toBe(false);
    expect(isSameOrigin(trusted, 'not a URL')).toBe(false);
  });
});

it('knows an https address from everything else that the system could open', () => {
  expect(isHttps('https://account.example.test/login?x=1')).toBe(true);
  for (const other of ['http://example.test', 'file:///etc/hosts', 'javascript:alert(1)', 'smb://x', 'x', ''])
    expect(isHttps(other), other).toBe(false);
});
