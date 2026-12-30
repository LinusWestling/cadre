/**
 * Per-CLI personas. Each copies the quirks the research found in the real ACP agent
 * (docs/research/acp-agents.md, ARCHITECTURE §5/§6), so the UI differences between agents
 * show up without an account: mode ids and gaps, auth methods, sub-agent nesting, session
 * capabilities and the usage channel.
 */
import { type ApprovalMode, type BackendId, PROVIDER_IDS, type ProviderId } from '@aieditor/shared';

/** How a native mode behaves, in app terms. `auto` = the CLI's own auto-review default. */
export type ModeSemantic = ApprovalMode | 'auto';

export interface PersonaMode {
  id: string;
  name: string;
  description: string;
  semantic: ModeSemantic;
  /** † in ARCHITECTURE §5: not confirmed over ACP for the real CLI. */
  unverified?: boolean;
}

/** An action a scenario step wants to take, used to decide whether to ask. */
export interface Action {
  kind: 'read' | 'search' | 'edit' | 'delete' | 'move' | 'execute' | 'fetch' | 'agent' | 'mcp';
  command?: string;
  network?: boolean;
  outsideRepo?: boolean;
  /** Hub tool name for kind 'mcp'. */
  tool?: string;
}

export type UsageChannel =
  /** context + API-key spend via ACP usage_update (claude-agent-acp with an API key) */
  | 'context-spend'
  /** session/weekly rate windows (Codex app-server rate limits, forwarded in _meta) + context */
  | 'rate-windows'
  /** token counts only (Gemini CLI): usage_update without cost, no windows */
  | 'tokens'
  /** nothing reported (Kimi, Antigravity): UI shows n/a */
  | 'none';

export interface PermissionLabels {
  allowOnce: string;
  allowAlways: string;
  rejectOnce: string;
  rejectAlways?: string;
}

export interface Persona {
  provider: ProviderId;
  backend: BackendId;
  agentInfo: { name: string; title: string; version: string };
  /** Auth methods advertised in initialize (agent-type unless `type: 'terminal'`). */
  authMethods: { id: string; name: string; description?: string; type?: 'terminal'; args?: string[] }[];
  modes: PersonaMode[];
  /** Mode a fresh session starts in when the client sets nothing (the real CLI's default). */
  defaultModeId: string;
  models: { value: string; name: string }[];
  /** Standard ACP child sessions (subagent_update) when the client declares `subagents`. */
  nestedSubagents: boolean;
  /** Without nesting: how a sub-agent shows up. `tool` = one tool call with only the result. */
  flatSubagents: 'tool' | 'unmarked' | null;
  flatSubagentTool: string;
  sessionCaps: { list: boolean; resume: boolean; close: boolean; delete: boolean };
  mcp: { http: boolean; sse: boolean };
  usage: UsageChannel;
  permission: PermissionLabels;
  /** True when this action runs without a prompt in a mode with this semantic (the persona's gaps). */
  autoAllows(semantic: ModeSemantic, action: Action): boolean;
}

const firstWord = (cmd = ''): string => cmd.trim().split(/\s+/)[0] ?? '';
const READ_ONLY_CMDS = new Set(['ls', 'cat', 'pwd', 'git', 'head', 'tail', 'wc', 'grep', 'rg', 'find']);
const isReadOnlyCmd = (cmd = ''): boolean => {
  const w = firstWord(cmd);
  if (w === 'git') return /^git\s+(status|log|diff|show|branch)\b/.test(cmd.trim());
  return READ_ONLY_CMDS.has(w);
};

/** Shared baseline for the four app modes (ARCHITECTURE §7.1). */
function baseline(semantic: ModeSemantic, a: Action): boolean {
  if (a.kind === 'read' || a.kind === 'search') return !a.outsideRepo || semantic === 'yolo';
  if (semantic === 'yolo') return true;
  if (semantic === 'ask') return false;
  // accept-edits, auto and plan (plan never reaches edits/commands: the runner skips them)
  if (a.outsideRepo) return false;
  if (a.kind === 'edit' || a.kind === 'delete' || a.kind === 'move' || a.kind === 'agent') return true;
  if (a.kind === 'mcp') return a.tool !== 'spawn_session';
  if (semantic === 'auto' && a.kind === 'execute') return !a.network;
  return false;
}

