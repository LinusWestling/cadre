import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ProviderUsage } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedLaunch } from '../src/modules/agents/launch.ts';
import { ACCOUNT_POLL_MS, type AccountProvider } from '../src/modules/usage/account.ts';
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

describe('account limits for Codex and Kimi', () => {
  it('polls from startup, reuses an in-flight probe, and stops on daemon shutdown', async () => {
    const dir = await tempDir();
    const script = async (name: string, source: string): Promise<ResolvedLaunch> => {
      const file = path.join(dir, `${name}.cjs`);
      await writeFile(file, source);
      return { command: process.execPath, args: [file], mock: false, installed: true, source: 'path' };
    };
    const launches = { codex: await script('codex', CODEX), kimi: await script('kimi', KIMI) };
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
