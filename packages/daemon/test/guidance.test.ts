import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_PROMPTS, STARTER_TOUR } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { promptGuidance as guidance } from '../src/modules/sessions/guidance.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SessionStore } from '../src/modules/sessions/store.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const promptGuidance = (...args: Parameters<typeof guidance>) => guidance(...args).prefix;

it('offers a card only on eligible opening turns', () => {
  const p = DEFAULT_PROMPTS;
  expect(guidance('Build search', p, true, false, false)).toMatchObject({
    canOffer: true,
    prefix: expect.stringContaining('offer_task'),
  });
  for (const text of ['/task build', 'build /task', '/clear', STARTER_TOUR])
    expect(guidance(text, p, true, false, false).canOffer).toBe(false);
  expect(guidance('Continue', p, false, false, false).canOffer).toBe(false);
  expect(guidance('Build search', p, true, true, false).canOffer).toBe(false);
  expect(guidance('Build search', p, true, undefined, false).canOffer).toBe(false);
  expect(
    guidance('Build search', { ...p, taskOffer: { ...p.taskOffer, enabled: false } }, true, false, false)
      .canOffer,
  ).toBe(false);
});

it('recognizes explicit commands and keeps optional prompts independent', () => {
  const p = DEFAULT_PROMPTS;
  for (const text of ['/task', '/task add evidence', 'build it /task'])
    expect(promptGuidance(text, p, true, false, false)).toContain(p.taskCommand.text);
  for (const text of ['read /task/log', 'explain `/task`', '/clear', STARTER_TOUR])
    expect(promptGuidance(text, p, false, false, false)).toBe('');
  expect(promptGuidance(STARTER_TOUR, p, true, true, false)).toBe('');
  expect(
    promptGuidance('build', { ...p, modelFit: { enabled: false, text: 'OMITTED CHECK' } }, true, false, true),
  ).toContain(p.taskOffer.text);
  expect(
    promptGuidance(
      'build',
      { ...p, taskOffer: { enabled: false, text: 'OMITTED CHECK' } },
      true,
      false,
      true,
    ),
  ).not.toContain('OMITTED CHECK');
  expect(promptGuidance('build', p, false, true, false)).toContain(p.taskProgress.text);
});

it('distinguishes an empty repository task from a possible merge with other parents active', () => {
  const fresh = promptGuidance('Build search', DEFAULT_PROMPTS, true, false, true);
  expect(fresh).toContain('Other parent sessions are active.');
  expect(fresh).toContain('No repository task is currently tracked.');
  expect(fresh).toContain(DEFAULT_PROMPTS.taskOffer.text);
  const existing = promptGuidance('Build search', DEFAULT_PROMPTS, true, true, true);
  expect(existing).toContain('A repository task is currently tracked.');
  expect(existing).not.toContain('No repository task');
  expect(existing).toContain(DEFAULT_PROMPTS.taskProgress.text);
});

it('skips the offer when the task file cannot be read', () => {
  const advice = promptGuidance('Build search', DEFAULT_PROMPTS, true, undefined, true);
  expect(advice).toContain('Repository tasks are unavailable.');
  expect(advice).not.toContain(DEFAULT_PROMPTS.taskOffer.text);
  expect(advice).not.toContain('No repository task');
});

