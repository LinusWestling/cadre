import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { IntegrationsSettings } from './IntegrationsSettings.tsx';

const test = vi.fn();
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (mount: () => void) => mount(),
}));
vi.mock('../../design/hooks/useEscape.ts', () => ({ useEscape: () => {} }));
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ conn: 'open' }) }));
vi.mock('../../api/context.ts', () => ({ useApiContext: () => ({ toast: vi.fn() }) }));
vi.mock('../../state/overlays.ts', () => ({ useOverlays: () => ({ integrationDetail: 'files' }) }));
vi.mock('../../domains/automations/data.ts', () => ({
  useAutomations: () => ({ loaded: true, confirmed: true, access: { github: false, sentry: false } }),
}));
vi.mock('../../domains/connectors/data.ts', () => ({
  useConnectors: () => ({
    connectors: [
      { name: 'files', transport: 'stdio', command: 'files', args: [], enabled: true, env: [], headers: [] },
    ],
  }),
  usePlugins: () => ({ value: [] }),
  useStartConnectorSetup: () => vi.fn(),
  useConnectorChecks: () => ({ checks: new Map(), test, observe: vi.fn() }),
}));
it('opens issue access and both MCP grants without launching a saved MCP command', () => {
  const html = renderToStaticMarkup(createElement(IntegrationsSettings, { onPreview: vi.fn() }));
  expect(html).toContain('Issue polling');
  expect(html).toContain('Add integration');
  expect(html).toContain('Chats on · Automations off');
  expect(html).toContain('separate from MCP');
  expect(html).toContain('Disconnected');
  expect(html).toContain('Use files in new sessions');
  expect(html).toContain('Use files for automation drafts');
  expect(html).toContain('connector-row-test');
  expect(test).not.toHaveBeenCalled();
});
