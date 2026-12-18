import { describe, expect, it } from 'vitest';
import { withSrcdocBase } from './srcdocBase.ts';

describe('withSrcdocBase (in-page links in the HTML preview)', () => {
  it('puts the base first in the head', () => {
    expect(withSrcdocBase('<html><head lang="en"><title>x</title></head></html>')).toBe(
      '<html><head lang="en"><base href="about:srcdoc"><title>x</title></head></html>',
    );
  });
  it('adds it to a fragment without a head', () => {
    expect(withSrcdocBase('<p><a href="#a">a</a></p>')).toBe(
      '<base href="about:srcdoc"><p><a href="#a">a</a></p>',
    );
  });
  it('keeps a page that sets its own base', () => {
    const html = '<head><base href="https://example.com/"></head>';
    expect(withSrcdocBase(html)).toBe(html);
  });
});
