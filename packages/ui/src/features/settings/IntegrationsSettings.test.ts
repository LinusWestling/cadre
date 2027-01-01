import type { Connector } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { IntegrationsSettings, integrationSaved, usedBy } from './IntegrationsSettings.tsx';

const testDraft = vi.fn();
const observe = vi.fn();
const files: Connector = {
  name: 'files',
  transport: 'stdio',
  command: 'files',
  args: [],
  enabled: true,
  env: [],
  headers: [],
};
const state = {
  connectors: [files] as Connector[] | undefined,
  detail: undefined as string | undefined,
  error: undefined as Error | undefined,
  loading: false,
};
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (mount: () => void) => mount(),
}));
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ conn: 'open', toast: () => {} }) }));
vi.mock('../../state/overlays.ts', () => ({ useOverlays: () => ({ integrationDetail: state.detail }) }));
vi.mock('../../domains/automations/data.ts', () => ({
  useAutomations: () => ({ jobs: [{ name: 'Morning triage', integration: 'files' }] }),
}));
vi.mock('../../domains/connectors/IntegrationSetup.tsx', () => ({
  IntegrationSetup: ({ name }: { name?: string }) => `setup:${name}`,
}));
vi.mock('../../domains/connectors/data.ts', () => ({
  useConnectors: () => ({ connectors: state.connectors, error: state.error, loading: state.loading }),
  useConnectorSwitches: () => ({ on: (c: Connector) => c.enabled, flip: () => {} }),
  useConnectorChecks: () => ({ checks: new Map(), testDraft, observe, record: () => {} }),
}));
const render = () => renderToStaticMarkup(createElement(IntegrationsSettings));
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { connectors: [files], detail: undefined, error: undefined, loading: false });
});

it('lists what is connected and who uses it, without starting its command', () => {
  const html = render();
  expect(html).toContain('Used by Morning triage');
  expect(html.match(/role="switch"/g)).toHaveLength(1);
  expect(observe).toHaveBeenCalledWith([files]);
  expect(testDraft).not.toHaveBeenCalled();
});

it('offers the services that are not connected, once each', () => {
  expect(render()).toContain('aria-label="Connect Sentry"');
  state.connectors = [
    { ...files, name: 'sentry', transport: 'http', url: 'https://mcp.sentry.dev/mcp' } as Connector,
  ];
  expect(render()).not.toContain('aria-label="Connect Sentry"');
});

it('asks for a new key where one was refused', () => {
  state.connectors = [{ ...files, keyRejected: true }];
  expect(render()).toContain('New key');
  state.connectors = [{ ...files, enabled: false, keyRejected: true }];
  expect(render()).not.toContain('New key');
});

it('opens on the integration another screen asked for', () => {
  state.detail = 'files';
  expect(render()).toContain('setup:files');
});

it('names one automation and counts the rest', () => {
  const jobs = [
    { name: 'One', integration: 'files' },
    { name: 'Two' },
    { name: 'Three', integration: 'files' },
  ];
  expect(usedBy(jobs, 'files')).toBe('Used by One and 1 more');
  expect(usedBy(jobs, 'other')).toBeUndefined();
});

it('waits for a successful connector list before enabling import', () => {
  const importButton = () => render().match(/(<button[^>]*>)\s*<svg[^>]*>.*?<\/svg> Import<\/button>/s)?.[1];
  expect(importButton()).toBe('<button type="button" class="btn sm">');
  state.loading = true;
  expect(importButton()).toContain('disabled=""');
  state.loading = false;
  state.error = new Error('Can’t read connectors.json');
  expect(importButton()).toContain('disabled=""');
  expect(render()).toContain('Retry');
});

it('says saved when the connector stays off', () => {
  expect(integrationSaved('Files', false)).toBe('Files saved.');
  expect(integrationSaved('Files', true)).toContain('available in new sessions');
});
