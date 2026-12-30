import { type AgentBackendInfo, PROVIDERS, type ProviderId, type SessionSummary } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import { Toggle } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { ProviderDot } from '../../design/ProviderDot.tsx';
import { useApp } from '../../state/app.tsx';
import { useSessionActions } from '../sessions/data.ts';
import { agentParts } from '../sessions/list.ts';
import { useSettings } from '../settings/data.ts';
import { useAgents, useModels } from './data.ts';
import { agentChip, clampEffort } from './effort.ts';
import { EffortControl, ModelPicker } from './ModelPicker.tsx';
import { type DraftPreset, lastPickFor, newChatPreset, rememberPick } from './picks.ts';
import { providerStatus } from './providerStatus.ts';

const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

/** The model and effort chip shared by desktop and phone sessions. */
export function ModelControl({
  s,
  info,
  onStartNew,
  onHandoff,
  presentation = 'popover',
  lockedReason,
}: {
  s: SessionSummary;
  info: AgentBackendInfo | undefined;
  onHandoff?: (() => void) | undefined;
  onStartNew: (preset: DraftPreset) => void;
  presentation?: 'popover' | 'sheet';
  lockedReason?: string | undefined;
}) {
  const { api } = useApp();
  const [delegate, busy] = useAction(() =>
    api.call('hub.autoDelegate.set', { sessionId: s.id, enabled: !s.autoDelegate }),
  );
  const actions = useSessionActions(s.id);
  const { agents } = useAgents();
  const { settings } = useSettings();
  const models = useModels(info);
  const parentReason = s.parentId ? "Uses its parent's model and effort" : undefined;
  const unavailable = lockedReason ?? parentReason;
  const canModel = !unavailable && Boolean(info?.modelSwitch) && (models?.length ?? 0) > 0;
  const canEffort = !unavailable && Boolean(info?.effortSwitch) && (info?.efforts?.length ?? 0) > 0;
  const model = s.pendingRelaunch?.reason === 'model' ? s.pendingRelaunch.value : s.model;
  const effort = s.pendingRelaunch?.reason === 'effort' ? s.pendingRelaunch.value : s.effort;
  const modelName = agentParts({ provider: s.provider, model }, models ?? undefined).model;
  const takesEffort = (info?.efforts?.length ?? 0) > 0;
  const chip = agentChip(modelName, takesEffort ? (effort ?? info?.defaultEffort) : undefined);
  const fixedReason =
    unavailable ??
    (!canModel && !canEffort ? 'This agent keeps its model and effort for the whole session' : undefined);
  const testId = presentation === 'sheet' ? 'ph-model-chip' : 'composer-model';

  const infoFor = (p: ProviderId) => {
    if (p === s.provider) return info;
    const remembered = lastPickFor(p).backend;
    return (
      agents?.find(
        (a) =>
          a.provider === p &&
          a.backend === remembered &&
          a.installed &&
          settings?.backends[a.backend]?.enabled !== false,
      ) ?? agents?.find((a) => a.provider === p && a.backend === providerStatus(p, agents, settings).backend)
    );
  };

  if (fixedReason && (unavailable || !onHandoff)) {
    return (
      <span className="pill ghost sm ag-cmp-agent fixed ag-locked" title={fixedReason} data-testid={testId}>
        <ProviderDot provider={s.provider} />
        <span className="xs t2 ell">{chip}</span>
        <Icon name="lock" size="s" />
      </span>
    );
  }

  return (
    <ModelPicker
      providers={PROVIDER_IDS}
      agents={agents ?? null}
      provider={s.provider}
      model={model}
      infoFor={infoFor}
      chip={chip}
      chipClass="ag-picker"
      chipTestId={testId}
      menuTestId={presentation === 'sheet' ? 'ph-model-sheet' : 'model-menu'}
      title={
        onHandoff
          ? 'Model, effort, handoff and auto-delegation'
          : 'Switch model or start a new chat with another agent'
      }
      presentation={presentation}
      newChat
      modelLockedReason={canModel ? undefined : 'This agent keeps its model for the whole session'}
      onPick={(p, m) => {
        if (p !== s.provider) {
          onStartNew(newChatPreset(p, m, infoFor(p)));
          return;
        }
        if (!m || m === model) return;
        rememberPick(s.provider, m, undefined);
        void actions.setModel(m);
      }}
      footer={
        (takesEffort || !!onHandoff) && (
          <>
            {takesEffort ? (
              <div className={`ag-ml-effort${canEffort ? '' : ' off ag-locked'}`}>
                <span className="cap">Effort</span>
                <EffortControl
                  info={info}
                  value={clampEffort(effort ?? info?.defaultEffort, info?.efforts, info?.defaultEffort)}
                  disabledReason={canEffort ? undefined : 'This agent keeps its effort for the whole session'}
                  onChange={(e) => {
                    if (e === effort) return;
                    rememberPick(s.provider, model, e);
                    void actions.setEffort(e);
                  }}
                  full
                />
                <span className="xs t3">Higher effort thinks longer and uses more of your plan.</span>
              </div>
            ) : undefined}
            {onHandoff && (
              <div className="ag-ml-effort">
                <button type="button" className="it" onClick={onHandoff}>
                  <Icon name="hub" size="s" /> Hand off to another agent…
                </button>
                <div className="row">
                  Auto-delegate sub-sessions
                  <span className="sp" />
                  <Toggle
                    on={s.autoDelegate}
                    label="Auto-delegate sub-sessions"
                    disabled={busy}
                    onChange={() => void delegate()}
                  />
                </div>
              </div>
            )}
          </>
        )
      }
    />
  );
}
