import {
  APP_NAME,
  type ApprovalMode,
  type BackendId,
  PROVIDERS,
  type ProviderId,
  type SessionSummary,
} from '@aieditor/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { IconButton, Segmented } from '../../design/controls.tsx';
import type { Origin } from '../../design/motion.ts';
import { Pane } from '../../design/Pane.tsx';
import { PortalPopover } from '../../design/Popover.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import type { useAgentList } from '../../domains/agents/data.ts';
import { clampEffort } from '../../domains/agents/effort.ts';
import { AgentPicker } from '../../domains/agents/ModelPicker.tsx';
import { useHiddenModels } from '../../domains/agents/modelPrefs.ts';
import {
  automationPickBlocked,
  type DraftPreset,
  draftBackend,
  draftDefaults,
  draftProvider,
  lastPickFor,
  rememberBackend,
  rememberMode,
  rememberPick,
} from '../../domains/agents/picks.ts';
import { backendReady, providerStatus } from '../../domains/agents/providerStatus.ts';
import { recordFirstTask, useFirstTask } from '../../domains/onboarding/data.ts';
import { readyForProvider, STARTER_TASK, setupReady } from '../../domains/onboarding/logic.ts';
import { resolveDraftMode } from '../../domains/sessions/logic.ts';
import { useDefaultMode, useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';
import { overlays, useOverlays } from '../../state/overlays.ts';
import { type prepareDraft, sendRunDraft } from './automationDraft.ts';
import { Composer, type ComposerHandle, type ComposerImage } from './Composer.tsx';
import {
  newDraftKey,
  readDraftConnections,
  rememberDraftRepo,
  unsentDraftRepo,
  writeDraftConnections,
} from './composerDraft.ts';
import { DraftConnections } from './DraftConnections.tsx';
import { DraftRepoPicker } from './DraftRepoPicker.tsx';
import { draftRepoId, promptArrived } from './draftRepo.ts';
import { YoloConfirm } from './Modes.tsx';
import { OpeningBubble } from './OpeningBubble.tsx';
import type { OpeningSend } from './sendLift.ts';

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
  onStarting,
  onCreated,
  onProvider,
  onUnsent,
  onDiscard,
  wantRepo,
  runDraft,
  preset,
  integration,
  onRegularDraft,
  autoFocus = true,
}: {
  agents: ReturnType<typeof useAgentList>['agents'];
  /** Repositories where another session is working: a new session there starts in its own worktree. */
  busyRepos: ReadonlySet<string>;
  /** The repository the new session will start in (for the sidebar's draft row). */
  onRepo?: ((repoId: string | undefined) => void) | undefined;
  onStarting: () => void;
  onCreated: (s: SessionSummary, opening: OpeningSend) => Promise<void>;
  onProvider: (p: ProviderId) => void;
  onUnsent: (unsent: boolean) => void;
  /** Esc in the empty box. */
  onDiscard?: (() => void) | undefined;
  /** Start in this repository (the sidebar's + on a repository heading); `n` makes a repeat pick count. */
  wantRepo?: { id: string | null; n: number } | undefined;
  /** Another harness picked in a running chat's model menu. */
  runDraft?: ReturnType<typeof prepareDraft> | undefined;
  preset?: DraftPreset | undefined;
  integration?: { key: string; service: string | undefined; repoId: string | undefined } | undefined;
  onRegularDraft?: () => void;
  autoFocus?: boolean;
}) {
  const { api, repo, repos } = useApp();
  const { onboarding } = useOverlays();
  const first = useFirstTask();
  const desktop = api.role === 'desktop';
  const { settings } = useSettings();
  const composer = useRef<ComposerHandle>(null);
  useEffect(() => {
    if (autoFocus && !onboarding) composer.current?.focus();
  }, [autoFocus, onboarding]);

  const [pick, setPick] = useState<{
    provider: ProviderId;
    model: string | undefined;
    effort: string | undefined;
  } | null>(preset ? { provider: preset.provider, model: preset.model, effort: preset.effort } : null);
  const available = desktop ? (agents?.filter(setupReady) ?? null) : agents;
  const [choseAgent, setChoseAgent] = useState(false);
  const setupPick = !preset && available?.find((a) => a.backend === first.backend);
  const preferred = !choseAgent && setupPick ? setupPick.provider : pick?.provider;
  const provider =
    preferred && (runDraft || providerStatus(preferred, available).ok)
      ? preferred
      : draftProvider(available, settings?.defaultProvider);
  const [chosen, setChosen] = useState<Partial<Record<ProviderId, BackendId | undefined>>>(() =>
    Object.fromEntries(
      PROVIDER_IDS.map((p) => [p, p === preset?.provider ? preset.backend : lastPickFor(p).backend]),
    ),
  );
  const infoFor = (p: ProviderId) =>
    desktop
      ? readyForProvider(
          available ?? [],
          p,
          !choseAgent && setupPick && setupPick.provider === p ? setupPick.backend : chosen[p],
        )
      : draftBackend(p, available, chosen[p]);
  const info = infoFor(provider);
  const [requiredBackend, requireBackend] = useState(runDraft ? preset?.backend : undefined);
  const needsPick = automationPickBlocked(requiredBackend, info?.backend);
  const usable = desktop ? !!info : backendReady(info).ok;
  const last = useMemo(() => lastPickFor(provider), [provider]);
  const { hidden } = useHiddenModels(provider, info?.backend);
  const defaults = draftDefaults(last, info, settings, hidden);
  const model = needsPick
    ? undefined
    : pick?.provider === provider && !hidden.has(pick.model ?? '')
      ? pick.model
      : defaults.model;
  const wanted = pick?.provider === provider ? pick.effort : defaults.effort;
  // What this backend takes; the wish itself is kept, so switching back restores it.
  const effort = clampEffort(wanted, info?.efforts, info?.defaultEffort);
  useEffect(() => onProvider(provider), [provider, onProvider]);
  const def = useDefaultMode(info?.backend);
  const [picked, setPicked] = useState<{ provider: ProviderId; mode: ApprovalMode } | null>(null);
  const mode = resolveDraftMode(
    picked?.provider === provider ? picked.mode : null,
    runDraft ? 'plan' : last.mode,
    runDraft ? 'ask' : def,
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
  const [pickedRepo, setPickedRepo] = useState<string | null>(() =>
    integration ? (integration.repoId ?? null) : (wantRepo?.id ?? unsentDraftRepo()),
  );
  const [wt, setWt] = useState<boolean | null>(null);
  const pickRepo = (id: string | null) => {
    setPickedRepo(id);
    setWt(null);
  };
  // Each request once: effects run again when this screen is shown after another one (Settings, Code review),
  // and that must not undo what was picked since.
  const asked = useRef(wantRepo?.n);
  useEffect(() => {
    if (integration || !wantRepo || asked.current === wantRepo.n) return;
    asked.current = wantRepo.n;
    setPickedRepo(wantRepo.id);
    setWt(null);
  }, [integration, wantRepo]);
  const repoId = runDraft
    ? repos.find((r) => r.id === runDraft.repoId && !r.hidden)?.id
    : draftRepoId(pickedRepo ?? first.repoId ?? null, repos);
  const draftKey = runDraft?.key ?? integration?.key ?? newDraftKey(repoId);
  const [connections, setConnections] = useState(() => readDraftConnections(draftKey));
  // The composer's layout effect moves a draft to an empty destination before this runs.
  useLayoutEffect(() => setConnections(readDraftConnections(draftKey)), [draftKey]);
  const changeConnections = (names: string[] | undefined) => {
    writeDraftConnections(draftKey, names);
    setConnections(names);
  };
  const reposKnown = repos.length > 0;
  useEffect(() => {
    if (reposKnown && !integration && !runDraft) rememberDraftRepo(repoId ?? null);
  }, [integration, repoId, reposKnown, runDraft]);
  useEffect(() => onRepo?.(repoId), [repoId, onRepo]);
  const target = repos.find((r) => r.id === repoId);
  const inWindow = !!repo && repo.id === repoId;
  const mainBusy = !!repoId && busyRepos.has(repoId);
  const folder = inWindow ? repo.kind === 'folder' : target?.kind === 'folder';
  const ownWt = !folder && (wt ?? mainBusy);
  const [error, setError] = useState('');
  const [startStatus, setStartStatus] = useState<'creating' | 'canceling' | 'sending' | 'canceled'>();
  const cancelStart = useRef(false);
  /** The session made by a try whose first prompt failed, by the settings it was made with. */
  const held = useRef<{ key: string; session: SessionSummary } | null>(null);
  const isFirstTask = !integration && !runDraft && !!repoId && first.repoId === repoId;
  const [opening, setOpening] = useState<OpeningSend>();
  const submittedFrom = useRef<Origin | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: discard the origin when the draft is hidden or moves checkout
  useLayoutEffect(
    () => () => {
      submittedFrom.current = undefined;
    },
    [autoFocus, repoId],
  );

  const [send, busy] = useAction(async (text: string, images?: ComposerImage[], origin?: Origin) => {
    if (!repoId || !info || !usable || needsPick) return false;
    onStarting();
    setError('');
    const preview = { origin, text, images: images?.length ?? 0, startedAt: performance.now() };
    setOpening(preview);
    submittedFrom.current = origin;
    cancelStart.current = false;
    const separatePrompt = isFirstTask || !!images?.length;
    setStartStatus(separatePrompt ? 'creating' : undefined);
    try {
      const base = {
        repoId,
        provider,
        backend: info.backend,
        ...(runDraft
          ? { connectorScope: runDraft.scope }
          : connections
            ? { connectorScope: { automation: false, names: connections } }
            : {}),
        mode,
        worktree: ownWt ? ('new' as const) : ('main' as const),
        ...(model ? { model } : {}),
        ...(effort && info.efforts?.includes(effort) ? { effort } : {}),
      };
      // A retry with the same settings sends to the session the failed try made instead of making another.
      const key = JSON.stringify(base);
      const kept = held.current?.key === key ? held.current.session : undefined;
      held.current = null;
      const got = kept && (await api.call('session.get', { sessionId: kept.id }).catch(() => null));
      // Keep the first prompt local while the session is being created so Cancel can stop before sending it.
      const s = got
        ? got.summary
        : separatePrompt
          ? await api.call('session.create', base)
          : await api.call('session.create', { ...base, prompt: text });
      const deliver = got ? !promptArrived(got.items) : separatePrompt;
      if (cancelStart.current) {
        await api.call('session.archive', { sessionId: s.id, archived: true });
        setStartStatus('canceled');
        return false;
      }
      if (deliver) {
        setStartStatus('sending');
        held.current = { key, session: s };
        await api.call('session.prompt', { sessionId: s.id, text, ...(images?.length ? { images } : {}) });
        held.current = null;
      }
      rememberPick(provider, model, effort);
      if (isFirstTask) recordFirstTask(s.id, text.trim() === STARTER_TASK.text);
      await onCreated(s, { ...preview, origin: submittedFrom.current });
      return true;
    } catch (e) {
      setStartStatus(undefined);
      setError((e as Error).message);
      throw e;
    } finally {
      setOpening(undefined);
      submittedFrom.current = undefined;
    }
  });
  const hasProject = repos.length > 0;
  const connectAction =
    desktop && hasProject && !usable ? (
      <button type="button" className="btn pri sm" onClick={overlays.openOnboarding}>
        Set up an agent
      </button>
    ) : null;

  return (
    <Pane className="grow ag-main ag-draft rel" data-testid="agent-tab">
      {busy && opening && (
        <div className="ag-scroll ag-starting">
          <div className="ph ag-ph">
            <strong className="ell">{target?.name ?? 'New session'}</strong>
          </div>
          <div className="stream ag-stream">
            <div className="ag-tl">
              <OpeningBubble opening={opening} />
              <div className="row gap-2 wrap">
                <span className="t2 sm" role="status">
                  {startStatus === 'canceling'
                    ? `${APP_NAME} will stop the session as soon as it opens. Your draft stays here.`
                    : startStatus === 'sending'
                      ? 'Sending your task…'
                      : 'Starting session…'}
                </span>
                {startStatus === 'creating' && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      cancelStart.current = true;
                      setStartStatus('canceling');
                    }}
                  >
                    Cancel start
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="ag-draft-body" hidden={busy && !!opening}>
        <div className="ag-draft-col">
          {needsPick && (
            <StatusNote tone="warn" title="The scheduled backend is unavailable">
              Choose a model to replace {requiredBackend} before sending.
            </StatusNote>
          )}
          {error && (
            <StatusNote tone="error" title="Your task wasn’t sent">
              Your draft is still here. {error}
            </StatusNote>
          )}
          {startStatus === 'canceled' && !busy && (
            <StatusNote title="Session start canceled">Your draft is ready to send when you are.</StatusNote>
          )}
          {integration && (
            <div className="stack gap-2">
              <StatusNote
                title={integration.service ? `Connect ${integration.service}` : 'Connect an MCP server'}
              >
                Edit the setup request, then send it when you’re ready. Enter credentials in the setup review.
              </StatusNote>
              <div className="row gap-2 wrap">
                <button type="button" className="btn sm" onClick={() => overlays.openIntegrations()}>
                  Back to integrations
                </button>
                <button type="button" className="btn sm ghost" onClick={onRegularDraft}>
                  Open task draft
                </button>
              </div>
            </div>
          )}
          {runDraft && (
            <div className="stack gap-1">
              <span className="t3 xs">Automation draft</span>
              <strong>{runDraft.name}</strong>
            </div>
          )}
          <div className="ag-draft-cmp">
            <Composer
              ref={composer}
              draftKey={draftKey}
              placeholder="Describe the task…"
              mode={mode}
              info={info}
              provider={provider}
              working={false}
              disabled={busy}
              controlsLocked={!usable ? 'Set up an agent to use these controls' : undefined}
              action={connectAction}
              keepDraftUntilSent
              attach
              picker={
                (usable || !!(runDraft && available?.length)) && (
                  <AgentPicker
                    agents={available}
                    provider={provider}
                    model={model}
                    infoFor={infoFor}
                    onBackend={(p, b) => {
                      if (b === infoFor(p)?.backend && !(needsPick && p === provider)) return;
                      if (runDraft && p === provider) requireBackend(b);
                      setChoseAgent(true);
                      if (p === provider) setPick({ provider, model: undefined, effort: wanted });
                      const own = b === providerStatus(p, available).backend ? undefined : b;
                      setChosen((c) => ({ ...c, [p]: own }));
                      rememberBackend(p, own);
                    }}
                    onPick={(p, m) => {
                      // A pick becomes the default for the next new chat. The model's own last effort wins,
                      // else the effort stays (another harness starts on its own).
                      setChoseAgent(true);
                      const prev = lastPickFor(p);
                      const to = infoFor(p);
                      if (runDraft) requireBackend(to?.backend);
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
                )
              }
              header={
                <>
                  {runDraft ? (
                    <span className="chip">
                      {target?.name} · {runDraft.scope.names.join(', ') || 'No MCP'}
                    </span>
                  ) : (
                    <>
                      <DraftRepoPicker repoId={repoId} onPick={pickRepo} />
                      <DraftConnections names={connections} change={changeConnections} />
                    </>
                  )}
                  {!folder && repoId && (
                    <Segmented
                      value={ownWt ? 'new' : 'main'}
                      ariaLabel="Where the task works"
                      options={[
                        { value: 'main', label: 'Real checkout' },
                        { value: 'new', label: 'New worktree', icon: 'wt' },
                      ]}
                      onChange={(value) => setWt(value === 'new')}
                    />
                  )}
                  {folder && <span className="chip">In the folder</span>}
                  {mainBusy && !folder && <WorkspaceInfo ownWt={ownWt} />}
                </>
              }
              blocked={
                busy
                  ? 'Starting session…'
                  : !repoId
                    ? 'Choose a project first'
                    : needsPick
                      ? 'Choose a model to continue'
                      : !usable
                        ? 'Set up an agent to send'
                        : undefined
              }
              onUnsent={onUnsent}
              {...(onDiscard
                ? {
                    onEscapeEmpty: () => {
                      if (!runDraft) changeConnections(undefined);
                      onDiscard();
                    },
                  }
                : {})}
              onMode={(m) => (m === 'yolo' ? setYoloAsk(true) : chooseMode(m))}
              measureSend
              onSend={(text, images, origin) => {
                const start = async () => !busy && (await send(text, images, origin)) === true;
                return runDraft ? sendRunDraft(runDraft.key, start) : start();
              }}
            />
          </div>
        </div>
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
    </Pane>
  );
}

export function WorkspaceInfo({ ownWt }: { ownWt: boolean }) {
  const [open, setOpen] = useState(false);
  const message = ownWt
    ? 'Another session is working in the project folder'
    : 'Another session is working here';
  // The portal sits a few pixels away from the button. Allow the pointer to cross that gap.
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const keepOpen = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = () => {
    keepOpen();
    setOpen(true);
  };
  const close = () => {
    keepOpen();
    setOpen(false);
  };
  const leave = () => {
    keepOpen();
    timer.current = setTimeout(() => {
      if (!button.current?.matches(':focus-visible')) setOpen(false);
    }, 200);
  };
  return (
    <>
      <IconButton
        ref={button}
        className="ag-cmp-busy"
        icon="info"
        label={message}
        title={undefined}
        ghost
        size="s"
        onMouseEnter={show}
        onMouseLeave={leave}
        onFocus={show}
        onClick={show}
        onBlur={close}
      />
      {open && (
        <PortalPopover
          className="ag-workspace-tip"
          anchor={button.current}
          width={260}
          fit={70}
          align="right"
          onClose={close}
        >
          <div role="tooltip" className="sm" onMouseEnter={keepOpen} onMouseLeave={leave}>
            {message}
          </div>
        </PortalPopover>
      )}
    </>
  );
}
