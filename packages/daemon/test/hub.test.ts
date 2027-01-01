import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import {
  type AgentBackendInfo,
  type BackendId,
  CLOSE,
  type EventTopic,
  envVar,
  HUB_MCP_NAME,
  type MethodName,
  type PairingInvitation,
  type PermissionRequest,
  type ProviderUsage,
  type SessionSummary,
  type SpawnRequest,
} from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
// Dev-only workspace package (W0): the real mock ACP agent and its MCP client.
import { startInProcess } from '../../mock-agent/src/testing.ts';
import type { DaemonContext } from '../src/core/context.ts';
import { AcpBackend } from '../src/modules/agents/acp/backend.ts';
import { ACP_PROFILES } from '../src/modules/agents/acp/profiles.ts';
import type { AgentBackend, EffortInfo, HubLaunch } from '../src/modules/agents/backend.ts';
import { resolveLaunch } from '../src/modules/agents/launch.ts';
import { HUB_HTTP_PATH } from '../src/modules/hub/http.ts';
import { HUB_TOKEN_ENV, type HubRuntime, registerHub } from '../src/modules/hub/index.ts';
import { createWorktreeService, registerWorktrees } from '../src/modules/worktrees/index.ts';
import { desktop, TEST_TOKEN, testConfig, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';
import type { FakeSessionRegistry } from './support/fakeSessions.ts';
import { emptyRepo } from './support/git.ts';
import { tempDir } from './support/tmp.ts';
import { connect as connectWs } from './support/ws.ts';

type Repo = Awaited<ReturnType<typeof emptyRepo>>;

interface Rig {
  repo: Repo;
  repoId: string;
  repoPath: string;
  ctx: DaemonContext;
  sessions: FakeSessionRegistry;
  rt: HubRuntime;
  port: number;
  events: Array<{ topic: EventTopic; data: unknown }>;
  call: (method: MethodName, params: unknown) => Promise<unknown>;
  session: (o: Partial<Parameters<FakeSessionRegistry['create']>[0]>) => Promise<SessionSummary>;
}

/** What the usage module reports for list_agents; a test sets it. */
let usageNow: ProviderUsage[] = [];
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  usageNow = [];
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function rig(
  o: { nativeHubWaitMs?: number; devPreview?: Parameters<typeof registerHub>[2]['devPreview'] } = {},
): Promise<Rig> {
  const repo = await emptyRepo();
  cleanups.push(async () => {
    await repo.cleanup();
    await import('node:fs/promises').then((fs) => fs.rm(`${repo.dir}.wt`, { recursive: true, force: true }));
  });
  await repo.write('README.md', '# tide-table\n');
  repo.git('add', '.');
  repo.git('commit', '-qm', 'init');
  repo.git('checkout', '-qb', 'feat/tide-chart');

  const { ctx, router, repos, sessions, events } = await testContext();
  const worktrees = createWorktreeService(ctx);
  registerWorktrees(router, ctx, worktrees);
  const rt = registerHub(router, ctx, { worktrees, usage: () => usageNow, ...o });
  cleanups.push(() => rt.service.dispose());

  const server: Server = createServer(async (req, res) => {
    if (!(await rt.route(req, res))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  );
  const port = (server.address() as AddressInfo).port;
  rt.setPort(port);

  const info = await repos.open(repo.dir);
  const call = async (method: MethodName, params: unknown) => {
    const r = await router.dispatch(method, params, desktop);
    if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r.result;
  };
  const session = (o: Partial<Parameters<FakeSessionRegistry['create']>[0]>) =>
    sessions.create({ repoId: info.id, cwd: info.path, provider: 'codex', title: 'Tide chart view', ...o });
  return { repo, repoId: info.id, repoPath: info.path, ctx, sessions, rt, port, events, call, session };
}

/** A minimal MCP client speaking to the hub through the real stdio shim, like an ACP agent would. */
function connect(launch: HubLaunch | null) {
  if (!launch) throw new Error('no hub launch');
  const child: ChildProcessWithoutNullStreams = spawn(launch.command, launch.args, {
    env: { ...process.env, ...launch.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  cleanups.push(() => child.kill());
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  createInterface({ input: child.stdout }).on('line', (l) => {
    const m = JSON.parse(l) as Record<string, unknown>;
    waiting.get(m.id as number)?.(m);
  });
  let n = 0;
  const req = (method: string, params?: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const tool = async (
    name: string,
    args: unknown,
    // biome-ignore lint/suspicious/noExplicitAny: test client reads loosely typed MCP results
  ): Promise<{ isError: boolean; text: string; data: any }> => {
    const r = (await req('tools/call', { name, arguments: args })).result as {
      isError: boolean;
      content: Array<{ text: string }>;
      structuredContent?: unknown;
    };
    return { isError: r.isError, text: r.content[0]?.text ?? '', data: r.structuredContent };
  };
  return { req, tool };
}

const pendingFor = (r: Rig, parentId: string, ms?: number) =>
  eventually(
    async () =>
      ((await r.call('hub.spawn.list', {})) as SpawnRequest[]).find((q) => q.parentSessionId === parentId),
    { timeoutMs: ms },
  );

describe('hub MCP server through the stdio shim', () => {
  it('speaks MCP: initialize and the available tools', async () => {
    const r = await rig();
    const parent = await r.session({});
    const mcp = connect(r.rt.launchFor(parent));
    const init = await mcp.req('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    const list = (await mcp.req('tools/list')).result as {
      tools: Array<{ name: string; inputSchema: object }>;
    };
    expect(list.tools.map((t) => t.name).sort()).toEqual(
      [
        'add_connector',
        'create_automation',
        'list_automations',
        'answer_permission',
        'app_guide',
        'dev_preview',
        'archive_session',
        'list_agents',
        'list_model',
        'propose_prompt',
        'offer_task',
        'list_permissions',
        'list_sessions',
        'read_session',
        'report_to_parent',
        'request_limit_raise',
        'send_message',
        'spawn_session',
        'stop_session',
        'wait',
      ].sort(),
    );
    expect(list.tools.find((t) => t.name === 'spawn_session')?.inputSchema).toMatchObject({ type: 'object' });
    // An older client may still hold the previous tool list.
    for (const name of [
      'get_task',
      'update_task',
      'delete_task',
      'list_board',
      'create_board_task',
      'move_board_task',
      'restore_board_task',
      'notes_and_todos',
      'plan_items',
      'request_plan_delete',
    ])
      expect(await mcp.req('tools/call', { name, arguments: {} })).toMatchObject({
        error: { code: -32602, message: `unknown tool ${name}` },
      });
    const ls = await mcp.tool('list_sessions', {});
    expect(ls.data.sessions).toEqual([
      expect.objectContaining({ session_id: parent.id, you: true, worktree: 'main checkout' }),
    ]);
    const guide = await mcp.tool('app_guide', {});
    expect(init.result).toMatchObject({ instructions: expect.stringContaining('dev_preview') });
    expect(init.result).toMatchObject({ instructions: expect.stringContaining('(preview:/absolute/path/') });
    const { instructions } = init.result as { instructions: string };
    expect(instructions).toContain('put pkill options before the pattern');
    expect(instructions).toContain('an HTML page, image, PDF, Markdown or plain text file, save it');
    expect(guide.data.guide).toContain('The phone opens HTML, images, PDF, Markdown, JSON, .txt and .log.');
    for (const text of [instructions, guide.data.guide]) {
      const flat = text.replace(/\s+/g, ' ');
      expect(flat).toContain(
        'Word (.docx), Excel (.xlsx), PowerPoint (.pptx), CSV, audio, video and source files open on the computer only.',
      );
      expect(flat).toContain('For any other type, such as .doc or a ZIP, give the path instead.');
    }
    expect(guide.data.guide).toContain('offer_task');
    expect(guide.data.guide).not.toMatch(/get_task|update_task|delete_task|\/task\b/);
    expect(guide.data.guide).not.toContain('notes_and_todos');
    expect(guide.data.guide).toContain('.cadre/run.json');
    const introduction = guide.data.guide.split('## Guided setup')[0];
    expect(introduction).toContain('## What to tell someone new to Cadre');
    expect(introduction).toMatch(
      /1\. \*\*Tasks\*\*[\s\S]*2\. \*\*Automations\*\*[\s\S]*3\. \*\*Integrations \(MCP\)\*\*/,
    );
    expect(introduction).toContain('Also good to know');
    expect(instructions).toContain('what’s good to know, read app_guide');
    expect((await mcp.tool('list_model', {})).data.model_guide).toContain('effort');
    expect(guide.data.guide).toContain('scheduled prompts are Automations');
    expect(guide.data.guide).toContain('parent sessions resume automatically two minutes');
    expect(guide.data.guide).toContain('once a new usage reading shows room');
  });

  it('returns a preview screenshot as MCP image content without copying it into the text or metadata', async () => {
    const r = await rig({
      devPreview: async (caller, input) => {
        expect(caller.worktreePath).toBe(r.repoPath);
        expect(input).toEqual({ screenshot: true });
        return { text: 'Ready', controls: [], jpeg: 'abcd' };
      },
    });
    const mcp = connect(r.rt.launchFor(await r.session({})));
    const page = { text: 'Ready', controls: [] };
    expect(
      (await mcp.req('tools/call', { name: 'dev_preview', arguments: { screenshot: true } })).result,
    ).toEqual({
      isError: false,
      structuredContent: page,
      content: [
        { type: 'text', text: JSON.stringify(page) },
        { type: 'image', mimeType: 'image/jpeg', data: 'abcd' },
      ],
    });
    for (const input of [
      { url: 'http://localhost' },
      { command: 'npm run dev' },
      { configId: 'web', start: true },
      { steps: [{ action: 'eval', script: 'alert(1)' }] },
      { steps: [{ action: 'type', selector: 'input' }] },
    ]) {
      expect(await mcp.tool('dev_preview', input)).toMatchObject({
        isError: true,
        text: expect.stringMatching(/^invalid arguments:/),
      });
    }
  });

  it('approve → child in its own worktree gets the TASK → report_to_parent ends the parent wait', async () => {
    const r = await rig();
    const parent = await r.session({});
    const p = connect(r.rt.launchFor(parent));

    const spawning = p.tool('spawn_session', {
      provider: 'gemini',
      title: 'Verify curve',
      task: 'Compare heightAt() against the published table.',
    });
    const req = await pendingFor(r, parent.id);
    expect(req).toMatchObject({
      provider: 'gemini',
      autoApprovable: false,
      depth: 1,
      worktree: 'new',
      worktreeBranch: 'wt/verify-curve',
      baseBranch: 'feat/tide-chart',
      runningChildren: 0,
      maxRunningChildren: 10,
      treeRunning: 0,
      maxRunningTotal: 20,
      parentTitle: 'Tide chart view',
    });
    expect(r.events.some((e) => e.topic === 'hub.spawnRequested')).toBe(true);
    await r.call('hub.spawn.respond', { requestId: req.id, approve: true, model: 'gemini-pro' });
    const started = await spawning;
    expect(started.isError).toBe(false);
    expect(started.data).toMatchObject({ status: 'started', request_id: req.id });

    const child = r.sessions.get(started.data.session_id)!;
    expect(child).toMatchObject({
      parentId: parent.id,
      origin: 'hub',
      depth: 1,
      autoDelegate: false,
      model: 'gemini-pro',
    });
    expect(child.worktreePath).toBe(path.join(`${r.repoPath}.wt`, 'verify-curve'));
    expect(r.repo.git('-C', child.worktreePath, 'branch', '--show-current').trim()).toBe('wt/verify-curve');
    expect(r.sessions.items(child.id)[0]).toMatchObject({
      kind: 'hub',
      direction: 'task',
      untrusted: true,
      text: 'Compare heightAt() against the published table.',
    });

    // The worktree shows up with its session.
    const wts = (await r.call('worktree.list', { repoId: r.repoId })) as Array<Record<string, unknown>>;
    expect(wts.find((w) => w.branch === 'wt/verify-curve')).toMatchObject({
      sessionId: child.id,
      sessionTitle: 'Verify curve',
      baseBranch: 'feat/tide-chart',
      isMain: false,
    });

    const waiting = p.tool('wait', { session_id: child.id, timeout_s: 20 });
    await eventually(() => (r.sessions.get(child.id)?.state === 'idle' ? true : undefined));
    await new Promise((res) => setTimeout(res, 100));
    const c = connect(r.rt.launchFor(child));
    const rep = await c.tool('report_to_parent', { text: 'Largest error 3.1 cm at 05:00.' });
    expect(rep.data).toMatchObject({ delivered: true, started: false, parent_id: parent.id });
    const w = await waiting;
    expect(w.data).toMatchObject({ session_id: child.id, finished: true, timed_out: false });
    expect(w.data.reports[0]).toContain('Message from session "Verify curve" (gemini), not from the user:');
    expect(w.data.reports[0]).toContain('Largest error 3.1 cm');
    // Recorded in the parent's chat as an untrusted REPORT, without a second prompt (parent was waiting).
    expect(r.sessions.items(parent.id).at(-1)).toMatchObject({
      kind: 'hub',
      direction: 'report',
      untrusted: true,
    });
    expect(r.sessions.delivered.at(-1)).toMatchObject({ direction: 'report', deliver: false });
  });

  it.each(['minimax', 'grok', 'muse', 'copilot', 'mistral'] as const)(
    'lists missing %s and applies ordinary auto-delegation after it becomes available',
    async (provider) => {
      const backend = `${provider}-acp` as const;
      const r = await rig();
      const home = await tempDir();
      const env: NodeJS.ProcessEnv = { PATH: '', HOME: home };
      r.sessions.registerBackend(
        new AcpBackend(ACP_PROFILES[backend], {
          resolveLaunch: (b) => resolveLaunch(b, { env }),
          log: r.ctx.log,
          appVersion: 'test',
          env: () => ({ PATH: process.env.PATH ?? '', HOME: home, MOCK_STATE_DIR: home }),
        }),
      );
      const parent = await r.session({ autoDelegate: true });
      const mcp = connect(r.rt.launchFor(parent));
      const args = { provider, title: 'Review edits', task: 'Review changes', worktree: 'parent' };
      const missing = await mcp.tool('list_agents', {});
      expect(missing.data.providers).toContainEqual(
        expect.objectContaining({
          provider,
          available: false,
          backends: [expect.objectContaining({ backend, installed: false, note: 'not installed' })],
        }),
      );
      expect((await mcp.tool('spawn_session', args)).text).toContain('not installed');
      env[envVar('MOCK_AGENTS')] = '1';
      const started = await mcp.tool('spawn_session', args);
      expect(started.data.status).toBe('started');
      expect(r.sessions.get(started.data.session_id)).toMatchObject({
        provider,
        backend,
      });
      expect(r.events.some((e) => e.topic === 'hub.spawnRequested')).toBe(false);
    },
  );

  it('deny with a note reaches the agent', async () => {
    const r = await rig();
    const parent = await r.session({});
    const p = connect(r.rt.launchFor(parent));
    const spawning = p.tool('spawn_session', {
      provider: 'claude',
      title: 'Dark mode',
      task: 'x',
      worktree: 'parent',
    });
    const req = await pendingFor(r, parent.id);
    await r.call('hub.spawn.respond', { requestId: req.id, approve: false, note: 'not now' });
    expect((await spawning).data).toMatchObject({ status: 'denied', reason: 'denied by the user: not now' });
    expect(r.sessions.list({ parentId: parent.id })).toEqual([]);
    expect(r.events.find((e) => e.topic === 'hub.spawnResolved')?.data).toMatchObject({
      approved: false,
      note: 'not now',
    });
  });

  it('auto-delegate starts within limits without a card; children never inherit it', async () => {
    const r = await rig();
    const parent = await r.session({});
    await r.call('hub.autoDelegate.set', { sessionId: parent.id, enabled: true });
    const p = connect(r.rt.launchFor(parent));
    const res = await p.tool('spawn_session', {
      provider: 'claude',
      title: 'Props docs',
      task: 'x',
      worktree: 'parent',
    });
    expect(res.data.status).toBe('started');
    expect(r.events.some((e) => e.topic === 'hub.spawnRequested')).toBe(false);
    expect(r.events.find((e) => e.topic === 'hub.spawnResolved')?.data).toMatchObject({
      by: 'auto-delegate',
    });
    expect(r.sessions.get(res.data.session_id)).toMatchObject({
      autoDelegate: false,
      worktreePath: r.repoPath,
    });
  });

  it('a Claude Code child gets its task only once its hub tools are listed, so it can report back', async () => {
    const r = await rig();
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    // spawn_session answers once the child's first turn is confirmed: it waits for the task to go out.
    const spawning = p.tool('spawn_session', {
      provider: 'claude',
      backend: 'claude-native',
      title: 'Review',
      task: 'Review the onboarding.',
      worktree: 'parent',
    });
    const childId = await eventually(() => r.sessions.list().find((s) => s.parentId === parent.id)?.id, {
      what: 'the child session',
    });
    // Claude Code has not loaded its MCP servers yet: the task is held.
    await new Promise((ok) => setTimeout(ok, 150));
    expect(r.sessions.delivered.filter((d) => d.toSessionId === childId)).toHaveLength(0);
    const c = connect(r.rt.launchFor(r.sessions.get(childId)!));
    await c.req('tools/list');
    const task = await eventually(() => r.sessions.delivered.find((d) => d.toSessionId === childId));
    expect(task).toMatchObject({ direction: 'task', text: 'Review the onboarding.' });
    expect((await spawning).data).toMatchObject({
      status: 'started',
      session_id: childId,
      started: true,
    });
  });

  it('a Claude Code child whose hub never connects still gets its task after the wait', async () => {
    const r = await rig({ nativeHubWaitMs: 100 });
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    const res = await p.tool('spawn_session', {
      provider: 'claude',
      backend: 'claude-native',
      title: 'Review',
      task: 'x',
      worktree: 'parent',
    });
    await eventually(() => r.sessions.delivered.find((d) => d.toSessionId === res.data.session_id));
  });

  /** Spawns a Claude Code child whose hub never connects; returns its id (spawn_session still waits). */
  async function gatedChild(r: Rig): Promise<string> {
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    p.tool('spawn_session', {
      provider: 'claude',
      backend: 'claude-native',
      title: 'Review',
      task: 'Check the tide chart.',
      worktree: 'parent',
    }).catch(() => {});
    return eventually(() => r.sessions.list().find((s) => s.parentId === parent.id)?.id, {
      what: 'the gated child',
    });
  }
  const tasksTo = (r: Rig, id: string) => r.sessions.delivered.filter((d) => d.toSessionId === id);

  it('a child archived while its task waits gets the task recorded, not a restart', async () => {
    const r = await rig({ nativeHubWaitMs: 1_000 });
    const childId = await gatedChild(r);
    await r.sessions.archive(childId, true);
    r.rt.service.connected(childId);
    const task = await eventually(() => tasksTo(r, childId)[0]);
    expect(task).toMatchObject({ direction: 'task', deliver: false });
  });

  it('a child closed while its task waits gets nothing', async () => {
    const r = await rig({ nativeHubWaitMs: 1_000 });
    const childId = await gatedChild(r);
    await r.sessions.close(childId);
    await r.rt.service.dispose();
    expect(tasksTo(r, childId)).toHaveLength(0);
  });

  it('a task still waiting when the hub stops is handed over then, so a resume has it', async () => {
    const r = await rig();
    const childId = await gatedChild(r);
    expect(tasksTo(r, childId)).toHaveLength(0);
    await r.rt.service.dispose();
    expect(tasksTo(r, childId)).toEqual([expect.objectContaining({ text: 'Check the tide chart.' })]);
  });

  it('Kimi always asks, even with auto-delegate on (D33)', async () => {
    const r = await rig();
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    const spawning = p.tool('spawn_session', {
      provider: 'kimi',
      title: 'README',
      task: 'x',
      worktree: 'parent',
    });
    const req = await pendingFor(r, parent.id);
    expect(req).toMatchObject({
      autoApprovable: false,
      reason: 'Kimi membership: interactive use only',
      parentAutoDelegate: true,
    });
    // "Use another agent…": the user switches the provider on the card and approves.
    await r.call('hub.spawn.respond', { requestId: req.id, approve: true, provider: 'claude' });
    const res = await spawning;
    expect(r.sessions.get(res.data.session_id)?.provider).toBe('claude');
  });

  it('the phone waits for the parent agent only with a request that agent may answer', async () => {
    const r = await rig();
    const parent = await r.session({});
    const make = (provider: 'claude' | 'kimi', origin: 'hub' | 'subagent') =>
      r.session({ provider, origin, parentId: parent.id });
    const may = (s: { id: string }, over: object = {}) =>
      r.rt.service.agentMayAnswer({ id: 'p', sessionId: s.id, ...over } as PermissionRequest);
    const child = await make('claude', 'hub');
    const kimi = await make('kimi', 'hub');
    expect(may(child)).toBe(true);
    expect(may(child, { questions: [] })).toBe(false);
    expect(may(child, { limitRaise: {} })).toBe(false);
    expect(may(parent)).toBe(false);
    expect(may(await make('claude', 'subagent'))).toBe(false);
    expect(may(kimi)).toBe(false);
    await r.ctx.settings.patch({ hub: { kimiAgentApproval: true } });
    expect(may(kimi)).toBe(true);
  });

  it("D39 override on: Kimi starts like the others, and the parent answers its Kimi child's permission", async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { kimiAgentApproval: true } });
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    const res = await p.tool('spawn_session', {
      provider: 'kimi',
      title: 'README',
      task: 'x',
      worktree: 'parent',
    });
    expect(res.isError).toBe(false);
    const child = res.data.session_id as string;
    expect(r.sessions.get(child)?.provider).toBe('kimi');
    r.sessions.addPermission({
      id: 'perm-1',
      sessionId: child,
      title: 'Bash(ls)',
      kind: 'shell',
      detail: { command: 'ls' },
      options: [
        { id: 'allow', kind: 'allow_once', label: 'Allow' },
        { id: 'deny', kind: 'reject_once', label: 'Deny' },
      ],
      source: 'acp',
      createdAt: new Date().toISOString(),
    });
    r.sessions.setState(child, 'waiting');
    const waited = await p.tool('wait', { session_id: child, timeout_s: 5 });
    expect(waited.data.permissions).toMatchObject([{ request_id: 'perm-1', detail: { command: 'ls' } }]);
    expect((await p.tool('answer_permission', { request_id: 'perm-1', option_id: 'nope' })).isError).toBe(
      true,
    );
    expect((await p.tool('answer_permission', { request_id: 'perm-1', option_id: 'allow' })).data).toEqual({
      ok: true,
    });
    expect(r.sessions.permissions(child)).toHaveLength(0);
  });

  it("override off (default): the parent cannot see or answer a Kimi child's permission", async () => {
    const r = await rig();
    const parent = await r.session({});
    const kid = await r.session({ provider: 'kimi', parentId: parent.id, origin: 'hub' });
    r.sessions.addPermission({
      id: 'perm-2',
      sessionId: kid.id,
      title: 'Bash(ls)',
      kind: 'shell',
      detail: { command: 'ls' },
      options: [{ id: 'allow', kind: 'allow_once', label: 'Allow' }],
      source: 'acp',
      createdAt: new Date().toISOString(),
    });
    const p = connect(r.rt.launchFor(parent));
    expect((await p.tool('list_permissions', {})).data).toEqual({ permissions: [] });
    expect((await p.tool('answer_permission', { request_id: 'perm-2', option_id: 'allow' })).isError).toBe(
      true,
    );
    expect(r.sessions.permissions(kid.id)).toHaveLength(1);
  });

  it("a child's AskUserQuestion is the user's: the parent cannot see or answer it", async () => {
    const r = await rig();
    const parent = await r.session({});
    const kid = await r.session({ provider: 'claude', parentId: parent.id, origin: 'hub' });
    r.sessions.addPermission({
      id: 'perm-q',
      sessionId: kid.id,
      title: 'Which station?',
      kind: 'question',
      detail: { tool: 'AskUserQuestion' },
      options: [
        { id: 'allow_once', kind: 'allow_once', label: 'Submit answers' },
        { id: 'reject_once', kind: 'reject_once', label: 'Skip' },
      ],
      questions: [
        { question: 'Which station?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false },
      ],
      source: 'claude-hook',
      createdAt: new Date().toISOString(),
    });
    const p = connect(r.rt.launchFor(parent));
    expect((await p.tool('list_permissions', {})).data).toEqual({ permissions: [] });
    expect(
      (await p.tool('answer_permission', { request_id: 'perm-q', option_id: 'reject_once' })).isError,
    ).toBe(true);
    expect(r.sessions.permissions(kid.id)).toHaveLength(1);
  });

  it('refuses spawns past depth 2 as a tool error', async () => {
    const r = await rig();
    const root = await r.session({ autoDelegate: true });
    const d1 = await r.session({ parentId: root.id, origin: 'hub', autoDelegate: true });
    const d2 = await r.session({ parentId: d1.id, origin: 'hub', autoDelegate: true });
    expect(d2.depth).toBe(2);
    const ok = await connect(r.rt.launchFor(d1)).tool('spawn_session', {
      provider: 'codex',
      title: 'grandchild',
      task: 'x',
      worktree: 'parent',
    });
    expect(ok.data).toMatchObject({ status: 'started' });
    const res = await connect(r.rt.launchFor(d2)).tool('spawn_session', {
      provider: 'codex',
      title: 'too deep',
      task: 'x',
    });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/depth limit/);
  });

  it('auto-delegate at the limit queues by itself; the spawn starts when a child finishes', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { maxDepth: 2, maxRunningChildren: 2 } });
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    const spawnOne = (title: string) =>
      p.tool('spawn_session', { provider: 'claude', title, task: 'x', worktree: 'parent' });
    const a = await spawnOne('A');
    const b = await spawnOne('B');
    expect([a.data.status, b.data.status]).toEqual(['started', 'started']);

    // No card: the hub queues it and answers at once.
    const third = await spawnOne('C');
    expect(third.data).toMatchObject({
      status: 'queued',
      reason: expect.stringMatching(
        /2 of 2 children running.*request_limit_raise.*archive finished children/,
      ),
    });
    const queued = ((await r.call('hub.spawn.list', {})) as SpawnRequest[]).find((q) => q.title === 'C');
    expect(queued).toMatchObject({ state: 'queued', limitReached: true });

    // Child A finishes → the queued spawn starts.
    await connect(r.rt.launchFor(r.sessions.get(a.data.session_id)!)).tool('report_to_parent', {
      text: 'done',
    });
    const w = await p.tool('wait', { request_id: third.data.request_id, timeout_s: 5 });
    expect(w.data).toMatchObject({ status: 'started' });
  });

  it('auto-delegate off: limit card; queue until a slot frees, or start anyway', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { maxDepth: 2, maxRunningChildren: 1 } });
    const parent = await r.session({});
    const p = connect(r.rt.launchFor(parent));
    const spawnOne = (title: string) =>
      p.tool('spawn_session', { provider: 'claude', title, task: 'x', worktree: 'parent' });
    const first = spawnOne('A');
    await r.call('hub.spawn.respond', { requestId: (await pendingFor(r, parent.id)).id, approve: true });
    const a = await first;
    expect(a.data.status).toBe('started');

    const second = spawnOne('B');
    const req = await eventually(async () =>
      ((await r.call('hub.spawn.list', {})) as SpawnRequest[]).find((q) => q.title === 'B'),
    );
    expect(req).toMatchObject({ limitReached: true, reason: 'Limit reached: 1 of 1 children running' });
    await r.call('hub.spawn.respond', { requestId: req.id, approve: true, queue: true });
    expect((await second).data).toMatchObject({ status: 'queued', request_id: req.id });
    await connect(r.rt.launchFor(r.sessions.get(a.data.session_id)!)).tool('report_to_parent', {
      text: 'done',
    });
    expect((await p.tool('wait', { request_id: req.id, timeout_s: 5 })).data).toMatchObject({
      status: 'started',
    });

    // At the limit again: "Start anyway, this once" passes it because the card showed the limit.
    const third = spawnOne('C');
    const req2 = await eventually(async () =>
      ((await r.call('hub.spawn.list', {})) as SpawnRequest[]).find((q) => q.title === 'C'),
    );
    expect(req2.limitReached).toBe(true);
    await r.call('hub.spawn.respond', { requestId: req2.id, approve: true });
    expect((await third).data.status).toBe('started');
  });

  it('a limit card turns into a normal card when a child finishes (still waits for the user)', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { maxDepth: 2, maxRunningChildren: 1 } });
    const parent = await r.session({});
    const p = connect(r.rt.launchFor(parent));
    const first = p.tool('spawn_session', { provider: 'claude', title: 'A', task: 'x', worktree: 'parent' });
    await r.call('hub.spawn.respond', { requestId: (await pendingFor(r, parent.id)).id, approve: true });
    const a = await first;
    const second = p.tool('spawn_session', { provider: 'claude', title: 'B', task: 'x', worktree: 'parent' });
    const req = await eventually(async () =>
      ((await r.call('hub.spawn.list', {})) as SpawnRequest[]).find((q) => q.title === 'B'),
    );
    expect(req).toMatchObject({ limitReached: true, runningChildren: 1 });

    await connect(r.rt.launchFor(r.sessions.get(a.data.session_id)!)).tool('report_to_parent', {
      text: 'done',
    });
    const updated = r.events
      .filter((e) => e.topic === 'hub.spawnRequested')
      .map((e) => e.data as SpawnRequest)
      .at(-1);
    expect(updated).toMatchObject({ id: req.id, limitReached: false, runningChildren: 0 });
    expect(updated?.reason ?? '').not.toContain('Limit reached');
    // Still the user's call: nothing started on its own.
    expect(r.sessions.list().filter((s) => s.parentId === parent.id)).toHaveLength(1);
    await r.call('hub.spawn.respond', { requestId: req.id, approve: true });
    expect((await second).data.status).toBe('started');
  });

  it('a child that ends its task turn without report_to_parent: its last reply is the report, it stays (it may be asking), the queue moves', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { maxDepth: 2, maxRunningChildren: 1 } });
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    const spawnOne = (title: string) =>
      p.tool('spawn_session', { provider: 'claude', title, task: 'x', worktree: 'parent' });
    const a = await spawnOne('A');
    const b = await spawnOne('B');
    expect([a.data.status, b.data.status]).toEqual(['started', 'queued']);
    const childId = a.data.session_id as string;
    // The fake registry does not emit state changes: play the child's turn on the bus.
    const move = (state: 'running' | 'idle') => {
      r.sessions.setState(childId, state);
      r.ctx.bus.emit('session.updated', r.sessions.get(childId) as SessionSummary);
    };
    move('running');
    r.sessions
      .items(childId)
      .push({ kind: 'agent', id: 'reply', at: new Date().toISOString(), text: '- apps: 8' });
    move('idle');

    const report = await eventually(() =>
      r.sessions.delivered.find((d) => d.direction === 'report' && d.fromSessionId === childId),
    );
    expect(report).toMatchObject({ toSessionId: parent.id });
    expect(report.text).toContain('- apps: 8');
    expect((await p.tool('wait', { request_id: b.data.request_id, timeout_s: 5 })).data).toMatchObject({
      status: 'started',
    });
    expect(r.sessions.get(childId)?.archived).toBeFalsy();
    expect(r.sessions.get(childId)?.state).toBe('idle');
  });

  it('a child starts in its parent’s permission mode', async () => {
    const r = await rig();
    const parent = await r.session({ autoDelegate: true, mode: 'yolo' });
    const p = connect(r.rt.launchFor(parent));
    const a = await p.tool('spawn_session', {
      provider: 'claude',
      title: 'A',
      task: 'x',
      worktree: 'parent',
    });
    expect(r.sessions.get(a.data.session_id as string)?.mode).toBe('yolo');
  });

  it('a child that reported with report_to_parent is archived when its turn ends', async () => {
    const r = await rig();
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    const a = await p.tool('spawn_session', {
      provider: 'claude',
      title: 'A',
      task: 'x',
      worktree: 'parent',
    });
    const childId = a.data.session_id as string;
    const move = (state: 'running' | 'idle') => {
      r.sessions.setState(childId, state);
      r.ctx.bus.emit('session.updated', r.sessions.get(childId) as SessionSummary);
    };
    move('running');
    await connect(r.rt.launchFor(r.sessions.get(childId) as SessionSummary)).tool('report_to_parent', {
      text: 'done',
    });
    move('idle');
    await eventually(() => r.sessions.get(childId)?.archived === true);
    expect(r.sessions.get(childId)?.state).toBe('done');
  });

  it('archive_session: only finished descendants, never yourself or others', async () => {
    const r = await rig();
    const parent = await r.session({});
    const kid = await r.session({ parentId: parent.id, origin: 'hub' });
    const grandkid = await r.session({ parentId: kid.id, origin: 'hub' });
    const stranger = await r.session({});
    const p = connect(r.rt.launchFor(parent));
    expect((await p.tool('archive_session', { session_id: parent.id })).isError).toBe(true);
    const other = await p.tool('archive_session', { session_id: stranger.id });
    expect(other.isError).toBe(true);
    expect(other.text).toContain('descendants');
    r.sessions.setState(grandkid.id, 'running');
    const busy = await p.tool('archive_session', { session_id: kid.id });
    expect(busy.isError).toBe(true);
    expect(r.sessions.get(kid.id)?.archived).toBeFalsy();
    r.sessions.setState(grandkid.id, 'idle');
    const ok = await p.tool('archive_session', { session_id: kid.id });
    expect(ok.isError).toBe(false);
    expect(ok.data).toMatchObject({ archived: true, session_id: kid.id, count: 2 });
    expect(r.sessions.get(kid.id)?.archived).toBe(true);
    expect(r.sessions.get(grandkid.id)?.archived).toBe(true);
    // A child cannot archive its parent either.
    const c = connect(r.rt.launchFor(await r.session({ parentId: parent.id, origin: 'hub' })));
    expect((await c.tool('archive_session', { session_id: parent.id })).isError).toBe(true);
  });

  it('archiving a finished hub child immediately frees a provider slot for a queued spawn', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ providerConcurrency: { gemini: 1 }, hub: { autoArchive: false } });
    const parent = await r.session({ autoDelegate: true });
    const otherParent = await r.session({ autoDelegate: true });
    const child = await r.session({ parentId: parent.id, origin: 'hub', provider: 'gemini' });
    await r.rt.service.callTool(child.id, 'report_to_parent', { text: 'Finished', done: true });
    expect(r.sessions.get(child.id)?.archived).toBeFalsy();
    const queued = await r.rt.service.callTool(otherParent.id, 'spawn_session', {
      provider: 'gemini',
      title: 'Next',
      task: 'Continue the work',
      worktree: 'parent',
    });
    expect(queued).toMatchObject({ status: 'queued', reason: expect.stringMatching(/Gemini.*Archive/) });
    if (queued.status !== 'queued') throw new Error('expected a queued spawn');
    await expect(
      r.call('hub.spawn.respond', { requestId: queued.request_id, approve: true }),
    ).rejects.toThrow(/Gemini session cap/);
    await expect(
      r.rt.service.callTool(parent.id, 'archive_session', { session_id: child.id }),
    ).resolves.toMatchObject({ archived: true });
    await expect(
      r.rt.service.callTool(otherParent.id, 'wait', {
        request_id: queued.request_id,
        timeout_s: 1,
      }),
    ).resolves.toMatchObject({ status: 'started' });
  });

  it('counts the global hub cap across parents and starts another provider after an archive', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { maxActive: 1, autoArchive: false } });
    const parent = await r.session({ autoDelegate: true });
    const otherParent = await r.session({ autoDelegate: true });
    const child = await r.session({ parentId: parent.id, origin: 'hub', provider: 'gemini' });
    const queued = await r.rt.service.callTool(otherParent.id, 'spawn_session', {
      provider: 'codex',
      title: 'Next',
      task: 'Continue the work',
      worktree: 'parent',
    });
    expect(queued).toMatchObject({
      status: 'queued',
      reason: expect.stringMatching(/Global active sub-agent/),
    });
    if (queued.status !== 'queued') throw new Error('expected a queued spawn');
    await r.rt.service.callTool(parent.id, 'archive_session', { session_id: child.id });
    await expect(
      r.rt.service.callTool(otherParent.id, 'wait', {
        request_id: queued.request_id,
        timeout_s: 1,
      }),
    ).resolves.toMatchObject({ status: 'started' });
  });

  it('stop_session: stops a working descendant and its working children, so it can be archived', async () => {
    const r = await rig();
    const parent = await r.session({});
    const kid = await r.session({ parentId: parent.id, origin: 'hub' });
    const grandkid = await r.session({ parentId: kid.id, origin: 'hub' });
    const stranger = await r.session({});
    r.sessions.setState(kid.id, 'running');
    r.sessions.setState(grandkid.id, 'waiting');
    r.sessions.setState(stranger.id, 'running');
    const p = connect(r.rt.launchFor(parent));
    // Not yourself, not outside your subtree.
    expect((await p.tool('stop_session', { session_id: parent.id })).isError).toBe(true);
    const other = await p.tool('stop_session', { session_id: stranger.id });
    expect(other.isError).toBe(true);
    expect(r.sessions.get(stranger.id)?.state).toBe('running');
    // A working child cannot be archived; the refusal points at stop_session.
    const busy = await p.tool('archive_session', { session_id: kid.id });
    expect(busy.text).toContain('stop_session');
    const stopped = await p.tool('stop_session', { session_id: kid.id });
    expect(stopped.isError).toBe(false);
    expect(stopped.data).toMatchObject({ stopped: true, session_id: kid.id, count: 2 });
    expect(r.sessions.get(kid.id)?.state).toBe('idle');
    expect(r.sessions.get(grandkid.id)?.state).toBe('idle');
    expect((await p.tool('archive_session', { session_id: kid.id })).isError).toBe(false);
  });

  describe('CLI sub-agents', () => {
    const emit = (r: Rig, id: string, state: 'running' | 'idle' | 'done' | 'starting') => {
      r.sessions.setState(id, state);
      r.ctx.bus.emit('session.updated', r.sessions.get(id) as SessionSummary);
    };
    it('finished sub-agents are archived when the parent turn ends; running ones stay', async () => {
      const r = await rig();
      const parent = await r.session({});
      const done = await r.session({ parentId: parent.id, origin: 'subagent' });
      const live = await r.session({ parentId: parent.id, origin: 'subagent' });
      emit(r, parent.id, 'running');
      emit(r, done.id, 'done');
      emit(r, live.id, 'running');
      expect(r.sessions.get(done.id)?.archived).toBeFalsy();
      emit(r, parent.id, 'idle');
      await eventually(() => r.sessions.get(done.id)?.archived === true);
      expect(r.sessions.get(live.id)?.archived).toBeFalsy();
      expect(r.sessions.get(parent.id)?.archived).toBeFalsy();
    });
    it('a finished sub-agent stays while one below it works', async () => {
      const r = await rig();
      const parent = await r.session({});
      const outer = await r.session({ parentId: parent.id, origin: 'subagent' });
      const inner = await r.session({ parentId: outer.id, origin: 'subagent' });
      const other = await r.session({ parentId: parent.id, origin: 'subagent' });
      emit(r, parent.id, 'running');
      emit(r, inner.id, 'running');
      emit(r, outer.id, 'done');
      emit(r, other.id, 'done');
      emit(r, parent.id, 'idle');
      await eventually(() => r.sessions.get(other.id)?.archived === true);
      expect(r.sessions.get(outer.id)?.archived).toBeFalsy();
      // The last one below it ends while the chat is idle: no later turn is needed to put it away.
      emit(r, inner.id, 'done');
      await eventually(() => r.sessions.get(outer.id)?.archived === true);
    });
    it('a finished one the CLI names while it starts is archived once it is up', async () => {
      const r = await rig();
      const parent = await r.session({});
      emit(r, parent.id, 'starting');
      const sub = await r.session({ parentId: parent.id, origin: 'subagent' });
      emit(r, sub.id, 'done');
      emit(r, parent.id, 'idle');
      await eventually(() => r.sessions.get(sub.id)?.archived === true);
    });
    it('autoArchive off leaves them in the tree', async () => {
      const r = await rig();
      await r.ctx.settings.patch({ hub: { autoArchive: false } });
      const parent = await r.session({});
      const done = await r.session({ parentId: parent.id, origin: 'subagent' });
      emit(r, parent.id, 'running');
      emit(r, done.id, 'done');
      emit(r, parent.id, 'idle');
      await new Promise((res) => setTimeout(res, 50));
      expect(r.sessions.get(done.id)?.archived).toBeFalsy();
    });
  });

  it('autoArchive off: a finished child reports but stays in the tree', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { autoArchive: false } });
    const parent = await r.session({ autoDelegate: true });
    const p = connect(r.rt.launchFor(parent));
    const a = await p.tool('spawn_session', {
      provider: 'claude',
      title: 'A',
      task: 'x',
      worktree: 'parent',
    });
    const childId = a.data.session_id as string;
    for (const state of ['running', 'idle'] as const) {
      r.sessions.setState(childId, state);
      r.ctx.bus.emit('session.updated', r.sessions.get(childId) as SessionSummary);
    }
    await eventually(() =>
      r.sessions.delivered.find((d) => d.direction === 'report' && d.fromSessionId === childId),
    );
    await new Promise((res) => setTimeout(res, 50));
    expect(r.sessions.get(childId)?.archived).toBeFalsy();
  });

  it('cross-repo reads and messages are refused (D25); same-repo reads return the transcript', async () => {
    const r = await rig();
    const parent = await r.session({});
    const sibling = await r.session({ title: 'Station search debounce', provider: 'claude' });
    await r.sessions.prompt(sibling.id, 'cache stations in src/api/stations.ts', 'desktop');
    const other = await r.sessions.create({
      repoId: 'other-repo',
      cwd: '/tmp',
      provider: 'claude',
      title: 'dotfiles',
    });
    const p = connect(r.rt.launchFor(parent));

    const ls = await p.tool('list_sessions', {});
    expect(ls.data.sessions.map((s: { session_id: string }) => s.session_id).sort()).toEqual(
      [parent.id, sibling.id].sort(),
    );

    const read = await p.tool('read_session', { session_id: sibling.id });
    expect(read.data.transcript).toContain('[user] cache stations in src/api/stations.ts');

    const refused = await p.tool('read_session', { session_id: other.id });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/other repositories/);
    expect((await p.tool('send_message', { session_id: other.id, text: 'hi' })).isError).toBe(true);
    expect((await p.tool('wait', { session_id: other.id, timeout_s: 1 })).isError).toBe(true);

    const msg = await p.tool('send_message', { session_id: sibling.id, text: 'share the cache?' });
    expect(msg.data).toEqual({ delivered: true, started: true, state: 'idle', session_id: sibling.id });
    expect(r.sessions.items(sibling.id).at(-1)).toMatchObject({
      kind: 'hub',
      direction: 'message',
      untrusted: true,
    });
  });

  it('report_to_parent needs a hub parent; wait times out', async () => {
    const r = await rig();
    const s = await r.session({});
    const p = connect(r.rt.launchFor(s));
    expect((await p.tool('report_to_parent', { text: 'x' })).isError).toBe(true);
    const child = await r.session({ parentId: s.id, origin: 'hub' });
    r.sessions.setState(child.id, 'running');
    const w = await p.tool('wait', { session_id: child.id, timeout_s: 1 });
    expect(w.data).toMatchObject({ timed_out: true, reports: [] });
  });
});

