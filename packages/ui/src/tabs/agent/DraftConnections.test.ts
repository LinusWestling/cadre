import { createElement } from 'react';
import { createPortal } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { DraftConnections } from './DraftConnections.tsx';

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: () => [true, vi.fn()],
}));
vi.mock('react-dom', () => ({ createPortal: vi.fn(() => null) }));
vi.mock('../../domains/connectors/data.ts', () => ({
  useConnectors: () => ({ connectors: [] }),
}));

it('opens chat integrations in the app window outside the positioned composer', () => {
  const app = {};
  vi.stubGlobal('document', { querySelector: () => app });
  try {
    const header = renderToStaticMarkup(
      createElement(DraftConnections, { names: undefined, change: vi.fn() }),
    );
    expect(createPortal).toHaveBeenCalledWith(expect.anything(), app);
    expect(header).not.toContain('role="dialog"');
  } finally {
    vi.unstubAllGlobals();
  }
});
