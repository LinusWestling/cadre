import { DEFAULT_PROMPTS, type PromptProposal, type Settings } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { createBackendEdits, promptProposalsStore, settingsStore } from './data.ts';

describe('settings store', () => {
  it('tracks pending revisions across a replacement, dismissal and reconnect without responding', async () => {
    const first: PromptProposal = {
      requestId: 'old',
      sessionId: 's1',
      provider: 'codex',
      title: 'Work',
      key: 'taskOffer',
      current: DEFAULT_PROMPTS.taskOffer,
      reason: 'Reduce noise.',
      text: 'Ask once.',
    };
    const next = { ...first, requestId: 'new', text: 'Ask only for long tasks.' };
    const api = new FakeApi().answer('settings.prompt.list', () => [first]);
    const store = promptProposalsStore(api);
    const unsubscribe = store.subscribe(() => {});
    api.setState('open');
    await flush();
    expect(store.getSnapshot().data).toEqual([first]);
    api.emit('settings.prompt.changed', [next]);
    expect(store.getSnapshot().data).toEqual([next]);
    api.emit('settings.prompt.changed', []);
    expect(store.getSnapshot().data).toEqual([]);
    api.setState('offline');
    api.answer('settings.prompt.list', () => [next]);
    api.setState('open');
    await flush();
    expect(store.getSnapshot().data).toEqual([next]);
    expect(api.callsOf('settings.prompt.respond')).toBe(0);
    unsubscribe();
  });

  it('loads settings.get and takes every settings.changed', async () => {
    const api = new FakeApi().answer('settings.get', () => ({ defaultMode: 'ask' }) as Settings);
    const store = settingsStore(api);
    store.subscribe(() => {});
    expect(store.getSnapshot().data).toBeUndefined();
    api.setState('open');
    await flush();
    expect(store.getSnapshot().data?.defaultMode).toBe('ask');
    api.emit('settings.changed', { defaultMode: 'yolo' } as Settings);
    expect(store.getSnapshot().data?.defaultMode).toBe('yolo');
  });
});

describe('backend edits', () => {
  it('builds each edit on what the one before it saved, so a waiting one cannot bring back an old value', async () => {
    let stored: { enabled: boolean; defaultModel?: string } = { enabled: true, defaultModel: 'a' };
    const release: Array<() => void> = [];
    const edit = createBackendEdits();
    const send = (change: Partial<typeof stored>) =>
      edit(
        'codex-acp',
        change,
        () => stored,
        async (b) => {
          await new Promise<void>((r) => release.push(r));
          stored = b['codex-acp'] as typeof stored;
        },
      );
    const all = [send({ enabled: false }), send({ defaultModel: 'b' }), send({ enabled: true })];
    for (let i = 0; i < 3; i++) {
      await flush();
      expect(release).toHaveLength(i + 1);
      release[i]!();
    }
    await Promise.all(all);
    expect(stored).toEqual({ enabled: true, defaultModel: 'b' });
  });

  it('goes on after a refused edit', async () => {
    const edit = createBackendEdits();
    const read = () => undefined;
    const refused = edit('codex-acp', {}, read, () => Promise.reject(new Error('no')));
    const next = edit('codex-acp', { enabled: false }, read, async () => {});
    await expect(refused).rejects.toThrow('no');
    await expect(next).resolves.toBeUndefined();
  });
});
