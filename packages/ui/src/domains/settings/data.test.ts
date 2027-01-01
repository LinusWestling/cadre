import { DEFAULT_PROMPTS, type PromptProposal, type Settings } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { lastPickFor, rememberMode, rememberPick } from '../agents/picks.ts';
import { createBackendEdits, promptProposalsStore, settingsStore, writeSettings } from './data.ts';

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

afterEach(() => vi.unstubAllGlobals());

it('clears only affected remembered modes after acknowledged explicit default edits', async () => {
  const disk = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  });
  const settings = { defaultMode: 'yolo', perProviderMode: { claude: 'plan' }, backends: {} } as Settings;
  const api = new FakeApi().answer('settings.set', () => {
    throw new Error('write refused');
  });
  const store = settingsStore(api);
  api.setState('open');
  store.set(settings);
  rememberPick('codex', 'preferred', 'high');
  rememberMode('codex', 'yolo');
  rememberMode('claude', 'yolo');

  await expect(writeSettings(api, { patch: { defaultMode: 'ask' } })).rejects.toThrow('write refused');
  expect(lastPickFor('codex').mode).toBe('yolo');
  const global = { ...settings, defaultMode: 'ask' as const };
  api.answer('settings.set', () => global);
  store.set(await writeSettings(api, { patch: { defaultMode: 'ask' } }));
  expect(lastPickFor('codex')).toEqual({
    model: 'preferred',
    effort: 'high',
    efforts: { preferred: 'high' },
  });
  expect(lastPickFor('claude').mode).toBe('yolo');

  const overridden = {
    ...global,
    backends: { 'codex-acp': { enabled: true, defaultMode: 'plan' as const } },
  };
  rememberMode('codex', 'yolo');
  api.answer('settings.set', () => overridden);
  store.set(await writeSettings(api, { patch: { backends: overridden.backends } }, 'codex-acp'));
  expect(lastPickFor('codex').mode).toBeUndefined();
  expect(lastPickFor('claude').mode).toBe('yolo');

  api.answer('settings.set', () => ({ ...overridden, perProviderMode: {} }));
  await writeSettings(api, { patch: { perProviderMode: { claude: null } } });
  expect(lastPickFor('claude').mode).toBeUndefined();
});

it('keeps a failed settings read visible until Retry succeeds', async () => {
  const api = new FakeApi().answer('settings.get', () => {
    throw new Error('Read failed');
  });
  const store = settingsStore(api);
  const stop = store.subscribe(() => {});
  api.setState('open');
  await flush();
  expect(store.getSnapshot().error?.message).toBe('Read failed');
  api.answer('settings.get', () => ({ defaultMode: 'ask' }) as Settings);
  await store.reload();
  expect(store.getSnapshot()).toMatchObject({ data: { defaultMode: 'ask' }, error: undefined });
  stop();
});
