// W2 against W0's mock ACP agent personas on the QA seed.
// Covers the §W2 done list: prompt, streaming, tool calls, real edits, permission allow/deny in all
// four modes, a sub-agent, cancel, resume, crash, expired login, rate limit (+ quota).
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  ApprovalMode,
  BackendId,
  ChatItem,
  PermissionRequest,
  ProviderId,
  SessionState,
} from '@aieditor/shared';
import { BACKEND_PROVIDER, envVar } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { writeScenarioFiles } from '../../../scripts/qa-seed.mjs';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { AcpBackend } from '../src/modules/agents/acp/backend.ts';
import { ACP_PROFILES } from '../src/modules/agents/acp/profiles.ts';
import { MOCK_AGENT_ENTRY, resolveLaunch } from '../src/modules/agents/launch.ts';
import { registerSessions } from '../src/modules/sessions/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SettingsStore } from '../src/modules/settings/store.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const log = createLogger('test', true);
type AcpBackendId = keyof typeof ACP_PROFILES;

interface Rig {
  reg: LiveSessionRegistry;
  cwd: string;
  asked: PermissionRequest[];
  /** How to answer the next permission requests (default: allow once). */
  answer: (p: PermissionRequest) => 'allow' | 'deny' | 'hold';
  env: Record<string, string>;
  dataDir: string;
}

const rigs: Rig[] = [];
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.reg.stopAll();
});

async function rig(
  opts: {
    queue?: boolean;
    speed?: string;
    env?: Record<string, string>;
    dataDir?: string;
    stateDir?: string;
  } = {},
) {
  const cwd = await tempDir('w2-mock-repo-');
  writeScenarioFiles(cwd);
  const dataDir = opts.dataDir ?? (await tempDir('w2-mock-data-'));
  const stateDir = opts.stateDir ?? (await tempDir('w2-mock-state-'));
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    MOCK_STATE_DIR: stateDir,
    MOCK_SPEED: opts.speed ?? '0',
    ...opts.env,
  };
  const bus = new EventBus();
  const settings = new SettingsStore(dataDir);
  await settings.load();
  if (opts.queue) await settings.patch({ whileWorking: 'queue' });
  const reg = new LiveSessionRegistry({ dataDir, bus, log, settings, env: () => env });
  await reg.load();
  for (const profile of Object.values(ACP_PROFILES)) {
    reg.registerBackend(
      new AcpBackend(profile, {
        resolveLaunch: (b: BackendId) => resolveLaunch(b, { env: { ...env, [envVar('MOCK_AGENTS')]: '1' } }),
        log,
        appVersion: 'test',
        timeouts: { kill: 500 },
        env: () => env,
      }),
    );
  }
  const r: Rig = { reg, cwd, asked: [], answer: () => 'allow', env, dataDir };
  bus.onAny((topic, data) => {
    if (topic !== 'permission.requested') return;
    const p = data as PermissionRequest;
    r.asked.push(p);
    const how = r.answer(p);
    if (how === 'hold') return;
    const opt = p.options.find((o) => o.kind === (how === 'allow' ? 'allow_once' : 'reject_once'));
    if (opt) void reg.respondPermission(p.id, opt.id, 'desktop');
  });
  rigs.push(r);
  return r;
}

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
async function until(reg: LiveSessionRegistry, id: string, states: SessionState[], timeoutMs = 15_000) {
  await settle();
  return reg.waitFor(id, states, { timeoutMs });
}
const tools = (items: ChatItem[]) => items.flatMap((i) => (i.kind === 'tool' ? [i.toolCall] : []));
const agentText = (items: ChatItem[]) => items.flatMap((i) => (i.kind === 'agent' ? [i.text] : [])).join('');
const systems = (items: ChatItem[], code?: string) =>
  items.filter((i) => i.kind === 'system' && (!code || i.code === code));

async function start(r: Rig, backend: AcpBackendId, prompt: string, mode?: ApprovalMode) {
  const s = await r.reg.create({
    repoId: 'tide',
    cwd: r.cwd,
    provider: BACKEND_PROVIDER[backend] as ProviderId,
    backend,
    ...(mode ? { mode } : {}),
    prompt,
  });
  return s.id;
}

