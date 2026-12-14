import { afterEach, describe, expect, it } from 'vitest';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { MemoryGuard, memoryAction, treeMb } from '../src/modules/sessions/memoryGuard.ts';
import { testContext } from './support/context.ts';
import { fakeBackend } from './support/fakeBackend.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const PS = [
  '  100     1  409600',
  '  101   100  102400',
  '  102   101   51200',
  '  200     1  999999',
  'junk',
].join('\n');

describe('treeMb', () => {
  it('adds up a process and everything it started', () => {
    expect(treeMb(PS, 100)).toBe(550);
    expect(treeMb(PS, 101)).toBe(150);
    expect(treeMb(PS, 999)).toBe(0);
  });
});

describe('memoryAction', () => {
  const limits = { idleSleepMin: 30, memoryLimitMb: 2048 };
  const now = Date.parse('2026-12-14T12:00:00Z');
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
  it('sleeps an idle agent after the idle time, or at once when it is over the limit', () => {
    expect(memoryAction({ state: 'idle', updatedAt: at(5) }, 500, limits, now)).toBe('none');
    expect(memoryAction({ state: 'idle', updatedAt: at(31) }, 500, limits, now)).toBe('sleep-idle');
    expect(memoryAction({ state: 'idle', updatedAt: at(1) }, 3000, limits, now)).toBe('sleep-large');
  });
  it('never stops a working agent: far over the limit it only warns', () => {
    expect(memoryAction({ state: 'running', updatedAt: at(90) }, 3000, limits, now)).toBe('none');
    expect(memoryAction({ state: 'running', updatedAt: at(90) }, 5000, limits, now)).toBe('warn');
    expect(memoryAction({ state: 'waiting', updatedAt: at(90) }, 5000, limits, now)).toBe('warn');
  });
  it('does nothing when both settings are off', () => {
    const off = { idleSleepMin: 0, memoryLimitMb: 0 };
    expect(memoryAction({ state: 'idle', updatedAt: at(600) }, 9000, off, now)).toBe('none');
    expect(memoryAction({ state: 'running', updatedAt: at(600) }, 9000, off, now)).toBe('none');
  });
});

