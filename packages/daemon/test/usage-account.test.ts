import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ProviderUsage } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedLaunch } from '../src/modules/agents/launch.ts';
import { ACCOUNT_POLL_MS, type AccountProvider, AccountUsage } from '../src/modules/usage/account.ts';
import { readClaudeUsage } from '../src/modules/usage/claude-command.ts';
import { registerUsage } from '../src/modules/usage/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const resets = Math.floor(Date.now() / 1000) + 3600;

/** Stand-ins for `codex app-server` and `kimi web --json`, with the shapes the real CLIs answered. */
const CODEX = `
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') console.log(JSON.stringify({ id, result: {} }));
  if (method === 'account/rateLimits/read') console.log(JSON.stringify({ id, result: { rateLimits: {
    primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: ${resets} },
    secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: ${resets} },
  } } }));
});
`;
const KIMI = `
const server = require('node:http').createServer((req, res) => {
  if (req.url !== '/api/v1/oauth/usage' || req.headers.authorization !== 'Bearer t') return res.writeHead(401).end();
  setTimeout(() => res.end(JSON.stringify({ data: { kind: 'ok', quota: { usages: {
    limit5h: { usedRatio: 0, resetAt: new Date(${resets} * 1000).toISOString() },
    monthTotal: { usedRatio: 0.1243 },
  } } } })), 75);
});
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ origin: 'http://127.0.0.1:' + server.address().port, token: 't' })));
`;

/** Stand-in for `claude -p /usage --output-format json`, with the text the real CLI printed. */
const CLAUDE = `
process.stdin.resume().on('end', () => process.stdout.write(JSON.stringify({ is_error: false, result:
  'You are currently using your subscription\\n\\nCurrent session: 46% used · 1h of 5h\\nCurrent week (all models): 40% used' })));
`;

describe('account limits asked from the CLIs', () => {
  it('polls from startup, reuses an in-flight probe, and stops on daemon shutdown', async () => {
    const dir = await tempDir();
    const script = async (name: string, source: string): Promise<ResolvedLaunch> => {
      const file = path.join(dir, `${name}.cjs`);
      await writeFile(file, source);
      return { command: process.execPath, args: [file], mock: false, installed: true, source: 'path' };
    };
    const launches = {
      claude: await script('claude', CLAUDE),
      codex: await script('codex', CODEX),
      kimi: await script('kimi', KIMI),
    };
    const t = await testContext();
    const launch = vi.fn((p: AccountProvider) => (p === 'minimax' ? null : launches[p]));
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const store = registerUsage(t.router, t.ctx, { accountLaunch: launch });
      const startup = await eventually(() => store.build('kimi').windows[0]);
      expect(startup.usedPct).toBe(0);
      expect(launch.mock.calls.filter(([p]) => p === 'kimi')).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(ACCOUNT_POLL_MS);
      const res = await t.call('usage.refresh');
      expect(res.ok).toBe(true);
      const list = (res as { result: ProviderUsage[] }).result;
      const windows = (p: string) =>
        list.find((u) => u.provider === p)?.windows.map((w) => [w.label, w.usedPct]);
      expect(windows('codex')).toEqual([
        ['5-hour', 3],
        ['7-day', 16],
      ]);
      expect(windows('claude')).toEqual([
        ['5-hour', 46],
        ['7-day', 40],
      ]);
      expect(windows('kimi')).toEqual([
        ['5-hour', 0],
        ['monthly', 12.4],
      ]);
      expect(store.build('kimi').windows[0]?.asOf).not.toBe(startup.asOf);
      expect(launch.mock.calls.filter(([p]) => p === 'kimi')).toHaveLength(2);

      for (const stop of t.ctx.onStop.splice(0)) await stop();
      await vi.advanceTimersByTimeAsync(2 * ACCOUNT_POLL_MS);
      expect(launch.mock.calls.filter(([p]) => p === 'kimi')).toHaveLength(2);
    } finally {
      for (const stop of t.ctx.onStop.splice(0)) await stop();
      vi.useRealTimers();
    }
  });
});

it('does not ask Claude while a session reported by itself a moment ago, except on Refresh', async () => {
  const launch = vi.fn(() => null);
  let at = Date.now();
  const account = new AccountUsage(
    launch,
    '/',
    () => {},
    async () => null,
    () => at,
  );
  await account.read('claude');
  expect(launch).not.toHaveBeenCalled();
  await account.read('claude', true);
  expect(launch).toHaveBeenCalledTimes(1);
  at = Date.now() - ACCOUNT_POLL_MS;
  await account.read('claude');
  expect(launch).toHaveBeenCalledTimes(2);
  await account.stop();
});

describe('readClaudeUsage', () => {
  const now = Date.parse('2026-12-16T18:25:00Z');
  const answer = (result: string, over = {}) => JSON.stringify({ is_error: false, result, ...over });

  it('reads both plan windows with their reset times', () => {
    const text = [
      'You are currently using your subscription to power your Claude Code usage',
      '',
      'Current session: 46% used · 4h 55m of 5h · resets Dec 16 at 7:30pm (Europe/Stockholm)',
      'Current week (all models): 40% used · day 3 of 7 · resets Dec 21 at 8am (Europe/Stockholm)',
      'Current week (Fable): 0% used · resets Dec 21 at 8am (Europe/Stockholm)',
    ].join('\n');
    expect(readClaudeUsage(answer(text), now)).toEqual({
      source: 'cli-command',
      windows: [
        { id: 'session', label: '5-hour', usedPct: 46, resetsAt: '2026-12-16T18:30:00.000Z' },
        { id: 'weekly', label: '7-day', usedPct: 40, resetsAt: '2026-12-21T07:00:00.000Z' },
      ],
    });
  });

  it('finds the year of a date, and leaves out one that has passed', () => {
    const reset = (when: string, at: string) =>
      readClaudeUsage(answer(`Current session: 1% used · resets ${when}`), Date.parse(at))?.windows?.[0]
        ?.resetsAt;
    expect(reset('Jan 2 at 8am (UTC)', '2026-12-30T10:00:00Z')).toBe('2027-01-02T08:00:00.000Z');
    expect(reset('7:30pm (UTC)', '2026-12-30T10:00:00Z')).toBe('2026-12-30T19:30:00.000Z');
    expect(reset('Dec 30 at 9am (UTC)', '2026-12-30T10:00:00Z')).toBeUndefined();
  });

  it('says nothing without plan windows', () => {
    expect(readClaudeUsage('', now)).toBeNull();
    expect(readClaudeUsage(answer('You are using an API key'), now)).toBeNull();
    expect(readClaudeUsage(answer('Current session: 1% used', { is_error: true }), now)).toBeNull();
  });
});
