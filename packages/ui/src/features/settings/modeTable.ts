import {
  type AgentBackendInfo,
  APPROVAL_MODES,
  type ApprovalMode,
  BACKEND_IDS,
  BACKEND_PROVIDER,
  type BackendId,
  type ModeMapping,
  PROVIDERS,
  resolveDefaultMode,
  type Settings,
} from '@aieditor/shared';
import { resolveDraftMode } from '../../domains/sessions/logic.ts';

export function needsYoloConfirmation(mode: ApprovalMode | undefined, inherited?: ApprovalMode) {
  return (mode ?? inherited) === 'yolo';
}

export function clearProviderNeedsConfirmation(
  provider: keyof Settings['perProviderMode'],
  settings: Pick<Settings, 'defaultMode' | 'backends'>,
) {
  return (
    settings.defaultMode === 'yolo' &&
    BACKEND_IDS.some((id) => BACKEND_PROVIDER[id] === provider && !settings.backends[id]?.defaultMode)
  );
}

// Display names for providers with two ways to connect.
const agentVariants: Partial<Record<BackendId, string>> = {
  'claude-native': 'Account',
  'claude-acp': 'API key',
  'antigravity-acp': 'Antigravity',
  'gemini-cli-acp': 'Gemini CLI',
};

export function approvalRows(
  settings: Pick<Settings, 'defaultMode' | 'backends' | 'perProviderMode'>,
  agents: ReadonlyMap<BackendId, Pick<AgentBackendInfo, 'modes'>>,
) {
  return BACKEND_IDS.map((backend) => {
    const provider = BACKEND_PROVIDER[backend];
    const variant = agentVariants[backend];
    const reported = agents.get(backend)?.modes;
    const mapping = APPROVAL_MODES.map<ModeMapping>(
      (mode) => reported?.find((item) => item.mode === mode) ?? { mode, native: null },
    );
    const options = mapping.filter((item) => item.native !== null);
    const own = settings.backends[backend]?.defaultMode;
    const providerDefault = settings.perProviderMode[provider];
    const inherited = providerDefault ?? settings.defaultMode;
    const configured = resolveDefaultMode(settings, backend);
    const resolved = resolveDraftMode(null, undefined, configured, mapping);
    const effective = options.find(({ mode }) => mode === resolved);
    return {
      backend,
      name: variant ? `${PROVIDERS[provider].label} · ${variant}` : PROVIDERS[provider].label,
      own,
      configured,
      inherited,
      effective,
      options,
      reported: !!reported?.length,
    };
  });
}
