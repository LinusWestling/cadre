import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_PROMPTS, STARTER_TOUR } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { promptGuidance } from '../src/modules/sessions/guidance.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SessionStore } from '../src/modules/sessions/store.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const p = DEFAULT_PROMPTS;

it('guides the first message of a chat only, and never a command or the tour', () => {
  const both = promptGuidance('Build search', p, true, true);
  expect(both).toContain(p.modelFit.text);
  expect(both).toContain(p.taskOffer.text);
  expect(promptGuidance('Build search', p, false, true)).toBe('');
  for (const text of ['/clear', '/task build', STARTER_TOUR])
    expect(promptGuidance(text, p, true, true)).toBe('');
});

it('keeps the prompts independent', () => {
  const off = { enabled: false, text: 'OMITTED CHECK' };
  expect(promptGuidance('build', p, true, false)).not.toContain(p.taskOffer.text);
  const noFit = promptGuidance('build', { ...p, modelFit: off }, true, true);
  expect(noFit).toContain(p.taskOffer.text);
  expect(noFit).not.toContain('OMITTED');
  expect(promptGuidance('build', { ...p, taskOffer: off }, true, true)).not.toContain('OMITTED');
  expect(promptGuidance('build', { modelFit: off, taskOffer: off }, true, true)).toBe('');
});

it('frees first-turn guidance when a failed send is discarded', async () => {
  const { ctx, bus, dataDir, settings, router } = await testContext();
  const reg = new LiveSessionRegistry({
    dataDir,
    bus,
    settings,
    log: ctx.log,
    env: () => ({}),
  });
  await reg.load();
  const fake = fakeBackend(async () => {
    throw Object.assign(new Error('stopped'), { cancelled: true });
  });
  reg.registerBackend(fake.backend);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  try {
    const s = await reg.create({ repoId: 'repo', cwd: dataDir, provider: 'codex', prompt: 'Build search' });
    const card = await eventually(() =>
      reg.items(s.id).find((i) => i.kind === 'user' && i.delivery === 'not-sent'),
    );
    await reg.unsent(s.id, card.id, 'discard');
    await reg.prompt(s.id, 'Build gallery', 'device');
    expect(fake.lives[0]?.prompts.at(-1)?.text).toContain(DEFAULT_PROMPTS.modelFit.text);
  } finally {
    hub.service.dispose();
    await reg.stopAll();
  }
});

it('releases legacy discarded reservations on load without repeating a completed first turn', async () => {
  const { ctx, dataDir } = await testContext();
  const dir = join(dataDir, 'sessions');
  await mkdir(dir, { recursive: true });
  for (const id of ['empty', 'started']) {
    const items = [{ kind: 'user', id: 'abandoned', delivery: 'discarded' }];
    if (id === 'started') items.push({ kind: 'user', id: 'replacement', delivery: 'sent' });
    const summary = {
      id,
      origin: 'user',
      repoId: 'repo',
      worktreePath: dataDir,
      state: 'stopped',
      updatedAt: '2026-01-01',
    };
    await writeFile(join(dir, `${id}.json`), JSON.stringify({ summary, items, firstPrompt: 'abandoned' }));
  }
  const store = new SessionStore(dataDir, ctx.log);
  await store.load(() => {});
  expect(store.get('empty')?.firstPrompt).toBe(true);
  expect(store.get('started')?.firstPrompt).toBeUndefined();
});
