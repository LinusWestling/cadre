import {
  type ApprovalMode,
  type BackendId,
  PROVIDERS,
  type ProviderId,
  resolveDefaultMode,
} from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Checkbox } from '../../design/controls.tsx';
import { Avatar, Icon } from '../../design/Icon.tsx';
import { useAgentList, useAgents, useModels } from '../../domains/agents/data.ts';
import { backendsFor, initialEffort, modelChoices, pickBackend } from '../../domains/agents/launch.ts';
import { useHiddenModels } from '../../domains/agents/modelPrefs.ts';
import {
  type DraftPreset,
  draftDefaults,
  draftProvider,
  lastPickFor,
  rememberBackend,
  rememberPick,
} from '../../domains/agents/picks.ts';
import { MODE_ORDER, MODES } from '../../domains/sessions/logic.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useUsage } from '../../domains/usage/data.ts';
import { useApp } from '../../state/app.tsx';
import { backendLine, backendName, providerLine } from './logic.ts';
import { BackButton } from './PhoneHeader.tsx';
import type { PhoneNav } from './PhoneMain.tsx';

/* ph-new: provider, harness, model, effort, prompt, permissions and worktree for a new session. */

export function NewSession({
  nav,
  initialPrompt,
  preset,
}: {
  nav: PhoneNav;
  initialPrompt?: string | undefined;
  preset?: DraftPreset | undefined;
}) {
  const { api, repo } = useApp();
  const { byBackend } = useAgents();
  const { agents } = useAgentList();
  const { usage } = useUsage();
  const { settings } = useSettings();
  // Every provider stays pickable: the daemon says why a start fails (not installed, signed out).
  const providers = Object.keys(PROVIDERS) as ProviderId[];
  const [prov, setProv] = useState<ProviderId | null>(preset?.provider ?? null);
  const [be, setBe] = useState<BackendId | null>(preset?.backend ?? null);
  const [mdl, setMdl] = useState<string | null>(preset ? (preset.model ?? '') : null);
  const [eff, setEff] = useState<string | null>(preset?.effort ?? null);
  const [md, setMd] = useState<ApprovalMode | null>(null);
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [wt, setWt] = useState(true);
  // Settings → Agents on the computer: default harness, its default model and effort.
  const pick =
    prov ??
    (agents ? draftProvider(agents, settings?.defaultProvider) : (settings?.defaultProvider ?? 'claude'));
  const last = lastPickFor(pick);
  const backends = backendsFor(pick, agents, settings);
  const backend = pickBackend(pick, agents, be ?? last.backend ?? null, settings);
  const info = backend ? byBackend.get(backend) : undefined;
  const models = useModels(info);
  const { hidden } = useHiddenModels(pick, backend);
  const defaults = draftDefaults(last, info, settings, hidden);
  const model = (mdl !== null && !hidden.has(mdl) ? mdl : defaults.model) ?? '';
  const efforts = info?.efforts?.length ? info.efforts : undefined;
  const effort = efforts
    ? eff !== null && efforts.includes(eff)
      ? eff
      : initialEffort(efforts, defaults.effort)
    : '';
  // Permission mode: the user's pick, else the computer's default for this backend (Settings → Approvals).
  // A mode the harness does not have (its `native` is null) can't be picked.
  const modeOff = (m: ApprovalMode) => info?.modes.find((x) => x.mode === m)?.native === null;
  const defMode: ApprovalMode = settings && backend ? resolveDefaultMode(settings, backend) : 'ask';
  const mode: ApprovalMode = md && !modeOff(md) ? md : modeOff(defMode) ? 'ask' : defMode;
  const choose = (p: ProviderId) => {
    setProv(p);
    setBe(null);
    setMdl(null);
    setEff(null);
  };
  const [start, busy] = useAction(async () => {
    if (!repo || !backend) return;
    const s = await api.call('session.create', {
      repoId: repo.id,
      provider: pick,
      backend,
      worktree: wt ? 'new' : 'main',
      mode,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
    });
    rememberBackend(pick, backend);
    rememberPick(pick, model || undefined, effort || undefined);
    nav.chat(s.id, true);
  });
  const yolo = mode === 'yolo';
  return (
    <>
      <div className="phd">
        <BackButton onBack={nav.back} />
        <div className="ttl grow">New session</div>
      </div>
      <div className="pbody">
        <div className="pscroll pad" data-testid="ph-new">
          <div className="pgrid2">
            {providers.map((p) => (
              <button
                type="button"
                key={p}
                disabled={backendsFor(p, agents, settings).length === 0}
                className={`opt pc l${pick === p ? ' on' : ''}`}
                onClick={() => choose(p)}
              >
                <Avatar provider={p} size="l" />
                <div className="min0">
                  <b className="sm">{PROVIDERS[p].label}</b>
                  <div className="t3 xs ell">{providerLine(p, agents ?? undefined, usage)}</div>
                </div>
              </button>
            ))}
          </div>
          {backends.length > 1 && (
            <div className="stack" data-testid="ph-new-backend">
              <div className="cap">Harness</div>
              {backends.map((b) => (
                <button
                  type="button"
                  key={b}
                  className={`opt pc${backend === b ? ' on' : ''}`}
                  onClick={() => {
                    setBe(b);
                    setMdl(null);
                    setEff(null);
                  }}
                >
                  <div className="min0">
                    <b className="sm">{backendName(b)}</b>
                    <div className="t3 xs ell">{backendLine(byBackend.get(b))}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
          <div className="stack">
            <div className="cap">Model</div>
            <label className="in">
              <select
                aria-label="Model"
                data-testid="ph-new-model"
                className="bare"
                value={model}
                onChange={(e) => setMdl(e.target.value)}
              >
                {modelChoices(
                  models?.filter((m) => !hidden.has(m.id)),
                  model,
                ).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <Icon name="cd" size="s" />
            </label>
          </div>
          {efforts && (
            <div className="stack">
              <div className="cap">Effort{info?.effortsUnverified ? ' (unverified list)' : ''}</div>
              <label className="in">
                <select
                  aria-label="Effort"
                  data-testid="ph-new-effort"
                  className="bare"
                  value={effort}
                  onChange={(e) => setEff(e.target.value)}
                >
                  <option value="">
                    {info?.defaultEffort ? `Default (${info.defaultEffort})` : 'CLI default'}
                  </option>
                  {efforts.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
                <Icon name="cd" size="s" />
              </label>
            </div>
          )}
          <label className="in ta ptall">
            <textarea
              className="bare pre-wrap"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="What should it do?"
            />
          </label>
          <div className="stack" data-testid="ph-new-mode">
            <div className="cap">Permissions</div>
            <div className="pgrid2">
              {MODE_ORDER.map((k) => (
                <button
                  type="button"
                  key={k}
                  disabled={modeOff(k)}
                  aria-pressed={mode === k}
                  className={`opt pc${mode === k ? ' on' : ''}`}
                  onClick={() => setMd(k)}
                >
                  <span className={k === 'yolo' ? 'bad-t' : undefined}>
                    <Icon name={MODES[k].icon} size="s" />
                  </span>
                  <b className="sm">{MODES[k].label}</b>
                </button>
              ))}
            </div>
            <div className={`xs ${yolo ? 'bad-t' : 't3'}`}>
              {MODES[mode].desc}
              {yolo ? '. Commands can’t be undone; sub-sessions it starts run in Yolo too.' : ''}
              {mode === defMode && !yolo ? ' · your default' : ''}
            </div>
          </div>
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox inside is a <button>, a labelable control; tapping the text toggles it */}
          <label className="row sm">
            <Checkbox on={wt} onChange={setWt} label="Separate worktree" />
            Separate worktree
          </label>
          <span className="sp" />
          <button
            type="button"
            className={`btn lg block${yolo ? ' danger fillb' : ' pri'}`}
            disabled={busy || !repo || !backend}
            onClick={() => void start()}
          >
            {yolo && <Icon name="bolt" size="s" />}
            {yolo ? 'Start in Yolo' : 'Start session'}
          </button>
        </div>
      </div>
    </>
  );
}
