import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ConnectorsSettings } from './ConnectorsSettings.tsx';

const test = vi.fn();
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (mount: () => void) => mount(),
}));
vi.mock('../../api/savedSwitch.ts', () => ({ useSavedSwitch: () => ({ on: true }) }));
vi.mock('./IssueAccess.tsx', () => ({ IssueAccess: () => null }));
vi.mock('../../domains/connectors/data.ts', () => ({
  useConnectors: () => ({
    connectors: [{ name: 'files', transport: 'stdio', command: 'files', args: [], enabled: true }],
  }),
  useConnectorChecks: () => ({ checks: {}, test }),
}));
it('opening issue access does not launch a saved MCP command', () => {
  const html = renderToStaticMarkup(createElement(ConnectorsSettings));
  expect(html).toContain('connector-row-test');
  expect(test).not.toHaveBeenCalled();
});
