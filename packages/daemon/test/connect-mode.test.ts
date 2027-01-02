import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { setupAcp } from './support/acp.ts';
import { device, testContext } from './support/context.ts';

const phone = { ...device, connect: new AbortController().signal };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0)) await stop();
});

async function fixture(env: Record<string, string> = {}, existing?: string) {
  const { reg, settings, dataDir } = await setupAcp(env, existing);
  const { ctx, router, call } = await testContext();
  registerSessions(router, { ...ctx, sessions: reg }, { newWorktree: async () => '' });
  cleanup.push(async () => {
    await reg.stopAll();
    for (const stop of ctx.onStop) await stop();
  });
  const send = (sessionId: string, text = 'phone', caller: typeof device = phone) =>
    call('session.prompt', { sessionId, text }, caller);
  const card = (id: string) => reg.items(id).find((i) => i.kind === 'user' && i.text === 'phone');
  const idle = (id: string) => reg.waitFor(id, ['idle'], { timeoutMs: 3000 });
  return { reg, settings, dataDir, send, card, idle, cwd: ctx.config.dataDir };
}

const denied = { ok: false, error: { code: 'forbidden' } };
const elevate = { confirmYolo: true };

it.each(['queue', 'fallback'])('drops %s turns before the elevated mode reply', async (path) => {
  const { reg, settings, send, card, idle, cwd } = await fixture({
    FIXTURE_ELEVATION: 'hold',
    ...(path === 'fallback' ? { FIXTURE_STEERING: 'fallback' } : {}),
  });
  await settings.patch({ whileWorking: 'queue' });
  const { id } = await reg.create({ repoId: 'r', cwd, provider: 'codex', prompt: 'until-mode' });
  await reg.waitFor(id, ['running'], { timeoutMs: 3000 });
  expect(await send(id)).toMatchObject({ ok: true });
  expect(card(id)).toMatchObject({ delivery: 'queued' });
  const changing = reg.setMode(id, 'yolo', elevate);
  try {
    await idle(id);
    expect(reg.get(id)?.mode).toBe('accept-edits');
    await expect.poll(() => card(id)).toMatchObject({ delivery: 'not-sent' });
    expect(await send(id, 'fresh')).toMatchObject(denied);
    expect(reg.items(id).some((i) => i.kind === 'agent')).toBe(false);
  } finally {
    await writeFile(join(cwd, 'release-mode'), '');
    await changing;
  }
});

it.each(['queue', 'interrupt'] as const)(
  'blocks %s through overlapping mode changes',
  async (whileWorking) => {
    const { reg, settings, send, idle, cwd } = await fixture({
      FIXTURE_ELEVATION: 'hold',
      FIXTURE_STEERING: 'inject',
    });
    await settings.patch({ whileWorking });
    const { id } = await reg.create({ repoId: 'r', cwd, provider: 'codex', prompt: 'slow' });
    await reg.waitFor(id, ['running'], { timeoutMs: 3000 });
    const up = reg.setMode(id, 'yolo', elevate);
    const down = reg.setMode(id, 'accept-edits');
    try {
      expect(await send(id, 'before reply')).toMatchObject(denied);
      await expect.poll(() => reg.get(id)?.title, { timeout: 3000 }).toBe('applied');
      expect(await send(id)).toMatchObject(denied);
      expect(reg.get(id)?.state).toBe('running');
    } finally {
      await reg.cancel(id);
      await idle(id);
      await writeFile(join(cwd, 'release-mode'), '');
      await Promise.all([up, down]);
    }
    await idle(id);
    expect(reg.get(id)?.mode).toBe('accept-edits');
    expect(await send(id)).toMatchObject({ ok: true });
    await idle(id);
    expect(reg.items(id).at(-1)).toMatchObject({ text: 'Hello (workspace-write)' });
  },
);

it('does not trust the old mode after the CLI applies a change and fails to confirm it', async () => {
  const { reg, send, idle, cwd } = await fixture({ FIXTURE_ELEVATION: 'error' });
  const { id } = await reg.create({ repoId: 'r', cwd, provider: 'codex' });
  await idle(id);
  await expect(reg.setMode(id, 'yolo', elevate)).rejects.toThrow('lost confirmation');
  expect(await send(id)).toMatchObject(denied);
  await reg.setMode(id, 'accept-edits');
  expect(await send(id)).toMatchObject({ ok: true });
  await idle(id);
  expect(reg.items(id).at(-1)).toMatchObject({ text: 'Hello (workspace-write)' });
});

it('denies a CLI defaulting to YOLO behind an unsupported ask summary, preserving direct clients', async () => {
  const { reg, send, idle, cwd } = await fixture({ FIXTURE_MODES: 'yolo,plan' });
  const { id } = await reg.create({ repoId: 'r', cwd, provider: 'gemini', mode: 'ask' });
  await idle(id);
  expect(reg.get(id)?.mode).toBe('ask');
  expect(await send(id)).toMatchObject(denied);
  expect(await send(id, 'direct', device)).toMatchObject({ ok: true });
  await idle(id);
  expect(reg.items(id).at(-1)).toMatchObject({ text: 'Hello (yolo)' });
  await reg.setMode(id, 'plan');
  expect(await send(id)).toMatchObject({ ok: true });
  await idle(id);
  expect(reg.items(id).at(-1)).toMatchObject({ text: 'Hello (plan)' });
});

