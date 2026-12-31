import { INACTIVE_AFTER_MS, type SessionState, type SessionSummary } from '@aieditor/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { HubService } from '../src/modules/hub/service.ts';
import { FakeSessionRegistry } from './support/fakeSessions.ts';

const MIN = 60_000;
const cleanups: Array<() => unknown> = [];

beforeEach(() => void vi.useFakeTimers({ now: Date.parse('2026-01-01T10:00:00Z') }));
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

function rig(autoArchive = true) {
  const bus = new EventBus();
  const sessions = new FakeSessionRegistry(bus);
  const service = new HubService({
    sessions,
    bus,
    log: createLogger('test', true),
    limits: () => ({ maxDepth: 3, maxRunningChildren: 4, maxRunningTotal: 20 }),
    autoArchive: () => autoArchive,
    worktrees: {
      branchOf: async () => null,
      previewBranch: async () => 'wt/child',
      createForSession: async (path) => ({ path, branch: 'wt/child', baseBranch: null }),
      remove: async () => ({ ok: true, command: '', stdout: '', stderr: '', exitCode: 0 }),
      tag: async () => undefined,
      hasRepository: async () => true,
      mainPathOf: async () => '/repo',
    },
  });
  cleanups.push(() => service.dispose());
  /** Puts a session in a state, as if it got there now. */
  const set = (id: string, state: SessionState, over: Partial<SessionSummary> = {}) => {
    const e = sessions.sessions.get(id);
    if (!e) throw new Error('no such session');
    const at = new Date().toISOString();
    e.summary = { ...e.summary, state, inactiveAt: at, updatedAt: at, ...over };
  };
  const add = async (
    title: string,
    state: SessionState,
    parentId?: string,
    origin: 'hub' | 'subagent' = 'hub',
  ) => {
    const s = await sessions.create({
      repoId: 'repo',
      cwd: '/repo',
      provider: 'codex',
      title,
      ...(parentId ? { parentId, origin } : {}),
    });
    set(s.id, state);
    return s.id;
  };
  const questions = () => sessions.delivered.filter((d) => d.text.startsWith('Hub question:'));
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return { service, sessions, set, add, questions, pass };
}

describe('inactive hub children', () => {
  it('asks the parent once, after 15 minutes, about all of them together; yes archives', async () => {
    const r = rig();
    const top = await r.add('Lead', 'running');
    const a = await r.add('One', 'idle', top);
    const b = await r.add('Two', 'error', top);
    await r.add('Busy', 'running', top);
    await r.pass(INACTIVE_AFTER_MS - MIN);
    expect(r.questions()).toHaveLength(0);
    await r.pass(2 * MIN);
    expect(r.questions()).toHaveLength(1);
    const [q] = r.questions();
    expect(q?.toSessionId).toBe(top);
    expect(q?.text).toContain(a);
    expect(q?.text).toContain(b);
    expect(q?.text).not.toContain('Busy');

    await r.service.callTool(top, 'archive_session', { session_id: a });
    expect(r.sessions.get(a)?.archived).toBe(true);
    // No answer about the other one: it stays, and is not brought up again.
    await r.pass(60 * MIN);
    expect(r.sessions.get(b)?.archived).toBeFalsy();
    expect(r.questions()).toHaveLength(1);
  });

  it('asks again when the child has worked since', async () => {
    const r = rig();
    const top = await r.add('Lead', 'running');
    const a = await r.add('One', 'idle', top);
    await r.pass(16 * MIN);
    r.set(a, 'running');
    await r.pass(30 * MIN);
    expect(r.questions()).toHaveLength(1);
    r.set(a, 'idle');
    await r.pass(16 * MIN);
    expect(r.questions()).toHaveLength(2);
  });

  it('leaves out children that wait, go on by themselves or have work below them', async () => {
    const r = rig();
    const top = await r.add('Lead', 'running');
    for (const state of ['waiting', 'paused', 'login-needed'] as const) await r.add(state, state, top);
    r.set(await r.add('Limit', 'stopped', top), 'stopped', {
      usagePause: { windowId: 'session', at: new Date().toISOString() },
    });
    r.set(await r.add('Interrupted', 'stopped', top), 'stopped', { interruptedAt: new Date().toISOString() });
    const mid = await r.add('Middle', 'idle', top);
    const low = await r.add('Low', 'running', mid);
    await r.pass(30 * MIN);
    expect(r.questions()).toHaveLength(0);
    r.set(low, 'done');
    await r.pass(16 * MIN);
    // One question, to the top: the middle one is idle and a sub-session itself.
    expect(r.questions().map((q) => q.toSessionId)).toEqual([top]);
    expect(r.questions()[0]?.text).toContain('with 1 below it');
  });

  it('wakes an idle parent, but not one the user stopped, nor for children from before this start', async () => {
    const r = rig();
    const idle = await r.add('Idle', 'idle');
    const stopped = await r.add('Stopped', 'idle');
    r.set(stopped, 'idle', { statusLine: 'stopped' });
    const old = await r.add('Old', 'idle');
    await r.add('A', 'idle', idle);
    await r.add('B', 'idle', stopped);
    const c = await r.add('C', 'idle', old);
    r.set(c, 'idle', { inactiveAt: '2025-12-31T10:00:00Z' });
    await r.pass(20 * MIN);
    expect(r.questions().map((q) => q.toSessionId)).toEqual([idle]);
    // Once it works again, it can be asked.
    r.set(old, 'running');
    await r.pass(MIN);
    expect(r.questions().map((q) => q.toSessionId)).toEqual([idle, old]);
  });

  it('asks again, once the parent works, when an idle parent did not get the question', async () => {
    const r = rig();
    const top = await r.add('Lead', 'idle');
    const a = await r.add('One', 'idle', top);
    const deliver = vi.spyOn(r.sessions, 'deliverHubMessage');
    deliver.mockResolvedValueOnce({ delivered: false, started: false, state: 'idle', reason: 'stopped' });
    await r.pass(30 * MIN);
    expect(deliver).toHaveBeenCalledTimes(1);
    r.set(top, 'running');
    await r.pass(30 * MIN);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(r.questions()[0]?.text).toContain(a);
  });

  it("archives a CLI's own finished sub-agents without a question, while the parent's turn goes on", async () => {
    const r = rig();
    const top = await r.add('Lead', 'running');
    const done = await r.add('Done', 'done', top, 'subagent');
    const busy = await r.add('Busy', 'running', top, 'subagent');
    await r.pass(16 * MIN);
    expect(r.sessions.get(done)?.archived).toBe(true);
    expect(r.sessions.get(busy)?.archived).toBeFalsy();
    expect(r.questions()).toHaveLength(0);
  });

  it('does nothing when automatic archiving is off', async () => {
    const r = rig(false);
    const top = await r.add('Lead', 'running');
    await r.add('One', 'idle', top);
    const sub = await r.add('Done', 'done', top, 'subagent');
    await r.pass(30 * MIN);
    expect(r.questions()).toHaveLength(0);
    expect(r.sessions.get(sub)?.archived).toBeFalsy();
  });
});