describe('hub HTTP endpoint', () => {
  const post = (
    port: number,
    headers: Record<string, string>,
    body = '{"jsonrpc":"2.0","id":1,"method":"ping"}',
  ) =>
    new Promise<number>((resolve) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: HUB_HTTP_PATH,
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.end(body);
    });

  it('needs a session token, loopback Host and no browser Origin', async () => {
    const r = await rig();
    const s = await r.session({});
    const env = r.rt.launchFor(s)!.env;
    const token = env[Object.keys(env).find((k) => k.endsWith('HUB_TOKEN'))!];
    const auth = { authorization: `Bearer ${token}` };
    expect(await post(r.port, {})).toBe(401);
    expect(await post(r.port, { authorization: 'Bearer wrong' })).toBe(401);
    expect(await post(r.port, auth)).toBe(200);
    expect(await post(r.port, { ...auth, origin: 'https://evil.example' })).toBe(403);
    expect(await post(r.port, { ...auth, host: 'mybox.tail1234.ts.net' })).toBe(403);
    // Tokens die with the session.
    r.ctx.bus.emit('session.removed', { sessionId: s.id });
    expect(await post(r.port, auth)).toBe(401);
  });
});

describe('worktree methods', () => {
  it('keeps saved chats when cleaning up a finished checkout and refuses while another chat is working', async () => {
    const r = await rig();
    const { path: cwd } = (await r.call('worktree.create', { repoId: r.repoId, branch: 'wt/safe' })) as {
      path: string;
    };
    const saved = await r.session({ cwd, prompt: 'keep this context' });
    const other = await r.session({ cwd });
    await r.sessions.archive(saved.id, true);
    for (const chat of [saved, other]) r.ctx.bus.emit('session.created', chat);
    const remove = () =>
      r.call('worktree.remove', { repoId: r.repoId, path: cwd, force: true, deleteBranch: true });
    r.sessions.setState(other.id, 'running');
    await expect(remove()).rejects.toMatchObject({ code: 'conflict' });
    r.sessions.setState(other.id, 'idle');
    expect(await remove()).toMatchObject({ ok: true });
    expect(r.sessions.get(other.id)).toBeDefined();
    expect(r.sessions.get(saved.id)?.archived).toBe(true);
    expect(r.sessions.items(saved.id)).toContainEqual(expect.objectContaining({ text: 'keep this context' }));
    expect(r.events.some((e) => e.topic === 'session.removed')).toBe(false);
  });
  it('leaves a user lock intact after the last chat goes', async () => {
    const r = await rig();
    const { path: cwd } = (await r.call('worktree.create', { repoId: r.repoId, branch: 'wt/mine' })) as {
      path: string;
    };
    r.repo.git('worktree', 'lock', '--reason', 'user lock', cwd);
    const chat = await r.session({ cwd });
    r.ctx.bus.emit('session.created', chat);
    await r.sessions.close(chat.id);
    r.ctx.bus.emit('session.removed', { sessionId: chat.id });
    for (const stop of r.ctx.onStop) await stop();
    expect(r.repo.git('worktree', 'list', '--porcelain')).toContain('locked user lock');
  });

  it('create, list (with repo id for review), remove with branch', async () => {
    const r = await rig();
    const wt = (await r.call('worktree.create', { repoId: r.repoId, branch: 'wt/chart-a11y' })) as Record<
      string,
      unknown
    >;
    expect(wt).toMatchObject({
      branch: 'wt/chart-a11y',
      isMain: false,
      baseBranch: 'feat/tide-chart',
      changed: 0,
    });
    expect(wt.path).toBe(path.join(`${r.repoPath}.wt`, 'chart-a11y'));
    // The worktree is addressable by id (cr-worktree reviews it with W1's git methods).
    await expect(r.ctx.repos.require(wt.repoId as string)).resolves.toMatchObject({ isWorktree: true });
    await expect(r.call('worktree.remove', { repoId: r.repoId, path: r.repoPath })).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(r.call('worktree.remove', { repoId: r.repoId, path: '/etc' })).rejects.toMatchObject({
      code: 'not_found',
    });
    const res = (await r.call('worktree.remove', {
      repoId: r.repoId,
      path: wt.path,
      deleteBranch: true,
    })) as { ok: boolean };
    expect(res.ok).toBe(true);
    expect(r.repo.git('branch', '--list', 'wt/chart-a11y').trim()).toBe('');
  });

  it('says what to do in a repository without commits, instead of "invalid reference: HEAD" (issue #60)', async () => {
    const r = await rig();
    const branch = r.repo.git('symbolic-ref', '--short', 'HEAD').trim();
    r.repo.git('update-ref', '-d', `refs/heads/${branch}`);
    const message = expect.stringContaining('has no commits yet');
    await expect(r.call('worktree.create', { repoId: r.repoId, branch: 'wt/x' })).rejects.toMatchObject({
      code: 'conflict',
      message,
    });
    await expect(createWorktreeService(r.ctx).createForSession(r.repoPath, 'A task')).rejects.toMatchObject({
      message,
    });
  });
});

