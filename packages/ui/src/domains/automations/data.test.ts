import type { AutomationState } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { automationStore, saveAccess } from './data.ts';

it('applies access updates over a pending snapshot and reloads on reconnect while away', async () => {
  const state: AutomationState = { jobs: [], runs: [], access: { github: false, sentry: false, mcp: [] } };
  const updated = { ...state, access: { ...state.access, github: true } };
  let resolve!: (s: AutomationState) => void;
  const api = new FakeApi().answer(
    'automations.list',
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  api.emit('automations.changed', updated);
  resolve(state);
  await flush();
  expect(store.getSnapshot().data).toEqual(updated);
  off();
  api.setState('offline');
  api.answer('automations.list', () => state);
  api.setState('open');
  const again = automationStore(api);
  const stop = again.subscribe(() => {});
  await flush();
  expect(again.getSnapshot().data).toEqual(state);
  stop();
});

it('confirms GitHub access after a missed event without overriding a later revocation', async () => {
  const state = (github: boolean): AutomationState => ({
    jobs: [],
    runs: [],
    access: { github, sentry: false, mcp: [] },
  });
  const api = new FakeApi()
    .answer('automations.list', () => state(false))
    .answer('automations.access', () => null);
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  await flush();
  api.answer('automations.list', () => state(true));
  await saveAccess(api, { service: 'github', enabled: true });
  expect(store.getSnapshot().data?.access.github).toBe(true);
  api.emit('automations.changed', state(false));
  let finish!: (value: AutomationState) => void;
  api.answer(
    'automations.list',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = saveAccess(api, { service: 'github', enabled: true });
  await flush();
  api.emit('automations.changed', state(false));
  finish(state(true));
  await pending;
  expect(store.getSnapshot().data?.access.github).toBe(false);
  off();
});
