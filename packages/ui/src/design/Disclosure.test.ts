import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Disclosure } from './layout.tsx';

it('keeps an editable body hidden when requested and unmounts ordinary closed disclosures', () => {
  const props = { label: 'Repository memory', onToggle: () => {}, children: createElement('textarea') };
  const render = (open: boolean, keepMounted?: boolean) =>
    renderToStaticMarkup(createElement(Disclosure, { ...props, open, keepMounted }));

  expect(render(false, true)).toContain('<div hidden=""><textarea>');
  expect(render(true, true)).toContain('<div class="kn-gb"><textarea>');
  expect(render(false)).not.toContain('<textarea>');
});
