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
  it('ignores tags in comments, scripts and quoted attributes', () => {
    expect(withSrcdocBase('<!-- <base href="/"> --><head></head><a href="#x">Go</a>')).toBe(
      '<!-- <base href="/"> --><head><base href="about:srcdoc"></head><a href="#x">Go</a>',
    );
    expect(withSrcdocBase('<!-- <head> --><head></head>')).toBe(
      '<!-- <head> --><head><base href="about:srcdoc"></head>',
    );
    expect(withSrcdocBase('<head data-note=">"></head>')).toBe(
      '<head data-note=">"><base href="about:srcdoc"></head>',
    );
    expect(withSrcdocBase('<head><script>const s = "<base href=x>";</script></head>')).toBe(
      '<head><base href="about:srcdoc"><script>const s = "<base href=x>";</script></head>',
    );
    expect(withSrcdocBase('<header>x</header>')).toBe('<base href="about:srcdoc"><header>x</header>');
  });

  it('keeps a page that sets its own base', () => {
    const html = '<head><base href="https://example.com/"></head>';
    expect(withSrcdocBase(html)).toBe(html);
  });
});
