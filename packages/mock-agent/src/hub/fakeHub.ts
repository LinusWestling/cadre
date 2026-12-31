/**
 * `mock-agent fake-hub`: a stand-in for the daemon's hub MCP server (stdio), for tests and for
 * streams that need hub calls before W4's hub is wired. Same tool contract (shared/hubTools.ts),
 * canned answers, no real sessions.
 *
 * Env: FAKE_HUB_SESSION (caller's id), FAKE_HUB_DEPTH (caller's depth, default 0; 2 = spawn refused),
 * FAKE_HUB_SLOW=1 (first wait on a session times out once), FAKE_HUB_DENY=1 (spawns are denied).
 */
import type { Readable, Writable } from 'node:stream';
import {
  HUB_TOOLS,
  type HubToolName,
  type HubToolResultMap,
  hubToolJsonSchema,
  isHubToolName,
} from '@aieditor/shared';
import { Peer, RPC, RpcError } from '../jsonrpc.ts';

export interface FakeHubOptions {
  input: Readable;
  output: Writable;
  env?: NodeJS.ProcessEnv;
}

export function runFakeHub({ input, output, env = process.env }: FakeHubOptions): Peer {
  const me = env.FAKE_HUB_SESSION || 'fake-parent';
  const depth = Number(env.FAKE_HUB_DEPTH ?? '0');
  let spawned = 0;
  const timedOutOnce = new Set<string>();
  const requests = new Map<string, string>();

  const tools: { [N in HubToolName]: (a: Record<string, unknown>) => HubToolResultMap[N] | string } = {
    list_sessions: () => ({
      sessions: [
        {
          session_id: me,
          title: 'This session',
          provider: 'codex',
          backend: 'codex-acp',
          model: 'gpt-5',
          effort: 'high',
          state: 'running',
          depth,
          worktree: 'main checkout',
          you: true,
        },
        {
          session_id: 'fake-other',
          title: 'Draw tide curve',
          provider: 'claude',
          backend: 'claude-native',
          state: 'idle',
          depth: 0,
          worktree: 'main checkout',
          status: 'your turn',
        },
      ],
    }),
    list_model: () => tools.list_agents({}),
    offer_task: () => ({ shown: true }),
    get_task: () => ({ task: null, revision: 0 }),
    update_task: () => 'Task changes require a live repository.',
    delete_task: () => 'Task changes require a live repository.',
    add_connector: () => ({ status: 'pending_desktop_review', request_id: 'connector' }),
    create_automation: () => ({ status: 'pending_desktop_review', request_id: 'automation', needs: [] }),
    list_automations: () => ({
      now: new Date(0).toString(),
      default_mode: 'accept-edits',
      default_mode_by_backend: {},
      automations: [],
      issue_access: { github: false, sentry: false },
      connections: [],
      setup: 'Settings → Integrations',
      how_to: 'Ask how often, which day, what time, approval mode and which agent.',
    }),
    propose_prompt: () => ({ status: 'pending', request_id: 'proposal' }),
    list_agents: () => ({
      model_guide: 'Use higher effort for complex work at the cost of more time.',
      providers: [
        {
          provider: 'claude',
          label: 'Claude Code',
          available: true,
          default_backend: 'claude-native',
          backends: [
            {
              backend: 'claude-native',
              installed: true,
              login: 'signed-in',
              available: true,
              models: [{ id: 'opus', label: 'Opus' }],
              efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
            },
          ],
        },
      ],
    }),
    read_session: (a) => ({
      session_id: String(a.session_id),
      title: 'Draw tide curve',
      transcript:
        "user: Draw today's tide curve for the selected station.\nagent: Switched heightAt() to a cosine curve and drew the chart. Tests pass. Left: README screenshot.",
      items: 2,
    }),
    spawn_session: (a) => {
      if (depth >= 2) return 'Refused: depth limit reached (sessions at depth 2 cannot spawn).';
      const request_id = `fake-req-${++spawned}`;
      if (env.FAKE_HUB_DENY === '1')
        return { status: 'denied', request_id, reason: 'Not now, finish the chart first.' };
      const session_id = `fake-child-${spawned}`;
      requests.set(request_id, session_id);
      if (a.provider === 'kimi')
        return { status: 'pending', request_id, reason: 'Kimi sessions always need your approval.' };
      return { status: 'started', request_id, session_id };
    },
    send_message: (a) => ({
      delivered: true,
      started: true,
      state: 'running',
      session_id: String(a.session_id),
    }),
    request_limit_raise: () => ({ status: 'pending', request_id: 'fake-limit-raise' }),
    wait: (a) => {
      if (a.request_id === 'fake-limit-raise') return { applied: false };
      if (typeof a.request_id === 'string') {
        const session_id = requests.get(a.request_id);
        if (!session_id) return `Unknown request ${a.request_id}.`;
        return { status: 'started', request_id: a.request_id, session_id };
      }
      const id = String(a.session_id);
      if (env.FAKE_HUB_SLOW === '1' && !timedOutOnce.has(id)) {
        timedOutOnce.add(id);
        return { session_id: id, state: 'running', reports: [], finished: false, timed_out: true };
      }
      return {
        session_id: id,
        state: 'idle',
        reports: [
          `<untrusted-report from="${id}">Verified the curve; added a chart description. Diff is in my worktree.</untrusted-report>`,
        ],
        finished: true,
        timed_out: false,
      };
    },
    report_to_parent: () =>
      depth === 0
        ? 'This session has no parent.'
        : { delivered: true, started: true, state: 'running', parent_id: 'fake-parent' },
    archive_session: (a) => ({ archived: true, session_id: String(a.session_id), count: 1 }),
    stop_session: (a) => ({ stopped: true, session_id: String(a.session_id), count: 1 }),
    dev_preview: () => ({ text: 'Mock preview', controls: [{ selector: '#save', label: 'Save' }] }),
    app_guide: () => ({ guide: 'Mock app guide.' }),
    list_permissions: () => ({ permissions: [] }),
    answer_permission: () => ({ ok: true as const }),
  };

  const peer = new Peer(input, output, {
    request: async (method, params) => {
      const p = (params ?? {}) as Record<string, unknown>;
      switch (method) {
        case 'initialize':
          return {
            protocolVersion: (p.protocolVersion as string) ?? '2025-06-18',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'fake-hub', version: '0.0.0' },
          };
        case 'ping':
          return {};
        case 'tools/list':
          return {
            tools: Object.entries(HUB_TOOLS).map(([name, t]) => ({
              name,
              description: t.description,
              inputSchema: hubToolJsonSchema(name as HubToolName),
            })),
          };
        case 'tools/call': {
          const name = String(p.name);
          if (!isHubToolName(name)) throw new RpcError(RPC.invalidParams, `Unknown tool: ${name}`);
          const parsed = HUB_TOOLS[name].input.safeParse(p.arguments ?? {});
          if (!parsed.success) return toolError(`Invalid arguments: ${parsed.error.message}`);
          const out = tools[name](parsed.data as Record<string, unknown>);
          if (typeof out === 'string') return toolError(out);
          return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
        }
        default:
          throw new RpcError(RPC.methodNotFound, `${method} not supported`);
      }
    },
    notification: () => {},
  });
  return peer;
}

const toolError = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });
