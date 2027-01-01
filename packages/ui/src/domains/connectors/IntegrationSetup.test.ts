import type { Connector } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { connectorCatalog } from './catalog.ts';
import { setupFor } from './IntegrationSetup.tsx';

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
