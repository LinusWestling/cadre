import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ChatUsageMeters } from './ChatUsageMeters.tsx';

it('shows no popup beside the closed usage button, which gets focus back when the details close', () => {
  const html = renderToStaticMarkup(
    createElement(ChatUsageMeters, {
      provider: 'claude',
      usage: undefined,
      context: { usedTokens: 172_000, limitTokens: 1_000_000 },
      cache: null,
      sessionSpend: undefined,
      working: false,
      warnPct: 80,
      now: 0,
      warning: false,
      button: { current: null },
      toggle: vi.fn(),
      open: false,
      wide: true,
      panelId: 'usage',
    }),
  );
  expect(html).toContain('Show usage details');
  expect(html).toContain('17%');
  expect(html).not.toContain('role="tooltip"');
});
