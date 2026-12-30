import type { ChatItem } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { planProgress } from './logic.ts';
import {
  cacheInfo,
  deriveActivity,
  fmtCache,
  fmtDuration,
  fmtIn,
  fmtResetLong,
  lastTurnMs,
  meterTone,
  orbShape,
  rereadWarning,
  showsResetInline,
  stripActivity,
  usagePill,
  windowShort,
  withChildren,
} from './statusbar.ts';

const T0 = Date.parse('2026-12-09T10:00:00Z');
const user = (at: string): ChatItem => ({ kind: 'user', id: `u${at}`, at, text: 'go', source: 'desktop' });
const tool = (
  title: string,
  status: 'running' | 'completed',
  kind = 'execute',
  at = '2026-12-09T10:00:05Z',
): ChatItem => ({
  kind: 'tool',
  id: `t${title}`,
  at,
  toolCall: { id: title, sessionId: 's', kind: kind as 'execute', title, status, startedAt: at },
});
const plan = (...e: [string, 'pending' | 'in_progress' | 'completed', string?][]): ChatItem => ({
  kind: 'plan',
  id: 'p',
  at: '2026-12-09T10:00:01Z',
  entries: e.map(([content, status, activeForm]) => ({
    content,
    status,
    ...(activeForm ? { activeForm } : {}),
  })),
});

describe('phone quota pill', () => {
  const now = new Date(2026, 11, 12, 14, 30);
  const resetsAt = new Date(2026, 11, 12, 18, 23).toISOString();
  const session = { id: 'session', label: '5-hour', usedPct: 14, resetsAt };
  const weekly = { id: 'weekly', label: '7-day', usedPct: 34 };

  it('shows just the highest reported window, across all windows', () => {
    expect(usagePill({ windows: [session, weekly] }, 90, now)).toEqual({ text: '34% · 7d', tone: 'ok' });
    const monthly = { id: 'monthly', label: '30d', usedPct: 92 };
    // Past the warning the pill is red, but it still reads as usage: "Limit" is for a reached limit only.
    expect(usagePill({ windows: [monthly, weekly, session] }, 90, now)).toEqual({
      text: '92% · 30d',
      tone: 'bad',
    });
    expect(usagePill({ windows: [{ ...monthly, usedPct: 70 }] }, 90, now)).toEqual({
      text: '70% · 30d',
      tone: 'warn',
    });
    expect(usagePill({ windows: [{ ...session, usedPct: 95 }] }, 90, now).text).toBe('95% · 5h');
  });

  it('shows the reset from the actual limit, even if another window has higher usage', () => {
    expect(usagePill({ windows: [session, weekly], limitHit: { windowId: 'session' } }, 90, now)).toEqual({
      text: 'Limit · resets 18:23',
      tone: 'bad',
    });
    expect(usagePill({ windows: [{ ...session, usedPct: 100 }] }, 90, now).text).toBe('Limit · resets 18:23');
    expect(usagePill({ windows: [session], limitHit: { windowId: 'weekly' } }, 90, now).text).toBe('Limit');
  });

  it('keeps usage accessible when the provider has no reported percentage', () => {
    expect(usagePill(undefined, 90, now)).toEqual({ text: 'Usage', tone: 'none' });
    expect(usagePill({ windows: [{ ...session, usedPct: null }] }, 90, now).text).toBe('Usage');
  });
});