it('guides both first send paths once, merges progress, rejects stale or unauthorized removal', async () => {
  const { ctx, bus, dataDir, settings, router } = await testContext();
  await ctx.plan.setAccess({ revision: 0, repoId: 'r', board: 'admin', todos: 'none', notes: 'none' });
  const reg = new LiveSessionRegistry({
    plan: ctx.plan,
    dataDir,
    bus,
    settings,
    log: ctx.log,
    env: () => ({}),
  });
  await reg.load();
  const fake = fakeBackend();
  reg.registerBackend(fake.backend);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
  try {
    const a = await reg.create({ ...req, prompt: 'Build search' });
    await eventually(() => fake.lives[0]?.prompts.length);
    expect(fake.lives[0]?.prompts[0]?.text).toContain(DEFAULT_PROMPTS.modelFit.text);
    expect(reg.items(a.id)[0]).toMatchObject({ text: 'Build search' });
    const offer = { revision: 0, title: 'Search', criteria: ['Filter results'] };
    const ask = (id: string) => hub.service.callTool(id, 'offer_task', offer);
    const state = reg.get(a.id)?.state;
    expect(await ask(a.id)).toEqual({ shown: true });
    expect(reg.get(a.id)).toMatchObject({ state, taskOffer: offer });
    expect(reg.getRepoTask(a.id)).toBeUndefined();
    await reg.setTaskOffer(a.id, undefined);
    expect(reg.get(a.id)?.taskOffer).toBeUndefined();
    expect(await ask(a.id)).toEqual({ shown: false });
    await reg.prompt(a.id, 'Continue', 'desktop');
    expect(fake.lives[0]?.prompts[1]?.text).toBe('Continue');
    await settings.patch({ prompts: { modelFit: { enabled: true, text: 'Compare alternatives once.' } } });
    const b = await reg.create(req);
    await reg.prompt(b.id, 'Add filters /task', 'device');
    await eventually(() => fake.lives[1]?.prompts.length);
    expect(fake.lives[1]?.prompts[0]?.text).toContain(DEFAULT_PROMPTS.taskCommand.text);
    expect(fake.lives[1]?.prompts[0]?.text).toContain('Compare alternatives once.');
    expect((await hub.service.callTool(b.id, 'app_guide', {})).guide).toContain('Compare alternatives once.');
    const edit = {
      revision: 0,
      title: 'Search',
      criteria: [{ text: 'Filter results', met: false, evidence: '' }],
      completed: false,
    };
    expect(await ask(b.id)).toEqual({ shown: false });
    const service = hub.service;
    const other = await reg.create({ ...req, prompt: 'Build filters' });
    await eventually(() => fake.lives[2]?.prompts.length);
    expect(await ask(other.id)).toEqual({ shown: true });
    await expect(service.callTool(b.id, 'update_task', edit)).rejects.toThrow(/pending/);
    await reg.setTask({ sessionId: b.id, ...edit });
    expect(reg.get(other.id)?.taskOffer).toBeUndefined();
    await expect(service.callTool(a.id, 'update_task', edit)).rejects.toThrow(/changed/);
    await expect(service.callTool(a.id, 'delete_task', { revision: 1 })).rejects.toThrow(/task delete/);
    await reg.prompt(a.id, 'Verify filters', 'device');
    expect(fake.lives[0]?.prompts.at(-1)?.text).toContain(DEFAULT_PROMPTS.taskProgress.text);
    await expect(
      service.callTool(a.id, 'update_task', { ...edit, revision: 1, completed: true }),
    ).rejects.toThrow(/Verify every/);
    await expect(
      service.callTool(a.id, 'update_task', {
        ...edit,
        revision: 1,
        criteria: [{ text: 'Filter results', met: true, evidence: '' }],
      }),
    ).rejects.toThrow(/evidence/);
    await reg.prompt(a.id, '/task delete', 'device');
    await service.callTool(b.id, 'update_task', {
      ...edit,
      revision: 1,
      criteria: [{ text: 'Sort', met: true, evidence: 'tested' }],
    });
    expect((await service.callTool(a.id, 'get_task', {})).task?.criteria).toHaveLength(2);
    await expect(service.callTool(a.id, 'delete_task', { revision: 2 })).rejects.toThrow(/task delete/);
    await reg.prompt(a.id, '/task delete', 'desktop');
    await eventually(() =>
      reg.items(a.id).some((i) => i.kind === 'user' && i.delivery === 'sent' && i.deleteTaskRevision === 2),
    );
    const sent = reg.items(a.id).find((i) => i.kind === 'user' && i.deleteTaskRevision === 2);
    expect(sent).toMatchObject({ deleteTaskRepoId: a.repoId });
    if (sent?.kind !== 'user') throw new Error('Missing confirmation');
    // Simulate a saved confirmation against the same revision in a different project.
    sent.deleteTaskRepoId = 'former-checkout';
    await expect(service.callTool(a.id, 'delete_task', { revision: 2 })).rejects.toThrow(/task delete/);
    sent.deleteTaskRepoId = a.repoId;
    expect(await service.callTool(a.id, 'delete_task', { revision: 2 })).toEqual({ task: null, revision: 3 });

    const first = { text: 'Run tests', met: true, evidence: 'Old test suite' };
    await reg.updateRepoTask(a.id, 3, {
      title: 'Preserved',
      completed: false,
      criteria: [first, { text: 'Run tests', met: false, evidence: '' }],
    });
    const progress = {
      ...edit,
      revision: 4,
      criteria: [{ text: 'Run tests', met: true, evidence: 'New suite' }],
      completed: true,
    };
    await expect(service.callTool(a.id, 'update_task', progress)).rejects.toThrow(/index/);
    const saved = await service.callTool(a.id, 'update_task', {
      ...progress,
      criteria: [{ ...progress.criteria[0], index: 1 }],
    });
    expect(saved.task?.criteria).toEqual([first, progress.criteria[0]]);
  } finally {
    hub.service.dispose();
    await reg.stopAll();
  }
});

