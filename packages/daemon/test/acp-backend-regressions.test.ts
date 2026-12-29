import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/core/log.ts';
import { AcpBackend } from '../src/modules/agents/acp/backend.ts';
import { SessionConfig } from '../src/modules/agents/acp/config.ts';
import type { JsonRpcPeer } from '../src/modules/agents/acp/jsonrpc.ts';
import { ACP_PROFILES } from '../src/modules/agents/acp/profiles.ts';
import type { AcpConfigOption } from '../src/modules/agents/acp/types.ts';
import { recordingSink } from './claude-native-helpers.ts';

const log = createLogger('test', true);
/** A tiny ACP agent: signed in, one session whose model offers the efforts on/max. */
const AGENT_SCRIPT = `
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    let result = {};
    if (m.method === 'initialize')
      result = { protocolVersion: 1, agentInfo: { name: 'fixture', version: '1.0.0' },
        agentCapabilities: { auth: { status: true }, sessionCapabilities: {} } };
    else if (m.method === 'auth/status') result = { state: 'authenticated' };
    else if (m.method === 'session/new')
      result = { sessionId: 'session-1', configOptions: [{ id: 'thought', category: 'thought_level',
        type: 'select', currentValue: 'max', options: [{ value: 'on' }, { value: 'max' }] }] };
    if (m.method === 'session/prompt' && m.params.prompt?.[0]?.text === 'hit-limit') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'session-1', update: { sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: "You've hit your usage limit. Try again at 12:12 PM." } }
      } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id,
        error: { code: -32603, message: 'Internal error' } }) + '\\n');
      continue;
    }
    if ('id' in m) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
  }
});
`;
const AUTH_SETTLE_MS = 987_654;

function backend() {
  return new AcpBackend(ACP_PROFILES['codex-acp'], {
    resolveLaunch: () => ({
      command: process.execPath,
      args: ['--input-type=module', '-e', AGENT_SCRIPT],
      mock: true,
    }),
    log,
    appVersion: 'test',
    timeouts: { kill: 500, authSettle: AUTH_SETTLE_MS },
  });
}

const effortOption = (currentValue: string): AcpConfigOption => ({
  id: 'thought',
  category: 'thought_level',
  type: 'select',
  currentValue,
  options: [{ value: 'low' }, { value: 'high' }],
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ACP backend regressions', () => {
  it('distinguishes a removed worktree from a missing executable on resume', async () => {
    const { sink } = recordingSink();
    await expect(
      backend().start(
        {
          sessionId: 'old',
          cwd: `${process.cwd()}/removed-worktree-for-test`,
          mode: 'accept-edits',
          hub: null,
          env: {},
          resumeExternalId: 'old',
        },
        sink,
      ),
    ).rejects.toThrow(/working folder.*restore/i);
  });
  it('rejects a hub delivery when the adapter only emits a limit notice and internal error', async () => {
    const { sink } = recordingSink();
    const live = await backend().start(
      {
        sessionId: 'cadre-session',
        cwd: process.cwd(),
        mode: 'accept-edits',
        hub: null,
        env: {},
      },
      sink,
    );
    try {
      await expect(
        live.deliverHubMessage('hit-limit', 'parent', new AbortController().signal),
      ).rejects.toThrow('Internal error');
      expect(live.isAlive?.()).toBe(false);
    } finally {
      await live.close();
    }
  });

  it('models() merges the advertised efforts into the known union, keeping EffortInfo’s shape', async () => {
    const b = backend();
    b.noteEfforts({ efforts: ['low', 'high'], default: 'low' });
    await expect(b.models()).resolves.toEqual([]);
    expect(b.effortInfo()).toEqual({ efforts: ['low', 'on', 'high', 'max'], default: 'max' });
  }, 20_000);

  it('probe() clears its auth-settle timer when the sign-in status is known at once', async () => {
    const set = vi.spyOn(globalThis, 'setTimeout');
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    await expect(backend().probe()).resolves.toMatchObject({ installed: true });
    const i = set.mock.calls.findIndex((c) => c[1] === AUTH_SETTLE_MS);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(clear).toHaveBeenCalledWith(set.mock.results[i]?.value);
  }, 20_000);
});

describe('ACP SessionConfig.setEffort', () => {
  const config = (answer: string) => {
    const request = vi.fn().mockResolvedValue({ configOptions: [effortOption(answer)] });
    const { sink, log: sinkLog } = recordingSink();
    const c = new SessionConfig(backend(), { request } as unknown as JsonRpcPeer, sink, () => 'session-1');
    c.read({ configOptions: [effortOption('low')] });
    return { c, sinkLog };
  };

  it('rejects when the agent’s config options show it kept the old effort', async () => {
    const { c, sinkLog } = config('low');
    await expect(c.setEffort('high')).rejects.toMatchObject({
      code: 'conflict',
      message: 'The agent kept effort "low".',
    });
    expect(sinkLog.info.filter((i) => i.effort === 'high')).toEqual([]);
  });

  it('reports the switch when the agent confirms it', async () => {
    const { c, sinkLog } = config('high');
    await c.setEffort('high');
    expect(sinkLog.info.at(-1)).toEqual({ effort: 'high' });
  });
});