describe('meter colouring', () => {
  it('colours by how much is left: green, amber from two thirds of the warning, red from the warning', () => {
    expect(meterTone(59, 90)).toBe('ok');
    expect(meterTone(60, 90)).toBe('warn');
    expect(meterTone(89, 90)).toBe('warn');
    expect(meterTone(90, 90)).toBe('bad');
    expect(meterTone(100, 90)).toBe('bad');
  });
  it('follows a lower configured warning', () => {
    expect(meterTone(49, 75)).toBe('ok');
    expect(meterTone(50, 75)).toBe('warn');
    expect(meterTone(74, 75)).toBe('warn');
    expect(meterTone(75, 75)).toBe('bad');
  });
  it('keeps an unknown reading neutral, not green', () => {
    expect(meterTone(null, 90)).toBe('none');
    expect(meterTone(undefined, 90)).toBe('none');
  });
  it('shows the reset inline from the configured threshold, not from amber', () => {
    expect(showsResetInline(60, 90)).toBe(false);
    expect(showsResetInline(89, 90)).toBe(false);
    expect(showsResetInline(90, 90)).toBe(true);
    expect(showsResetInline(60, 75)).toBe(false);
    expect(showsResetInline(75, 75)).toBe(true);
    expect(showsResetInline(75, 80)).toBe(false);
    expect(showsResetInline(null, 90)).toBe(false);
  });
  it('shortens window labels', () => {
    expect(windowShort({ id: 'session', label: '5-hour' })).toBe('5h');
    expect(windowShort({ id: 'weekly', label: '7-day' })).toBe('7d');
    expect(windowShort({ id: 'x', label: 'Spend limit (month)' })).toBe('spen');
  });
});

describe('cache countdown', () => {
  it('uses the CLI expiry when reported', () => {
    const c = cacheInfo(
      {
        cache: 'warm',
        cacheExpiresAt: new Date(T0 + 192_000).toISOString(),
        cacheTtlSec: 3600,
        updatedAt: new Date(T0).toISOString(),
      },
      T0,
    );
    expect(c).toMatchObject({ state: 'warm', remainingMs: 192_000, estimated: false, ttlSec: 3600 });
    expect(fmtCache(c?.remainingMs ?? 0)).toBe('3:12');
  });
  it('estimates last report + 5 minutes without an expiry', () => {
    const c = cacheInfo({ cache: 'warm', updatedAt: new Date(T0).toISOString() }, T0 + 60_000);
    expect(c).toMatchObject({ state: 'warm', remainingMs: 240_000, estimated: true, ttlSec: 300 });
  });
  it('goes cold when the time is up, and stays cold when reported cold', () => {
    expect(cacheInfo({ cache: 'warm', updatedAt: new Date(T0).toISOString() }, T0 + 301_000)?.state).toBe(
      'cold',
    );
    expect(cacheInfo({ cache: 'cold', cacheExpiresAt: new Date(T0 + 9e6).toISOString() }, T0)?.state).toBe(
      'cold',
    );
  });
  it('knows nothing without a cache report', () => {
    expect(cacheInfo(undefined, T0)).toBeNull();
    expect(cacheInfo({}, T0)).toBeNull();
  });
  it('formats long countdowns', () => {
    expect(fmtCache(3_725_000)).toBe('1:02:05');
    expect(fmtCache(-5)).toBe('0:00');
  });
});

describe('re-read warning', () => {
  const cold = cacheInfo({ cache: 'cold' }, T0);
  const warm = cacheInfo({ cache: 'warm', updatedAt: new Date(T0).toISOString() }, T0);
  it('needs a cold cache and a big context', () => {
    expect(rereadWarning(cold, { usedTokens: 820_000, limitTokens: 1_000_000 })).toEqual({ tokens: 820_000 });
    expect(rereadWarning(warm, { usedTokens: 820_000, limitTokens: 1_000_000 })).toBeNull();
    expect(rereadWarning(null, { usedTokens: 820_000 })).toBeNull();
  });
  it('big = 150k tokens or half the window', () => {
    expect(rereadWarning(cold, { usedTokens: 150_000 })).not.toBeNull();
    expect(rereadWarning(cold, { usedTokens: 149_999 })).toBeNull();
    expect(rereadWarning(cold, { usedTokens: 100_000, limitTokens: 200_000 })).not.toBeNull();
    expect(rereadWarning(cold, { usedTokens: 40_000, limitTokens: 200_000 })).toBeNull();
  });
});

