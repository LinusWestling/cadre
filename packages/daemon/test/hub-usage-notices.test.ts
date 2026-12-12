import { describe, expect, it } from 'vitest';
import { usageCrossings as crossings, usageRecipients } from '../src/modules/hub/usageNotices.ts';
import { FakeSessionRegistry } from './support/fakeSessions.ts';

const usageCrossings = (
  previous: Parameters<typeof crossings>[0],
  windows: Parameters<typeof crossings>[1],
  now: number,
) => crossings(previous, windows, now, 90);

describe('usage notice thresholds', () => {
  const window = (usedPct: number | null, reset?: number, id = 'session') => ({
    id,
    label: id,
    usedPct,
    ...(reset === undefined ? {} : { resetsAt: new Date(reset).toISOString() }),
  });

  it('crosses at 90 and tracks the session, weekly and monthly windows separately', () => {
    const below = usageCrossings(
      new Map(),
      [window(89), window(10, undefined, 'weekly'), window(30, undefined, 'monthly')],
      0,
    );
    expect(below.crossed).toEqual([]);
    const high = usageCrossings(
      below.state,
      [window(90), window(92, undefined, 'weekly'), window(99, undefined, 'context')],
      0,
    );
    expect(high.crossed.map((w) => w.id)).toEqual(['session', 'weekly']);
    const next = usageCrossings(high.state, [window(95), window(97, undefined, 'monthly')], 1);
    expect(next.crossed.map((w) => w.id)).toEqual(['monthly']);
  });

  it('uses the configured threshold and ignores stale or unknown samples', () => {
    const below = crossings(new Map(), [window(75)], 0, 80);
    const stale = crossings(below.state, [{ ...window(85), stale: true }, window(null)], 1, 80);
    expect(stale.crossed).toEqual([]);
    expect(crossings(stale.state, [window(80)], 2, 80).crossed).toEqual([window(80)]);
  });

  it('re-arms after reset and skips stale readings from the expired window', () => {
    const high = usageCrossings(new Map(), [window(92, 100)], 0);
    expect(high.crossed).toEqual([]); // The first sample only establishes a baseline.
    const beforeReset = usageCrossings(high.state, [window(93, 102)], 99);
    expect(beforeReset.crossed).toEqual([]);
    const stillCurrent = usageCrossings(beforeReset.state, [window(93, 102)], 100);
    expect(stillCurrent.crossed).toEqual([]);
    const expired = usageCrossings(stillCurrent.state, [window(93, 102)], 102);
    expect(expired.crossed).toEqual([]);
    const next = usageCrossings(expired.state, [window(94, 200)], 103);
    expect(next.crossed).toEqual([window(94, 200)]);
    expect(usageCrossings(next.state, [window(96, 200)], 104).crossed).toEqual([]);
  });

  it('re-arms on a reported drop below 90 and keeps warnings through missing data', () => {
    const high = usageCrossings(new Map(), [window(92)], 0);
    const unknown = usageCrossings(high.state, [window(null)], 1);
    const repeated = usageCrossings(unknown.state, [window(94)], 2);
    expect(repeated.crossed).toEqual([]);
    const low = usageCrossings(repeated.state, [window(89)], 3);
    expect(usageCrossings(low.state, [window(92)], 4).crossed).toEqual([window(92)]);
  });
});

it('selects active parents and lists only their live hub children on the affected provider', async () => {
  const sessions = new FakeSessionRegistry();
  const base = { repoId: 'repo', cwd: '/repo', provider: 'codex' as const };
  const parent = await sessions.create({ ...base, provider: 'claude' });
  const ownProvider = await sessions.create(base);
  const inactive = await sessions.create(base);
  const unrelated = await sessions.create(base);
  await sessions.create({ ...base, origin: 'subagent', parentId: unrelated.id });
  const spawn = (title: string, parentId = parent.id) =>
    sessions.create({ ...base, title, origin: 'hub', parentId });
  const first = await spawn('first');
  const second = await spawn('second');
  const done = await spawn('done');
  sessions.setState(done.id, 'done');
  const archived = await spawn('archived');
  await sessions.archive(archived.id, true);
  const reported = await spawn('reported');
  await spawn('orphan', 'missing');
  await spawn('inactive parent', inactive.id);
  sessions.setState(inactive.id, 'stopped');
  const otherProvider = await sessions.create({
    ...base,
    provider: 'claude',
    origin: 'hub',
    parentId: ownProvider.id,
  });

  expect(usageRecipients('codex', sessions.list(), new Set([reported.id]))).toEqual(
    new Map([
      [parent.id, [first, second]],
      [ownProvider.id, [otherProvider]],
    ]),
  );
});