describe('W2 × W0 mock personas', () => {
  it.each(Object.keys(ACP_PROFILES) as AcpBackendId[])(
    '%s: admits Connect prompts only for reviewed backends in confirmed modes',
    async (backend) => {
      const r = await rig();
      const id = await start(
        r,
        backend,
        '#scenario:chat hello',
        ACP_PROFILES[backend].cliApprovals ? 'ask' : 'accept-edits',
      );
      await until(r.reg, id, ['idle']);
      const { ctx, router, call } = await testContext();
      registerSessions(router, { ...ctx, sessions: r.reg }, { newWorktree: async () => '' });
      try {
        const params = { sessionId: id, text: '#scenario:chat check' };
        const result = await call('session.prompt', params, {
          ...device,
          connect: new AbortController().signal,
        });
        const reviewed = [
          'codex-acp',
          'claude-acp',
          'gemini-cli-acp',
          'antigravity-acp',
          'kimi-acp',
          'minimax-acp',
        ];
        if (reviewed.includes(backend)) expect(result).toMatchObject({ ok: true });
        else {
          expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
          expect(r.reg.items(id).some((i) => i.kind === 'user' && i.source === 'device')).toBe(false);
          expect(await call('session.prompt', params, device)).toMatchObject({ ok: true });
        }
        await until(r.reg, id, ['idle']);
        expect(r.reg.items(id).find((i) => i.kind === 'user' && i.source === 'device')).toMatchObject({
          delivery: 'sent',
        });
      } finally {
        for (const stop of ctx.onStop) await stop();
      }
    },
    30_000,
  );

  it('probes every persona: installed, mock, signed in, persona mode table', async () => {
    const { reg } = await rig();
    const infos = await reg.probeAll(true);
    for (const b of Object.keys(ACP_PROFILES)) {
      expect(infos.find((i) => i.backend === b)).toMatchObject({
        installed: true,
        mock: true,
        login: { status: 'signed-in' },
      });
    }
    const native = (b: string, m: ApprovalMode) =>
      infos.find((i) => i.backend === b)?.modes.find((x) => x.mode === m)?.native;
    expect(native('codex-acp', 'plan')).toBeNull();
    expect(native('codex-acp', 'accept-edits')).toBe('workspace-write');
    expect(native('kimi-acp', 'ask')).toBeNull();
    expect(native('claude-acp', 'yolo')).toBe('bypassPermissions');
    expect(native('gemini-cli-acp', 'accept-edits')).toBe('autoEdit');
    expect(native('minimax-acp', 'accept-edits')).toBe('auto');
  });

  it.each(['grok', 'muse', 'copilot', 'mistral'] as const)(
    '%s uses its own model catalog and permission requests',
    async (provider) => {
      const r = await rig();
      const backend = `${provider}-acp` as const;
      const info = await r.reg.backend(backend)!.probe();
      expect(info.loginCommand).toContain(MOCK_AGENT_ENTRY);
      const options = await r.reg.models(backend);
      expect(options.map((o) => o.id)).toEqual([`mock-${provider}-small`, `mock-${provider}-large`]);
      const s = await r.reg.create({
        repoId: 'tide',
        cwd: r.cwd,
        provider,
        model: options[1]!.id,
        prompt: '#scenario:permissions',
      });
      await until(r.reg, s.id, ['idle']);
      expect(r.reg.get(s.id)).toMatchObject({
        backend,
        model: options[1]!.id,
        mode: provider === 'mistral' ? 'accept-edits' : 'ask',
      });
      expect(r.asked.length).toBeGreaterThan(0);
      if (provider === 'mistral') {
        await r.reg.setMode(s.id, 'ask');
        expect(r.reg.get(s.id)?.mode).toBe('ask');
      } else {
        await expect(r.reg.setMode(s.id, 'accept-edits')).rejects.toThrow();
        await expect(start(r, backend, 'ignored', 'accept-edits')).rejects.toThrow();
      }
    },
    30000,
  );

  it('MiniMax uses the ACP login gate, reports models, and switches model, effort and independent modes', async () => {
    const r = await rig({ env: { MOCK_AUTH: 'signed-out' } });
    const backend = r.reg.backend('minimax-acp')!;
    const signedOut = await backend.probe();
    expect(signedOut).toMatchObject({ installed: true, login: { status: 'signed-out' } });
    const [command, ...args] = signedOut.loginCommand ?? [];
    expect(args.slice(-3)).toEqual(['login', '--region', 'global']);
    execFileSync(command!, args, { env: r.env });
    expect((await backend.probe()).login.status).toBe('signed-in');

    expect(await r.reg.models('minimax-acp')).toEqual([
      { id: 'minimax/MiniMax-M4', label: 'M4' },
      { id: 'minimax/MiniMax-M3.1-Flash', label: 'M3.1-Flash' },
    ]);
    const s = await r.reg.create({
      repoId: 'tide',
      cwd: r.cwd,
      provider: 'minimax',
      model: 'minimax/MiniMax-M3.1-Flash',
      effort: 'high',
      mode: 'plan',
    });
    await until(r.reg, s.id, ['idle']);
    expect(r.reg.get(s.id)).toMatchObject({
      backend: 'minimax-acp',
      model: 'minimax/MiniMax-M3.1-Flash',
      effort: 'high',
      mode: 'plan',
    });
    await r.reg.setModel(s.id, 'minimax/MiniMax-M4');
    await r.reg.setEffort(s.id, 'xhigh');
    await r.reg.setMode(s.id, 'yolo', { confirmYolo: true });
    await r.reg.prompt(s.id, '#scenario:default Draw the tide curve', 'desktop');
    await until(r.reg, s.id, ['idle']);
    expect(r.asked).toHaveLength(0);
    expect(r.reg.get(s.id)).toMatchObject({ model: 'minimax/MiniMax-M4', effort: 'xhigh', mode: 'yolo' });
  }, 30_000);

  it.each(Object.keys(ACP_PROFILES) as AcpBackendId[])(
    '%s: default scenario streams, runs tools, really edits, takes the CLI title',
    async (backend) => {
      const r = await rig();
      const id = await start(r, backend, '#scenario:default Draw the tide curve');
      await until(r.reg, id, ['idle']);
      const items = r.reg.items(id);
      expect(items[0]).toMatchObject({ kind: 'user' });
      expect(agentText(items).length).toBeGreaterThan(20);
      const calls = tools(items);
      expect(calls.length).toBeGreaterThan(2);
      expect(calls.every((c) => ['completed', 'failed'].includes(c.status))).toBe(true);
      const edit = calls.find((c) => c.changes?.length);
      expect(edit?.changes?.[0]).toMatchObject({ revertible: true });
      const rel = edit?.changes?.[0]?.path ?? '';
      const after = await readFile(path.join(r.cwd, rel), 'utf8');
      expect(after).toContain('cos');
      expect(r.reg.get(id)?.title).toBe('Tide chart view');
      // ag-revert: undo it from the card.
      const res = await r.reg.revertEdit(id, edit?.id ?? '');
      expect(res.ok).toBe(true);
      expect(await readFile(path.join(r.cwd, rel), 'utf8')).not.toBe(after);
    },
    30_000,
  );

  it('keeps a per-session summary of the last tool calls (the sidebar one-liner)', async () => {
    const r = await rig();
    const id = await start(r, 'claude-acp', '#scenario:default Draw the tide curve');
    await until(r.reg, id, ['idle']);
    const s = r.reg.get(id);
    const all = tools(r.reg.items(id)).filter((c) => c.kind !== 'think');
    expect(s?.toolCount).toBe(all.length);
    expect(s?.recent?.length).toBe(Math.min(5, all.length));
    expect(s?.recent?.at(-1)).toMatchObject({ status: all.at(-1)?.status });
    expect(s?.recent?.every((c) => c.title.length > 0 && c.id.length > 0)).toBe(true);
  }, 30_000);

  it('claude: permission prompts in all four modes (ask > accept-edits > yolo = 0; plan holds then switches)', async () => {
    const count: Partial<Record<ApprovalMode, number>> = {};
    for (const mode of ['ask', 'accept-edits'] as const) {
      const r = await rig();
      const id = await start(r, 'claude-acp', '#scenario:permissions', mode);
      await until(r.reg, id, ['idle']);
      count[mode] = r.asked.length;
      expect(tools(r.reg.items(id)).every((c) => c.status === 'completed')).toBe(true);
    }
    expect(count.ask).toBeGreaterThan(count['accept-edits'] ?? 0);
    expect(count['accept-edits']).toBeGreaterThan(0);

    // Yolo: switched with the confirm, then nothing asks.
    const y = await rig();
    const yid = await start(y, 'claude-acp', '#scenario:chat hi', 'accept-edits');
    await until(y.reg, yid, ['idle']);
    await expect(y.reg.setMode(yid, 'yolo')).rejects.toMatchObject({ code: 'forbidden' });
    await y.reg.setMode(yid, 'yolo', { confirmYolo: true });
    await y.reg.prompt(yid, '#scenario:permissions', 'desktop');
    await until(y.reg, yid, ['idle']);
    expect(y.asked).toEqual([]);
    expect(tools(y.reg.items(yid)).filter((c) => c.status === 'completed').length).toBeGreaterThan(4);

    // Plan: edits and commands are held back, then "Ready to code?" switches the mode.
    const p = await rig();
    const pid = await start(p, 'claude-acp', '#scenario:plan', 'plan');
    await until(p.reg, pid, ['idle']);
    expect(p.asked.some((q) => /code|plan|mode/i.test(q.title))).toBe(true);
    expect(p.reg.get(pid)?.mode).not.toBe('plan');
    expect(p.reg.items(pid).some((i) => i.kind === 'plan')).toBe(true);
  }, 60_000);

  it('codex: deny fails that tool with the rejection, the turn goes on', async () => {
    const r = await rig();
    let first = true;
    r.answer = () => {
      if (!first) return 'allow';
      first = false;
      return 'deny';
    };
    const id = await start(r, 'codex-acp', '#scenario:permissions', 'ask');
    await until(r.reg, id, ['idle']);
    const calls = tools(r.reg.items(id));
    expect(calls.filter((c) => c.status === 'failed').length).toBe(1);
    expect(calls.filter((c) => c.status === 'completed').length).toBeGreaterThan(2);
    expect(r.reg.permissions(id)).toEqual([]);
    // The denial is in the thread, not only on the failed card.
    const denied = systems(r.reg.items(id), 'denied');
    expect(denied).toHaveLength(1);
    expect(JSON.stringify(denied[0])).toMatch(/You denied /);
  }, 30_000);

  it('a message sent during a step is queued, then marked sent when the CLI picks it up', async () => {
    const r = await rig({ speed: '0.1', queue: true });
    const id = await start(r, 'codex-acp', '#scenario:long-output', 'accept-edits');
    const t0 = Date.now();
    while (!tools(r.reg.items(id)).some((c) => c.status === 'running')) {
      if (Date.now() - t0 > 15_000) throw new Error('no running step');
      await settle(50);
    }
    await r.reg.prompt(id, '#scenario:chat and one more thing', 'desktop');
    const last = () =>
      r.reg
        .items(id)
        .filter((i) => i.kind === 'user')
        .at(-1);
    expect(last()).toMatchObject({ delivery: 'queued' });
    while (last()?.kind === 'user' && (last() as { delivery?: string }).delivery === 'queued') {
      if (Date.now() - t0 > 25_000) throw new Error('never delivered');
      await settle(50);
    }
    expect(last()).toMatchObject({ delivery: 'sent' });
    expect((last() as { sentAt?: string }).sentAt).toBeTruthy();
    await until(r.reg, id, ['idle']);
  }, 40_000);

  it('Stop with a queued message: "You stopped this turn", the message is not sent, Send / Discard', async () => {
    const r = await rig({ speed: '0.1', queue: true });
    const id = await start(r, 'codex-acp', '#scenario:long-output', 'accept-edits');
    const t0 = Date.now();
    while (!tools(r.reg.items(id)).some((c) => c.status === 'running' && c.output)) {
      if (Date.now() - t0 > 15_000) throw new Error('no running output');
      await settle(100);
    }
    await r.reg.prompt(id, '#scenario:chat also update the README', 'desktop');
    await r.reg.cancel(id);
    await until(r.reg, id, ['idle']);
    await settle(200);
    const last = () =>
      r.reg
        .items(id)
        .filter((i) => i.kind === 'user')
        .at(-1) as Extract<ChatItem, { kind: 'user' }>;
    expect(last().delivery).toBe('not-sent');
    expect(systems(r.reg.items(id), 'stopped')).toHaveLength(1);
    await r.reg.unsent(id, last().id, 'send');
    expect(last().delivery).toBe('sent');
    await settle(300);
    await until(r.reg, id, ['idle']);
    await expect(r.reg.unsent(id, last().id, 'discard')).rejects.toThrow(/already sent/);
  }, 40_000);

  it('Stop on a CLI that ignores the cancel: shut down after the grace period, the next message restarts it', async () => {
    const r = await rig({ speed: '1', env: { MOCK_IGNORE_CANCEL: '1' } });
    const id = await start(r, 'codex-acp', '#scenario:long-output', 'accept-edits');
    // `running` is shown before the CLI is attached; wait until it is actually streaming the command.
    await eventually(() => tools(r.reg.items(id)).some((c) => c.status === 'running' && c.output), {
      timeoutMs: 15_000,
      what: 'streaming command output',
    });
    await r.reg.cancel(id);
    expect(r.reg.get(id)?.statusLine).toBe('stopping');
    await r.reg.cancel(id);
    await until(r.reg, id, ['idle']);
    expect(systems(r.reg.items(id), 'stopped')).toHaveLength(1);
    expect(systems(r.reg.items(id), 'stop-forced')).toHaveLength(1);
    const before = agentText(r.reg.items(id));
    // Only the first process needs to outlast the real Stop deadline.
    r.env.MOCK_SPEED = '0';
    await r.reg.prompt(id, '#scenario:chat hello again', 'desktop');
    await eventually(() => r.reg.get(id)?.state === 'idle' && agentText(r.reg.items(id)) !== before, {
      timeoutMs: 15_000,
      what: 'a reply from the restarted CLI',
    });
  }, 40_000);

  it('claude + codex: nested sub-agent gets its own child session and transcript', async () => {
    for (const backend of ['claude-acp', 'codex-acp'] as const) {
      const r = await rig();
      const id = await start(r, backend, '#scenario:subagent', 'accept-edits');
      await until(r.reg, id, ['idle']);
      const kids = r.reg.list({ parentId: id });
      expect(kids.length).toBeGreaterThan(0);
      expect(kids[0]).toMatchObject({ origin: 'subagent', depth: 1, parentId: id });
      expect(r.reg.items(kids[0]?.id ?? '').length).toBeGreaterThan(0);
    }
  }, 30_000);

  it('a single CLI sub-agent can be archived and unarchived on its own; its parent stays', async () => {
    const r = await rig();
    const id = await start(r, 'claude-acp', '#scenario:subagent', 'accept-edits');
    await until(r.reg, id, ['idle']);
    const kid = r.reg.list({ parentId: id })[0];
    expect(kid?.origin).toBe('subagent');
    const done = await r.reg.archive(kid?.id ?? '', true);
    expect(done).toMatchObject({ archived: true, state: 'done' });
    expect(r.reg.get(id)?.archived).toBeFalsy();
    expect((await r.reg.archive(kid?.id ?? '', false)).archived).toBeFalsy();
  }, 30_000);

  it('cancel stops a long command mid-stream', async () => {
    const r = await rig({ speed: '0.1' });
    const id = await start(r, 'codex-acp', '#scenario:long-output', 'accept-edits');
    const t0 = Date.now();
    while (!tools(r.reg.items(id)).some((c) => c.status === 'running' && c.output)) {
      if (Date.now() - t0 > 15_000) throw new Error('no running output');
      await settle(100);
    }
    await r.reg.cancel(id);
    await until(r.reg, id, ['idle']);
    expect(tools(r.reg.items(id)).some((c) => c.status === 'cancelled')).toBe(true);
  }, 30_000);

  it('resume: after an app restart the session reloads in the same CLI session', async () => {
    const r = await rig();
    const id = await start(r, 'claude-acp', '#scenario:chat hello');
    await until(r.reg, id, ['idle']);
    const ext = r.reg.get(id)?.externalId;
    expect(ext).toBeTruthy();
    const before = r.reg.items(id).length;
    await r.reg.stopAll();
    const again = await rig({ dataDir: r.dataDir, stateDir: r.env.MOCK_STATE_DIR ?? '' });
    expect(again.reg.get(id)?.state).toBe('stopped');
    await again.reg.retry(id);
    await until(again.reg, id, ['idle']);
    expect(again.reg.get(id)?.externalId).toBe(ext);
    expect(again.reg.items(id).length).toBe(before);
    await again.reg.prompt(id, '#scenario:chat more', 'desktop');
    await until(again.reg, id, ['idle']);
    expect(again.reg.items(id).length).toBeGreaterThan(before);
  }, 30_000);

  it('crash: stderr tail on a crash card, then retry restarts it', async () => {
    const r = await rig();
    const id = await start(r, 'gemini-cli-acp', '#scenario:crash', 'accept-edits');
    await until(r.reg, id, ['error']);
    const crash = systems(r.reg.items(id), 'crashed');
    expect(crash).toHaveLength(1);
    expect(JSON.stringify(crash[0])).toMatch(/exit 1/);
    expect(systems(r.reg.items(id), 'agent-error')).toEqual([]);
    await r.reg.retry(id);
    await until(r.reg, id, ['idle']);
  }, 30_000);

  it('expired login: signed out with the prompt queued, terminal login, then it is sent', async () => {
    const r = await rig({ env: { MOCK_AUTH: 'expired' } });
    const id = await start(r, 'claude-acp', '#scenario:chat hello');
    await until(r.reg, id, ['login-needed']);
    expect(r.reg.get(id)?.statusLine).toBe('login needed');
    expect(systems(r.reg.items(id), 'auth-expired')).toHaveLength(1);
    const info = (await r.reg.probeAll(true)).find((i) => i.backend === 'claude-acp');
    expect(info?.login.status).not.toBe('signed-in');
    const cmd = info?.loginCommand ?? [];
    expect(cmd.at(-1)).toBe('--login');
    // ag-login-term: what the terminal drawer runs.
    execFileSync(cmd[0] ?? '', cmd.slice(1), { env: { ...process.env, ...r.env }, stdio: 'ignore' });
    expect((await r.reg.probeAll(true)).find((i) => i.backend === 'claude-acp')?.login.status).toBe(
      'signed-in',
    );
    await r.reg.retry(id);
    await until(r.reg, id, ['idle']);
    expect(agentText(r.reg.items(id)).length).toBeGreaterThan(0);
  }, 30_000);

  it('login expiring mid-session lands on the sign-in card', async () => {
    const r = await rig();
    const id = await start(r, 'kimi-acp', '#scenario:chat hello');
    await until(r.reg, id, ['idle']);
    await r.reg.prompt(id, '#scenario:login-expired', 'desktop');
    await until(r.reg, id, ['login-needed']);
    expect(r.reg.get(id)?.statusLine).toBe('login needed');
    expect(systems(r.reg.items(id), 'auth-expired')).toHaveLength(1);
  }, 30_000);

  it('still signed out after login + retry: the sign-in card is updated, not stacked', async () => {
    const r = await rig({ speed: '0.1' });
    // The retried prompt carries the tag again, so the mock expires a second time (a CLI that still rejects).
    const id = await start(r, 'claude-acp', '#scenario:login-expired Draw the curve');
    await until(r.reg, id, ['login-needed']);
    expect(systems(r.reg.items(id), 'auth-expired')).toHaveLength(1);
    const cmd = (await r.reg.probeAll(true)).find((i) => i.backend === 'claude-acp')?.loginCommand ?? [];
    execFileSync(cmd[0] ?? '', cmd.slice(1), { env: { ...process.env, ...r.env }, stdio: 'ignore' });
    await r.reg.retry(id);
    for (let t = 0; t < 100 && !JSON.stringify(r.reg.items(id)).includes('Still signed out'); t++)
      await new Promise((res) => setTimeout(res, 100));
    expect(r.reg.get(id)?.statusLine).toBe('login needed');
    const cards = systems(r.reg.items(id), 'auth-expired');
    expect(cards).toHaveLength(1);
    expect(JSON.stringify(cards[0])).toContain('Still signed out after the retry');
  }, 60_000);

  it('login expires on the first prompt; after the terminal login the queued message is sent', async () => {
    const r = await rig({ speed: '0.1' });
    const id = await start(r, 'claude-acp', '#scenario:login-expired-once Draw the curve');
    await until(r.reg, id, ['login-needed']);
    expect(r.reg.get(id)?.statusLine).toBe('login needed');
    const cmd = (await r.reg.probeAll(true)).find((i) => i.backend === 'claude-acp')?.loginCommand ?? [];
    execFileSync(cmd[0] ?? '', cmd.slice(1), { env: { ...process.env, ...r.env }, stdio: 'ignore' });
    await r.reg.retry(id);
    for (let t = 0; t < 100 && r.reg.get(id)?.state !== 'idle'; t++)
      await new Promise((res) => setTimeout(res, 100));
    expect(r.reg.get(id)?.state).toBe('idle');
    expect(systems(r.reg.items(id), 'auth-expired')).toHaveLength(1);
    expect(agentText(r.reg.items(id)).length).toBeGreaterThan(0);
  }, 60_000);

  it('models: probed once per backend, cached, a chosen model applies at start and switches live', async () => {
    const r = await rig();
    const list = await r.reg.models('claude-acp');
    expect(list.map((m) => m.id)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
    expect(list[1]?.label).toBe('Opus 5.5');
    expect((await r.reg.probeAll()).find((i) => i.backend === 'claude-acp')).toMatchObject({
      models: list,
      modelSwitch: true,
    });
    const s = await r.reg.create({
      repoId: 'tide',
      cwd: r.cwd,
      provider: 'claude',
      backend: 'claude-acp',
      model: 'claude-opus-5-5',
      prompt: '#scenario:chat hi',
    });
    await until(r.reg, s.id, ['idle']);
    expect(r.reg.get(s.id)?.model).toBe('claude-opus-5-5');
    await r.reg.setModel(s.id, 'claude-sonnet-5-5');
    expect(r.reg.get(s.id)?.model).toBe('claude-sonnet-5-5');
    await expect(r.reg.setModel(s.id, 'no-such-model')).rejects.toThrow();
    expect(r.reg.get(s.id)?.model).toBe('claude-sonnet-5-5');
  }, 30_000);

  it('rate limit: the CLI retries on its own; ag-rate card, then the turn finishes', async () => {
    const r = await rig();
    const id = await start(r, 'gemini-cli-acp', '#scenario:rate-limit', 'accept-edits');
    await until(r.reg, id, ['idle']);
    const card = systems(r.reg.items(id), 'rate-limited');
    expect(card).toHaveLength(1);
    expect(JSON.stringify(card[0])).toMatch(/attempt 1 of 5 · cli retries/);
    expect(agentText(r.reg.items(id))).toContain('3.1 cm');
  }, 30_000);

  it('quota exhausted (-32003) is a limit, not a crash', async () => {
    const r = await rig();
    const id = await start(r, 'claude-acp', '#scenario:quota');
    await until(r.reg, id, ['paused']);
    expect(r.reg.get(id)).toMatchObject({
      statusLine: 'Paused · usage limit',
      usagePause: { windowId: 'session' },
    });
    expect(r.reg.get(id)?.autoResumeAt).toBeUndefined();
    expect(systems(r.reg.items(id), 'limit')).toHaveLength(1);
    expect(systems(r.reg.items(id), 'crashed')).toEqual([]);
  }, 30_000);

  it('mock entry exists (dev checkout)', () => {
    expect(MOCK_AGENT_ENTRY).toMatch(/mock-agent/);
  });
});
