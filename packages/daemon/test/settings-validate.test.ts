import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PROMPTS, HUB_LIMITS, PROMPT_TEXT_MAX } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SettingsStore } from '../src/modules/settings/store.ts';
import { applyPatch } from '../src/modules/settings/validate.ts';
import { type Harness, makeHarness } from './skills-harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await makeHarness();
});
afterEach(() => h.cleanup());

const set = (patch: Record<string, unknown>) => {
  const current = h.ctx.settings.get().prompts;
  const expectedPrompts = patch.prompts
    ? Object.fromEntries(
        Object.entries(current).filter(([key]) => Object.hasOwn(patch.prompts as object, key)),
      )
    : undefined;
  return h.call('settings.set', { patch, expectedPrompts });
};
const bad = async (patch: Record<string, unknown>, mention: string) => {
  const before = h.ctx.settings.get();
  const r = await set(patch);
  expect(r).toMatchObject({ ok: false, error: { code: 'bad_request' } });
  if (!r.ok) expect(r.error.message).toContain(mention);
  expect(h.ctx.settings.get()).toEqual(before);
};

describe('settings.set validation', () => {
  it('loads settings saved with the removed GitHub import interval', async () => {
    await writeFile(
      path.join(h.dataDir, 'settings.json'),
      JSON.stringify({ theme: 'dark', githubPollMinutes: 45 }),
    );
    const store = new SettingsStore(h.dataDir);
    expect(await store.load()).toMatchObject({ theme: 'dark', idleSleepMin: DEFAULT_SETTINGS.idleSleepMin });
    expect(await store.patch({ usageWarnPct: 75 })).toMatchObject({ theme: 'dark', usageWarnPct: 75 });
    expect(await new SettingsStore(h.dataDir).load()).toMatchObject({ theme: 'dark', usageWarnPct: 75 });
  });
  it('starts from the defaults', async () => {
    expect(await h.rpc('settings.get')).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps unanswered analytics sharing separate from both saved choices', async () => {
    expect(await h.rpc('settings.get')).not.toHaveProperty('shareAnalytics');
    await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ onboarded: true }));
    const store = new SettingsStore(h.dataDir);
    expect(await store.load()).not.toHaveProperty('shareAnalytics');
    await store.patch({ usageWarnPct: 75 });
    expect(await new SettingsStore(h.dataDir).load()).not.toHaveProperty('shareAnalytics');
    await bad({ shareAnalytics: 'yes' }, 'shareAnalytics');
    for (const shareAnalytics of [true, false]) {
      expect(await h.rpc('settings.set', { patch: { shareAnalytics } })).toMatchObject({ shareAnalytics });
      const restarted = new SettingsStore(h.dataDir);
      expect(await restarted.load()).toMatchObject({ shareAnalytics });
      await restarted.patch({ usageWarnPct: 80 });
      expect(await new SettingsStore(h.dataDir).load()).toMatchObject({ shareAnalytics });
    }
  });

  it('moves saved notification defaults to Norrbits and preserves custom relays', async () => {
    const current = 'https://relay.cadre.norrbits.com';
    expect(h.ctx.settings.get().remote.pushRelayUrl).toBe(current);
    const custom = 'https://notifications.example.com';
    for (const [pushRelayUrl, expected] of [
      ['https://cadre-push-relay.taskie-backend.workers.dev', current],
      [custom, custom],
    ]) {
      const remote = { provider: 'tailscale', pushRelayUrl };
      await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ remote }));
      const settings = await new SettingsStore(h.dataDir).load();
      expect(settings.remote).toEqual({ ...remote, pushRelayUrl: expected });
    }
  });

  it('defaults to interrupt for existing settings and rejects unknown send modes', async () => {
    await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ theme: 'dark' }));
    expect(await new SettingsStore(h.dataDir).load()).toMatchObject({
      theme: 'dark',
      whileWorking: 'interrupt',
    });
    await bad({ whileWorking: 'stop' }, 'whileWorking');
  });

  it('accepts valid values for every key and persists them', async () => {
    const patch = {
      prompts: { ...DEFAULT_PROMPTS, taskOffer: { enabled: false, text: 'Offer once.' } },
      theme: 'dark',
      whileWorking: 'queue',
      onboarded: true,
      shareAnalytics: true,
      checklist: { dismissed: false, reviewed: true, previewed: false },
      defaultMode: 'plan',
      perProviderMode: { claude: 'ask', kimi: 'yolo' },
      defaultProvider: 'codex',
      defaultModels: { codex: 'gpt-5' },
      defaultEfforts: { claude: 'xhigh', codex: 'high' },
      backends: {
        'codex-acp': { enabled: true, command: '/usr/local/bin/codex-acp --x', defaultMode: 'plan' },
      },
      usageWarnPct: 75,
      usageWarn: false,
      idleSleepMin: 60,
      memoryLimitMb: 4096,
      memoryStopMb: 8192,
      autoResumeParents: false,
      providerConcurrency: { codex: 3 },
      hub: {
        maxDepth: 1,
        maxRunningChildren: 2,
        maxRunningTotal: 5,
        maxActive: 6,
        autoArchive: false,
        kimiAgentApproval: false,
      },
      worktreeRoot: '/Users/me/worktrees',
      remote: { ...DEFAULT_SETTINGS.remote, provider: 'tailscale', hostname: 'studio.tailnet.ts.net' },
    };
    const r = await set(patch);
    expect(r).toMatchObject({ ok: true });
    expect(h.ctx.settings.get()).toEqual(patch);
    expect(JSON.parse(await readFile(path.join(h.dataDir, 'settings.json'), 'utf8'))).toEqual(patch);
    expect(h.events.filter((e) => e.topic === 'settings.changed')).toHaveLength(1);
  });

  it('accepts sibling and Windows absolute worktree roots', async () => {
    expect((await set({ worktreeRoot: 'C:\\work\\trees' })).ok).toBe(true);
    expect((await set({ worktreeRoot: 'sibling' })).ok).toBe(true);
  });

  it.each([
    ['prompts', { prompts: { other: { text: 'Offer', enabled: true } } }],
    ['prompts', { prompts: { taskCommand: { text: 'Offer', enabled: true } } }],
    ['prompts', { prompts: { taskOffer: { text: ' ', enabled: false } } }],
    ['prompts', { prompts: { modelFit: { text: 'a\0b', enabled: true } } }],
    ['prompts', { prompts: { taskOffer: { text: 'x'.repeat(PROMPT_TEXT_MAX + 1), enabled: true } } }],
    ['theme', { theme: 'blue' }],
    ['onboarded', { onboarded: 'yes' }],
    ['defaultMode', { defaultMode: 'auto' }],
    ['perProviderMode', { perProviderMode: { claude: 'sudo' } }],
    ['perProviderMode', { perProviderMode: { openai: 'ask' } }],
    ['defaultProvider', { defaultProvider: 'openai' }],
    ['defaultModels', { defaultModels: { codex: '' } }],
    ['defaultEfforts', { defaultEfforts: { codex: '' } }],
    ['defaultEfforts', { defaultEfforts: { codex: 'high; rm' } }],
    ['defaultEfforts', { defaultEfforts: { openai: 'high' } }],
    ['defaultEfforts', { defaultEfforts: { claude: 3 } }],
    ['backends', { backends: { 'made-up': { enabled: true } } }],
    ['backends', { backends: { 'claude-acp': { enabled: 'yes' } } }],
    ['backends', { backends: { 'claude-acp': { command: 'x' } } }],
    ['backends', { backends: { 'claude-acp': { enabled: true, command: 'a\nb' } } }],
    ['backends', { backends: { 'claude-acp': { enabled: true, command: 'a\0b' } } }],
    ['backends', { backends: { 'claude-acp': { enabled: true, command: 'x'.repeat(4097) } } }],
    ['backends', { backends: { 'claude-acp': { enabled: true, defaultMode: 'nope' } } }],
    ['backends', { backends: { 'claude-acp': { enabled: true, extra: 1 } } }],
    ['usageWarnPct', { usageWarnPct: 49 }],
    ['usageWarnPct', { usageWarnPct: 101 }],
    ['usageWarnPct', { usageWarnPct: 80.5 }],
    ['usageWarn', { usageWarn: 1 }],
    ['hub', { hub: { maxDepth: 0 } }],
    ['hub', { hub: { maxDepth: HUB_LIMITS.maxDepth + 1 } }],
    ['hub', { hub: { maxRunningChildren: HUB_LIMITS.maxRunningChildren + 1 } }],
    ['hub', { hub: { maxRunningTotal: HUB_LIMITS.maxRunningTotal + 1 } }],
    ['hub', { hub: { autoArchive: 'yes' } }],
    ['hub', { hub: { maxRunningChildren: 0 } }],
    ['hub', { hub: { maxRunningChildren: null } }],
    ['worktreeRoot', { worktreeRoot: 'relative/path' }],
    ['worktreeRoot', { worktreeRoot: '' }],
    ['remote', { remote: { provider: 'ngrok' } }],
    ['remote', { remote: { hostname: 'x'.repeat(254) } }],
    ['remote', { remote: { hostname: 5 } }],
  ])('rejects an invalid %s', async (key, patch) => {
    await bad(patch, key);
  });

  it('rejects unknown top-level keys instead of dropping them', async () => {
    await bad({ theme: 'dark', surprise: 1 }, 'surprise');
    await bad({ constructor: 1 }, 'constructor');
    expect(h.ctx.settings.get().theme).toBe('dark'); // nothing applied
  });

  it('is atomic: one invalid key rejects the whole patch', async () => {
    await bad({ theme: 'dark', usageWarnPct: 1 }, 'usageWarnPct');
    expect(h.ctx.settings.get().theme).toBe('dark');
  });

  it('is desktop-only', async () => {
    const r = await h.call('settings.set', { patch: { theme: 'dark' } }, 'device');
    expect(r).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});