describe('activity', () => {
  const base = { items: [] as ChatItem[], filesChanged: 0 };
  it('adds the plan step while preserving the running activity', () => {
    const p = planProgress([plan(['Run tests', 'in_progress', 'Running the test suite'])]);
    expect(
      deriveActivity({
        ...base,
        state: 'running',
        plan: p,
        items: [user('2026-12-09T10:00:00Z'), tool('Bash(npm test)', 'running')],
      }),
    ).toEqual({
      kind: 'working',
      text: 'Step 1/1 · Running the test suite',
      detail: 'Running npm test',
    });
    expect(
      deriveActivity({
        ...base,
        state: 'running',
        items: [user('2026-12-09T10:00:00Z'), tool('Bash(npm test)', 'running')],
      }),
    ).toEqual({
      kind: 'working',
      text: 'Running npm test',
    });
    expect(deriveActivity({ ...base, state: 'running', statusLine: 'thinking' })).toEqual({
      kind: 'working',
      text: 'thinking',
    });
    expect(deriveActivity({ ...base, state: 'running', statusLine: 'running' })).toEqual({
      kind: 'working',
      text: 'Working',
    });
  });
  it('reports the outcome', () => {
    const items = [user('2026-12-09T10:00:00Z'), tool('x', 'completed', 'edit', '2026-12-09T10:12:00Z')];
    expect(lastTurnMs(items)).toBe(720_000);
    expect(deriveActivity({ ...base, items, state: 'idle', filesChanged: 9 })).toEqual({
      kind: 'done',
      text: 'Done in 12m · 9 files changed',
    });
    expect(deriveActivity({ ...base, items, state: 'idle', filesChanged: 1 }).kind).toBe('done');
    expect(deriveActivity({ ...base, state: 'stopped' })).toEqual({ kind: 'stopped', text: 'Stopped' });
    expect(deriveActivity({ ...base, state: 'error', statusLine: 'boom' })).toEqual({
      kind: 'failed',
      text: 'Failed: boom',
    });
    expect(deriveActivity({ ...base, state: 'idle' })).toEqual({ kind: 'ready', text: 'Ready' });
    expect(deriveActivity({ ...base, state: 'login-needed' })).toEqual({
      kind: 'approval',
      text: 'Login needed',
    });
  });
  it('keeps restored chats paused before the first usage snapshot arrives', () => {
    expect(deriveActivity({ ...base, state: 'paused' })).toEqual({ kind: 'paused' });
  });
  it('limit and approval win over the working state', () => {
    expect(
      deriveActivity({ ...base, state: 'running', limitHit: { windowId: 'session', resetsAt: 'x' } }),
    ).toEqual({ kind: 'paused', until: 'x' });
    expect(deriveActivity({ ...base, state: 'waiting', approval: true })).toEqual({
      kind: 'approval',
      text: 'Waiting for your approval',
    });
  });
  it('formats durations', () => {
    expect(fmtDuration(40_000)).toBe('40s');
    expect(fmtDuration(3_900_000)).toBe('1h 05m');
  });
});

describe('tooltip text', () => {
  const now = new Date(2026, 11, 9, 20, 56);
  it('formats reset times', () => {
    expect(fmtResetLong(new Date(2026, 11, 9, 23, 10).toISOString(), now)).toBe('23:10');
    expect(fmtResetLong(new Date(2026, 11, 11, 9, 0).toISOString(), now)).toBe('Fri 09:00');
    expect(fmtResetLong(undefined, now)).toBe('');
  });
  it('formats relative time', () => {
    expect(fmtIn(30_000)).toBe('<1m');
    expect(fmtIn(14 * 60_000)).toBe('14m');
    expect(fmtIn(134 * 60_000)).toBe('2h 14m');
    expect(fmtIn(50 * 3_600_000)).toBe('2d 2h');
  });
});

describe('withChildren', () => {
  const subs = { active: 2, waiting: 0, activeKinds: '2 sub-agents' };
  it('replaces Done while children run', () => {
    expect(withChildren({ kind: 'done', text: 'Done in 1m' }, subs)).toEqual({
      kind: 'working',
      text: 'Waiting on 2 sub-agents',
    });
    expect(withChildren({ kind: 'ready', text: 'Ready' }, { ...subs, waiting: 1 }).kind).toBe('approval');
  });
  it('leaves other states and idle children alone', () => {
    const w = { kind: 'working', text: 'x' } as const;
    expect(withChildren(w, subs)).toBe(w);
    const d = { kind: 'done', text: 'd' } as const;
    expect(withChildren(d, { ...subs, active: 0 })).toBe(d);
    expect(withChildren(d, null)).toBe(d);
  });
});

