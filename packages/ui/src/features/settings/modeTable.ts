import {
  type AgentBackendInfo,
  APPROVAL_MODES,
  BACKEND_IDS,
  BACKEND_PROVIDER,
  type BackendId,
  CLI_APPROVAL_MODES,
  type ModeMapping,
  resolveDefaultMode,
  type Settings,
  VIBE_MODES,
} from '@aieditor/shared';
import { resolveDraftMode } from '../../domains/sessions/logic.ts';

export const BACKEND_LABEL: Record<BackendId, { name: string; how: string }> = {
  'claude-native': { name: 'Claude Code · native', how: 'launch flag --permission-mode' },
  'claude-acp': { name: 'Claude Code · API key', how: 'ACP session mode' },
  'codex-acp': { name: 'Codex', how: 'ACP mode at start' },
  'antigravity-acp': { name: 'Gemini · Antigravity', how: 'ACP mode at start' },
  'gemini-cli-acp': { name: 'Gemini · Gemini CLI', how: 'ACP mode at start' },
  'kimi-acp': { name: 'Kimi Code', how: 'ACP mode at start' },
  'minimax-acp': { name: 'MiniMax Code', how: 'ACP permission and session modes' },
  'grok-acp': { name: 'Grok Build', how: 'CLI permissions' },
  'muse-acp': { name: 'Muse Code', how: 'CLI permissions' },
  'copilot-acp': { name: 'GitHub Copilot', how: 'CLI permissions' },
  'mistral-acp': { name: 'Mistral Vibe', how: 'ACP approval policy' },
};

/** Static copy of ARCHITECTURE §5, used until `agents.list` reports each CLI's own mode names at runtime. */
export const STATIC_MODES: Record<BackendId, ModeMapping[]> = {
  'claude-native': [
    { mode: 'ask', native: 'default' },
    { mode: 'accept-edits', native: 'acceptEdits' },
    { mode: 'plan', native: 'plan' },
    { mode: 'yolo', native: 'bypassPermissions' },
  ],
  'claude-acp': [
    { mode: 'ask', native: 'default' },
    { mode: 'accept-edits', native: 'acceptEdits' },
    { mode: 'plan', native: 'plan' },
    { mode: 'yolo', native: 'bypassPermissions' },
  ],
  'codex-acp': [
    { mode: 'ask', native: 'read-only' },
    { mode: 'accept-edits', native: 'workspace-write' },
    { mode: 'plan', native: null, note: 'no plan mode over ACP' },
    { mode: 'yolo', native: 'agent-full-access' },
  ],
  'antigravity-acp': [
    { mode: 'ask', native: null, unverified: true },
    { mode: 'accept-edits', native: 'accept-edits', unverified: true },
    { mode: 'plan', native: null, unverified: true },
    { mode: 'yolo', native: null, unverified: true },
  ],
  'gemini-cli-acp': [
    { mode: 'ask', native: 'default' },
    { mode: 'accept-edits', native: 'autoEdit' },
    { mode: 'plan', native: 'plan' },
    { mode: 'yolo', native: 'yolo' },
  ],
  'kimi-acp': [
    { mode: 'ask', native: null, note: 'no stricter mode than default' },
    { mode: 'accept-edits', native: 'default' },
    { mode: 'plan', native: 'plan' },
    { mode: 'yolo', native: 'yolo' },
  ],
  'minimax-acp': [
    { mode: 'ask', native: 'default' },
    { mode: 'accept-edits', native: 'auto', note: 'MiniMax can also auto-approve other tool calls' },
    { mode: 'plan', native: 'plan' },
    { mode: 'yolo', native: 'bypassPermissions' },
  ],
  'grok-acp': CLI_APPROVAL_MODES,
  'muse-acp': CLI_APPROVAL_MODES,
  'copilot-acp': CLI_APPROVAL_MODES,
  'mistral-acp': VIBE_MODES,
};

/** The picker and comparison use the same capability snapshot. A partial runtime list
 * must not re-enable a missing mode from the static table. */
export function approvalRows(
  settings: Pick<Settings, 'defaultMode' | 'backends' | 'perProviderMode'>,
  agents?: Pick<AgentBackendInfo, 'backend' | 'modes'>[],
) {
  return BACKEND_IDS.map((backend) => {
    const detected = agents?.find((a) => a.backend === backend)?.modes;
    const source = detected?.length ? detected : STATIC_MODES[backend];
    const mapping = APPROVAL_MODES.map<ModeMapping>(
      (mode) => source.find((item) => item.mode === mode) ?? { mode, native: null },
    );
    const options = mapping.filter((item) => item.native !== null).map((item) => item.mode);
    const configured = resolveDefaultMode(settings, backend);
    const effective = resolveDraftMode(null, undefined, configured, mapping);
    return {
      backend,
      ...BACKEND_LABEL[backend],
      featured: backend === 'codex-acp' || backend === 'kimi-acp',
      own: settings.backends[backend]?.defaultMode,
      inheritLabel: settings.perProviderMode[BACKEND_PROVIDER[backend]] ? 'Provider default' : 'App default',
      effective: options.includes(effective) ? effective : null,
      options,
      mapping,
    };
  });
}