it('proposes only added scope, keeps live evidence and serializes a decline against stale acceptance', async () => {
  const { ctx, bus, dataDir, settings, router } = await testContext();
  await ctx.plan.setAccess({ revision: 0, repoId: 'r', board: 'admin', todos: 'none', notes: 'none' });
  const reg = new LiveSessionRegistry({
    plan: ctx.plan,
    dataDir,
    bus,
    settings,
    log: ctx.log,
    env: () => ({}),
  });
  await reg.load();
  const fake = fakeBackend();
  reg.registerBackend(fake.backend);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  try {
    const { id } = await reg.create({ repoId: 'r', cwd: dataDir, provider: 'codex' });
    const first = { text: 'Filter', evidence: '', met: false };
    const edit = { title: 'Search', completed: false, criteria: [first] };
    await reg.updateRepoTask(id, 0, edit);
    const ask = (revision: number, criteria = ['Sort']) =>
      hub.service.callTool(id, 'offer_task', { title: edit.title, revision, criteria });
    await reg.prompt(id, '/task Could we also sort?', 'device');
    await eventually(() => fake.lives[0]?.prompts.length);
    expect(fake.lives[0]?.prompts.at(-1)?.text).toContain('offer_task');
    expect(await ask(0)).toEqual({ shown: false });
    expect(await ask(1, ['filter'])).toEqual({ shown: false });
    expect(await ask(1, ['Sort', 'sort'])).toEqual({ shown: false });
    const state = reg.get(id)?.state;
    expect(await ask(1)).toEqual({ shown: true });
    expect(reg.get(id)?.state).toBe(state);
    const offerId = reg.get(id)?.taskOffer?.id as string;
    const added = { ...first, text: 'Sort' };
    await expect(
      hub.service.callTool(id, 'update_task', { ...edit, revision: 1, criteria: [added] }),
    ).rejects.toThrow(/pending/);
    const verified = { ...first, met: true, evidence: 'tested' };
    await hub.service.callTool(id, 'update_task', { ...edit, revision: 1, criteria: [verified] });
    expect(reg.get(id)?.taskOffer).toMatchObject({ id: offerId, revision: 2 });
    const accept = { ...edit, revision: 2, criteria: [verified, added], sessionId: id, offerId };
    await expect(reg.setTask({ ...accept, revision: 1 })).rejects.toThrow(/changed/);
    const dismissed = reg.dismissTaskOffer(id, offerId);
    await expect(reg.setTask(accept)).rejects.toThrow(/no longer/);
    await dismissed;
    expect(reg.getRepoTask(id)?.criteria).toEqual([verified]);
    expect(await ask(2)).toEqual({ shown: false });
    await reg.prompt(id, 'What about sorting?', 'desktop');
    await eventually(() => fake.lives[0]?.prompts.length === 2);
    expect(await ask(2)).toEqual({ shown: true });
    await expect(reg.dismissTaskOffer(id, offerId)).rejects.toThrow(/no longer/);
    await expect(reg.setTask(accept)).rejects.toThrow(/no longer/);
    await reg.setTask({ ...accept, offerId: reg.get(id)?.taskOffer?.id });
    expect(reg.getRepoTask(id)?.criteria).toEqual([verified, added]);
    expect(reg.get(id)?.taskOffer).toBeUndefined();
    await reg.prompt(id, 'Could we export?', 'device');
    await eventually(() => fake.lives[0]?.prompts.length === 3);
    expect(await ask(3, ['Export'])).toEqual({ shown: true });
    await reg.prompt(id, '/task Add export', 'desktop');
    await eventually(() => fake.lives[0]?.prompts.length === 4);
    expect(reg.get(id)?.taskOffer).toBeUndefined();
    await hub.service.callTool(id, 'update_task', {
      ...edit,
      revision: 3,
      criteria: [{ ...first, text: 'Export' }],
    });
    expect(reg.getRepoTask(id)?.criteria).toHaveLength(3);
    await reg.prompt(id, '/task delete', 'desktop');
    await eventually(() => fake.lives[0]?.prompts.length === 5);
    expect(await ask(4, ['Import'])).toEqual({ shown: false });
  } finally {
    hub.service.dispose();
    await reg.stopAll();
  }
});

