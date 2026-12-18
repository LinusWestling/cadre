import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TaskQuote } from '../../../domains/sessions/components/SpawnCard.tsx';
import { hubPreview } from './untrusted.ts';

describe('agent-written hub text (ARCHITECTURE §4.5)', () => {
  it('renders as escaped plain text, never as HTML', () => {
    const evil = '<img src=x onerror="alert(1)"> **bold** [link](javascript:alert(1))';
    const html = renderToStaticMarkup(createElement(TaskQuote, { text: evil }));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(html).toContain('**bold**');
    expect(html).toContain('data-untrusted="true"');
  });
});

describe('hubPreview (collapsed hub card)', () => {
  it('shows the first non-empty line, cut to the limit', () => {
    expect(hubPreview('\n\n  Goal: pair the phone.  \nSecond line')).toBe('Goal: pair the phone.');
    expect(hubPreview('x'.repeat(10), 4)).toBe('xxxx…');
    expect(hubPreview('')).toBe('');
    expect(hubPreview(`${'x'.repeat(139)}😀abc`)).toBe(`${'x'.repeat(139)}😀…`);
  });
});