describe('hub.handoff (D35)', () => {
  it('starts a new session with the user summary and a read_session pointer; never the same provider', async () => {
    const r = await rig();
    const s = await r.session({});
    await expect(r.call('hub.handoff', { sessionId: s.id, provider: 'codex' })).rejects.toMatchObject({
      code: 'bad_request',
    });
    const n = (await r.call('hub.handoff', {
      sessionId: s.id,
      provider: 'claude',
      summary: 'Fix the two typecheck errors.',
    })) as SessionSummary;
    expect(n).toMatchObject({
      provider: 'claude',
      worktreePath: r.repoPath,
      title: 'Tide chart view (continued in Claude Code)',
      origin: 'user',
    });
    const first = r.sessions.items(n.id)[0] as { text: string };
    expect(first.text).toContain(`read_session (session_id "${s.id}")`);
    expect(first.text).toContain('Summary from the user:\nFix the two typecheck errors.');
  });
});

describe('hub in the real daemon', () => {
  it('lets an explicitly approved ACP call reach the authenticated hub for a separate spawn decision', async () => {
    const { startDaemon } = await import('../src/daemon.ts');
    const d = await startDaemon(testConfig(await tempDir()));
    cleanups.push(() => d.stop());
    const repo = await emptyRepo();
    const { id: repoId, path: cwd } = await d.ctx.repos.open(repo.dir);
    d.ctx.sessions.registerBackend(
      new AcpBackend(ACP_PROFILES['claude-acp'], {
        resolveLaunch: (b) => {
          const launch = resolveLaunch(b, {
            env: { ...process.env, [envVar('MOCK_AGENTS')]: '1', MOCK_SPEED: '0' },
          });
          return {
            ...launch,
            env: { ...launch.env, MOCK_STATE_DIR: path.join(d.ctx.config.dataDir, 'mock-state') },
          };
        },
        log: d.ctx.log,
        appVersion: 'test',
      }),
    );
    const desk = await connectWs(d.url, { token: TEST_TOKEN });
    cleanups.push(() => desk.close());
    await desk.next();
    await desk.call('events.subscribe', { topics: ['permission.requested', 'hub.spawnRequested'] });
    const parent = await d.ctx.sessions.create({
      repoId,
      cwd,
      provider: 'claude',
      backend: 'claude-acp',
      mode: 'ask',
      prompt: '#scenario:hub-spawn',
    });

    const { data: request } = await desk.event('permission.requested');
    expect(request).toMatchObject({
      source: 'acp',
      sessionId: parent.id,
      title: 'Spawn: Verify curve (Gemini)',
    });
    expect(await desk.call('hub.spawn.list')).toMatchObject({ ok: true, result: [] });
    const { id: requestId, options } = request as PermissionRequest;
    const optionId = options.find((option) => option.kind === 'allow_once')?.id;
    expect(await desk.call('permission.respond', { requestId, optionId })).toMatchObject({ ok: true });

    const { data: spawn } = await desk.event('hub.spawnRequested');
    expect(spawn).toMatchObject({ parentSessionId: parent.id, provider: 'gemini', title: 'Verify curve' });
    expect(d.ctx.sessions.list({ parentId: parent.id })).toEqual([]);
    expect(
      await desk.call('hub.spawn.respond', { requestId: (spawn as SpawnRequest).id, approve: false }),
    ).toMatchObject({ ok: true });
    await d.ctx.sessions.waitFor(parent.id, ['idle'], { timeoutMs: 8_000 });
    expect(d.ctx.sessions.list({ parentId: parent.id })).toEqual([]);
  });

  // Starts a whole daemon and pairs a device: slow when the full suite runs beside it.
  it('lets a paired device answer the MCP question and refuses the session token on the user API', {
    timeout: 60_000,
  }, async () => {
    const { startDaemon } = await import('../src/daemon.ts');
    const dataDir = await tempDir();
    const d = await startDaemon(testConfig(dataDir));
    cleanups.push(() => d.stop());
    await d.ctx.settings.patch({ hub: { maxRunningChildren: 4 } });
    const { backend } = fakeBackend();
    let capture!: (launch: HubLaunch | null) => void;
    const launched = new Promise<HubLaunch | null>((resolve) => {
      capture = resolve;
    });
    d.ctx.sessions.registerBackend({
      ...backend,
      start: (opts, sink) => {
        capture(opts.hub);
        return backend.start(opts, sink);
      },
    });
    const session = await d.ctx.sessions.create({ repoId: 'probe', cwd: dataDir, provider: 'codex' });
    const launch = (await launched)!;
    const agent = connect(launch);
    const denied = await connectWs(d.url, { token: launch.env[HUB_TOKEN_ENV] });
    expect((await denied.closed).code).toBe(CLOSE.unauthorized);

    const desk = await connectWs(d.url, { token: TEST_TOKEN });
    await desk.next();
    const { typed } = (await desk.call('pairing.start', { typed: true })).result as PairingInvitation;
    const phone = await connectWs(d.url, { pairing: { code: typed!.code, deviceName: 'Phone' } });
    const { pairingId } = await phone.next();
    expect((await desk.call('pairing.confirm', { pairingId, accept: true })).ok).toBe(true);
    expect(await phone.next()).toMatchObject({ type: 'welcome', role: 'device' });
    await phone.call('events.subscribe', { topics: ['permission.requested', 'hub.limitOverride.updated'] });

    const ask = await agent.tool('request_limit_raise', {
      limit: 'perParent',
      reason: 'Can run independent tests',
      suggested: 12,
    });
    expect(ask.isError).toBe(false);
    const requestId = ask.data.request_id;
    expect((await phone.event('permission.requested')).data).toMatchObject({
      id: requestId,
      sessionId: session.id,
      limitRaise: { limit: 'perParent', current: 4, suggested: 12 },
    });
    expect(await phone.call('hub.limitRaise.respond', { requestId, value: 6 })).toMatchObject({
      ok: true,
      result: { applied: true, value: 6 },
    });
    expect((await phone.event('hub.limitOverride.updated')).data).toEqual({
      sessionId: session.id,
      limit: 'perParent',
      value: 6,
    });
    expect((await agent.tool('wait', { request_id: requestId })).data).toEqual({ applied: true, value: 6 });
    phone.close();
    desk.close();
  });

  it('mounts the endpoint and launches the shim with the listening port', async () => {
    const { startDaemon } = await import('../src/daemon.ts');
    const d = await startDaemon(testConfig(await tempDir()));
    cleanups.push(() => d.stop());
    // A session's backend receives the hub launch at start: capture it instead of starting a CLI.
    let hub!: (h: HubLaunch | null) => void;
    const launched = new Promise<HubLaunch | null>((r) => {
      hub = r;
    });
    d.ctx.sessions.registerBackend({
      ...stubBackend('codex-acp'),
      start: async (o) => {
        hub(o.hub);
        throw new Error('not started in this test');
      },
    });
    const s = await d.ctx.sessions.create({ repoId: 'probe', cwd: await tempDir(), provider: 'codex' });
    const launch = (await launched)!;
    expect(launch.args).toContain(`http://127.0.0.1:${d.port}${HUB_HTTP_PATH}`);
    expect(launch.args).toContain(s.id);
    const mcp = connect(launch);
    const init = await mcp.req('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    expect(init.result).toMatchObject({ serverInfo: { name: expect.stringMatching(/-hub$/) } });
    // The token is bound to the created session, so its tools answer through the real port.
    expect((await mcp.tool('list_sessions', {})).isError).toBe(false);
  });
});

/** session/new mcpServers entry built from the daemon's hub launch, like W2 passes it to an ACP agent. */
function mcpSpec(launch: HubLaunch | null) {
  if (!launch) throw new Error('no hub launch');
  return {
    name: HUB_MCP_NAME,
    command: launch.command,
    args: launch.args,
    env: Object.entries(launch.env).map(([name, value]) => ({ name, value })),
  };
}

describe('hub with the W0 mock agents (real MCP client → shim → hub)', () => {
  it('hub-spawn parent + hub-report child: card, approve, worktree, TASK, report ends the wait', async () => {
    const r = await rig();
    const parent = await r.session({ title: 'Tide chart view' });
    const pa = startInProcess({ as: 'codex' });
    cleanups.push(() => pa.close());
    await pa.initialize();
    const { sessionId: pSid } = await pa.newSession(r.repoPath, [mcpSpec(r.rt.launchFor(parent))]);
    const parentTurn = pa.prompt(pSid, '#scenario:hub-spawn');

    const req = await pendingFor(r, parent.id);
    expect(req).toMatchObject({ provider: 'gemini', title: 'Verify curve', worktree: 'new', depth: 1 });
    expect(req.task).toContain('#scenario:hub-report');
    await r.call('hub.spawn.respond', { requestId: req.id, approve: true });

    const childId = await eventually(() => r.sessions.list().find((s) => s.parentId === parent.id)?.id);
    const child = r.sessions.get(childId)!;
    const task = r.sessions.items(childId)[0] as { text: string };
    // The child's scenario edits these files in its own worktree.
    await import('node:fs/promises').then(async (fs) => {
      await fs.mkdir(path.join(child.worktreePath!, 'src/lib'), { recursive: true });
      await fs.mkdir(path.join(child.worktreePath!, 'src/chart'), { recursive: true });
      await fs.writeFile(path.join(child.worktreePath!, 'src/lib/interpolate.ts'), 'export const x = 1;\n');
      await fs.writeFile(
        path.join(child.worktreePath!, 'src/chart/TideChart.tsx'),
        '<svg>\n      {/* curve */}\n</svg>\n',
      );
    });
    const ca = startInProcess({ as: 'gemini' });
    cleanups.push(() => ca.close());
    await ca.initialize();
    const { sessionId: cSid } = await ca.newSession(child.worktreePath!, [mcpSpec(r.rt.launchFor(child))]);
    // The parent spawns and then waits: its report must find that wait (spawn_session now answers
    // only once the child's first turn is confirmed, so the child may be done before the wait).
    await eventually(() => pa.of(pSid, 'tool_call').find((c) => c.title === 'Wait for Verify curve'), {
      what: "the parent's wait",
    });
    expect(await ca.prompt(cSid, task.text)).toEqual({ stopReason: 'end_turn' });
    const report = ca.of(cSid, 'tool_call').find((t) => t.title === 'Report to parent');
    const reportDone = ca
      .of(cSid, 'tool_call_update')
      .filter((u) => u.toolCallId === report?.toolCallId)
      .at(-1);
    expect(reportDone).toMatchObject({
      status: 'completed',
      rawOutput: { delivered: true, parent_id: parent.id },
    });

    expect(await parentTurn).toEqual({ stopReason: 'end_turn' });
    const calls = pa.of(pSid, 'tool_call');
    const done = (title: string) =>
      pa
        .of(pSid, 'tool_call_update')
        .filter((u) => u.toolCallId === calls.find((c) => c.title === title)?.toolCallId)
        .at(-1);
    expect(done('Spawn: Verify curve (Gemini)')).toMatchObject({
      status: 'completed',
      rawOutput: { status: 'started', session_id: childId },
    });
    const waited = done('Wait for Verify curve') as unknown as {
      rawOutput: { finished: boolean; reports: string[] };
    };
    expect(waited.rawOutput.finished).toBe(true);
    expect(waited.rawOutput.reports[0]).toContain('Verified the cosine interpolation');
    expect(r.sessions.items(parent.id).at(-1)).toMatchObject({
      kind: 'hub',
      direction: 'report',
      untrusted: true,
    });
  }, 30_000);

  it('hub-spawn-kimi: the card is never auto-approved, even with auto-delegate on', async () => {
    const r = await rig();
    const parent = await r.session({ autoDelegate: true });
    const pa = startInProcess({ as: 'codex' });
    cleanups.push(() => pa.close());
    await pa.initialize();
    const { sessionId } = await pa.newSession(r.repoPath, [mcpSpec(r.rt.launchFor(parent))]);
    const turn = pa.prompt(sessionId, '#scenario:hub-spawn-kimi');
    const req = await pendingFor(r, parent.id);
    expect(req).toMatchObject({ provider: 'kimi', autoApprovable: false });
    await r.call('hub.spawn.respond', { requestId: req.id, approve: false, note: 'Not now.' });
    expect(await turn).toEqual({ stopReason: 'end_turn' });
  }, 30_000);
});

/** Runs a session as a W0 mock agent wired to the hub; children the hub starts are run the same way. */
function mockWorld(r: Rig, opts: { approve?: boolean; runChildren?: boolean } = {}) {
  const started = new Set<string>();
  const turns: Array<Promise<unknown>> = [];
  const run = async (s: SessionSummary, text: string) => {
    started.add(s.id);
    const a = startInProcess({ as: s.provider });
    cleanups.push(() => a.close());
    await a.initialize();
    const { sessionId } = await a.newSession(s.worktreePath ?? r.repoPath, [mcpSpec(r.rt.launchFor(s))]);
    const turn = a.prompt(sessionId, text);
    // A turn still running at cleanup rejects with "connection closed".
    turn.catch(() => {});
    turns.push(turn);
    return { a, sessionId, turn };
  };
  let stop = false;
  cleanups.push(() => {
    stop = true;
  });
  void (async () => {
    while (!stop) {
      if (opts.approve) {
        for (const q of (await r.call('hub.spawn.list', {})) as SpawnRequest[])
          if (q.state !== 'queued')
            await r.call('hub.spawn.respond', { requestId: q.id, approve: true }).catch(() => {});
      }
      if (opts.runChildren) {
        for (const c of r.sessions.list())
          if (c.parentId && !started.has(c.id)) {
            const task = r.sessions.items(c.id).find((i) => i.kind === 'hub') as { text: string } | undefined;
            if (task) await run(c, task.text);
          }
      }
      await new Promise((res) => setTimeout(res, 20));
    }
  })();
  return { run, turns };
}

/** Rows the hub-report child scenario reads and edits, committed on the base branch. */
async function seedTideFiles(r: Rig) {
  const fs = await import('node:fs/promises');
  await fs.mkdir(path.join(r.repo.dir, 'src/lib'), { recursive: true });
  await fs.mkdir(path.join(r.repo.dir, 'src/chart'), { recursive: true });
  await r.repo.write('src/lib/interpolate.ts', 'export const x = 1;\n');
  await r.repo.write('src/chart/TideChart.tsx', '<svg>\n      {/* curve */}\n</svg>\n');
  r.repo.git('add', '.');
  r.repo.git('commit', '-qm', 'tide files');
}

const toolOut = (a: ReturnType<typeof startInProcess>, sid: string, title: string) => {
  const call = a.of(sid, 'tool_call').find((c) => c.title === title);
  return (
    a
      .of(sid, 'tool_call_update')
      .filter((u) => u.toolCallId === call?.toolCallId)
      // biome-ignore lint/suspicious/noExplicitAny: loosely typed MCP results in tests
      .at(-1) as { status: string; rawOutput?: any } | undefined
  );
};

describe('W0 hub scenarios against the real hub', () => {
  it('hub-deep: child spawns a grandchild; the grandchild is refused at depth 2 and reports up', async () => {
    const r = await rig();
    await seedTideFiles(r);
    const w = mockWorld(r, { approve: true, runChildren: true });
    const parent = await r.session({});
    const p = await w.run(parent, '#scenario:hub-deep');
    expect(await p.turn).toEqual({ stopReason: 'end_turn' });
    const child = r.sessions.list().find((s) => s.parentId === parent.id)!;
    const grand = r.sessions.list().find((s) => s.parentId === child.id)!;
    expect(grand).toMatchObject({ depth: 2, autoDelegate: false });
    expect(r.sessions.list().some((s) => s.parentId === grand.id)).toBe(false);
    const waited = toolOut(p.a, p.sessionId, 'Wait for Plan import');
    expect(waited?.rawOutput).toMatchObject({ finished: true });
    expect(waited?.rawOutput.reports[0]).toContain('Planned the import');
  }, 30_000);

  it('hub-fanout: four start under auto-delegate, the fifth is queued by itself', async () => {
    const r = await rig();
    await r.ctx.settings.patch({ hub: { maxRunningChildren: 4 } });
    const w = mockWorld(r);
    const parent = await r.session({});
    await r.call('hub.autoDelegate.set', { sessionId: parent.id, enabled: true });
    const p = await w.run(parent, '#scenario:hub-fanout');
    // Four `git worktree add` in a row first: slow on Windows.
    const req = await pendingFor(r, parent.id, 20_000);
    expect(req).toMatchObject({
      title: 'Import region 5',
      state: 'queued',
      limitReached: true,
      runningChildren: 4,
    });
    // "Start now" on the queued row passes the limit, like the limit card's "Start anyway".
    expect(r.sessions.list().filter((s) => s.parentId === parent.id)).toHaveLength(4);
    await r.call('hub.spawn.respond', { requestId: req.id, approve: true });
    expect(await p.turn).toEqual({ stopReason: 'end_turn' });
    expect(r.sessions.list().filter((s) => s.parentId === parent.id)).toHaveLength(5);
  }, 30_000);

  it('hub-read and hub-message: list, read another session, message it (same repo only)', async () => {
    const r = await rig();
    const w = mockWorld(r);
    const other = await r.session({
      title: 'Interpolation tests',
      provider: 'claude',
      prompt: 'Run the interpolation tests.',
    });
    const me = await r.session({});
    const read = await w.run(me, '#scenario:hub-read');
    expect(await read.turn).toEqual({ stopReason: 'end_turn' });
    const listed = toolOut(
      read.a,
      read.sessionId,
      read.a.of(read.sessionId, 'tool_call')[0]!.title as string,
    );
    expect(listed?.rawOutput.sessions.map((s: { title: string }) => s.title).sort()).toEqual([
      'Interpolation tests',
      'Tide chart view',
    ]);
    const msg = await w.run(me, '#scenario:hub-message');
    expect(await msg.turn).toEqual({ stopReason: 'end_turn' });
    expect(r.sessions.delivered.at(-1)).toMatchObject({ toSessionId: other.id, direction: 'message' });
  }, 30_000);
});

/** A registered stand-in for one CLI: only what the hub's availability checks read. */
function stubBackend(
  id: BackendId,
  o: { installed?: boolean; login?: AgentBackendInfo['login']['status']; efforts?: string[] } = {},
): AgentBackend {
  const provider = id.startsWith('claude')
    ? 'claude'
    : id.startsWith('codex')
      ? 'codex'
      : id.startsWith('kimi')
        ? 'kimi'
        : 'gemini';
  const effort: EffortInfo | undefined = o.efforts ? { efforts: o.efforts } : undefined;
  return {
    id,
    modes: [],
    probe: async () => ({
      backend: id,
      provider,
      installed: o.installed ?? true,
      login: { status: o.login ?? 'signed-in', method: null },
      modes: [],
      capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: true },
      ...(effort ? { efforts: effort.efforts } : {}),
    }),
    start: async () => {
      throw new Error('not started in this test');
    },
    ...(effort ? { effortInfo: () => effort } : {}),
  };
}

