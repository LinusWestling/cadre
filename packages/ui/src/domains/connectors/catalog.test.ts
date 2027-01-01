import type { Connector, ConnectorCheck } from '@aieditor/shared';
import { expect, it } from 'vitest';
import {
  catalogDraft,
  catalogEditDraft,
  connectorCatalog,
  connectorSetupPrompt,
  installedEntry,
} from './catalog.ts';
import { canSaveConnector, connectorHealth } from './health.ts';
import { toSaveParams } from './logic.ts';

it('makes a placeholder in the generic setup request and names the catalog service in a targeted request', () => {
  expect(connectorSetupPrompt()).toContain('[service name]');
  const linear = connectorSetupPrompt('Linear');
  expect(linear).toContain('connect Linear via MCP');
  expect(linear).toContain('add_connector');
  expect(linear).not.toContain('connect [service name]');
});

it('retains the known command and token formats and finds the service behind a connected server', () => {
  const github = connectorCatalog.find((entry) => entry.id === 'github')!;
  const draft = catalogDraft(github);
  const [authorization] = draft.secrets;
  expect(authorization?.key).toBe('Authorization');
  draft.secrets = [{ key: 'Authorization', value: 'sample', kept: false, prefix: 'Bearer ' }];
  const config = toSaveParams(draft).connector;
  expect(config.headers).toEqual({ Authorization: 'Bearer sample' });
  const connected: Connector = {
    name: 'personal-github',
    enabled: true,
    transport: 'http',
    url: config.url!,
    env: [],
    headers: ['Authorization'],
  };
  expect(installedEntry(github, [connected])?.name).toBe('personal-github');

  const playwright = connectorCatalog.find((entry) => entry.id === 'playwright')!;
  expect(toSaveParams(catalogDraft(playwright)).connector).toMatchObject({
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
  });
});

it('allows unverified remote OAuth setup while keeping failed and disabled states distinct', () => {
  const auth: ConnectorCheck = { ok: false, kind: 'sign_in', message: 'Sign in', tools: null };
  const refused: ConnectorCheck = { ...auth, kind: 'refused' };
  expect(canSaveConnector(auth, true, false)).toBe(true);
  expect(canSaveConnector(auth, true, true)).toBe(false);
  expect(canSaveConnector(auth, false, false)).toBe(false);
  expect(canSaveConnector(refused, true, false)).toBe(false);

  const on = { enabled: true, keyRejected: false };
  expect(connectorHealth(on, auth)?.label).toBe('Sign-in needed');
  expect(connectorHealth(on, refused)?.label).toBe('Check failed');
  expect(connectorHealth({ ...on, enabled: false }, auth)?.label).toBe('Off');
});

it('says what a row knows about a server, and nothing before it was used or checked', () => {
  const on = { enabled: true, keyRejected: false };
  const ok: ConnectorCheck = { ok: true, kind: 'ok', message: 'Connected', tools: ['search'] };
  const refused: ConnectorCheck = { ok: false, kind: 'refused', message: 'Refused', tools: null };
  expect(connectorHealth(on)).toBeUndefined();
  expect(connectorHealth(on, 'testing')?.label).toBe('Connecting');
  expect(connectorHealth(on, ok)?.label).toBe('Connected');
  expect(connectorHealth(on, refused)?.label).toBe('Check failed');
  // A rejected key is known without a test, and an off server is off before anything else.
  expect(connectorHealth({ ...on, keyRejected: true })?.label).toBe('Key rejected');
  expect(connectorHealth({ ...on, keyRejected: true }, ok)?.label).toBe('Key rejected');
  expect(connectorHealth({ enabled: false, keyRejected: true }, ok)?.label).toBe('Off');
});

it.each([
  ['posthog', 'https://mcp.posthog.com/mcp', 'Bearer '],
  ['sentry', 'https://mcp.sentry.dev/mcp', 'Sentry-Bearer '],
  ['github', 'https://api.githubcopilot.com/mcp/', 'Bearer '],
])('configures %s using the same token form for setup and replacement', (id, url, prefix) => {
  const entry = connectorCatalog.find((e) => e.id === id)!;
  const draft = catalogDraft(entry);
  expect(draft.url).toBe(url);
  draft.secrets[0]!.value = 'sample';
  expect(toSaveParams(draft).connector.headers).toEqual({ Authorization: `${prefix}sample` });
  expect(catalogDraft(entry).secrets[0]!.value).toBe('');
  const saved: Connector = {
    name: 'team',
    url,
    transport: 'http',
    enabled: true,
    env: [],
    headers: ['Authorization'],
  };
  const edit = catalogEditDraft(saved);
  expect(toSaveParams(edit).connector.headers).toEqual({ Authorization: null });
  edit.secrets[0]!.value = 'replacement';
  expect(toSaveParams(edit).connector.headers).toEqual({ Authorization: `${prefix}replacement` });
  edit.secrets[0]!.value = `${prefix}already`;
  expect(toSaveParams(edit).connector.headers).toEqual({ Authorization: `${prefix}already` });
  expect(
    catalogEditDraft({ ...saved, name: id, url: 'https://example.org/mcp' }).secrets[0]?.prefix,
  ).toBeUndefined();
});

it('recognizes configured aliases by the shared endpoint identity before comparing a display name', () => {
  const analytics: Connector = {
    name: 'sentry',
    enabled: true,
    transport: 'http',
    url: 'https://mcp.posthog.com/mcp/?region=eu',
    headers: [],
    env: [],
  };
  const match = connectorCatalog.filter((entry) => installedEntry(entry, [analytics]));
  expect(match.map((entry) => entry.id)).toEqual(['posthog']);
});

it('does not prepend a second auth scheme when editing a Sentry OAuth connection', () => {
  const edit = catalogEditDraft({
    name: 'sentry',
    enabled: true,
    transport: 'http',
    url: 'https://mcp.sentry.dev/mcp',
    headers: ['Authorization'],
    env: [],
  });
  edit.secrets[0]!.value = 'Bearer oauth-token';
  expect(toSaveParams(edit).connector.headers).toEqual({ Authorization: 'Bearer oauth-token' });
});
