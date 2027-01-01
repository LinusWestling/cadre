import type { Connector } from '@aieditor/shared';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { ConnectorForm } from './ConnectorForm.tsx';
import { connectorCatalog } from './catalog.ts';
import { IntegrationSetup, setupFor } from './IntegrationSetup.tsx';

it('routes every catalog entry to service setup with either a direct configuration or a chat handoff', () => {
  const direct: string[] = [];
  const chat: string[] = [];
  for (const entry of connectorCatalog) {
    const target = setupFor(entry.id, []);
    expect(target).toEqual({ kind: 'service', entry, connector: undefined });
    (entry.setup ? direct : chat).push(entry.id);
  }
  expect(direct).toEqual(['sentry', 'posthog', 'context7', 'github', 'playwright', '21st']);
  expect(chat).toEqual(['linear', 'figma', 'supabase']);
});

it('opens the saved config after a chat-assisted service rejects a key', () => {
  const connector: Connector = {
    name: 'linear',
    enabled: true,
    keyRejected: true,
    transport: 'http',
    url: 'https://mcp.linear.app/mcp',
    headers: ['Authorization'],
    env: [],
  };
  expect(setupFor(connector.name, [connector])).toEqual({ kind: 'form', connector });
  const curated = { ...connector, name: 'team-github', url: 'https://api.githubcopilot.com/mcp/' };
  expect(setupFor(curated.name, [curated])).toMatchObject({
    kind: 'service',
    connector: curated,
    entry: { id: 'github' },
  });
});

let form: ComponentProps<typeof ConnectorForm> | undefined;
const cleanups: (() => void)[] = [];
const save = vi.fn();
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useLayoutEffect: (mount: () => (() => void) | undefined) => {
    const cleanup = mount();
    if (cleanup) cleanups.push(cleanup);
  },
}));
vi.mock('./ConnectorForm.tsx', () => ({
  ConnectorForm: (props: ComponentProps<typeof ConnectorForm>) => {
    form = props;
    return null;
  },
}));
vi.mock('./data.ts', () => ({
  useConnectors: () => ({ connectors: [], save }),
  useConnectorChecks: () => ({ record: vi.fn() }),
  useStartConnectorSetup: () => vi.fn(),
}));

it('disables the alternate action during a save and ignores a replaced dialog’s late completion', async () => {
  let finish: (value: boolean) => void = () => {};
  save
    .mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(true);
  const oldDone = vi.fn();
  const nextDone = vi.fn();
  const render = (name: string, onDone: typeof oldDone) =>
    renderToStaticMarkup(createElement(IntegrationSetup, { name, onDone, onClose: vi.fn() }));
  render('previous', oldDone);
  expect(form).toBeDefined();
  const oldForm = form!;
  expect(renderToStaticMarkup(oldForm.lead?.(true))).toContain('disabled=""');
  const pending = oldForm.onSave(oldForm.draft, undefined);
  for (const cleanup of cleanups.splice(0)) cleanup();
  render('latest', nextDone);
  finish(true);
  await pending;
  expect(oldDone).not.toHaveBeenCalled();
  expect(nextDone).not.toHaveBeenCalled();
  await form?.onSave({ ...form.draft, enabled: false }, undefined);
  expect(nextDone).toHaveBeenCalledWith('latest', false);
});