describe('settings patch semantics', () => {
  it('edits, disables and restores one prompt without changing the others', async () => {
    const modelFit = { text: 'Recommend only a local model.', enabled: false };
    const taskOffer = { text: 'Offer to track long tasks.', enabled: true };
    await Promise.all([set({ prompts: { modelFit } }), set({ prompts: { taskOffer } })]);
    expect((await new SettingsStore(h.dataDir).load()).prompts).toEqual({
      ...DEFAULT_PROMPTS,
      modelFit,
      taskOffer,
    });
    await set({ prompts: { modelFit: DEFAULT_PROMPTS.modelFit } });
    expect(h.ctx.settings.get().prompts).toEqual({ ...DEFAULT_PROMPTS, taskOffer });
  });

  it('top-level keys replace', async () => {
    await set({ defaultMode: 'ask' });
    await set({ defaultMode: 'yolo' });
    expect(h.ctx.settings.get().defaultMode).toBe('yolo');
  });

  it('deep-merges backends one level, an entry is replaced as a whole', async () => {
    await set({ backends: { 'claude-acp': { enabled: true, command: 'a' } } });
    await set({ backends: { 'kimi-acp': { enabled: false } } });
    expect(h.ctx.settings.get().backends).toEqual({
      'claude-acp': { enabled: true, command: 'a' },
      'kimi-acp': { enabled: false },
    });
    await set({ backends: { 'claude-acp': { enabled: false } } });
    expect(h.ctx.settings.get().backends['claude-acp']).toEqual({ enabled: false });
  });

  it('null deletes a backend or provider mode entry', async () => {
    await set({ backends: { 'claude-acp': { enabled: true }, 'kimi-acp': { enabled: true } } });
    await set({ perProviderMode: { claude: 'ask', codex: 'plan' } });
    await set({ backends: { 'claude-acp': null }, perProviderMode: { codex: null } });
    expect(h.ctx.settings.get().backends).toEqual({ 'kimi-acp': { enabled: true } });
    expect(h.ctx.settings.get().perProviderMode).toEqual({ claude: 'ask' });
    await set({ backends: { 'claude-acp': null } }); // deleting something absent is fine
  });

  it('merges hub and remote one level', async () => {
    await set({ hub: { maxDepth: 1 } });
    expect(h.ctx.settings.get().hub).toEqual({
      maxDepth: 1,
      maxRunningChildren: HUB_LIMITS.maxRunningChildren,
      maxRunningTotal: HUB_LIMITS.maxRunningTotal,
      maxActive: DEFAULT_SETTINGS.hub.maxActive,
      autoArchive: true,
      kimiAgentApproval: false,
    });
    await set({ remote: { provider: 'cloudflare' } });
    await set({ remote: { hostname: 'h.example.com' } });
    expect(h.ctx.settings.get().remote).toEqual({
      ...DEFAULT_SETTINGS.remote,
      provider: 'cloudflare',
      hostname: 'h.example.com',
    });
    await set({ remote: { hostname: null } });
    expect(h.ctx.settings.get().remote).toEqual({ ...DEFAULT_SETTINGS.remote, provider: 'cloudflare' });
    await set({ remote: { pushRelayUrl: 'https://cadre-push.example.com' } });
    expect(h.ctx.settings.get().remote.pushRelayUrl).toBe('https://cadre-push.example.com');
    for (const pushRelayUrl of [
      'http://cadre-push.example.com',
      'https://user:pass@relay.example',
      'https://relay.example/path',
      'invalid',
    ])
      await bad({ remote: { pushRelayUrl } }, 'remote');
    await set({ remote: { provider: null } });
    expect(h.ctx.settings.get().remote).toEqual({
      ...DEFAULT_SETTINGS.remote,
      provider: null,
      pushRelayUrl: 'https://cadre-push.example.com',
    });
  });

  it('records Getting started steps one at a time and rejects anything else in it', async () => {
    await set({ checklist: { reviewed: true } });
    await set({ checklist: { dismissed: true } });
    expect(h.ctx.settings.get().checklist).toEqual({ dismissed: true, reviewed: true, previewed: false });
    await bad({ checklist: { done: true } }, 'checklist');
  });

  it('an empty patch is a harmless no-op that still answers', async () => {
    expect(await h.rpc('settings.set', { patch: {} })).toEqual(DEFAULT_SETTINGS);
  });

  it('serialises concurrent patches and keeps them all', async () => {
    await Promise.all([
      set({ theme: 'dark' }),
      set({ onboarded: true }),
      set({ backends: { 'claude-acp': { enabled: true } } }),
      set({ backends: { 'kimi-acp': { enabled: true } } }),
    ]);
    const s = h.ctx.settings.get();
    expect(s).toMatchObject({ theme: 'dark', onboarded: true });
    expect(Object.keys(s.backends).sort()).toEqual(['claude-acp', 'kimi-acp']);
    const files = await readdir(h.dataDir);
    expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('survives a restart', async () => {
    await set({ theme: 'light', hub: { maxDepth: 1 } });
    const again = new SettingsStore(h.dataDir);
    await again.load();
    expect(again.get()).toMatchObject({ theme: 'light', hub: { maxDepth: 1 } });
  });
});

describe('settings.json recovery', () => {
  it('migrates the built-in footer prompt to the in-chat offer', async () => {
    const taskOffer = {
      enabled: true,
      text: 'For substantial work, call get_task before starting. If there is no task, briefly offer to create one with /task at the end of your reply, even when other parents are active. If a task exists and other parents are active, suggest /task only to merge related new scope. If a task exists and you are the only active parent, offer to continue, update with /task or remove tracking with /task delete. Skip quick questions and work unrelated to an existing task. Do not interrupt work or change scope without consent.',
    };
    await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ prompts: { taskOffer } }));
    expect((await new SettingsStore(h.dataDir).load()).prompts.taskOffer.text).toContain('offer_task');
  });

  it('updates the old built-in task offer without enabling it', async () => {
    const taskOffer = {
      enabled: false,
      text: "For substantial work only, check get_task. If none exists, briefly offer to track this work at the end of your reply. If you're the only active parent and a task exists, offer to continue, update or remove tracking. With other active parents, suggest merging only related new scope. Mention /task to create or update and /task delete to remove tracking. Don't interrupt work or change scope without consent. Skip quick questions and unrelated work.",
    };
    await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ prompts: { taskOffer } }));
    expect((await new SettingsStore(h.dataDir).load()).prompts.taskOffer).toEqual({
      ...DEFAULT_PROMPTS.taskOffer,
      enabled: false,
    });
  });

  it('loads settings that still hold the prompts for tracking a task, and keeps the rest', async () => {
    const modelFit = { text: 'Compare once.', enabled: false };
    const old = { text: 'Record progress.', enabled: true };
    const prompts = { modelFit, taskCommand: old, taskProgress: old };
    await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ prompts }));
    expect((await new SettingsStore(h.dataDir).load()).prompts).toEqual({ ...DEFAULT_PROMPTS, modelFit });
  });

  it('uses enabled defaults for missing or damaged prompts and preserves valid entries', async () => {
    const taskOffer = { enabled: false, text: 'Keep my wording.' };
    const prompts = { taskOffer, modelFit: { text: 'invalid' }, unknown: true };
    await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ prompts }));
    expect((await new SettingsStore(h.dataDir).load()).prompts).toEqual({ ...DEFAULT_PROMPTS, taskOffer });
    expect(Object.values(DEFAULT_PROMPTS).every((p) => p.enabled && p.text.trim().length > 0)).toBe(true);
  });

  it('defaults new settings to dark and retains System for older settings', async () => {
    const store = new SettingsStore(h.dataDir);
    expect((await store.load()).theme).toBe('dark');
    const file = path.join(h.dataDir, 'settings.json');
    await writeFile(file, JSON.stringify({ onboarded: true }));
    expect((await store.load()).theme).toBe('system');
    await writeFile(file, JSON.stringify({ onboarded: true, theme: 'system' }));
    expect((await store.load()).theme).toBe('system');
  });

  it('backs up a corrupt file and starts from defaults without throwing', async () => {
    const file = path.join(h.dataDir, 'settings.json');
    await writeFile(file, '{ "theme": "dark", ');
    const store = new SettingsStore(h.dataDir);
    expect(await store.load()).toEqual(DEFAULT_SETTINGS);
    const files = await readdir(h.dataDir);
    const backup = files.find((f) => f.startsWith('settings.json.bad-'));
    expect(backup).toBeDefined();
    expect(await readFile(path.join(h.dataDir, backup as string), 'utf8')).toBe('{ "theme": "dark", ');
    expect(files).not.toContain('settings.json');
    // the store works afterwards
    await store.patch({ theme: 'dark' });
    expect((await readdir(h.dataDir)).includes('settings.json')).toBe(true);
  });

  it('treats a non-object file as corrupt', async () => {
    await writeFile(path.join(h.dataDir, 'settings.json'), '[1,2]');
    const store = new SettingsStore(h.dataDir);
    expect(await store.load()).toEqual(DEFAULT_SETTINGS);
    expect((await readdir(h.dataDir)).some((f) => f.startsWith('settings.json.bad-'))).toBe(true);
  });

  it('keeps valid keys, defaults invalid ones and completes partial nested values', async () => {
    await writeFile(
      path.join(h.dataDir, 'settings.json'),
      JSON.stringify({
        theme: 'dark',
        usageWarnPct: 5,
        hub: { maxDepth: 1 },
        extra: true,
        backends: { x: {} },
      }),
    );
    const store = new SettingsStore(h.dataDir);
    const s = await store.load();
    expect(s.theme).toBe('dark');
    expect(s.usageWarnPct).toBe(DEFAULT_SETTINGS.usageWarnPct);
    expect(s.hub).toEqual({ ...DEFAULT_SETTINGS.hub, maxDepth: 1 });
    expect(s.backends).toEqual({});
    expect('extra' in s).toBe(false);
  });

  it('a file from before the tree limit moves the old default of 4 children up; a user pick stays', async () => {
    const load = async (hub: object) => {
      await writeFile(path.join(h.dataDir, 'settings.json'), JSON.stringify({ hub }));
      return (await new SettingsStore(h.dataDir).load()).hub;
    };
    expect(await load({ maxDepth: 2, maxRunningChildren: 4 })).toEqual(DEFAULT_SETTINGS.hub);
    expect((await load({ maxDepth: 2, maxRunningChildren: 3 })).maxRunningChildren).toBe(3);
    expect((await load({ maxDepth: 2, maxRunningChildren: 4, maxRunningTotal: 8 })).maxRunningChildren).toBe(
      4,
    );
  });
});

