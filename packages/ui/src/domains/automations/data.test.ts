import type { AutomationState } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { automationStore } from './data.ts';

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