describe('orbShape', () => {
  const at = '2026-12-09T10:00:00Z';
  const user = { kind: 'user', id: 'u', at, text: 'go' } as ChatItem;
  const tool = (status: string) => ({ kind: 'tool', id: 't', at, toolCall: { id: 't', status } }) as ChatItem;
  const reply = (streaming: boolean) => ({ kind: 'agent', id: 'a', at, text: 'x', streaming }) as ChatItem;
  const working = { kind: 'working', text: 'Working' } as const;

  it('shows what a working agent does right now', () => {
    expect(orbShape(working, [user])).toBe('think');
    expect(orbShape(working, [user, tool('running')])).toBe('tool');
    expect(orbShape(working, [user, tool('running'), reply(true)])).toBe('tool');
    expect(orbShape(working, [user, tool('completed')])).toBe('think');
    expect(orbShape(working, [user, reply(true)])).toBe('write');
    expect(orbShape(working, [user, reply(false)])).toBe('think');
    expect(orbShape(working, [tool('running'), user])).toBe('think');
    expect(orbShape(working, [user], 'Read(a.ts)')).toBe('tool');
    for (const line of ['running', 'working', 'thinking', 'starting claude', 'waiting on 2 sub-agents'])
      expect(orbShape(working, [user], line)).toBe('think');
    const queued = { ...user, id: 'q', delivery: 'queued' } as ChatItem;
    expect(orbShape(working, [user, tool('running'), queued])).toBe('tool');
    expect(orbShape(working, [user, reply(true), queued])).toBe('write');
    expect(orbShape(working, [user], 'Grep')).toBe('tool');
    expect(orbShape(working, [user], 'mcp__docs__find(x)')).toBe('tool');
    expect(orbShape(working, [user, reply(true)], 'Read(a.ts)')).toBe('write');
  });

  it('has one shape per outcome, whatever the transcript says', () => {
    const items = [user, tool('running')];
    expect(orbShape({ kind: 'approval', text: '' }, items)).toBe('wait');
    expect(orbShape({ kind: 'done', text: '' }, items)).toBe('done');
    expect(orbShape({ kind: 'ready', text: '' }, items)).toBe('done');
    expect(orbShape({ kind: 'failed', text: '' }, items)).toBe('failed');
    expect(orbShape({ kind: 'stopped', text: '' }, items)).toBe('rest');
    expect(orbShape({ kind: 'paused' }, items)).toBe('rest');
  });
});

describe('compact chat activity', () => {
  const done = { kind: 'done', text: 'Done in 12s' } as const;
  const checks = { outcome: 'Finished', showChecks: true } as const;
  it('keeps only the check status for ongoing or completed checks', () => {
    expect(stripActivity(done, checks).kind).toBe('ready');
    expect(stripActivity(done, { ...checks, showChecks: false })).toBe(done);
  });
  it('prioritizes requests and the current limit over the previous result', () => {
    expect(stripActivity(done, checks, true, true)).toEqual({ kind: 'approval', text: 'Review request' });
    expect(stripActivity(done, checks, false, true).kind).toBe('paused');
    expect(stripActivity({ kind: 'working', text: 'Editing' }, checks).kind).toBe('working');
  });
  it('never reports a cancelled or failed idle turn as done', () => {
    expect(stripActivity(done, { ...checks, outcome: 'Interrupted' }).kind).toBe('stopped');
    expect(stripActivity(done, { ...checks, outcome: 'Error' }).kind).toBe('failed');
  });
});

it('shows background work until the count clears without masking a waiting child', () => {
  const done = { kind: 'done', text: 'Done in 53s' } as const;
  const subs = { active: 0, waiting: 0, activeKinds: '' };
  const activity = stripActivity(withChildren(done, subs, 1), { outcome: 'Finished', showChecks: true });
  expect(activity).toEqual({ kind: 'working', text: '1 background task' });
  expect(withChildren(done, { ...subs, active: 1, waiting: 1 }, 1).kind).toBe('approval');
  expect(withChildren(done, subs, 0)).toBe(done);
});
