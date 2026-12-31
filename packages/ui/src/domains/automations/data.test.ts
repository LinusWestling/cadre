import type {
  Automation,
  AutomationInput,
  AutomationProposal,
  AutomationRun,
  AutomationState,
} from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import {
  answerProposal,
  automationProposalsStore,
  automationStore,
  removeAutomation,
  runAutomation,
  saveAutomation,
} from './data.ts';

const blank: AutomationState = { jobs: [], runs: [] };
const input: AutomationInput = {
  name: 'Issues',
  prompt: 'Triage',
  repoId: 'repo',
  provider: 'codex',
  enabled: true,
  schedule: { kind: 'daily', hours: 6, time: '08:00', day: 1 },
};
const job: Automation = { ...input, id: '11111111-1111-4111-8111-111111111111', revision: 1, nextAt: 1 };
const run: AutomationRun = { id: 'run', automationId: job.id, at: 1, status: 'started', sessionId: 'chat' };
/** The last call of a method: a write is followed by a refresh, so it is not always the last one. */
const sent = (api: FakeApi, method: string) => api.calls.filter((c) => c.method === method).at(-1);

it('applies a change that arrives before the first answer, and loads again on reconnect while away', async () => {
  const updated: AutomationState = { jobs: [job], runs: [] };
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
  resolve(blank);
  await flush();
  expect(store.getSnapshot().data).toEqual(updated);
  off();
  api.setState('offline');
  api.answer('automations.list', () => blank);
  api.setState('open');
  const again = automationStore(api);
  const stop = again.subscribe(() => {});
  await flush();
  expect(again.getSnapshot().data).toEqual(blank);
  stop();
});

it('loads a save, a run and a removal again when their change event never arrived', async () => {
  let state = blank;
  const api = new FakeApi()
    .answer('automations.list', () => state)
    .answer('automations.save', () => {
      state = { ...state, jobs: [job] };
      return job;
    })
    .answer('automations.run', () => {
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

  expect(await saveAutomation(api, input)).toEqual(job);
  expect(store.getSnapshot().data?.jobs).toEqual([job]);
  expect(api.callsOf('automations.list')).toBe(2);

  expect(await runAutomation(api, job)).toEqual(run);
  expect(store.getSnapshot().data?.runs).toEqual([run]);
  expect(api.callsOf('automations.list')).toBe(3);

  expect(await removeAutomation(api, job)).toBe(true);
  expect(store.getSnapshot().data?.jobs).toEqual([]);
  expect(api.callsOf('automations.list')).toBe(4);
  off();
});

it('sends what the user asked for: the edited fields, the automation to change, run or remove', async () => {
  const api = new FakeApi()
    .answer('automations.list', () => blank)
    .answer('automations.save', () => job)
    .answer('automations.run', () => run)
    .answer('automations.remove', () => null);
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  await flush();

  await saveAutomation(api, input);
  expect(sent(api, 'automations.save')).toEqual({ method: 'automations.save', params: { input } });
  const renamed = { ...input, name: 'Renamed' };
  await saveAutomation(api, renamed, job);
  expect(sent(api, 'automations.save')).toEqual({
    method: 'automations.save',
    params: { input: renamed, existing: { id: job.id, revision: job.revision } },
  });

  await runAutomation(api, job);
  expect(sent(api, 'automations.run')).toEqual({
    method: 'automations.run',
    params: { id: job.id, revision: job.revision },
  });

  await removeAutomation(api, job);
  expect(sent(api, 'automations.remove')).toEqual({
    method: 'automations.remove',
    params: { id: job.id, revision: job.revision },
  });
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
    })
    .answer('automations.run', () => {
      state = { ...state, runs: [run] };
      api.emit('automations.changed', state);
      return run;
    })
    .answer('automations.remove', () => {
      state = { ...state, jobs: [] };
      api.emit('automations.changed', state);
      return null;
    });
  api.state = 'open';
  const store = automationStore(api);
  const off = store.subscribe(() => {});
  await flush();
  await saveAutomation(api, input);
  expect(store.getSnapshot().data?.jobs).toEqual([job]);
  await runAutomation(api, job);
  expect(store.getSnapshot().data?.runs).toEqual([run]);
  await removeAutomation(api, job);
  expect(store.getSnapshot().data?.jobs).toEqual([]);
  expect(api.callsOf('automations.list')).toBe(1);
  off();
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
  const edited = { ...input, prompt: 'Triage and label' };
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
  expect(await answerProposal(api, proposal, edited)).toEqual({ job });
  expect(sent(api, 'automations.respond')).toEqual({
    method: 'automations.respond',
    params: { id: proposal.id, input: edited },
  });
  expect(drafts.getSnapshot().data).toEqual([]);
  expect(store.getSnapshot().data?.jobs).toEqual([job]);
  for (const stop of off) stop();
});

it('drops a dismissed draft without adding an automation', async () => {
  const proposal: AutomationProposal = { id: job.id, sessionId: 'chat', input };
  let pending: AutomationProposal[] = [proposal];
  const api = new FakeApi()
    .answer('automations.list', () => blank)
    .answer('automations.proposals', () => pending)
    .answer('automations.respond', () => {
      pending = [];
      return null;
    });
  api.state = 'open';
  const drafts = automationProposalsStore(api);
  const store = automationStore(api);
  const off = [drafts.subscribe(() => {}), store.subscribe(() => {})];
  await flush();
  expect(await answerProposal(api, proposal)).toEqual({ job: null });
  expect(sent(api, 'automations.respond')).toEqual({
    method: 'automations.respond',
    params: { id: proposal.id },
  });
  expect(drafts.getSnapshot().data).toEqual([]);
  expect(store.getSnapshot().data?.jobs).toEqual([]);
  expect(api.callsOf('automations.list')).toBe(1);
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
