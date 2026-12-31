// One expired login stops a parent and its child (seen on 2026-12-16). One login must bring both back, once,
// with everything that was sent to them meanwhile.
import type { AgentBackendInfo, SessionSummary } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { RpcFailure } from '../src/core/errors.ts';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { type FakeLive, fakeBackend } from './support/fakeBackend.ts';

const manifest = {
  schemaVersion: 1,
  id: 'tide-guide',
  name: 'Tide guide',
  author: 'Local',
  description: 'Guidance for tide calculations.',
  version: '1.0.0',
  instructions: 'Account for tidal range.',
  requires: [],
  skills: [],
  mcpServers: [],
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup() {
  const { ctx, router, call, bus, dataDir, settings } = await testContext();
  const sessions = new LiveSessionRegistry({ dataDir, settings, log: ctx.log, bus });
  await sessions.load();
  const { backend, lives, starts, hold } = fakeBackend();
  const probe = backend.probe;
  // As Claude does it: "signed in" all the while, only the expiry date tells one login from the next.
  let login: AgentBackendInfo['login'] = { status: 'signed-in', method: 'native', expiresAt: 'old' };
  backend.probe = async () => {
    const info = await probe();
    return { ...info, login, capabilities: { ...info.capabilities, resume: true } };
  };
  /** What the agent got as a hub message, per CLI. */
  const told = new Map<FakeLive, string[]>();
  const start = backend.start;
  backend.start = async (opts, sink) => {
    const live = (await start(opts, sink)) as FakeLive;
    live.deliverHubMessage = async (text) => {
      told.set(live, [...(told.get(live) ?? []), text]);
      sink.state('running');
    };
    return live;
  };
  sessions.registerBackend(backend);
  registerConnectors(router, { ...ctx, sessions });
  const unsupported = () => Promise.reject(new Error('No worktree expected'));
  const { service } = registerHub(
    router,
    { ...ctx, sessions },
    {
      worktrees: {
        createForSession: unsupported,
        remove: unsupported,
        previewBranch: unsupported,
        tag: unsupported,
        branchOf: async () => 'main',
        hasRepository: async () => true,
        mainPathOf: async () => dataDir,
      },
      loginTiming: { pollMs: 30, settleMs: 30 },
    },
  );
  service.start();
  cleanups.push(
    () => service.dispose(),
    () => sessions.stopAll(),
  );
  const create = async (o: object = {}) => {
    const s = await sessions.create({ repoId: 'repo', cwd: dataDir, provider: 'codex', ...o });
    await sessions.waitFor(s.id, ['idle']);
    (lives.at(-1) as FakeLive).sink.externalId(`cli-${s.id}`);
    return s;
  };
  const parent = await create({ title: 'Parent' });
  const child = await create({ title: 'Child', parentId: parent.id, origin: 'hub' });
  const [parentCli, childCli] = lives as [FakeLive, FakeLive];
  const expire = (live: FakeLive) => {
    live.sink.state('running');
    live.sink.state('login-needed', 'login needed');
  };
  const reply = (live: FakeLive) => {
    live.sink.state('running');
    live.sink.item('append', {
      kind: 'agent',
      id: `r${Math.random()}`,
      at: new Date().toISOString(),
      text: 'ok',
    });
  };
  const state = (s: SessionSummary) => sessions.get(s.id)?.state;
  const renew = () => {
    login = { ...login, expiresAt: 'new' };
  };
  const setLogin = (l: AgentBackendInfo['login']) => {
    login = l;
  };
  /** CLIs started after the first two, i.e. resumed ones. */
  const resumed = () => starts.slice(2).map((o) => o.sessionId);
  return {
    sessions,
    service,
    call,
    lives,
    told,
    parent,
    child,
    parentCli,
    childCli,
    expire,
    reply,
    state,
    renew,
    setLogin,
    hold,
    resumed,
    backend,
  };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('an expired login', () => {
  it('one login resumes parent and child, one after the other, and nothing before it', async () => {
    const r = await setup();
    r.expire(r.childCli);
    r.expire(r.parentCli);
    await pause(150);
    expect([r.state(r.parent), r.state(r.child)]).toEqual(['login-needed', 'login-needed']);
    expect(r.resumed()).toEqual([]);

    r.renew();
    await eventually(() => r.resumed().length === 1);
    await eventually(() => r.lives[2]?.prompts.length === 1);
    await pause(100);
    // The child waits until the parent has shown that the login works.
    expect(r.resumed()).toEqual([r.parent.id]);
    r.reply(r.lives[2] as FakeLive);
    await eventually(() => r.resumed().length === 2);
    await eventually(() => r.lives[3]?.prompts.length === 1);
    expect(r.resumed()).toEqual([r.parent.id, r.child.id]);
    expect(r.lives[3]?.prompts[0]?.text).toContain('Continue where you stopped');
    r.reply(r.lives[3] as FakeLive);
    await pause(150);
    expect(r.resumed()).toHaveLength(2);
    // The parent hears that its child stopped and works again.
    expect(r.told.get(r.lives[2] as FakeLive)?.join()).toContain('It works again');
  });

  it('keeps what was sent meanwhile and delivers it once', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    const report = await r.service.callTool(r.child.id, 'report_to_parent', { text: 'All tests pass.' });
    expect(report).toMatchObject({ delivered: false, started: false, queued: true, state: 'login-needed' });
    expect(report).toMatchObject({ login_needed: { provider: 'codex' } });
    const message = { session_id: r.parent.id, text: 'Are you there?' };
    expect(await r.service.callTool(r.child.id, 'send_message', message)).toMatchObject({ queued: true });
    expect(r.told.get(r.parentCli)).toBeUndefined();

    await r.call('hub.loginDone', { provider: 'codex' });
    const cli = await eventually(() => r.lives[2]);
    await eventually(() => cli.prompts.length === 1);
    r.reply(cli);
    cli.sink.state('idle');
    await pause(100);
    const all = cli.prompts.map((p) => p.text).join('\n');
    expect(all.split('All tests pass.')).toHaveLength(2);
    expect(all.split('Are you there?')).toHaveLength(2);
    expect(cli.prompts).toHaveLength(1);
  });

  it('a CLI logged in from its own terminal is not restarted, and gets the kept messages after its turn', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    await r.service.callTool(r.child.id, 'report_to_parent', { text: 'All tests pass.' });
    r.reply(r.parentCli);
    r.parentCli.sink.state('idle');
    await eventually(() => r.parentCli.prompts.length === 1);
    expect(r.parentCli.prompts[0]?.text).toContain('All tests pass.');
    await pause(100);
    expect(r.parentCli.prompts).toHaveLength(1);
    expect(r.resumed()).toEqual([]);
  });

  it('a reply in another session of the same CLI shows that the login works again', async () => {
    const r = await setup();
    r.expire(r.childCli);
    r.expire(r.parentCli);
    await pause(60);
    r.reply(r.childCli);
    await eventually(() => r.resumed().length === 1);
    expect(r.resumed()).toEqual([r.parent.id]);
  });

  it('stops trying when the login still fails, and leaves a session the user stopped alone', async () => {
    const r = await setup();
    r.expire(r.childCli);
    r.expire(r.parentCli);
    await r.sessions.cancel(r.child.id);
    expect(r.state(r.child)).toBe('stopped');
    await r.call('hub.loginDone', { provider: 'codex' });
    const cli = await eventually(() => r.lives[2]);
    await eventually(() => cli.prompts.length === 1);
    r.expire(cli);
    await pause(200);
    expect(r.resumed()).toEqual([r.parent.id]);
    expect(r.state(r.parent)).toBe('login-needed');
  });

  it('tells other agents: list_sessions, wait and list_agents name the login', async () => {
    const r = await setup();
    r.expire(r.childCli);
    const needed = { provider: 'codex', since: expect.any(String) };
    const { sessions } = await r.service.callTool(r.parent.id, 'list_sessions', {});
    expect(sessions.find((s) => s.session_id === r.child.id)).toMatchObject({
      state: 'login-needed',
      login_needed: needed,
    });
    const wait = await r.service.callTool(r.parent.id, 'wait', { session_id: r.child.id, timeout_s: 5 });
    expect(wait).toMatchObject({ state: 'login-needed', login_needed: needed, finished: false });
    expect((wait as { reports: string[] }).reports.join()).toContain('has to log in');
    const { providers } = await r.service.callTool(r.parent.id, 'list_agents', {});
    expect(providers.find((p) => p.provider === 'codex')?.login_needed).toMatchObject({ sessions: 1 });
  });

  it('a message of the user goes in at once, and restarts the CLI that still shows its login screen', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    await r.sessions.prompt(r.parent.id, 'is it still working?', 'desktop');
    await eventually(() => r.lives[2]?.prompts.length === 1);
    expect(r.parentCli.closes).toBe(1);
    expect(r.parentCli.prompts).toEqual([]);
    expect(r.lives[2]?.prompts[0]?.text).toBe('is it still working?');
  });

  it('a login that fails again loses nothing that waited', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    await r.service.callTool(r.child.id, 'report_to_parent', { text: 'All tests pass.' });
    // ACP agents reject the prompt; their CLI is closed and the prompt kept.
    r.parentCli.reply = undefined;
    const start = r.backend.start;
    r.backend.start = async (opts, sink) => {
      const live = (await start(opts, sink)) as FakeLive;
      live.reply = () =>
        Promise.reject(Object.assign(new Error('expired'), { failure: { code: 'auth-expired' } }));
      return live;
    };
    await r.sessions.retry(r.parent.id);
    await eventually(() => r.state(r.parent) === 'login-needed');
    r.backend.start = start;
    await r.sessions.retry(r.parent.id);
    const cli = await eventually(() => r.lives[3]);
    await eventually(() => cli.prompts.length === 1);
    expect(cli.prompts[0]?.text.split('All tests pass.')).toHaveLength(2);
  });

  it('Stop calls off a start that is under way', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    const start = r.hold();
    const retry = r.sessions.retry(r.parent.id);
    await eventually(() => r.state(r.parent) === 'starting');
    await r.sessions.cancel(r.parent.id);
    start.release();
    await retry;
    await pause(50);
    expect(r.lives[2]?.prompts).toEqual([]);
    expect(r.lives[2]?.closes).toBe(1);
    expect(r.state(r.parent)).toBe('idle');
  });

  it('quitting during that start leaves the session waiting for its login', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    const start = r.hold();
    const retry = r.sessions.retry(r.parent.id);
    await eventually(() => r.state(r.parent) === 'starting');
    const quit = r.sessions.stopAll();
    start.release();
    await Promise.all([retry, quit]);
    expect(r.sessions.get(r.parent.id)).toMatchObject({
      state: 'login-needed',
      loginNeededAt: expect.any(String),
    });
  });

  it('a CLI that goes on with its turn after a login inside it shows as working', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    await pause(5);
    const at = new Date().toISOString();
    r.parentCli.sink.item('append', { kind: 'agent', id: 'late', at, text: 'Back.' });
    expect(r.state(r.parent)).toBe('running');
    expect(r.parentCli.closes).toBe(0);
  });

  it('signed out and in again is a new login, also when the CLI gives no date', async () => {
    const r = await setup();
    r.setLogin({ status: 'signed-in', method: 'native' });
    r.expire(r.parentCli);
    await pause(100);
    expect(r.resumed()).toEqual([]);
    r.setLogin({ status: 'signed-out', method: 'native' });
    await pause(100);
    r.setLogin({ status: 'signed-in', method: 'native' });
    await eventually(() => r.resumed().length === 1);
  });

  it('confirming another login does not cut short the wait for the session that was just resumed', async () => {
    const r = await setup();
    r.expire(r.childCli);
    r.expire(r.parentCli);
    await r.call('hub.loginDone', { provider: 'codex' });
    await eventually(() => r.lives[2]?.prompts.length === 1);
    await r.call('hub.loginDone', { provider: 'codex' });
    await pause(150);
    expect(r.resumed()).toEqual([r.parent.id]);
  });

  it('a login check that failed when the session stopped is no proof of a new login', async () => {
    const r = await setup();
    r.setLogin({ status: 'unknown', method: 'native' });
    r.expire(r.parentCli);
    await pause(60);
    r.setLogin({ status: 'signed-in', method: 'native', expiresAt: 'old' });
    await pause(150);
    expect(r.resumed()).toEqual([]);
    r.renew();
    await eventually(() => r.resumed().length === 1);
  });

  it('a CLI that cannot start after the login is tried again later, and then goes on with its turn', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    const start = r.backend.start;
    r.backend.start = () => Promise.reject(new Error('spawn EAGAIN'));
    await r.call('hub.loginDone', { provider: 'codex' });
    await eventually(() => r.state(r.parent) === 'error');
    r.backend.start = start;
    await pause(50);
    // Saying it again skips the wait for the next automatic try.
    await r.call('hub.loginDone', { provider: 'codex' });
    const cli = await eventually(() => r.lives[2]);
    await eventually(() => cli.prompts.length === 1);
    expect(cli.prompts[0]?.text).toContain('Continue where you stopped');
  });

  it('a reply inside the waiting CLI is proof for the others at once', async () => {
    const r = await setup();
    r.expire(r.childCli);
    r.expire(r.parentCli);
    await pause(5);
    const at = new Date().toISOString();
    r.parentCli.sink.item('append', { kind: 'agent', id: 'late', at, text: 'Back.' });
    await eventually(() => r.resumed().length === 1);
    expect(r.resumed()).toEqual([r.child.id]);
  });

  it('two retries at once are one, and Stop calls that one off', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    const start = r.hold();
    const both = [r.sessions.retry(r.parent.id), r.sessions.retry(r.parent.id)];
    await eventually(() => r.state(r.parent) === 'starting');
    await r.sessions.cancel(r.parent.id);
    start.release();
    await Promise.all(both);
    await pause(50);
    expect(r.lives).toHaveLength(3);
    expect(r.lives[2]?.prompts).toEqual([]);
  });

  it('a message whose CLI cannot start shows as queued until it is sent', async () => {
    const r = await setup();
    r.expire(r.parentCli);
    const start = r.backend.start;
    r.backend.start = () =>
      Promise.reject(new RpcFailure('agent_failed', 'expired', { code: 'auth-expired' }));
    await r.sessions.prompt(r.parent.id, 'hello?', 'desktop');
    const item = () => r.sessions.items(r.parent.id).find((i) => i.kind === 'user' && i.text === 'hello?');
    expect(item()).toMatchObject({ delivery: 'queued' });
    r.backend.start = start;
    await r.sessions.retry(r.parent.id);
    await eventually(() => (item() as { delivery?: string }).delivery === 'sent');
    expect(r.lives[2]?.prompts).toHaveLength(1);
  });

  it('an agent whose CLI is closed on the expired login takes its own sub-agents with it', async () => {
    const r = await setup();
    const id = r.childCli.sink.subSession('sub-1', 'Reader');
    expect(r.sessions.get(id)?.state).toBe('running');
    r.childCli.deliverHubMessage = async () => {
      r.childCli.sink.state('login-needed', 'login needed');
      throw Object.assign(new Error('expired'), { failure: { code: 'auth-expired' } });
    };
    await r.service.callTool(r.parent.id, 'send_message', { session_id: r.child.id, text: 'Hi' });
    expect(r.sessions.get(id)?.state).toBe('stopped');
    expect(r.state(r.child)).toBe('login-needed');
  });

  it('a spawned child that meets the expired login keeps its task and is not marked as failed', async () => {
    const r = await setup();
    expect(await r.call('plugins.save', { manifest })).toMatchObject({ ok: true });
    r.sessions.setAutoDelegate(r.parent.id, true);
    const start = r.backend.start;
    r.backend.start = async (opts, sink) => {
      const live = await start(opts, sink);
      live.deliverHubMessage = async () => {
        sink.state('login-needed', 'login needed');
        throw Object.assign(new Error('expired'), { failure: { code: 'auth-expired' } });
      };
      return live;
    };
    const spawned = await r.service.callTool(r.parent.id, 'spawn_session', {
      provider: 'codex',
      title: 'Late child',
      task: 'Count the tides.',
      worktree: 'parent',
    });
    expect(spawned).toMatchObject({ started: false, reason: expect.stringContaining('keeps its task') });
    const id = (spawned as { session_id: string }).session_id;
    expect(r.sessions.get(id)?.state).toBe('login-needed');
    // Its CLI is closed: the next start uses the new login.
    expect(r.lives[2]?.closes).toBe(1);
    r.backend.start = start;
    const updated = { ...manifest, version: '1.0.1', instructions: 'Use the latest tide tables.' };
    const plugins = await r.call('plugins.list');
    if (!plugins.ok) throw new Error(plugins.error.message);
    const revision = (plugins.result as { revision: string }[])[0]?.revision;
    expect(await r.call('plugins.save', { manifest: updated, revision })).toMatchObject({ ok: true });
    await r.sessions.retry(id);
    await eventually(() => r.lives[3]?.prompts.length === 1);
    const prompt = r.lives[3]?.prompts[0]?.text;
    expect(prompt).toContain('Count the tides.');
    expect(prompt?.split(updated.instructions)).toHaveLength(2);
    expect(prompt).not.toContain(manifest.instructions);
    await r.sessions.prompt(id, 'Check the totals.', 'desktop');
    expect(r.lives[3]?.prompts[1]?.text).not.toContain(updated.instructions);
  });

  it('releases a held task with guidance after an in-place login and a cancelled handoff', async () => {
    const r = await setup();
    expect(await r.call('plugins.save', { manifest })).toMatchObject({ ok: true });
    const child = await r.sessions.create({
      repoId: r.child.repoId,
      cwd: r.child.worktreePath,
      provider: 'codex',
      parentId: r.parent.id,
      origin: 'hub',
    });
    await r.sessions.waitFor(child.id, ['idle']);
    const cli = r.lives.at(-1) as FakeLive;
    r.expire(cli);
    expect(
      await r.sessions.deliverHubMessage({
        fromSessionId: r.parent.id,
        toSessionId: child.id,
        direction: 'task',
        text: 'Count the tides.',
      }),
    ).toMatchObject({ queued: true, delivered: false });

    const prompt = cli.prompt.bind(cli);
    let cancelled = false;
    cli.prompt = (...args) => {
      if (cancelled) return prompt(...args);
      cancelled = true;
      return Promise.reject(Object.assign(new Error('Stopped before delivery'), { cancelled: true }));
    };
    cli.sink.state('idle');
    await eventually(() => cancelled);
    await Promise.resolve();
    cli.sink.state('idle');
    await eventually(() => cli.prompts.length === 1);
    expect(cli.prompts[0]?.text).toContain(manifest.instructions);
    expect(cli.prompts[0]?.text).toContain('Count the tides.');
    await r.sessions.prompt(child.id, 'Check the totals.', 'desktop');
    expect(cli.prompts[1]?.text).not.toContain(manifest.instructions);
  });
});
