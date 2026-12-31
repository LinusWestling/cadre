import type { Automation, AutomationInput, AutomationProposal, AutomationState } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import {
  answerProposal,
  automationProposalsStore,
  automationStore,
  previewAutomation,
  readiness,
  removeAutomation,
  saveAccess,
  saveAutomation,
} from './data.ts';

const blank: AutomationState = { jobs: [], runs: [], access: { github: false, sentry: false, mcp: [] } };
const input: AutomationInput = {
  name: 'Issues',
  prompt: 'Triage',
  repoId: 'repo',
  provider: 'codex',
  enabled: true,
  schedule: { kind: 'daily', hours: 6, time: '08:00', day: 1 },
  notify: 'always',
  source: { kind: 'none' },
};
const job: Automation = { ...input, id: '11111111-1111-4111-8111-111111111111', revision: 1, nextAt: 1 };
const run = { id: 'run', job, at: 1, preview: true, status: 'ready' as const, context: '', count: 0 };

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

it('loads a save, a preview and a removal again when their change event never arrived', async () => {
  let state = blank;
  const api = new FakeApi()
    .answer('automations.list', () => state)
    .answer('automations.save', () => {
      state = { ...state, jobs: [job] };
      return job;
    })
    .answer('automations.preview', () => {
      state = { ...state, runs: [run] };
      return run;
    })
    .answer('automations.remove', () => {
      state = { ...state, jobs: [] };
      return null;
    });
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  await flush();
  expect(api.callsOf('automations.list')).toBe(1);

  await saveAutomation(api, input);
  expect(store.getSnapshot().data?.jobs).toEqual([job]);
  expect(api.callsOf('automations.list')).toBe(2);

  await previewAutomation(api, job);
  expect(store.getSnapshot().data?.runs).toEqual([run]);
  expect(api.callsOf('automations.list')).toBe(3);

  await removeAutomation(api, job);
  expect(store.getSnapshot().data?.jobs).toEqual([]);
  expect(api.callsOf('automations.list')).toBe(4);
  off();
});

it('does not load again when the change event already showed the write', async () => {
  let state = blank;
  const api = new FakeApi()
    .answer('automations.list', () => state)
    .answer('automations.save', () => {
      state = { ...state, jobs: [job] };
      api.emit('automations.changed', state);
      return job;
    });
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  await flush();
  await saveAutomation(api, input);
  expect(store.getSnapshot().data?.jobs).toEqual([job]);
  expect(api.callsOf('automations.list')).toBe(1);
  off();
});

it('keeps GitHub access and the schedules while a reconnect load is in flight, unconfirmed', async () => {
  let answer!: (s: AutomationState) => void;
  const api = new FakeApi().answer(
    'automations.list',
    () =>
      new Promise<AutomationState>((resolve) => {
        answer = resolve;
      }),
  );
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  const state: AutomationState = { jobs: [job], runs: [], access: { github: true, sentry: false, mcp: [] } };
  answer(state);
  await flush();
  expect(readiness(store.getSnapshot().loaded, store.getSnapshot().loading, undefined, api.state)).toEqual({
    loading: false,
    confirmed: true,
  });

  api.setState('offline');
  const offline = store.getSnapshot();
  expect(offline.data).toEqual(state);
  expect(readiness(offline.loaded, offline.loading, offline.error, api.state)).toEqual({
    loading: false,
    confirmed: false,
  });

  api.setState('open');
  const pending = store.getSnapshot();
  expect(pending.loading).toBe(true);
  expect(pending.data).toEqual(state);
  expect(readiness(pending.loaded, pending.loading, pending.error, api.state)).toEqual({
    loading: false,
    confirmed: false,
  });

  answer(state);
  await flush();
  const settled = store.getSnapshot();
  expect(readiness(settled.loaded, settled.loading, settled.error, api.state)).toEqual({
    loading: false,
    confirmed: true,
  });
  off();
});

it('waits for the first answer and never confirms what failed or is offline', () => {
  expect(readiness(false, false, undefined, 'open')).toEqual({ loading: true, confirmed: false });
  expect(readiness(false, false, new Error('no'), 'open')).toEqual({ loading: false, confirmed: false });
  expect(readiness(true, false, new Error('no'), 'open')).toEqual({ loading: false, confirmed: false });
  expect(readiness(true, false, undefined, 'offline')).toEqual({ loading: false, confirmed: false });
  expect(readiness(true, false, undefined, 'open')).toEqual({ loading: false, confirmed: true });
});

it('keeps a successful save when only the follow-up refresh fails', async () => {
  const api = new FakeApi().answer('automations.list', () => blank).answer('automations.save', () => job);
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  await flush();
  api.answer('automations.list', () => {
    throw new Error('Refresh failed');
  });
  await expect(saveAutomation(api, input)).resolves.toEqual(job);
  expect(store.getSnapshot().error?.message).toBe('Refresh failed');
  expect(api.callsOf('automations.save')).toBe(1);
  off();
});

it('drops an answered draft and shows the new automation when both events were missed', async () => {
  const proposal: AutomationProposal = { id: job.id, sessionId: 'chat', input };
  const api = new FakeApi()
    .answer('automations.list', () => blank)
    .answer('automations.proposals', () => [proposal])
    .answer('automations.respond', () => job);
  api.state = 'open';
  const drafts = automationProposalsStore(api);
  const store = automationStore(api);
  const off = [drafts.subscribe(() => {}), store.subscribe(() => {})];
  await flush();
  expect(drafts.getSnapshot().data).toEqual([proposal]);
  api.answer('automations.proposals', () => []).answer('automations.list', () => ({ ...blank, jobs: [job] }));
  expect(await answerProposal(api, proposal, input)).toEqual({ job });
  expect(drafts.getSnapshot().data).toEqual([]);
  expect(store.getSnapshot().data?.jobs).toEqual([job]);
  for (const stop of off) stop();
});

it('keeps the draft when saving it fails', async () => {
  const proposal: AutomationProposal = { id: job.id, sessionId: 'chat', input };
  const api = new FakeApi()
    .answer('automations.proposals', () => [proposal])
    .answer('automations.respond', () => Promise.reject(new Error('Access off')));
  api.state = 'open';
  const drafts = automationProposalsStore(api);
  const off = drafts.subscribe(() => {});
  await flush();
  await expect(answerProposal(api, proposal, input)).rejects.toThrow('Access off');
  expect(drafts.getSnapshot().data).toEqual([proposal]);
  off();
});
