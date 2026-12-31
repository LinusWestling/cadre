import { expect, it } from 'vitest';
import { type Connector, canLaunchConnector } from './connectors.ts';

it('starts what is switched on, and never a line that installs something', () => {
  const remote: Connector = {
    name: 'analytics-eu',
    enabled: true,
    transport: 'http',
    url: 'https://example.test/mcp',
    env: [],
    headers: ['Authorization'],
  };
  const local: Connector = {
    ...remote,
    transport: 'stdio',
    url: undefined,
    command: 'npx',
    args: ['server'],
  };
  expect(canLaunchConnector(remote)).toBe(true);
  expect(canLaunchConnector(local)).toBe(true);
  expect(canLaunchConnector({ ...remote, enabled: false })).toBe(false);
  expect(canLaunchConnector({ ...remote, url: undefined })).toBe(false);
  expect(canLaunchConnector({ ...local, command: 'npm', args: ['install', 'server'] })).toBe(false);
});
