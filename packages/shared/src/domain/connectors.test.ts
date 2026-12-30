import { expect, it } from 'vitest';
import { automationSourceAvailable } from './automations.ts';
import { automationConnectorNames, type Connector, canLaunchConnector } from './connectors.ts';

it('keeps chat, MCP automation and direct issue grants independent for every connector', () => {
  const analytics: Connector = {
    name: 'analytics-eu',
    enabled: false,
    automation: true,
    transport: 'http',
    url: 'https://example.test/mcp',
    env: [],
    headers: ['Authorization'],
  };
  const chat = { ...analytics, name: 'sentry', enabled: true, automation: false };
  const bundled = {
    ...analytics,
    name: 'bundled',
    enabled: true,
    plugin: { id: 'package', revision: 'first' },
  };
  const installer: Connector = {
    ...analytics,
    name: 'legacy',
    enabled: true,
    transport: 'stdio',
    command: 'npm',
    args: ['install', 'server'],
  };
  const servers = [analytics, chat, bundled, installer];
  expect(servers.filter((c) => canLaunchConnector(c, 'chat')).map((c) => c.name)).toEqual([
    'sentry',
    'bundled',
  ]);
  const mcp = automationConnectorNames(servers);
  expect(mcp).toEqual(['analytics-eu']);
  const grants = { mcp, github: false, sentry: true };
  expect(automationSourceAvailable({ kind: 'mcp', name: 'analytics-eu' }, grants)).toBe(true);
  expect(automationSourceAvailable({ kind: 'mcp', name: 'Analytics-EU' }, grants)).toBe(false);
  expect(automationSourceAvailable({ kind: 'mcp', name: 'sentry' }, grants)).toBe(false);
  expect(automationSourceAvailable({ kind: 'sentry', project: 'org/team' }, grants)).toBe(true);
  expect(automationSourceAvailable({ kind: 'github', project: 'org/team' }, grants)).toBe(false);
});
