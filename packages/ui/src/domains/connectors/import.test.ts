import type { Connector, McpImportDraft } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { importConflicts, importDraft, unreviewedEndpoint } from './import.ts';

const incoming: McpImportDraft = {
  provider: 'claude',
  source: '.mcp.json',
  scope: 'repo',
  name: 'docs',
  url: 'https://docs.example/mcp',
  transport: 'http',
  enabled: false,
  keys: ['Authorization'],
  matchingServers: [],
};
const savedServer: Connector = {
  name: 'Help',
  enabled: true,
  transport: 'sse',
  url: 'https://DOCS.example/MCP/?token=test',
  headers: ['Authorization'],
  env: [],
};

it('finds case-insensitive names and endpoints across manual and bundled servers', () => {
  const sameName = { ...savedServer, name: 'DOCS', url: 'https://different.example/mcp' };
  const sameEndpoint = { ...savedServer };
  const list = [sameName, sameEndpoint, { ...sameName, name: 'DOCS-COPY' }];
  const matches = importConflicts(incoming, list);
  expect(matches).toEqual([sameName, sameEndpoint]);
  expect(importDraft(incoming, list, true)).toMatchObject({
    name: 'docs-copy-2',
    enabled: false,
    url: incoming.url,
    secrets: [{ key: 'Authorization', value: '', kept: false }],
  });
});

it('blocks a duplicate endpoint introduced while the draft is open until reviewed', () => {
  const draft = importDraft(incoming, [], false);
  expect(unreviewedEndpoint(draft, [], [])).toBe(false);
  expect(unreviewedEndpoint(draft, [savedServer], [])).toBe(true);
  expect(unreviewedEndpoint(draft, [savedServer], [savedServer.name])).toBe(false);
});