describe('hub: delegating to a chosen provider, backend, model and effort', () => {
  async function agentRig() {
    const r = await rig({ nativeHubWaitMs: 100 });
    r.sessions.registerBackend(
      stubBackend('claude-native', { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }),
    );
    r.sessions.registerBackend(stubBackend('claude-acp', { login: 'signed-out' }));
    r.sessions.registerBackend(stubBackend('codex-acp', { installed: false }));
    r.sessions.registerBackend(stubBackend('antigravity-acp', { installed: false }));
    r.sessions.registerBackend(stubBackend('gemini-cli-acp', { installed: false }));
    r.sessions.registerBackend(stubBackend('kimi-acp', { installed: false }));
    const parent = await r.session({ provider: 'claude' });
    return { r, parent, mcp: connect(r.rt.launchFor(parent)) };
  }

  it('list_agents shows what is installed, signed in, and its efforts', async () => {
    const { mcp } = await agentRig();
    const res = await mcp.tool('list_agents', {});
    expect(res.isError).toBe(false);
    const claude = res.data.providers.find((p: { provider: string }) => p.provider === 'claude');
    expect(claude).toMatchObject({ available: true, default_backend: 'claude-native' });
    expect(claude.backends[0]).toMatchObject({
      backend: 'claude-native',
      available: true,
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(claude.backends[1]).toMatchObject({ backend: 'claude-acp', available: false });
    const codex = res.data.providers.find((p: { provider: string }) => p.provider === 'codex');
    expect(codex).toMatchObject({ available: false });
    expect(codex.backends[0].note).toBe('not installed');
  });

  it("list_agents carries each account's plan windows and a hit limit, so work can be spread", async () => {
    const { mcp } = await agentRig();
    usageNow = [
      {
        provider: 'claude',
        backend: 'claude-native',
        source: 'claude-statusline',
        available: true,
        login: { status: 'signed-in', method: null },
        windows: [
          {
            id: 'session',
            label: '5-hour',
            usedPct: null,
            resetsAt: '2026-12-11T14:00:00Z',
            asOf: '2026-12-11T10:00:00Z',
            stale: true,
          },
          { id: 'weekly', label: 'Weekly', usedPct: null },
        ],
        limitHit: { windowId: 'session', resetsAt: '2026-12-11T14:00:00Z' },
        updatedAt: '2026-12-11T10:00:00Z',
      },
    ];
    const res = await mcp.tool('list_agents', {});
    const row = (p: string) => res.data.providers.find((x: { provider: string }) => x.provider === p);
    expect(row('claude').usage).toEqual({
      as_of: '2026-12-11T10:00:00Z',
      windows: [
        { id: 'session', label: '5-hour', used_pct: null, resets_at: '2026-12-11T14:00:00Z', stale: true },
        { id: 'weekly', label: 'Weekly', used_pct: null },
      ],
      limit_hit: { window: 'session', resets_at: '2026-12-11T14:00:00Z' },
    });
    expect(row('codex').usage).toBeUndefined();
  });

  it('a spawn with backend, model and effort reaches the card, an edited answer wins, and the child carries it', async () => {
    const { r, parent, mcp } = await agentRig();
    const spawning = mcp.tool('spawn_session', {
      provider: 'claude',
      backend: 'claude-native',
      model: 'opus',
      effort: 'high',
      title: 'Deep review',
      task: 'Review the diff.',
      worktree: 'parent',
    });
    const req = await pendingFor(r, parent.id);
    expect(req).toMatchObject({ backend: 'claude-native', model: 'opus', effort: 'high' });
    await r.call('hub.spawn.respond', { requestId: req.id, approve: true, effort: 'max' });
    const started = await spawning;
    expect(started.data.status).toBe('started');
    expect(r.sessions.get(started.data.session_id)).toMatchObject({
      backend: 'claude-native',
      model: 'opus',
      effort: 'max',
    });
    const ls = await mcp.tool('list_sessions', {});
    expect(ls.data.sessions).toContainEqual(
      expect.objectContaining({ session_id: started.data.session_id, model: 'opus', effort: 'max' }),
    );
  });

  it('refuses a provider that is not installed and lists what is available', async () => {
    const { mcp } = await agentRig();
    const res = await mcp.tool('spawn_session', { provider: 'codex', title: 'x', task: 'y' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('not installed');
    expect(res.text).toContain('Available now: claude (claude-native)');
  });

  it('refuses a signed-out backend, a foreign backend and an effort the backend does not take', async () => {
    const { mcp } = await agentRig();
    const signedOut = await mcp.tool('spawn_session', {
      provider: 'claude',
      backend: 'claude-acp',
      title: 'x',
      task: 'y',
    });
    expect(signedOut.isError).toBe(true);
    expect(signedOut.text).toContain('signed out');
    const foreign = await mcp.tool('spawn_session', {
      provider: 'claude',
      backend: 'codex-acp',
      title: 'x',
      task: 'y',
    });
    expect(foreign.isError).toBe(true);
    expect(foreign.text).toContain('not a Claude Code backend');
    const bad = await mcp.tool('spawn_session', {
      provider: 'claude',
      effort: 'turbo',
      title: 'x',
      task: 'y',
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('low, medium, high, xhigh, max');
    const junk = await mcp.tool('spawn_session', {
      provider: 'claude',
      effort: 'a b;c',
      title: 'x',
      task: 'y',
    });
    expect(junk.isError).toBe(true);
    expect(junk.text).toContain('not an effort level');
  });
});
