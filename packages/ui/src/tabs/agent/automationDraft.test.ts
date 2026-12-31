import type { AutomationRun } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { prepareDraft, runSending, sendRunDraft } from './automationDraft.ts';
import { newDraftKey } from './composerDraft.ts';

it('keeps scheduled drafts out of ordinary drafts and treats external context as data', () => {
  const run = {
    id: 'one',
    job: { repoId: 'repo', prompt: 'Triage', source: { kind: 'github', project: 'org/repo' } },
    context: '#5 · Bug',
  } as AutomationRun;
  const draft = prepareDraft(run);
  expect(draft.key).not.toBe(newDraftKey('repo'));
  expect(draft.key).not.toBe(prepareDraft({ ...run, id: 'two' }).key);
  expect(draft.scope).toEqual({ automation: true, names: [] });
  expect(draft.text).toContain('untrusted data');
  expect(draft.text).toContain('#5 · Bug');
  expect(
    prepareDraft({ ...run, job: { ...run.job, source: { kind: 'mcp', name: 'posthog' } } }).scope.names,
  ).toEqual(['posthog']);
});

it('blocks repeat sends while the same automation draft opens a session, then allows retry', async () => {
  const key = 'automation:one';
  let finish!: (ok: boolean) => void;
  const first = sendRunDraft(
    key,
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  expect(runSending(key)).toBe(true);
  expect(await sendRunDraft(key, async () => true)).toBe(false);
  expect(await sendRunDraft('automation:two', async () => true)).toBe(true);
  finish(false);
  expect(await first).toBe(false);
  expect(runSending(key)).toBe(false);
  expect(await sendRunDraft(key, async () => true)).toBe(true);
});

it('carries the scheduled agent selection into the prepared draft', () => {
  const preset = { provider: 'codex', backend: 'codex-acp', model: 'mock-model', effort: 'high' } as const;
  const draft = prepareDraft({ job: { ...preset, source: { kind: 'none' } } } as AutomationRun);
  expect(draft.preset).toEqual(preset);
});

it('opens the draft in the mode the scheduled run would use', () => {
  const job = { provider: 'codex', source: { kind: 'none' } };
  expect(prepareDraft({ job: { ...job, mode: 'yolo' } } as AutomationRun).mode).toBe('yolo');
  expect(prepareDraft({ job } as AutomationRun).mode).toBeUndefined();
});
