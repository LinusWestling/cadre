import type { AgentBackendInfo, ApprovalMode, BackendId, LoginMethod, ModeMapping } from '@aieditor/shared';
import { CLI_APPROVAL_MODES, VIBE_MODES } from '@aieditor/shared';

/**
 * What we know about each ACP backend from research/acp-agents.md (checked 2026-12-08):
 * the app-mode → CLI-mode table (ARCHITECTURE §5), honest gaps, and capabilities.
 * At runtime the agent's advertised modes / config options win; a mapped mode the agent does
 * not advertise is shown greyed out (`native: null`).
 */
export interface AcpProfile {
  backend: Exclude<BackendId, 'claude-native'>;
  modes: ModeMapping[];
  /** Env that sets the starting mode at launch (Codex: INITIAL_AGENT_MODE). */
  launchModeEnv?: (native: string) => Record<string, string>;
  /** Leave CLI permissions alone. Some agents use ACP mode for workflow or agent selection. */
  cliApprovals?: boolean;
  /** Process-wide permission control, separate from the ACP Default/Plan session modes. */
  permissionConfigId?: string;
  /** Login method this backend implies when signed in. */
  loginMethod: LoginMethod;
  capabilities: AgentBackendInfo['capabilities'];
}

const m = (mode: ApprovalMode, native: string | null, note?: string, unverified?: boolean): ModeMapping => {
  const out: ModeMapping = { mode, native };
  if (note) out.note = note;
  if (unverified) out.unverified = true;
  return out;
};

const cliApprovals = (backend: AcpProfile['backend']): AcpProfile => ({
  backend,
  modes: CLI_APPROVAL_MODES,
  cliApprovals: true,
  loginMethod: 'subscription',
  // initialize supplies the actual history capabilities.
  capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: true },
});

export const ACP_PROFILES: Record<AcpProfile['backend'], AcpProfile> = {
  'claude-acp': {
    backend: 'claude-acp',
    modes: [
      m('ask', 'default'),
      m('accept-edits', 'acceptEdits', 'Also auto-runs in-scope mkdir, rm, mv, cp, sed'),
      m('plan', 'plan'),
      m('yolo', 'bypassPermissions'),
    ],
    loginMethod: 'api-key',
    capabilities: { nestedSubagents: true, resume: true, list: true, fork: true, hub: true },
  },
  'codex-acp': {
    backend: 'codex-acp',
    modes: [
      m('ask', 'read-only', 'Asks before any write'),
      m('accept-edits', 'workspace-write', 'Sandboxed shell commands run without asking'),
      m('plan', null, 'Codex has no plan mode'),
      m('yolo', 'agent-full-access'),
    ],
    launchModeEnv: (native) => ({ INITIAL_AGENT_MODE: native }),
    loginMethod: 'api-key',
    capabilities: { nestedSubagents: true, resume: true, list: true, fork: true, hub: true },
  },
  'gemini-cli-acp': {
    backend: 'gemini-cli-acp',
    modes: [
      m('ask', 'default'),
      m('accept-edits', 'autoEdit', 'web_fetch runs without asking'),
      m('plan', 'plan'),
      m('yolo', 'yolo', 'Refused by the CLI in untrusted folders'),
    ],
    loginMethod: 'api-key',
    capabilities: { nestedSubagents: false, resume: false, list: false, fork: false, hub: true },
  },
  'antigravity-acp': {
    backend: 'antigravity-acp',
    modes: [
      m('ask', 'default', 'Allow/Deny prompts', true),
      m('accept-edits', 'accept-edits', 'Sandboxed shell runs without asking; open deny-rule bug', true),
      m('plan', 'plan', undefined, true),
      m('yolo', 'yolo', undefined, true),
    ],
    loginMethod: 'subscription',
    capabilities: { nestedSubagents: false, resume: true, list: true, fork: false, hub: true },
  },
  'kimi-acp': {
    backend: 'kimi-acp',
    modes: [
      m('ask', null, 'No stricter mode than default'),
      m('accept-edits', 'default', 'Web fetch/search and Agent run without asking'),
      m('plan', 'plan'),
      m('yolo', 'yolo'),
    ],
    loginMethod: 'subscription',
    capabilities: { nestedSubagents: false, resume: true, list: true, fork: true, hub: true },
  },
  'minimax-acp': {
    backend: 'minimax-acp',
    modes: [
      m('ask', 'default'),
      m('accept-edits', 'auto', 'MiniMax can also auto-approve other tool calls'),
      m('plan', 'plan'),
      m('yolo', 'bypassPermissions'),
    ],
    permissionConfigId: 'permissionMode',
    loginMethod: 'subscription',
    capabilities: { nestedSubagents: false, resume: true, list: true, fork: true, hub: true },
  },
  'grok-acp': cliApprovals('grok-acp'),
  'muse-acp': cliApprovals('muse-acp'),
  'copilot-acp': cliApprovals('copilot-acp'),
  'mistral-acp': {
    backend: 'mistral-acp',
    modes: VIBE_MODES,
    loginMethod: 'subscription',
    capabilities: { nestedSubagents: false, resume: true, list: true, fork: true, hub: true },
  },
};

export function nativeMode(profile: AcpProfile, mode: ApprovalMode): string | null {
  return profile.modes.find((x) => x.mode === mode)?.native ?? null;
}

/**
 * Narrow the static table to what the running agent actually advertises (modes or a
 * `category: 'mode'` config option). Unknown → keep the static table (marked unverified ones stay so).
 */
export function reconcileModes(profile: AcpProfile, advertised: string[] | null): ModeMapping[] {
  if (!advertised || advertised.length === 0) return profile.modes;
  return profile.modes.map((row) => {
    if (row.native === null || advertised.includes(row.native)) {
      return row.native === null ? row : { ...row, unverified: undefined };
    }
    return { ...row, native: null, note: row.note ?? 'Not offered by this CLI version' };
  });
}