it('orders batched offers and updates, reserving only the proposed additions for the user', async () => {
  const { ctx, bus, dataDir, settings, router } = await testContext();
  await ctx.plan.setAccess({ revision: 0, repoId: 'r', board: 'admin', todos: 'none', notes: 'none' });
  const reg = new LiveSessionRegistry({
    plan: ctx.plan,
    dataDir,
    bus,
    settings,
    log: ctx.log,
    env: () => ({}),
  });
  await reg.load();
  const fake = fakeBackend();
  reg.registerBackend(fake.backend);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  try {
    const { id } = await reg.create({ repoId: 'r', cwd: dataDir, provider: 'codex' });
    const first = { text: 'Filter', evidence: 'tested', met: true };
    const edit = { title: 'Search', completed: false, criteria: [first] };
    await reg.updateRepoTask(id, 0, edit);
    await reg.prompt(id, 'Add sorting', 'desktop');
    await eventually(() => fake.lives[0]?.prompts.length);
    const offer = (revision: number, ...criteria: string[]) =>
      hub.service.callTool(id, 'offer_task', { title: edit.title, revision, criteria });
    const criterion = (text: string) => ({ text, met: false, evidence: '' });
    const add = (revision: number, ...texts: string[]) =>
      hub.service.callTool(id, 'update_task', { ...edit, revision, criteria: texts.map(criterion) });

    const [, late] = await Promise.all([expect(add(1, 'Sort')).rejects.toThrow(/pending/), offer(1, 'Sort')]);
    expect(late.shown).toBe(true);
    expect(reg.getRepoTask(id)).toMatchObject({ revision: 1, criteria: [first] });
    await reg.setTask({
      ...edit,
      sessionId: id,
      revision: 1,
      offerId: reg.get(id)?.taskOffer?.id,
      criteria: [first, criterion('Sort')],
    });
    expect(reg.get(id)?.taskOffer).toBeUndefined();

    await reg.prompt(id, 'Could we also export?', 'desktop');
    await eventually(() => fake.lives[0]?.prompts.length === 2);
    const [shown] = await Promise.all([
      offer(2, 'Export', 'Import'),
      expect(add(2, 'Page', '  EXPORT  ')).rejects.toThrow(/pending/),
    ]);
    expect(shown.shown).toBe(true);
    const pending = reg.get(id)?.taskOffer;
    expect(reg.getRepoTask(id)?.criteria).toEqual([first, criterion('Sort')]);

    await reg.prompt(id, 'Add pagination to the task', 'device');
    await eventually(() => fake.lives[0]?.prompts.length === 3);
    const updated = await add(2, 'Page');
    expect(updated.task?.criteria).toEqual([first, criterion('Sort'), criterion('Page')]);
    expect(reg.get(id)?.taskOffer).toEqual({ ...pending, revision: 3 });
    await expect(add(3, 'Import')).rejects.toThrow(/pending/);
    const other = await reg.create({ repoId: 'linked', taskRepoId: 'r', cwd: dataDir, provider: 'codex' });
    const child = await reg.create({
      repoId: 'linked',
      taskRepoId: 'r',
      cwd: dataDir,
      provider: 'codex',
      parentId: other.id,
      origin: 'hub',
    });
    for (const agent of [other, child]) {
      await expect(
        hub.service.callTool(agent.id, 'update_task', {
          ...edit,
          revision: 3,
          criteria: [criterion('Export')],
        }),
      ).rejects.toThrow(/pending/);
    }
    const accepted = [first, ...['Sort', 'Page', 'Export', 'Import'].map(criterion)];
    await reg.setTask({ ...edit, sessionId: id, revision: 3, offerId: pending?.id, criteria: accepted });
    expect(reg.get(id)?.taskOffer).toBeUndefined();
    expect(reg.getRepoTask(id)?.criteria).toEqual(accepted);

    // Once a write has entered the queue, a subsequent proposal must see its new revision.
    await reg.prompt(id, 'Could we pin results?', 'desktop');
    await eventually(() => fake.lives[0]?.prompts.length === 4);
    const [, stale] = await Promise.all([
      reg.setTask({ ...edit, sessionId: id, revision: 4, criteria: [...accepted, criterion('Pin')] }),
      offer(4, 'Pin'),
    ]);
    expect(stale.shown).toBe(false);
    expect(reg.get(id)?.taskOffer).toBeUndefined();
  } finally {
    hub.service.dispose();
    await reg.stopAll();
  }
});

