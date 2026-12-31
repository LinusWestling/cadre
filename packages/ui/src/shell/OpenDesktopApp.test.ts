import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { OpenDesktopApp } from './OpenDesktopApp.tsx';

it('only says where to go: no pairing or install', () => {
  const html = renderToStaticMarkup(createElement(OpenDesktopApp));
  expect(html).toContain('desktop app');
  expect(html).not.toMatch(/<(button|input|a)\b/);
});
