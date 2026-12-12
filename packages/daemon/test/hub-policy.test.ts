import { describe, expect, it } from 'vitest';
import {
  autoQueueable,
  checkApproval,
  checkSpawn,
  countRunningChildren,
  effectiveLimits,
  KIMI_REASON,
  NO_AUTO_REASON,
  TREE_LIMIT_REASON,
} from '../src/modules/hub/policy.ts';
import { HubTokens } from '../src/modules/hub/tokens.ts';

const limits = { maxDepth: 2, maxRunningChildren: 4, maxRunningTotal: 20 };
const root = { depth: 0, autoDelegate: true };

describe('hub spawn policy (ARCHITECTURE §4.4)', () => {
  it('auto-approves within limits when auto-delegate is on', () => {
    expect(checkSpawn({ parent: root, provider: 'gemini', runningChildren: 0, limits })).toMatchObject({
      allowed: true,
      autoApprovable: true,
      depth: 1,
    });
  });

  it('asks when auto-delegate is off', () => {
    const d = checkSpawn({
      parent: { depth: 0, autoDelegate: false },
      provider: 'claude',
      runningChildren: 0,
      limits,
    });
    expect(d).toMatchObject({ allowed: true, autoApprovable: false, reason: NO_AUTO_REASON });
  });

  it('Yolo delegates without asking, within the same limits; Kimi still asks', () => {
    const yolo = { depth: 0, autoDelegate: false, mode: 'yolo' as const };
    expect(checkSpawn({ parent: yolo, provider: 'codex', runningChildren: 0, limits })).toMatchObject({
      allowed: true,
      autoApprovable: true,
    });
    expect(checkSpawn({ parent: yolo, provider: 'kimi', runningChildren: 0, limits })).toMatchObject({
      autoApprovable: false,
      reason: KIMI_REASON,
    });
    expect(checkSpawn({ parent: yolo, provider: 'codex', runningChildren: 4, limits }).autoApprovable).toBe(
      false,
    );
    expect(autoQueueable({ parent: yolo, provider: 'codex', runningChildren: 4, limits })).toBe(true);
    expect(
      checkSpawn({
        parent: { ...yolo, mode: 'accept-edits' },
        provider: 'codex',
        runningChildren: 0,
        limits,
      }),
    ).toMatchObject({ autoApprovable: false, reason: NO_AUTO_REASON });
  });

  it('Kimi always asks, even with auto-delegate on and room to spare (D33)', () => {
    const d = checkSpawn({ parent: root, provider: 'kimi', runningChildren: 0, limits });
    expect(d).toMatchObject({ allowed: true, autoApprovable: false, reason: KIMI_REASON });
  });

  it('depth: a depth-1 session may spawn (child depth 2), a depth-2 session may not', () => {
    expect(
      checkSpawn({ parent: { depth: 1, autoDelegate: true }, provider: 'codex', runningChildren: 0, limits }),
    ).toMatchObject({ allowed: true, autoApprovable: true, depth: 2 });
    const d = checkSpawn({
      parent: { depth: 2, autoDelegate: true },
      provider: 'codex',
      runningChildren: 0,
      limits,
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toMatch(/depth/);
  });

  it('running-children limit stops auto-delegate and asks instead', () => {
    expect(checkSpawn({ parent: root, provider: 'gemini', runningChildren: 3, limits }).autoApprovable).toBe(
      true,
    );
    const d = checkSpawn({ parent: root, provider: 'gemini', runningChildren: 4, limits });
    expect(d).toMatchObject({ allowed: true, autoApprovable: false, limitReached: true });
    expect(d.reason).toBe('Limit reached: 4 of 4 children running');
  });

  it('re-checks after a human approves: depth always, the limit unless the card showed it', () => {
    expect(
      checkApproval({ parent: root, provider: 'kimi', runningChildren: 1, limits, sawLimit: false }),
    ).toEqual({
      ok: true,
    });
    expect(
      checkApproval({ parent: root, provider: 'codex', runningChildren: 4, limits, sawLimit: false }),
    ).toMatchObject({ ok: false, limitReached: true });
    expect(
      checkApproval({ parent: root, provider: 'codex', runningChildren: 4, limits, sawLimit: true }),
    ).toEqual({
      ok: true,
    });
    expect(
      checkApproval({
        parent: { depth: 2, autoDelegate: false },
        provider: 'codex',
        runningChildren: 0,
        limits,
        sawLimit: true,
      }),
    ).toMatchObject({ ok: false });
  });

  it('names hard limits and never overrides them with one-time approval', () => {
    const input = {
      parent: root,
      provider: 'codex' as const,
      runningChildren: 0,
      limits: { ...limits, maxActive: 8 },
      active: 8,
      providerCap: 4,
      providerRunning: 4,
    };
    expect(checkSpawn(input)).toMatchObject({
      hardLimit: true,
      reason: expect.stringMatching(/Codex.*Archive/),
    });
    expect(autoQueueable(input)).toBe(true);
    expect(checkApproval({ ...input, sawLimit: true })).toMatchObject({ ok: false });
    expect(checkSpawn({ ...input, providerRunning: 3 })).toMatchObject({
      hardLimit: true,
      reason: expect.stringMatching(/Global active sub-agent cap/),
    });
  });

  it('the tree limit counts every running hub session under one top-level session', () => {
    const d = checkSpawn({ parent: root, provider: 'gemini', runningChildren: 1, treeRunning: 20, limits });
    expect(d).toMatchObject({ allowed: true, autoApprovable: false, limitReached: true });
    expect(d.reason).toBe(TREE_LIMIT_REASON(20, 20));
    const ok = checkSpawn({ parent: root, provider: 'gemini', runningChildren: 1, treeRunning: 19, limits });
    expect(ok.autoApprovable).toBe(true);
  });

  it('auto-delegate queues by itself when only a slot is missing (never Kimi, never with it off)', () => {
    const at = { runningChildren: 4, limits };
    expect(autoQueueable({ parent: root, provider: 'codex', ...at })).toBe(true);
    expect(autoQueueable({ parent: root, provider: 'codex', runningChildren: 3, limits })).toBe(false);
    expect(autoQueueable({ parent: root, provider: 'kimi', ...at })).toBe(false);
    expect(autoQueueable({ parent: { depth: 0, autoDelegate: false }, provider: 'codex', ...at })).toBe(
      false,
    );
    expect(autoQueueable({ parent: { depth: 2, autoDelegate: true }, provider: 'codex', ...at })).toBe(false);
  });

  it('settings can lower limits but never raise them past the ceilings (depth 2, 10 children, 20 per tree)', () => {
    expect(effectiveLimits({ maxDepth: 5, maxRunningChildren: 99, maxRunningTotal: 99 })).toEqual({
      maxDepth: 2,
      maxRunningChildren: 10,
      maxRunningTotal: 20,
    });
    expect(effectiveLimits({ maxDepth: 1, maxRunningChildren: 2, maxRunningTotal: 3 })).toEqual({
      maxDepth: 1,
      maxRunningChildren: 2,
      maxRunningTotal: 3,
    });
    expect(effectiveLimits(undefined)).toEqual({ maxDepth: 2, maxRunningChildren: 10, maxRunningTotal: 20 });
  });

  it('counts live hub children that have not finished and are not archived', () => {
    const c = (id: string, state: 'running' | 'idle' | 'done' | 'stopped', extra: object = {}) =>
      ({ id, state, origin: 'hub', ...extra }) as Parameters<typeof countRunningChildren>[0][number];
    const kids = [
      c('a', 'running'),
      c('b', 'idle'),
      c('c', 'done'),
      c('d', 'stopped'),
      c('e', 'idle'),
      c('f', 'idle', { archived: true }),
      c('g', 'running', { origin: 'subagent' }),
    ];
    expect(countRunningChildren(kids, new Set(['e']))).toBe(2);
  });
});

describe('hub tokens', () => {
  it('binds a token to exactly one session and revokes it', () => {
    const t = new HubTokens();
    const a = t.issue('s1');
    const b = t.issue('s2');
    expect(t.resolve(a)).toBe('s1');
    expect(t.resolve(b)).toBe('s2');
    expect(t.resolve('nope')).toBeNull();
    expect(t.resolve(undefined)).toBeNull();
    const a2 = t.issue('s1');
    expect(t.resolve(a)).toBeNull();
    expect(t.resolve(a2)).toBe('s1');
    t.revoke('s1');
    expect(t.resolve(a2)).toBeNull();
  });
});
