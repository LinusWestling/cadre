import {
  type ApprovalMode,
  type BackendId,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
} from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { ConnectButtons, ConnectHint, useConnect } from '../../domains/agents/AgentConnect.tsx';
import type { useAgentList } from '../../domains/agents/data.ts';
import { useAgentStatus } from '../../domains/agents/data.ts';
import { clampEffort } from '../../domains/agents/effort.ts';
import { AgentPicker } from '../../domains/agents/ModelPicker.tsx';
import { useHiddenModels } from '../../domains/agents/modelPrefs.ts';
import {
  type DraftPreset,
  draftBackend,
  draftDefaults,
  draftProvider,
  lastPickFor,
  rememberBackend,
  rememberMode,
  rememberPick,
} from '../../domains/agents/picks.ts';
import { providerStatus } from '../../domains/agents/providerStatus.ts';
import { GettingStarted } from '../../domains/onboarding/GettingStarted.tsx';
import { STARTER_TASKS } from '../../domains/onboarding/logic.ts';
import { resolveDraftMode } from '../../domains/sessions/logic.ts';
import { useDefaultMode, useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { Composer, type ComposerHandle, type ComposerImage } from './Composer.tsx';
import { newDraftKey, rememberDraftRepo, unsentDraftRepo } from './composerDraft.ts';
import { DraftRepoPicker } from './DraftRepoPicker.tsx';
import { draftRepoId } from './draftRepo.ts';
import { YoloConfirm } from './Modes.tsx';

const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

/**
 * A new session without a popup: the composer is the screen. It carries the same quiet controls as every
 * chat (attach, approval mode, workspace, agent · model), preset from the defaults. Nothing exists until
 * the user sends; the session is created by that first message.
 */
export function DraftChat({
  agents,
  busyRepos,
  onRepo,
  onCreated,
  onProvider,
  onUnsent,
  onDiscard,
  wantRepo,
  preset,
  autoFocus = true,
}: {
  agents: ReturnType<typeof useAgentList>['agents'];
  /** Repositories where another session is working: a new session there starts in its own worktree. */
  busyRepos: ReadonlySet<string>;
  /** The repository the new session will start in (for the sidebar's draft row). */
  onRepo?: ((repoId: string | undefined) => void) | undefined;
  onCreated: (s: SessionSummary) => void;
  onProvider: (p: ProviderId) => void;
  onUnsent: (unsent: boolean) => void;
  /** Esc in the empty box. */
  onDiscard?: (() => void) | undefined;
  /** Start in this repository (the sidebar's + on a repository heading); `n` makes a repeat pick count. */
  wantRepo?: { id: string | null; n: number } | undefined;
  /** Another harness picked in a running chat's model menu. */
  preset?: DraftPreset | undefined;
  autoFocus?: boolean;
}) {
  const { api, repo, repos, toast } = useApp();
  const { settings } = useSettings();
  const composer = useRef<ComposerHandle>(null);
  useEffect(() => {
    if (autoFocus) composer.current?.focus();
  }, [autoFocus]);

  const [pick, setPick] = useState<{
    provider: ProviderId;
    model: string | undefined;
    effort: string | undefined;
  } | null>(preset ? { provider: preset.provider, model: preset.model, effort: preset.effort } : null);
  const provider = pick?.provider ?? draftProvider(agents, settings?.defaultProvider);
  const st = providerStatus(provider, agents);
  // The default backend of a harness, unless another installed one was chosen under Advanced.
  const [chosen, setChosen] = useState<Partial<Record<ProviderId, BackendId | undefined>>>(() =>
    Object.fromEntries(
      PROVIDER_IDS.map((p) => [p, p === preset?.provider ? preset.backend : lastPickFor(p).backend]),
    ),
  );
  const infoFor = (p: ProviderId) => draftBackend(p, agents, chosen[p]);
  const info = infoFor(provider);
  const connect = useConnect(useAgentStatus().recheck);
  const last = useMemo(() => lastPickFor(provider), [provider]);
  const { hidden } = useHiddenModels(provider, info?.backend);
  const defaults = draftDefaults(last, info, settings, hidden);
  const model = pick?.provider === provider && !hidden.has(pick.model ?? '') ? pick.model : defaults.model;
  const wanted = pick?.provider === provider ? pick.effort : defaults.effort;
  // What this backend takes; the wish itself is kept, so switching back restores it.
  const effort = clampEffort(wanted, info?.efforts, info?.defaultEffort);
  useEffect(() => onProvider(provider), [provider, onProvider]);
  const def = useDefaultMode(info?.backend);
  const [picked, setPicked] = useState<{ provider: ProviderId; mode: ApprovalMode } | null>(null);
  const mode = resolveDraftMode(
    picked?.provider === provider ? picked.mode : null,
    last.mode,
    def,
    info?.modes,
  );
  const chooseMode = (m: ApprovalMode) => {
    setPicked({ provider, mode: m });
    rememberMode(provider, m);
  };
  const modeRow = (m: ApprovalMode) => info?.modes.find((r) => r.mode === m);
  const [yoloAsk, setYoloAsk] = useState(false);
  // The repository it starts in: the window's unless picked here (the Agent tab spans every repository).
  // An unsent draft comes back with the project it was written for.
  const [pickedRepo, setPickedRepo] = useState<string | null>(() => wantRepo?.id ?? unsentDraftRepo());
  const [wt, setWt] = useState<boolean | null>(null);
  const pickRepo = (id: string | null) => {
    setPickedRepo(id);
    setWt(null);
  };
  // Each request once: effects run again when this screen is shown after another one (Settings, Code review),
  // and that must not undo what was picked since.
  const asked = useRef(wantRepo?.n);
  useEffect(() => {
    if (!wantRepo || asked.current === wantRepo.n) return;
    asked.current = wantRepo.n;
    setPickedRepo(wantRepo.id);
    setWt(null);
  }, [wantRepo]);
  const repoId = draftRepoId(pickedRepo, repos);
  const reposKnown = repos.length > 0;
  useEffect(() => {
    if (reposKnown) rememberDraftRepo(repoId ?? null);
  }, [repoId, reposKnown]);
  useEffect(() => onRepo?.(repoId), [repoId, onRepo]);
  const target = repos.find((r) => r.id === repoId);
  const inWindow = !!repo && repo.id === repoId;
  const mainBusy = !!repoId && busyRepos.has(repoId);
  const folder = inWindow ? repo.kind === 'folder' : target?.kind === 'folder';
  const ownWt = !folder && (wt ?? mainBusy);
  const [busy, setBusy] = useState(false);
  const branch = (inWindow ? repo.head.branch : null) ?? 'its current branch';

  const send = async (text: string, images?: ComposerImage[]) => {
    if (!repoId || !info || busy) return false;
    setBusy(true);
    try {
      const base = {
        repoId,
        provider,
        backend: info.backend,
        mode,
        worktree: ownWt ? ('new' as const) : ('main' as const),
        ...(model ? { model } : {}),
        ...(effort && info.efforts?.includes(effort) ? { effort } : {}),
      };
      // Images ride on the prompt call (session.create takes text only).
      const s = images?.length
        ? await api.call('session.create', base)
        : await api.call('session.create', { ...base, prompt: text });
      if (images?.length) await api.call('session.prompt', { sessionId: s.id, text, images });
      rememberPick(provider, model, effort);
      onCreated(s);
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      setBusy(false);
      return false;
    }
  };

  return (
    <section className="panel grow ag-main ag-draft rel" data-testid="agent-tab">
      <div className="ag-draft-body">
        <div className="ag-draft-col">
          <h1 className="ag-draft-h">{target ? `New session in ${target.name}` : 'New session'}</h1>
          {repos.length === 0 ? (
            <div className="t3 sm">Open a project first</div>
          ) : !st.ok ? (
            st.signedOut ? (
              <div className="stack gap-1" data-testid="draft-sign-in">
                <div className="row gap-2 wrap">
                  <span className="t3 sm">
                    Sign in to {PROVIDERS[provider].label} to start, or choose another agent in the box below.
                  </span>
                  <ConnectButtons info={info} connect={connect} compact />
                </div>
                <ConnectHint info={info} connect={connect} />
              </div>
            ) : (
              <div className="t3 sm">Connect an agent to start: it does the work, you approve it</div>
            )
          ) : null}
          <div className="ag-draft-cmp">
            <Composer
              ref={composer}
              draftKey={newDraftKey(repoId)}
              placeholder="Describe the task…"
              mode={mode}
              info={info}
              provider={provider}
              working={false}
              disabled={repos.length === 0 || !st.ok}
              attach
              picker={
                <AgentPicker
                  agents={agents}
                  provider={provider}
                  model={model}
                  infoFor={infoFor}
                  onBackend={(p, b) => {
                    if (b === infoFor(p)?.backend) return;
                    if (p === provider) setPick({ provider, model: undefined, effort: wanted });
                    const own = b === providerStatus(p, agents).backend ? undefined : b;
                    setChosen((c) => ({ ...c, [p]: own }));
                    rememberBackend(p, own);
                  }}
                  onPick={(p, m) => {
                    // A pick becomes the default for the next new chat. The model's own last effort wins,
                    // else the effort stays (another harness starts on its own).
                    const prev = lastPickFor(p);
                    const to = infoFor(p);
                    const e =
                      (m ? prev.efforts?.[m] : undefined) ??
                      (p === provider
                        ? wanted
                        : (prev.effort ?? (to && settings?.backends[to.backend]?.defaultEffort) ?? wanted));
                    setPick({ provider: p, model: m, effort: e });
                    rememberPick(p, m, clampEffort(e, to?.efforts, to?.defaultEffort));
                  }}
                  effort={{
                    value: effort,
                    onChange: (e) => {
                      setPick({ provider, model, effort: e });
                      rememberPick(provider, model, e);
                    },
                  }}
                />
              }
              header={
                <>
                  <span className="cap ag-cmp-where">Where</span>
                  <DraftRepoPicker repoId={repoId} onPick={pickRepo} />
                  <button
                    type="button"
                    className={`mode ag-wt${ownWt ? ' on' : ''}`}
                    aria-pressed={ownWt}
                    disabled={folder || !repoId}
                    onClick={() => setWt(!ownWt)}
                    title={
                      !repoId
                        ? 'Choose a project first'
                        : folder
                          ? 'A folder is not a git repository: the session works in the folder itself'
                          : ownWt
                            ? `Works on a separate branch and folder from ${branch}; review and merge the changes back after`
                            : `Works in the project folder on ${branch}${mainBusy ? ' (another session is busy there)' : ''}`
                    }
                    data-testid="worktree-toggle"
                  >
                    <Icon name="wt" size="s" />
                    {folder ? 'In the folder' : ownWt ? 'Separate worktree' : 'Project folder'}
                  </button>
                  {mainBusy && !folder && (
                    <span className="xs warn-t ell ag-cmp-busy">
                      {ownWt
                        ? 'Another session is working in the project folder'
                        : 'Another session is working here'}
                    </span>
                  )}
                </>
              }
              blocked={
                !repoId
                  ? 'Choose a project first'
                  : !st.ok
                    ? st.signedOut
                      ? `Sign in to ${PROVIDERS[provider].label} to start`
                      : 'Connect an agent to start'
                    : undefined
              }
              onUnsent={onUnsent}
              {...(onDiscard ? { onEscapeEmpty: onDiscard } : {})}
              onMode={(m) => (m === 'yolo' ? setYoloAsk(true) : chooseMode(m))}
              onSend={send}
            />
          </div>
          {repos.length > 0 && st.ok && (
            <div className="ag-starters" data-testid="starter-tasks">
              <span className="t3">Or start from</span>
              {STARTER_TASKS.map((t) => (
                <button
                  type="button"
                  key={t.label}
                  className="ag-starter"
                  title={t.text}
                  onClick={() => composer.current?.fill(t.text)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <GettingStarted onTask={() => composer.current?.focus()} />
      </div>
      {yoloAsk && (
        <YoloConfirm
          title="New session"
          provider={provider}
          native={modeRow('yolo')?.native}
          onCancel={() => setYoloAsk(false)}
          onConfirm={() => {
            setYoloAsk(false);
            chooseMode('yolo');
          }}
        />
      )}
    </section>
  );
}