it.each(['agent-full-access', 'unrecognized'])(
  'denies mode drift to %s despite the safe summary',
  async (mode) => {
    const { reg, send, idle, cwd } = await fixture();
    const { id } = await reg.create({ repoId: 'r', cwd, provider: 'codex', prompt: `drift ${mode}` });
    await idle(id);
    expect(reg.get(id)?.mode).toBe('accept-edits');
    expect(await send(id)).toMatchObject(denied);
  },
);

it.each(['unsupported', 'missing', 'confirmed'])('requires fresh proof on resume (%s)', async (result) => {
  const first = await fixture();
  const { id } = await first.reg.create({ repoId: 'r', cwd: first.cwd, provider: 'codex' });
  await first.idle(id);
  await first.reg.stopAll();
  const { reg, send, card, idle } = await fixture(
    {
      ...(result === 'unsupported' ? { FIXTURE_MODES: 'agent-full-access,read-only' } : {}),
      ...(result === 'missing' ? { FIXTURE_LOAD_ONLY: '1' } : {}),
    },
    first.dataDir,
  );
  expect(await send(id)).toMatchObject({ ok: true });
  expect(card(id)).toMatchObject({ delivery: result === 'confirmed' ? 'sent' : 'not-sent' });
  await idle(id);
  expect(reg.items(id).some((i) => i.kind === 'agent')).toBe(result === 'confirmed');
});

it('cancels a Connect prompt waiting for startup even when switching back to safe mode', async () => {
  const { reg, send, card, idle, cwd } = await fixture({ FIXTURE_SLOW_START: '1' });
  const { id } = await reg.create({ repoId: 'r', cwd, provider: 'codex' });
  expect(await send(id)).toMatchObject({ ok: true });
  expect(card(id)).toMatchObject({ delivery: 'queued' });
  const up = reg.setMode(id, 'yolo', elevate);
  const down = reg.setMode(id, 'ask');
  await Promise.all([up, down]);
  await idle(id);
  expect(card(id)).toMatchObject({ delivery: 'not-sent' });
  expect(reg.items(id).some((i) => i.kind === 'agent')).toBe(false);
  expect(await send(id, 'fresh')).toMatchObject({ ok: true });
  await idle(id);
  expect(reg.items(id).at(-1)).toMatchObject({ text: 'Hello (read-only)' });
});

it('cancels a waiting Connect retry on a mode change', async () => {
  const { reg, send, idle, cwd } = await fixture();
  const { id } = await reg.create({ repoId: 'r', cwd, provider: 'codex' });
  await idle(id);
  expect(await send(id, 'rate')).toMatchObject({ ok: true });
  await reg.waitFor(id, ['waiting'], { timeoutMs: 3000 });
  await reg.setMode(id, 'ask');
  expect(reg.items(id).find((i) => i.kind === 'user')).toMatchObject({ delivery: 'not-sent' });
  expect(reg.get(id)?.state).toBe('idle');
});

it.each(['session/new', 'session/resume', 'session/load'])(
  'does not lose drift bundled with the %s reply',
  async (method) => {
    const env = {
      FIXTURE_SETUP_DRIFT: method,
      ...(method === 'session/load' ? { FIXTURE_LOAD_ONLY: '1' } : {}),
    };
    let f = await fixture(env);
    const { id } = await f.reg.create({ repoId: 'r', cwd: f.cwd, provider: 'codex' });
    await f.idle(id);
    if (method !== 'session/new') {
      await f.reg.stopAll();
      f = await fixture(env, f.dataDir);
      await f.reg.retry(id);
      await f.idle(id);
    }
    expect(await f.send(id)).toMatchObject(denied);
  },
);

it('treats a full access prompt like any paired phone through a mode change, until the access is lowered', async () => {
  const { reg, settings, send, card, idle, cwd } = await fixture({ FIXTURE_ELEVATION: 'hold' });
  await settings.patch({ whileWorking: 'queue' });
  let scope: 'full' | 'limited' = 'full';
  const full = { ...phone, connectScope: () => scope };
  const { id } = await reg.create({ repoId: 'r', cwd, provider: 'codex', prompt: 'until-mode' });
  await reg.waitFor(id, ['running'], { timeoutMs: 3000 });
  expect(await send(id, 'phone', full)).toMatchObject({ ok: true });
  expect(card(id)).toMatchObject({ delivery: 'queued' });
  const changing = reg.setMode(id, 'yolo', elevate);
  try {
    // Unlike the same message from limited access above, this one still waits for its turn.
    expect(card(id)).toMatchObject({ delivery: 'queued' });
    scope = 'limited';
    await expect.poll(() => card(id)).toMatchObject({ delivery: 'not-sent' });
  } finally {
    await writeFile(join(cwd, 'release-mode'), '');
    await changing;
  }
  await idle(id);
});
