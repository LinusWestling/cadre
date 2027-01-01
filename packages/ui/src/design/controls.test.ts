import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Segmented } from './controls.tsx';

it('disables the whole segmented group with a native fieldset', () => {
  const html = renderToStaticMarkup(
    createElement(Segmented, {
      value: 'one',
      options: [
        { value: 'one', label: 'One' },
        { value: 'two', label: 'Two' },
      ],
      onChange: () => {},
      ariaLabel: 'Choice',
      disabled: true,
    }),
  );
  expect(html).toMatch(/<fieldset disabled="" aria-label="Choice"/);
});