const claude: Persona = {
  provider: 'claude',
  backend: 'claude-acp',
  agentInfo: { name: 'claude-agent-acp', title: 'Claude Code', version: '0.115.1' },
  // Launched with --hide-claude-auth: only console-login (D22). Without the flag claude-ai-login is added.
  authMethods: [
    {
      id: 'console-login',
      name: 'Log in with an Anthropic Console account',
      description: 'API usage billing',
      type: 'terminal',
      args: ['--login'],
    },
  ],
  modes: [
    { id: 'default', name: 'Default', description: 'Ask before edits and commands', semantic: 'ask' },
    {
      id: 'acceptEdits',
      name: 'Accept Edits',
      description: 'Auto-accept file edits',
      semantic: 'accept-edits',
    },
    { id: 'plan', name: 'Plan Mode', description: 'Plan without making changes', semantic: 'plan' },
    { id: 'auto', name: 'Auto', description: 'Classifier decides', semantic: 'auto' },
    { id: 'bypassPermissions', name: 'Bypass Permissions', description: 'No prompts', semantic: 'yolo' },
  ],
  defaultModeId: 'auto',
  models: [
    { value: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
    { value: 'claude-opus-5-5', name: 'Opus 5.5' },
  ],
  nestedSubagents: true,
  flatSubagents: null,
  flatSubagentTool: 'Task',
  sessionCaps: { list: true, resume: true, close: true, delete: true },
  mcp: { http: true, sse: true },
  usage: 'context-spend',
  permission: { allowOnce: 'Allow', allowAlways: 'Always Allow', rejectOnce: 'Reject' },
  autoAllows(semantic, a) {
    // acceptEdits also auto-runs in-scope mkdir rm mv cp sed (permission-modes docs).
    if (semantic === 'accept-edits' && a.kind === 'execute' && !a.outsideRepo && !a.network)
      if (['mkdir', 'rm', 'mv', 'cp', 'sed', 'touch'].includes(firstWord(a.command))) return true;
    return baseline(semantic, a);
  },
};

const codex: Persona = {
  provider: 'codex',
  backend: 'codex-acp',
  agentInfo: { name: 'codex-acp', title: 'Codex', version: '2.13.0' },
  authMethods: [
    { id: 'api-key', name: 'Use an API key', description: 'CODEX_API_KEY or OPENAI_API_KEY' },
    { id: 'chat-gpt', name: 'Sign in with ChatGPT', description: 'Opens a browser' },
  ],
  // No plan mode over ACP (ARCHITECTURE §5: greyed out).
  modes: [
    { id: 'read-only', name: 'Read Only', description: 'Asks before writes and commands', semantic: 'ask' },
    {
      id: 'workspace-write',
      name: 'Workspace Write',
      description: 'Edits and sandboxed commands run; network asks',
      semantic: 'accept-edits',
    },
    { id: 'agent', name: 'Agent', description: 'Auto review', semantic: 'auto' },
    { id: 'agent-full-access', name: 'Agent (full access)', description: 'No prompts', semantic: 'yolo' },
  ],
  defaultModeId: 'agent',
  models: [
    { value: 'gpt-codex', name: 'gpt-codex' },
    { value: 'gpt-codex-mini', name: 'gpt-codex-mini' },
  ],
  nestedSubagents: true,
  flatSubagents: null,
  flatSubagentTool: 'spawn_agent',
  sessionCaps: { list: true, resume: true, close: true, delete: true },
  mcp: { http: true, sse: false },
  usage: 'rate-windows',
  permission: { allowOnce: 'Approve once', allowAlways: 'Approve for this session', rejectOnce: 'Deny' },
  autoAllows(semantic, a) {
    // workspace-write: shell runs inside the sandbox without asking; network / outside asks.
    if (semantic === 'accept-edits' && a.kind === 'execute') return !a.network && !a.outsideRepo;
    return baseline(semantic, a);
  },
};

const geminiCli: Persona = {
  provider: 'gemini',
  backend: 'gemini-cli-acp',
  agentInfo: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.72.1' },
  authMethods: [
    { id: 'oauth-personal', name: 'Log in with Google', description: 'Code Assist Standard / Enterprise' },
    { id: 'gemini-api-key', name: 'Use Gemini API key' },
    { id: 'vertex-ai', name: 'Vertex AI' },
    { id: 'gateway', name: 'Gateway' },
  ],
  modes: [
    { id: 'default', name: 'Default', description: 'Ask for edits and commands', semantic: 'ask' },
    { id: 'autoEdit', name: 'Auto Edit', description: 'Edits run; shell asks', semantic: 'accept-edits' },
    { id: 'plan', name: 'Plan', description: 'Read and plan only', semantic: 'plan' },
    { id: 'yolo', name: 'YOLO', description: 'No prompts', semantic: 'yolo' },
  ],
  defaultModeId: 'default',
  models: [{ value: 'gemini-4-pro', name: 'Gemini 4 Pro' }],
  nestedSubagents: false,
  flatSubagents: 'tool',
  flatSubagentTool: 'invoke_agent',
  // session/load only: no list, no resume, close not advertised in 0.72.1.
  sessionCaps: { list: false, resume: false, close: false, delete: false },
  mcp: { http: true, sse: true },
  usage: 'tokens',
  permission: { allowOnce: 'Allow once', allowAlways: 'Allow always', rejectOnce: 'Reject' },
  autoAllows(semantic, a) {
    // autoEdit also auto-allows web_fetch.
    if (semantic === 'accept-edits' && a.kind === 'fetch') return true;
    return baseline(semantic, a);
  },
};

const antigravity: Persona = {
  ...geminiCli,
  backend: 'antigravity-acp',
  agentInfo: { name: 'antigravity', title: 'Antigravity', version: '1.5.26' },
  authMethods: [
    { id: 'oauth-personal', name: 'Google account' },
    { id: 'oauth-business', name: 'Google Workspace account' },
    { id: 'gemini-api-key', name: 'Gemini API key' },
    { id: 'agent-platform', name: 'Agent Platform' },
    { id: 'terminal-login', name: 'Log in from the terminal', type: 'terminal', args: ['--login'] },
  ],
  // Every mode is † (unverified over ACP).
  modes: [
    { id: 'default', name: 'Default', description: 'Allow/Deny prompts', semantic: 'ask', unverified: true },
    {
      id: 'accept-edits',
      name: 'Accept edits',
      description: 'Edits run; sandboxed shell runs unasked',
      semantic: 'accept-edits',
      unverified: true,
    },
    { id: 'auto', name: 'Auto', description: 'CLI default', semantic: 'auto', unverified: true },
  ],
  defaultModeId: 'auto',
  flatSubagents: 'unmarked',
  sessionCaps: { list: true, resume: true, close: true, delete: false },
  mcp: { http: false, sse: false },
  usage: 'none',
  permission: { allowOnce: 'Allow', allowAlways: 'Always allow', rejectOnce: 'Deny' },
  autoAllows(semantic, a) {
    if (semantic === 'accept-edits' && a.kind === 'execute') return !a.network && !a.outsideRepo;
    return baseline(semantic, a);
  },
};

const kimi: Persona = {
  provider: 'kimi',
  backend: 'kimi-acp',
  agentInfo: { name: 'kimi-code', title: 'Kimi Code', version: '2.9.1' },
  authMethods: [{ id: 'login', name: 'Log in to Kimi', type: 'terminal', args: ['--login'] }],
  // No stricter mode than `default` (which already auto-approves in-repo edits on POSIX).
  modes: [
    { id: 'default', name: 'Default', description: 'Edits run; shell asks', semantic: 'accept-edits' },
    { id: 'plan', name: 'Plan', description: 'Read and plan only', semantic: 'plan' },
    { id: 'auto', name: 'Auto', description: 'Auto approve', semantic: 'auto' },
    { id: 'yolo', name: 'YOLO', description: 'No prompts', semantic: 'yolo' },
  ],
  defaultModeId: 'default',
  models: [{ value: 'kimi-k3', name: 'Kimi K3' }],
  nestedSubagents: false,
  flatSubagents: 'tool',
  flatSubagentTool: 'Agent',
  sessionCaps: { list: true, resume: true, close: true, delete: true },
  mcp: { http: true, sse: true },
  usage: 'none',
  permission: { allowOnce: 'Approve once', allowAlways: 'Approve for this session', rejectOnce: 'Reject' },
  autoAllows(semantic, a) {
    if (semantic === 'accept-edits') {
      // FetchURL, WebSearch and Agent are auto-approved; read-only shell too.
      if (a.kind === 'fetch' || a.kind === 'agent') return true;
      if (a.kind === 'execute' && isReadOnlyCmd(a.command) && !a.outsideRepo) return true;
      // In-repo edits are auto-approved on POSIX only (Windows prompts).
      if ((a.kind === 'edit' || a.kind === 'delete') && process.platform === 'win32') return false;
    }
    return baseline(semantic, a);
  },
};

const minimax: Persona = {
  provider: 'minimax',
  backend: 'minimax-acp',
  agentInfo: { name: 'minimax-code', title: 'MiniMax Code', version: '0.8.8' },
  authMethods: [
    {
      id: 'minimax-code-login',
      name: 'Sign in (Mainland China)',
      type: 'terminal',
      args: ['login', '--region', 'cn'],
    },
    {
      id: 'minimax-code-login-global',
      name: 'Sign in (Global)',
      type: 'terminal',
      args: ['login', '--region', 'global'],
    },
  ],
  modes: [
    { id: 'default', name: 'Default', description: 'Work with the configured permissions', semantic: 'ask' },
    { id: 'plan', name: 'Plan', description: 'Read and plan', semantic: 'plan' },
  ],
  defaultModeId: 'default',
  models: [
    { value: 'minimax/MiniMax-M4', name: 'M4' },
    { value: 'minimax/MiniMax-M3.1-Flash', name: 'M3.1-Flash' },
  ],
  nestedSubagents: false,
  flatSubagents: 'tool',
  flatSubagentTool: 'Agent',
  sessionCaps: { list: true, resume: true, close: true, delete: false },
  mcp: { http: true, sse: true },
  usage: 'context-spend',
  permission: { allowOnce: 'Allow once', allowAlways: 'Always allow', rejectOnce: 'Reject' },
  autoAllows: baseline,
};

function acpPersona(provider: 'grok' | 'muse' | 'copilot' | 'mistral', title: string): Persona {
  const vibe = provider === 'mistral';
  return {
    provider,
    backend: `${provider}-acp`,
    agentInfo: { name: provider, title, version: '1.0.0' },
    authMethods: [{ id: 'login', name: 'Sign in', type: 'terminal', args: ['--login'] }],
    modes: vibe
      ? [
          { id: 'ask', name: 'Ask', description: 'Ask before changes', semantic: 'ask' },
          { id: 'accept-edits', name: 'Accept edits', description: 'Allow edits', semantic: 'accept-edits' },
          { id: 'auto-approve', name: 'Auto approve', description: 'Allow all', semantic: 'yolo' },
        ]
      : [{ id: 'default', name: 'Default', description: 'CLI permissions', semantic: 'ask' }],
    defaultModeId: vibe ? 'ask' : 'default',
    models: ['small', 'large'].map((size) => ({
      value: `mock-${provider}-${size}`,
      name: `${title} (${size})`,
    })),
    nestedSubagents: false,
    flatSubagents: 'tool',
    flatSubagentTool: 'Agent',
    sessionCaps: { list: true, resume: true, close: true, delete: false },
    mcp: { http: true, sse: false },
    usage: 'tokens',
    permission: { allowOnce: 'Allow once', allowAlways: 'Always allow', rejectOnce: 'Reject' },
    autoAllows: baseline,
  };
}

export const PERSONAS: Record<BackendId, Persona> = {
  'claude-acp': claude,
  // claude-native is driven by `mock-agent claude-tui`; over ACP it behaves like claude-acp.
  'claude-native': { ...claude, backend: 'claude-native' },
  'codex-acp': codex,
  'gemini-cli-acp': geminiCli,
  'antigravity-acp': antigravity,
  'kimi-acp': kimi,
  'minimax-acp': minimax,
  'grok-acp': acpPersona('grok', 'Grok Build'),
  'muse-acp': acpPersona('muse', 'Muse Code'),
  'copilot-acp': acpPersona('copilot', 'GitHub Copilot'),
  'mistral-acp': acpPersona('mistral', 'Mistral Vibe'),
};

const DEFAULT_BACKEND: Record<ProviderId, BackendId> = {
  claude: 'claude-acp',
  codex: 'codex-acp',
  gemini: 'gemini-cli-acp',
  kimi: 'kimi-acp',
  minimax: 'minimax-acp',
  grok: 'grok-acp',
  muse: 'muse-acp',
  copilot: 'copilot-acp',
  mistral: 'mistral-acp',
};

export function personaFor(provider: string, backend?: string): Persona {
  if (backend && backend in PERSONAS) {
    const p = PERSONAS[backend as BackendId];
    if (p.provider !== provider && provider)
      throw new Error(`backend ${backend} is not a ${provider} backend`);
    return p;
  }
  if (!(provider in DEFAULT_BACKEND))
    throw new Error(`unknown persona "${provider}" (${PROVIDER_IDS.join('|')})`);
  return PERSONAS[DEFAULT_BACKEND[provider as ProviderId]];
}

/** The native mode id a persona uses for an app mode, or null when the CLI has none. */
export function nativeModeFor(p: Persona, mode: ApprovalMode): string | null {
  return p.modes.find((m) => m.semantic === mode)?.id ?? null;
}