it('keeps a pending offer when a queued /task command is cancelled before delivery', async () => {
  const { ctx, bus, dataDir, settings, router } = await testContext();
  await ctx.plan.setAccess({ revision: 0, repoId: 'r', board: 'admin', todos: 'none', notes: 'none' });
  const reg = new LiveSessionRegistry({
    plan: ctx.plan,
    dataDir,
    bus,
    settings,
    log: ctx.log,
    env: () => ({}),
  });
  await reg.load();
  const fake = fakeBackend();
  reg.registerBackend(fake.backend);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  try {
    const { id } = await reg.create({ repoId: 'r', cwd: dataDir, provider: 'codex', prompt: 'Build search' });
    const live = await eventually(() => fake.lives[0]);
    await eventually(() => reg.items(id).some((i) => i.kind === 'user' && i.delivery === 'sent'));
    const offer = { revision: 0, title: 'Search', criteria: ['Filter results'] };
    expect(await reg.setTaskOffer(id, offer)).toBe(true);
    const original = reg.get(id)?.taskOffer;
    live.reply = async () => {
      throw Object.assign(new Error('stopped'), { cancelled: true });
    };
    await reg.prompt(id, '/task Track filters', 'desktop');
    const card = await eventually(() =>
      reg.items(id).find((i) => i.kind === 'user' && i.delivery === 'not-sent'),
    );
    expect(reg.get(id)?.taskOffer).toEqual(original);
    live.reply = undefined;
    await reg.unsent(id, card.id, 'send');
    await eventually(() => !reg.get(id)?.taskOffer);
  } finally {
    hub.service.dispose();
    await reg.stopAll();
  }
});

it('keeps the first model check when the task command is off', () => {
  const p = { ...DEFAULT_PROMPTS, taskCommand: { enabled: false, text: 'disabled' } };
  expect(promptGuidance('/task build search', p, true, false, false)).toContain(p.modelFit.text);
  expect(promptGuidance('/task build search', p, true, false, false)).not.toContain('disabled');
});

it('frees first-turn guidance when a failed send is discarded', async () => {
  const { ctx, bus, dataDir, settings, router } = await testContext();
  await ctx.plan.setAccess({ revision: 0, repoId: 'r', board: 'admin', todos: 'none', notes: 'none' });
  const reg = new LiveSessionRegistry({
    plan: ctx.plan,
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

it('retains model guidance but never advertises tasks without Admin', () => {
  const p = DEFAULT_PROMPTS;
  for (const text of ['Build search', '/task add evidence']) {
    const result = guidance(text, p, true, true, true, false);
    expect(result).toMatchObject({ canOffer: false, canExtend: false, replacesOffer: false });
    expect(result.prefix).toContain(p.modelFit.text);
    for (const key of ['taskCommand', 'taskOffer', 'taskProgress'] as const)
      expect(result.prefix).not.toContain(p[key].text);
  }
});
