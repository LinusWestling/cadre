import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LoginStatus, ProviderUsage } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedLaunch } from '../src/modules/agents/launch.ts';
import { AccountUsage } from '../src/modules/usage/account.ts';
import { registerUsage, stopUsage } from '../src/modules/usage/index.ts';
import { readMiniMaxQuota } from '../src/modules/usage/minimax.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';

// Reconstructed from MiniMax's product-inspection.ts and usage-visualization.ts.
const panel = readFileSync(new URL('./fixtures/minimax-usage.txt', import.meta.url), 'utf8');
const now = Date.parse('2026-12-14T18:00:00Z');

describe('MiniMax /usage panel', () => {
  it('converts remaining percentages and rounded countdowns to account windows', () => {
    expect(readMiniMaxQuota(panel, now)).toEqual({
      source: 'cli-command',
      windows: [
        { id: 'session', label: '5-hour', usedPct: 81, resetsAt: '2026-12-14T20:09:00.000Z' },
        { id: 'weekly', label: '7-day', usedPct: 100, resetsAt: '2026-12-18T22:00:00.000Z' },
      ],
    });
  });

  it('reads a plan without a 5-hour cap and handles a reset in under one minute', () => {
    expect(readMiniMaxQuota('│ Account │\n│ Weekly 99% left · resets in <1m │', now)?.windows).toEqual([
      { id: 'weekly', label: '7-day', usedPct: 1, resetsAt: '2026-12-14T18:01:00.000Z' },
    ]);
  });

  it('omits unlimited windows and does not invent a time for reset pending', () => {
    expect(
      readMiniMaxQuota('Account\n5-hour: 0% left · reset pending\nWeekly: Unlimited', now)?.windows,
    ).toEqual([{ id: 'session', label: '5-hour', usedPct: 100 }]);
  });

  it('distinguishes no active plan from a loading, unavailable or partial render', () => {
    expect(readMiniMaxQuota('│ Account │\n│ Quota      No Token Plan subscription │', now)?.windows).toEqual(
      [],
    );
    expect(
      readMiniMaxQuota('│ Account │\n│ Plan       Run /login to view plan and quota │', now)?.windows,
    ).toEqual([]);
    expect(readMiniMaxQuota('│ Account │\n│ Quota      Temporarily unavailable │', now)).toBeNull();
    expect(readMiniMaxQuota('│ Account │\n│ 5-hour     19% left · resets in 2h 8m │', now)).toBeNull();
    expect(readMiniMaxQuota('Account\nWeekly: 101% left', now)).toBeNull();
    expect(readMiniMaxQuota('Weekly: 0% left', now)).toBeNull();
  });
});

async function setup({
  render = true,
  status = 'signed-out',
}: {
  render?: boolean;
  status?: LoginStatus;
} = {}) {
  const t = await testContext();
  vi.spyOn(t.sessions, 'probeAll').mockImplementation(async () => [
    {
      backend: 'minimax-acp',
      provider: 'minimax',
      installed: true,
      login: { status, method: 'subscription' },
      modes: [],
      capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: true },
    },
  ]);
  const script = path.join(t.dataDir, 'fake-mcode.cjs');
  const starts = path.join(t.dataDir, 'started');
  await writeFile(
    script,
    `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(starts)}, process.pid + '\\n');
${render ? `process.stdout.write(${JSON.stringify(`\x1b[?1049h\x1b[2J\x1b[H${panel}`)});` : ''}
setInterval(() => {}, 1_000);
`,
  );
  const launch: ResolvedLaunch = {
    command: process.execPath,
    args: [script],
    mock: false,
    installed: true,
    source: 'path',
  };
  registerUsage(t.router, t.ctx, { accountLaunch: (p) => (p === 'minimax' ? launch : null) });
  const pids = async () => (await readFile(starts, 'utf8')).trim().split('\n').map(Number);
  return {
    ...t,
    pids,
    signIn: () => {
      status = 'signed-in';
    },
    signOut: () => {
      status = 'signed-out';
    },
    loseSignInAnswer: () => {
      status = 'unknown';
    },
  };
}

describe('MiniMax account refresh through a PTY', () => {
  it('rechecks eligibility every two minutes and cancels polling on stop', async () => {
    vi.useFakeTimers();
    const signedIn = vi.fn(async () => false);
    const launch: ResolvedLaunch = {
      command: 'mcode',
      args: ['/usage'],
      mock: false,
      installed: true,
      source: 'path',
    };
    const account = new AccountUsage(
      (p) => (p === 'minimax' ? launch : null),
      '.',
      () => {},
      signedIn,
    );
    try {
      await account.refresh();
      expect(signedIn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(119_999);
      expect(signedIn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(signedIn).toHaveBeenCalledTimes(2);
      await account.stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(signedIn).toHaveBeenCalledTimes(2);
    } finally {
      await account.stop();
      vi.useRealTimers();
    }
  });

  it('only reads when signed in, shares concurrent reads and publishes a limit hit', async () => {
    const t = await setup();
    try {
      await t.call('usage.refresh');
      await expect(t.pids()).rejects.toMatchObject({ code: 'ENOENT' });
      t.signIn();
      const results = await Promise.all([t.call('usage.refresh'), t.call('usage.refresh')]);
      expect(await t.pids()).toHaveLength(1);
      for (const result of results) {
        expect(result.ok).toBe(true);
        const usage = (result as { result: ProviderUsage[] }).result.find((u) => u.provider === 'minimax');
        expect(usage).toMatchObject({
          available: true,
          source: 'cli-command',
          windows: [
            { id: 'session', usedPct: 81, resetsAt: expect.any(String) },
            { id: 'weekly', usedPct: 100, resetsAt: expect.any(String) },
          ],
          limitHit: { windowId: 'weekly', resetsAt: expect.any(String) },
        });
      }
      t.signOut();
      const result = await t.call('usage.refresh');
      const usage = (result as { result: ProviderUsage[] }).result.find((u) => u.provider === 'minimax');
      expect(usage).toMatchObject({ available: false, windows: [] });
      expect(usage?.limitHit).toBeUndefined();
      expect(await t.pids()).toHaveLength(1);
    } finally {
      await stopUsage();
    }
  });

  it('keeps the last reading when a sign-in check gets no answer', async () => {
    const t = await setup({ status: 'signed-in' });
    try {
      await t.call('usage.refresh');
      // A probe that times out leaves the status unknown: that is not a sign-out.
      t.loseSignInAnswer();
      const result = await t.call('usage.refresh');
      const usage = (result as { result: ProviderUsage[] }).result.find((u) => u.provider === 'minimax');
      expect(usage?.windows).toMatchObject([
        { id: 'session', usedPct: 81 },
        { id: 'weekly', usedPct: 100 },
      ]);
      expect(await t.pids()).toHaveLength(1);
    } finally {
      await stopUsage();
    }
  });

  it('stops a probe that is still waiting for the panel when the daemon shuts down', async () => {
    const t = await setup({ render: false, status: 'signed-in' });
    const refresh = t.call('usage.refresh');
    try {
      const pid = await eventually(() =>
        t
          .pids()
          .then(([p]) => p)
          .catch(() => undefined),
      );
      expect(t.ctx.onStop).toHaveLength(1);
      await t.ctx.onStop[0]?.();
      await refresh;
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await stopUsage();
    }
  });
});