describe('putting an agent to sleep', () => {
  async function setup() {
    const { ctx, bus, dataDir, settings } = await testContext();
    const sessions = new LiveSessionRegistry({ dataDir, settings, log: ctx.log, bus });
    await sessions.load();
    const { backend, lives, starts } = fakeBackend();
    const probe = backend.probe;
    backend.probe = async () => {
      const info = await probe();
      return { ...info, capabilities: { ...info.capabilities, resume: true } };
    };
    sessions.registerBackend(backend);
    cleanups.push(() => sessions.stopAll());
    const s = await sessions.create({ repoId: 'repo', cwd: dataDir, provider: 'codex' });
    await sessions.waitFor(s.id, ['idle']);
    lives[0]?.sink.externalId('saved-id');
    Object.assign(lives[0] as object, { pid: 100 });
    return { sessions, lives, starts, id: s.id };
  }

  it('closes the idle CLI, keeps the chat, and the next message resumes the same conversation', async () => {
    const { sessions, lives, starts, id } = await setup();
    const guard = new MemoryGuard({
      processes: () => sessions.processes(),
      sleep: (sid, note) => sessions.sleep(sid, note),
      warn: (sid, text) => sessions.memoryWarning(sid, text),
      limits: () => ({ idleSleepMin: 30, memoryLimitMb: 400 }),
      ps: async () => PS,
    });
    await guard.check();
    expect(lives[0]?.closes).toBe(1);
    expect(sessions.processes()).toEqual([]);
    expect(sessions.get(id)).toMatchObject({ state: 'idle', statusLine: 'asleep' });
    const notes = sessions.items(id).flatMap((i) => (i.kind === 'system' ? [i] : []));
    expect(notes.at(-1)).toMatchObject({ level: 'info', code: 'asleep' });
    expect(notes.at(-1)?.text).toContain('550 MB');
    expect(notes.some((n) => n.code === 'crashed')).toBe(false);

    await sessions.prompt(id, 'carry on', 'desktop');
    expect(starts.at(-1)?.resumeExternalId).toBe('saved-id');
    expect(lives[1]?.prompts.map((p) => p.text)).toEqual(['carry on']);
  });

  it('leaves a working agent alone and tells the user once when it is far over the limit', async () => {
    const { sessions, lives, id } = await setup();
    lives[0]?.sink.state('running');
    const guard = new MemoryGuard({
      processes: () => sessions.processes(),
      sleep: (sid, note) => sessions.sleep(sid, note),
      warn: (sid, text) => sessions.memoryWarning(sid, text),
      limits: () => ({ idleSleepMin: 30, memoryLimitMb: 200 }),
      ps: async () => PS,
    });
    await guard.check();
    await guard.check();
    expect(lives[0]?.closes).toBe(0);
    const warnings = sessions.items(id).filter((i) => i.kind === 'system' && i.code === 'memory');
    expect(warnings).toHaveLength(1);
  });

  it('does not sleep a session that cannot resume', async () => {
    const { sessions, lives, id } = await setup();
    lives[0]?.sink.externalId('');
    expect(await sessions.sleep(id, 'note')).toBe(false);
    expect(lives[0]?.closes).toBe(0);
  });

  it('does not sleep a CLI that holds an unsent draft, or one that was just handed a message', async () => {
    const { sessions, lives, id } = await setup();
    Object.assign(lives[0] as object, { canSleep: async () => false });
    expect(await sessions.sleep(id, 'note')).toBe(false);
    Object.assign(lives[0] as object, { canSleep: async () => true });
    // A prompt was handed over a moment ago (it may still be on its way into the CLI).
    await sessions.prompt(id, 'hello', 'desktop');
    lives[0]?.sink.state('idle');
    expect(await sessions.sleep(id, 'note')).toBe(false);
    expect(lives[0]?.closes).toBe(0);
  });

  it('checks the idle time again at the moment of closing', async () => {
    const { sessions, lives, id } = await setup();
    // The session was active a moment ago: thirty idle minutes have not passed, whatever the caller measured.
    expect(await sessions.sleep(id, 'note', 30 * 60_000)).toBe(false);
    expect(lives[0]?.closes).toBe(0);
    expect(await sessions.sleep(id, 'note', 0)).toBe(true);
  });

  it('a message during the close wins: no stale "asleep" status, and shutdown waits for the close', async () => {
    const { sessions, lives, id } = await setup();
    let finishClose = () => {};
    let closed = false;
    Object.assign(lives[0] as object, {
      close: () =>
        new Promise<void>((resolve) => {
          finishClose = () => {
            closed = true;
            resolve();
          };
        }),
    });
    const sleeping = sessions.sleep(id, 'note');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await sessions.prompt(id, 'carry on', 'desktop');
    const stopping = sessions.stopAll();
    let stopped = false;
    void stopping.then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stopped).toBe(false);
    finishClose();
    await sleeping;
    await stopping;
    expect(closed).toBe(true);
    expect(sessions.items(id).some((i) => i.kind === 'system' && i.code === 'asleep')).toBe(false);
    expect(sessions.get(id)?.statusLine).not.toBe('asleep');
  });

  it('a sub-agent the CLI reports again leaves the archive and runs again in the same child session', async () => {
    const { sessions, lives, id } = await setup();
    const sink = lives[0]?.sink;
    const childId = sink?.subSession('agent-1', 'Resolve spec gaps') as string;
    sink?.childSink(childId).state('done');
    await sessions.archive(childId, true);
    expect(sessions.get(childId)).toMatchObject({ state: 'done', archived: true, parentId: id });

    // Its parent continued it (SendMessage): the backend names it again.
    expect(sink?.subSession('agent-1', 'Resolve spec gaps')).toBe(childId);
    const again = sessions.get(childId);
    expect(again?.state).toBe('running');
    expect(again?.archived).toBeUndefined();
    // And its sink is heard again (an archived session ignores its backend).
    sink?.childSink(childId).state('done');
    expect(sessions.get(childId)?.state).toBe('done');
    expect(sessions.list({ parentId: id })).toHaveLength(1);
  });
});
