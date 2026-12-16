import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RpcError } from '../jsonrpc.ts';
import { MOCK_AGENT_CLI, startInProcess, startProcess } from '../testing.ts';

let seedRoot: string;
let seedRepo: string;
const dirs: string[] = [];

beforeAll(async () => {
  const mod = (await import(path.resolve(__dirname, '../../../../scripts/qa-seed.mjs'))) as {
    seed(out?: string): Promise<{ root: string; repo: string }>;
  };
  const s = await mod.seed();
  seedRoot = s.root;
  seedRepo = s.repo;
}, 60_000);

afterAll(() => {
  for (const d of [seedRoot, ...dirs]) if (d) rmSync(d, { recursive: true, force: true });
});

/** A private copy of the seed's work tree (files only), so edits don't leak between tests. */
function checkout(): string {
  const d = mkdtempSync(path.join(os.tmpdir(), 'mock-agent-cwd-'));
  dirs.push(d);
  cpSync(seedRepo, d, { recursive: true, filter: (src) => !src.includes(`${path.sep}.git`) });
  return d;
}

const kinds = (ups: { sessionUpdate: string }[]) => ups.map((u) => u.sessionUpdate);

describe('initialize per persona', () => {
  it.each([
    ['claude', undefined, 'auto', ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']],
    ['codex', undefined, 'agent', ['read-only', 'workspace-write', 'agent', 'agent-full-access']],
    ['gemini', undefined, 'default', ['default', 'autoEdit', 'plan', 'yolo']],
    ['gemini', 'antigravity-acp', 'auto', ['default', 'accept-edits', 'auto']],
    ['kimi', undefined, 'default', ['default', 'plan', 'auto', 'yolo']],
    ['minimax', undefined, 'default', ['default', 'plan']],
  ])('%s %s', async (as, backend, initialMode, modeIds) => {
    const c = startInProcess({ as, ...(backend ? { backend } : {}) });
    const init = (await c.initialize()) as {
      protocolVersion: number;
      agentCapabilities: { sessionCapabilities: Record<string, unknown>; loadSession: boolean };
      authMethods: { id: string; type?: string }[];
    };
    expect(init.protocolVersion).toBe(1);
    expect(init.agentCapabilities.loadSession).toBe(true);
    const s = await c.newSession(checkout());
    expect(s.modes.currentModeId).toBe(initialMode);
    expect(
      (s.modes as unknown as { availableModes: { id: string }[] }).availableModes.map((m) => m.id),
    ).toEqual(modeIds);
    if (as === 'gemini' && !backend) expect(init.agentCapabilities.sessionCapabilities).toEqual({});
    if (as === 'claude') expect(init.authMethods.map((m) => m.id)).toEqual(['console-login']);
    c.close();
  });

  it('hides terminal auth methods from a client that cannot run them', async () => {
    const c = startInProcess({ as: 'kimi' });
    const init = (await c.initialize({})) as { authMethods: unknown[] };
    expect(init.authMethods).toEqual([]);
  });
});

describe('default scenario', () => {
  it.each(['claude', 'codex', 'gemini', 'kimi'])(
    '%s: streams, calls tools and really edits files',
    async (as) => {
      const cwd = checkout();
      const c = startInProcess({ as });
      await c.initialize();
      const { sessionId } = await c.newSession(cwd);
      const res = await c.prompt(sessionId, 'Draw today’s tide curve for the selected station.');
      expect(res.stopReason).toBe('end_turn');
      const ups = c.of(sessionId);
      expect(kinds(ups)).toContain('agent_message_chunk');
      expect(kinds(ups)).toContain('agent_thought_chunk');
      expect(c.of(sessionId, 'session_info_update')[0]).toMatchObject({ title: 'Tide chart view' });
      const calls = c.of(sessionId, 'tool_call');
      expect(calls.map((u) => u.kind)).toEqual([
        'search',
        'read',
        'read',
        'edit',
        'execute',
        'edit',
        'edit',
        'execute',
      ]);
      const done = c.of(sessionId, 'tool_call_update').filter((u) => u.status === 'completed');
      expect(done).toHaveLength(8);
      // real edits
      expect(readFileSync(path.join(cwd, 'src/lib/interpolate.ts'), 'utf8')).toContain(
        'Math.cos(Math.PI * f)',
      );
      expect(readFileSync(path.join(cwd, 'src/chart/TideChart.tsx'), 'utf8')).toContain('<polyline');
      expect(existsSync(path.join(cwd, 'outputs/tide-curve-8454000.svg'))).toBe(true);
      // diff content on the edit
      const diff = c
        .of(sessionId, 'tool_call_update')
        .flatMap((u) => (u.content as { type: string; path?: string }[] | undefined) ?? [])
        .find((x) => x.type === 'diff');
      expect(diff?.path).toBe(path.join(cwd, 'src/lib/interpolate.ts'));
      // live output: the execute card grows line by line
      const typecheckId = calls.find((u) => u.title === 'npm run typecheck')?.toolCallId;
      const live = c
        .of(sessionId, 'tool_call_update')
        .filter((u) => u.toolCallId === typecheckId && u.content);
      expect(live.length).toBeGreaterThan(5);
      c.close();
    },
  );

  it('later turns without a tag run the short chat scenario; tags pick and are stripped', async () => {
    const c = startInProcess({ as: 'codex' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await c.prompt(sessionId, 'hello #scenario:chat');
    await c.prompt(sessionId, 'and again');
    expect(c.of(sessionId, 'tool_call').map((u) => u.kind)).toEqual(['read', 'read']);
    await expect(c.prompt(sessionId, '#scenario:nope')).rejects.toThrow(/unknown scenario/);
  });
});

describe('permissions follow the mode', () => {
  async function run(
    as: string,
    modeId: string,
    scenario = 'permissions',
    policy?: 'reject_once' | 'allow_always',
  ) {
    const c = startInProcess({ as });
    if (policy) c.policy = () => policy;
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await c.peer.request('session/set_mode', { sessionId, modeId });
    const res = await c.prompt(sessionId, `#scenario:${scenario}`);
    return { c, sessionId, res, asked: c.permissions.map((p) => p.toolCall.title) };
  }

  it('claude acceptEdits: asks for shell, network, outside-repo; not for edits or in-scope rm', async () => {
    const { asked } = await run('claude', 'acceptEdits');
    expect(asked).toEqual([
      'Read ../shared-config/tide.json',
      'npm install d3-shape',
      'api.tidesandcurrents.noaa.gov · station 8454000',
      'npm test',
    ]);
  });

  it('claude default (ask all): asks before every edit and command too', async () => {
    const { asked } = await run('claude', 'default');
    expect(asked).toContain('rm -rf coverage');
    expect(asked).toContain('Edit README.md');
  });

  it('codex workspace-write: sandboxed shell runs unasked, network asks', async () => {
    const { asked } = await run('codex', 'workspace-write');
    expect(asked).toEqual([
      'Read ../shared-config/tide.json',
      'npm install d3-shape',
      'api.tidesandcurrents.noaa.gov · station 8454000',
    ]);
  });

  it('gemini autoEdit: web fetch unasked; kimi default: fetch unasked, shell asks', async () => {
    expect((await run('gemini', 'autoEdit')).asked).not.toContain(
      'api.tidesandcurrents.noaa.gov · station 8454000',
    );
    const k = await run('kimi', 'default');
    expect(k.asked).not.toContain('api.tidesandcurrents.noaa.gov · station 8454000');
    expect(k.asked).toContain('npm test');
  });

  it('yolo asks nothing', async () => {
    for (const [as, mode] of [
      ['claude', 'bypassPermissions'],
      ['codex', 'agent-full-access'],
      ['gemini', 'yolo'],
      ['kimi', 'yolo'],
    ] as const)
      expect((await run(as, mode)).asked).toEqual([]);
  });

  it('reject_once fails the call and leaves the file alone', async () => {
    const { c, sessionId, res } = await run('claude', 'default', 'revert', 'reject_once');
    expect(res.stopReason).toBe('end_turn');
    const failed = c.of(sessionId, 'tool_call_update').filter((u) => u.status === 'failed');
    expect(failed).toHaveLength(2);
  });

  it('allow_always is remembered for the session', async () => {
    const { c, sessionId } = await run('claude', 'acceptEdits', 'long-output', 'allow_always');
    expect(c.permissions).toHaveLength(1);
    await c.prompt(sessionId, '#scenario:long-output');
    expect(c.permissions).toHaveLength(1);
  });

  it('a cancelled permission ends the turn as cancelled', async () => {
    const c = startInProcess({ as: 'claude' });
    c.policy = () => 'cancelled';
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await c.peer.request('session/set_mode', { sessionId, modeId: 'acceptEdits' });
    expect((await c.prompt(sessionId, '#scenario:long-output')).stopReason).toBe('cancelled');
  });
});

describe('plan mode', () => {
  it('holds edits back, sends the plan and asks to switch; approval runs them', async () => {
    const cwd = checkout();
    const before = readFileSync(path.join(cwd, 'src/ui/StationSearch.tsx'), 'utf8');
    const c = startInProcess({ as: 'claude' });
    let approve = false;
    c.policy = (req) =>
      req.toolCall.kind === 'switch_mode' ? (approve ? 'allow_always' : 'reject_once') : 'allow_once';
    await c.initialize();
    const { sessionId } = await c.newSession(cwd);
    await c.peer.request('session/set_mode', { sessionId, modeId: 'plan' });
    await c.prompt(sessionId, '#scenario:plan');
    expect(readFileSync(path.join(cwd, 'src/ui/StationSearch.tsx'), 'utf8')).toBe(before);
    expect(c.of(sessionId, 'plan')).toHaveLength(1);
    expect(c.permissions.at(-1)?.toolCall.title).toBe('Ready to code?');
    // Nothing claims results before the plan is approved, and the plan text starts on its own line.
    const said = c
      .of(sessionId, 'agent_message_chunk')
      .map((u) => (u.content as { text: string }).text)
      .join('');
    expect(said).not.toContain('tests pass');
    expect(said).toMatch(/\n\nHere is the plan/);
    expect(c.of(sessionId, 'plan')[0]?.entries).not.toContainEqual(
      expect.objectContaining({ content: 'text' }),
    );

    approve = true;
    await c.prompt(sessionId, '#scenario:plan');
    expect(readFileSync(path.join(cwd, 'src/ui/StationSearch.tsx'), 'utf8')).toContain('useDebounced');
    expect(c.of(sessionId, 'current_mode_update').at(-1)).toMatchObject({ currentModeId: 'acceptEdits' });
  });

  it('codex has no plan mode', async () => {
    const c = startInProcess({ as: 'codex' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await expect(c.peer.request('session/set_mode', { sessionId, modeId: 'plan' })).rejects.toMatchObject({
      code: -32602,
    });
  });
});

describe('sub-agents per persona', () => {
  it('claude with the subagents capability: a nested child session', async () => {
    const c = startInProcess({ as: 'claude' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await c.prompt(sessionId, '#scenario:subagent');
    const sub = c.of(sessionId, 'subagent_update');
    expect(sub[0]).toMatchObject({ title: 'Explore chart libraries', state: { state: 'running' } });
    expect(sub.at(-1)).toMatchObject({ state: { state: 'idle', stopReason: 'end_turn' } });
    const childId = sub[0]?.sessionId as string;
    const firstChild = c.updates.findIndex((u) => u.sessionId === childId);
    const announce = c.updates.findIndex((u) => u.update.sessionUpdate === 'subagent_update');
    expect(announce).toBeLessThan(firstChild);
    expect(c.of(childId, 'tool_call').map((u) => u.kind)).toEqual(['search', 'fetch', 'read']);
    await expect(c.prompt(childId, 'hi')).rejects.toMatchObject({ code: -32602 });
  });

  it('claude without the capability: child calls carry _meta.claudeCode.parentToolUseId', async () => {
    const c = startInProcess({ as: 'claude' });
    await c.initialize({});
    const { sessionId } = await c.newSession(checkout());
    await c.prompt(sessionId, '#scenario:subagent');
    expect(c.of(sessionId, 'subagent_update')).toEqual([]);
    const marked = c
      .of(sessionId, 'tool_call')
      .filter((u) => (u._meta as { claudeCode?: unknown })?.claudeCode);
    expect(marked).toHaveLength(3);
  });

  it('kimi and gemini: one opaque tool call with the result only', async () => {
    for (const [as, tool] of [
      ['kimi', 'Agent'],
      ['gemini', 'invoke_agent'],
    ]) {
      const c = startInProcess({ as: as as string });
      await c.initialize();
      const { sessionId } = await c.newSession(checkout());
      await c.prompt(sessionId, '#scenario:subagent');
      expect(c.of(sessionId, 'subagent_update')).toEqual([]);
      expect(c.of(sessionId, 'tool_call').map((u) => u.title)).toEqual([
        `${tool}: Explore chart libraries`,
        'Read src/chart/TideChart.tsx',
      ]);
    }
  });
});

describe('sessions', () => {
  it('cancel stops a running turn and emits its final usage once', async () => {
    const c = startInProcess({ as: 'codex', env: { MOCK_SPEED: '1' } });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await new Promise((r) => setTimeout(r, 0));
    const before = c.of(sessionId, 'usage_update').length;
    const p = c.prompt(sessionId, '#scenario:long-output');
    await new Promise((r) => setTimeout(r, 300));
    c.peer.notify('session/cancel', { sessionId });
    expect((await p).stopReason).toBe('cancelled');
    const usage = c.of(sessionId, 'usage_update');
    expect(usage).toHaveLength(before + 1);
    expect(usage.at(-1)?.used).toBeGreaterThan(0);
  });

  it('load replays history; list and resume per capability', async () => {
    const env = { MOCK_STATE_DIR: mkdtempSync(path.join(os.tmpdir(), 'mock-state-')) };
    dirs.push(env.MOCK_STATE_DIR);
    const cwd = checkout();
    const a = startInProcess({ as: 'claude', env });
    await a.initialize();
    const { sessionId } = await a.newSession(cwd);
    await a.prompt(sessionId, 'hi #scenario:chat');
    a.close();

    const b = startInProcess({ as: 'claude', env });
    await b.initialize();
    const list = (await b.peer.request('session/list', { cwd })) as { sessions: { sessionId: string }[] };
    expect(list.sessions.map((s) => s.sessionId)).toContain(sessionId);
    await b.peer.request('session/load', { sessionId, cwd, mcpServers: [] });
    expect(kinds(b.of(sessionId))).toContain('user_message_chunk');
    expect(b.of(sessionId, 'user_message_chunk')[0]).toMatchObject({ content: { text: 'hi' } });

    const g = startInProcess({ as: 'gemini', env });
    await g.initialize();
    await expect(g.peer.request('session/list', {})).rejects.toMatchObject({ code: -32601 });
  });
});

describe('failures', () => {
  it('an RpcError turn still bumps and emits usage exactly once', async () => {
    const c = startInProcess({ as: 'codex' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await new Promise((r) => setTimeout(r, 0));
    const before = c.of(sessionId, 'usage_update').length;
    await expect(c.prompt(sessionId, '#scenario:usage-limit')).rejects.toMatchObject({ code: -32003 });
    // The scenario's own usage step reports 96 %; the failed turn then reports 100 % exactly once.
    const usage = c.of(sessionId, 'usage_update').slice(before);
    const full = usage.filter(
      (u) =>
        (u as { _meta?: { codex?: { rateLimits?: { primary?: { usedPercent?: number } } } } })._meta?.codex
          ?.rateLimits?.primary?.usedPercent === 100,
    );
    expect(usage).toHaveLength(2);
    expect(full).toHaveLength(1);
    expect(usage.at(-1)).toMatchObject({
      used: expect.any(Number),
      _meta: { codex: { rateLimits: { primary: { usedPercent: 100 } } } },
    });
    expect(usage.at(-1)?.used).toBeGreaterThan(0);
  });

  it('expired login: -32000 on prompt, then on new, until authenticate', async () => {
    const c = startInProcess({ as: 'codex' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    const err = await c.prompt(sessionId, '#scenario:login-expired').catch((e: RpcError) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect((err as RpcError).code).toBe(-32000);
    await expect(c.newSession(checkout())).rejects.toMatchObject({ code: -32000 });
    expect(await c.peer.request('auth/status')).toMatchObject({ state: 'unauthenticated' });
    await c.peer.request('authenticate', { methodId: 'api-key' });
    await expect(c.newSession(checkout())).resolves.toHaveProperty('sessionId');
    // login-expired keeps rejecting (a CLI that is still signed out).
    await expect(c.prompt(sessionId, '#scenario:login-expired')).rejects.toMatchObject({ code: -32000 });
  });

  it('login-expired-once: the retry after sign-in goes through', async () => {
    const c = startInProcess({ as: 'claude' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await expect(c.prompt(sessionId, '#scenario:login-expired-once')).rejects.toMatchObject({ code: -32000 });
    c.agent.signIn(); // what the terminal login (`mock-agent acp --as claude --login`) does
    const retry = await c.prompt(sessionId, '#scenario:login-expired-once');
    expect(retry.stopReason).toBe('end_turn');
    expect(JSON.stringify(c.of(sessionId, 'agent_message_chunk'))).toContain('Signed in again');
  });

  it('the login command of Claude itself signs its ACP agent in too', async () => {
    const c = startInProcess({ as: 'claude' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    await expect(c.prompt(sessionId, '#scenario:login-expired-once')).rejects.toMatchObject({ code: -32000 });
    execFileSync(
      process.execPath,
      ['--conditions=development', MOCK_AGENT_CLI, 'claude-tui', 'auth', 'login'],
      {
        env: c.agent.env,
      },
    );
    expect(c.agent.authenticated()).toBe(true);
  });

  it('hub-login-expired: the prompt sent again after the login does not start a second child', async () => {
    const c = startInProcess({ as: 'claude' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    const calls = () => c.of(sessionId, 'tool_call').length;
    await expect(c.prompt(sessionId, '#scenario:hub-login-expired')).rejects.toMatchObject({ code: -32000 });
    const first = calls();
    expect(first).toBeGreaterThan(0);
    c.agent.signIn();
    await c.prompt(sessionId, '#scenario:hub-login-expired');
    expect(calls()).toBe(first);
  });

  it('MOCK_AUTH=expired fails session/new', async () => {
    const c = startInProcess({ as: 'kimi', env: { MOCK_AUTH: 'expired' } });
    await c.initialize();
    await expect(c.newSession(checkout())).rejects.toMatchObject({ code: -32000 });
  });

  it('crash exits 1 mid-turn', async () => {
    const c = startInProcess({ as: 'claude' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    void c.prompt(sessionId, '#scenario:crash').catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    expect(c.exited).toBe(1);
  });
});

describe('the real CLI process', () => {
  it('runs as a child process over stdio', async () => {
    const c = startProcess({ as: 'gemini' });
    await c.initialize();
    const { sessionId } = await c.newSession(checkout());
    expect((await c.prompt(sessionId, 'hi #scenario:chat')).stopReason).toBe('end_turn');
    c.close();
  });
});
