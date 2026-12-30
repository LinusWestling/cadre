import type { ConnectorCheck } from '@aieditor/shared';
import { expect, it } from 'vitest';
import {
  catalogDraft,
  connectorCatalog,
  connectorSetupPrompt,
  installedEntry,
  matchesIntegration,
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

it('searches curated services and retains the known command and token formats', () => {
  const github = connectorCatalog.find((entry) => entry.id === 'github')!;
  expect(matchesIntegration('GitHub   requests', github.name, github.description)).toBe(true);
  expect(matchesIntegration('release notes skill', github.name, github.description)).toBe(false);
  const draft = catalogDraft(github);
  const [authorization] = draft.secrets;
  expect(authorization?.key).toBe('Authorization');
  draft.secrets = [{ key: 'Authorization', value: 'sample', kept: false, prefix: 'Bearer ' }];
  const config = toSaveParams(draft).connector;
  expect(config.headers).toEqual({ Authorization: 'Bearer sample' });
  expect(
    installedEntry(github, [
      {
        name: 'personal-github',
        enabled: true,
        transport: 'http',
        url: config.url!,
        env: [],
        headers: ['Authorization'],
      },
    ])?.name,
  ).toBe('personal-github');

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
  expect(connectorHealth(true, auth).label).toBe('Sign-in needed');
  expect(connectorHealth(true, refused).label).toBe('Connection failed');
  expect(connectorHealth(false, auth).label).toBe('Off');
});