describe('Let agents approve Kimi (D39)', () => {
  it('starts off, and once switched on stays on across restarts until switched off', async () => {
    const { mkdtemp } = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const { SettingsStore } = await import('../src/modules/settings/store.ts');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kimi-optin-'));
    const first = new SettingsStore(dir);
    await first.load();
    expect(first.get().hub.kimiAgentApproval).toBe(false);
    await first.patch({ hub: { kimiAgentApproval: true } });
    const restarted = new SettingsStore(dir);
    await restarted.load();
    expect(restarted.get().hub.kimiAgentApproval).toBe(true);
    await restarted.patch({ hub: { kimiAgentApproval: false } });
    const again = new SettingsStore(dir);
    await again.load();
    expect(again.get().hub.kimiAgentApproval).toBe(false);
  });
});

describe('Settings concurrency and harness defaults', () => {
  it('validates provider caps independently, supports removal, and accepts six children per parent', () => {
    const before = applyPatch(DEFAULT_SETTINGS, { providerConcurrency: { claude: 2, codex: 3 } });
    const next = applyPatch(before, {
      providerConcurrency: { codex: null, gemini: 5 },
      hub: { maxActive: 6, maxRunningChildren: 6 },
    });
    expect(next.providerConcurrency).toEqual({ claude: 2, gemini: 5 });
    expect(next.hub).toMatchObject({ maxActive: 6, maxRunningChildren: 6 });
    expect(() => applyPatch(before, { providerConcurrency: { codex: 1.5 } })).toThrow(/codex/);
    expect(() => applyPatch(before, { providerConcurrency: { other: 2 } })).toThrow(/other/);
    expect(() => applyPatch(before, { hub: { maxActive: 0 } })).toThrow(/maxActive/);
  });

  it('persists and validates the Cloudflare Access email', async () => {
    const remote = {
      ...DEFAULT_SETTINGS.remote,
      provider: 'cloudflare',
      hostname: 'cadre.example.org',
      accessEmail: 'owner@example.org',
    };
    await h.ctx.settings.patch({ remote });
    expect((await new SettingsStore(h.dataDir).load()).remote).toEqual(remote);
    await expect(h.ctx.settings.patch({ remote: { accessEmail: 'bad email' } })).rejects.toThrow(
      /accessEmail/,
    );
  });

  it('retains explicit harness defaults when loading a legacy provider default', async () => {
    const { dataDir } = h;
    await writeFile(
      path.join(dataDir, 'settings.json'),
      JSON.stringify({
        defaultModels: { claude: 'legacy' },
        defaultEfforts: { claude: 'high' },
        backends: { 'claude-native': { enabled: false, defaultModel: 'explicit' } },
      }),
    );
    expect((await new SettingsStore(dataDir).load()).backends).toMatchObject({
      'claude-native': { enabled: false, defaultModel: 'explicit', defaultEffort: 'high' },
    });
  });
});
