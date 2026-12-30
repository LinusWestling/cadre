import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { envVar, type ProviderUsage, type SessionSummary } from '@aieditor/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RunningDaemon, startDaemon } from '../src/daemon.ts';
import { stopUsage } from '../src/modules/usage/index.ts';
import { testConfig } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';
import { connect } from './support/ws.ts';

const TOKEN = 'usage-test-token';

describe('usage over the daemon WebSocket', () => {
  let d: RunningDaemon;
  let dataDir: string;

  beforeAll(async () => {
    // Usage polls at startup: mock mode has no account limits and starts no real CLI.
    vi.stubEnv(envVar('MOCK_AGENTS'), '1');
    dataDir = await tempDir();
    d = await startDaemon(testConfig(dataDir, { desktopToken: TOKEN }));
    // `usage.refresh` re-probes login; never run the real installed agent CLIs here (8-19 s under load).
    vi.spyOn(d.ctx.sessions, 'probeAll').mockResolvedValue([]);
  });
  afterAll(async () => {
    await stopUsage();
    await d.stop();
    vi.unstubAllEnvs();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('snapshot lists providers as n/a, then a status-line drop file shows up once its session exists', async () => {
    const c = await connect(d.url, { token: TOKEN });
    // Requests sent before the handshake completes are not answered.
    expect(await c.next()).toMatchObject({ type: 'welcome' });
    await c.call('events.subscribe', { topics: ['usage.updated'] });
    const snap = await c.call('usage.snapshot');
    expect(snap.ok).toBe(true);
    const list = snap.result as ProviderUsage[];
    expect(list.map((u) => [u.provider, u.available])).toEqual([
      ['claude', false],
      ['codex', false],
      ['gemini', false],
      ['kimi', false],
      ['minimax', false],
      ['grok', false],
      ['muse', false],
      ['copilot', false],
      ['mistral', false],
    ]);

    // Session created through the registry; the file arrives as the shim would write it.
    // The live registry needs a real CLI to create a session; the usage store only asks `get(id)`.
    const s = {
      id: 'usage-test-session',
      provider: 'claude',
      backend: 'claude-native',
    } as unknown as SessionSummary;
    const realGet = d.ctx.sessions.get.bind(d.ctx.sessions);
    d.ctx.sessions.get = (id: string) => (id === s.id ? s : realGet(id));
    d.ctx.bus.emit('session.created', s);
    const dir = path.join(dataDir, 'usage', 'claude');
    await mkdir(dir, { recursive: true });
    const resets = Math.floor(Date.now() / 1000) + 3600;
    await writeFile(
      path.join(dir, `${s.id}.json`),
      JSON.stringify({
        rate_limits: { five_hour: { used_percentage: 55, resets_at: resets } },
        context_window: { total_input_tokens: 1000, context_window_size: 200000 },
      }),
    );

    const ev = await eventually(() =>
      c.events.map((e) => e.data as ProviderUsage).find((u) => u.provider === 'claude' && u.available),
    );
    expect(ev.windows[0]).toMatchObject({ id: 'session', usedPct: 55 });
    expect(ev.bySession?.[s.id]?.context).toEqual({ usedTokens: 1000, limitTokens: 200000 });

    const refreshed = await c.call('usage.refresh', { provider: 'claude' });
    expect(d.ctx.sessions.probeAll).toHaveBeenCalledWith(true);
    expect((refreshed.result as ProviderUsage[]).find((u) => u.provider === 'claude')?.source).toBe(
      'claude-statusline',
    );
    c.ws.close();
  });
});
