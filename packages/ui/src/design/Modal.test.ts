import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Modal } from './Modal.tsx';

it('puts header actions after the title and above the footer', () => {
  const html = renderToStaticMarkup(
    createElement(Modal, {
      title: 'Edit to-do',
      onClose: () => {},
      actions: createElement('button', { type: 'button', 'aria-label': 'Copy to-do' }, 'copy'),
      footer: createElement('button', { type: 'submit' }, 'Save'),
      // biome-ignore lint/correctness/noChildrenProp: Modal requires children in its props, so it cannot be the third argument
      children: 'body',
    }),
  );
  const title = html.indexOf('Edit to-do');
  const action = html.indexOf('aria-label="Copy to-do"');
  const footer = html.indexOf('>Save<');
  expect(title).toBeGreaterThan(-1);
  expect(action).toBeGreaterThan(title);
  expect(footer).toBeGreaterThan(action);
});

it('leaves the header empty of actions when a dialog has none', () => {
  const html = renderToStaticMarkup(
    createElement(Modal, {
      title: 'Plain',
      onClose: () => {},
      // biome-ignore lint/correctness/noChildrenProp: Modal requires children in its props, so it cannot be the third argument
      children: 'body',
    }),
  );
  expect(html).toContain('Plain');
  expect(html).not.toContain('class="sp"');
});
