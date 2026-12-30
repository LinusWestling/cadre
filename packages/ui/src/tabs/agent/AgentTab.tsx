import {
  APP_NAME,
  type AutomationInput,
  type AutomationRun,
  type GitStatus,
  type ProviderId,
  type RepoTaskSnapshot,
  type SessionSummary,
} from '@aieditor/shared';
import {
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { readPref, writePref } from '../../design/hooks/usePref.ts';
import { Empty } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import {
  integrationDraftRequests,
  onboardingDraftNeeded,
  useIntegrationDraftRequest,
} from '../../state/integrationDraft.ts';
import { SELECT_SESSION, takeSessionSelect } from '../../state/reviewLink.ts';
import './agent.css';
import { useAction } from '../../api/action.ts';
import { useEvent } from '../../api/hooks.ts';
import { useMedia } from '../../design/hooks/useMedia.ts';
import { useAgentList } from '../../domains/agents/data.ts';
import type { DraftPreset } from '../../domains/agents/picks.ts';
import { liveInSubtree } from '../../domains/sessions/archive.ts';
import { archivedText, eachUntilError, undoSet } from '../../domains/sessions/archiving.ts';
import type { LaneReveal } from '../../domains/sessions/components/AgentLanes.tsx';
import { TaskHeader } from '../../domains/sessions/components/TaskHeader.tsx';
import { chatSwitch, useDeleteArchivedTasks, usePermissions } from '../../domains/sessions/data.ts';
import { sidebarAnchor } from '../../domains/sessions/lanes.ts';
import { taskFor, taskRows } from '../../domains/sessions/task.ts';
import { useSessionVisits } from '../../domains/sessions/visits.ts';
import { overlays } from '../../state/overlays.ts';
import { prepareDraft, runSending } from './automationDraft.ts';
import { Automations } from './automations/Automations.tsx';
import { Chat } from './Chat.tsx';
import { clearDraft, currentDraft, prepareIntegrationDraft, writeDraft } from './composerDraft.ts';
import { DraftChat } from './DraftChat.tsx';
import { archiveDeletion, deleteArchived } from './deleteChats.ts';
import { busyRepoIds } from './draftRepo.ts';
import { HandoffHost } from './hub/index.ts';
import { NativeSessionView } from './native/NativeSessionView.tsx';
import { NativeSwitch } from './native/NativeSwitch.tsx';
import { ResumeDialog } from './Resume.tsx';
import { SessionRail, SessionTree } from './SessionTree.tsx';
import { SwitchingChat } from './SwitchingChat.tsx';
import type { OpeningSend } from './sendLift.ts';
import { type Selection, sessionSelection } from './sessionSelection.ts';
import { taskViewFor } from './taskView.ts';
import { backTarget, follow, stepBack, type Trail } from './trail.ts';
import { useSessionList } from './useSessions.ts';

// Keep the expensive list reconciliation (including visit reordering) interruptible.
// Its own local interactions, e.g. typing a filter, are still synchronous.
function SessionSidebar(props: {
  children: ReactNode;
  repo: string | undefined;
  sessions: SessionSummary[];
  leaving: ReadonlySet<string>;
  draft: boolean;
}) {
  const prior = useDeferredValue(props);
  // Changes that affect what the row actions do must take effect immediately.
  if (
    prior.repo !== props.repo ||
    prior.sessions !== props.sessions ||
    prior.leaving !== props.leaving ||
    prior.draft !== props.draft
  )
    return props.children;
  return prior.children;
}

const lastKey = (repoId: string) => `${APP_NAME}.session.${repoId}`;

/**
 * Agent tab (W2): session tree, chat with tool cards and approvals, composer with approval modes,
 * new-session dialog, failure states. Native Claude views live in ./native (W3), hub cards in ./hub (W4).
 */
export function AgentTab({ draftRequest }: { status: GitStatus | undefined; draftRequest?: number }) {
  const { api, repo, repos, setRepo, followChat, toast } = useApp();
  // The sidebar shows every repository's sessions; the rest of the tab only deals with the window's repository.
  const { list: all, loaded } = useSessionList();
  const visits = useSessionVisits(all, loaded);
  const repoSessions = useMemo(() => all.filter((s) => s.repoId === repo?.id), [all, repo?.id]);
  const allRef = useRef(all);
  allRef.current = all;
  const switching = useMemo(() => chatSwitch(api), [api]);
  const [loadingRepo, setLoadingRepo] = useState<{
    target: SessionSummary;
    from: string | undefined;
    current: () => boolean;
  }>();
  const currentRepo = useRef(repo?.id);
  currentRepo.current = repo?.id;
  useLayoutEffect(() => switching.show(), [switching]);
  const perms = usePermissions();
  const { agents, byBackend } = useAgentList();
  const narrow = useMedia('(max-width: 1100px)');
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [jump, setJump] = useState<{ id: string; item: string }>();
  const [picked, setSelectedState] = useState<Selection | null>(null);
  // A selection that belongs to another repository (the user switched repository) is replaced at once, in
  // this render, so the old repository's chat is never shown under the new one.
  const choice = useMemo(() => {
    if (!repo) return picked;
    if (!loaded) return all.some((s) => s.id === picked?.id && s.repoId === repo.id) ? picked : null;
    return sessionSelection(all, repo.id, picked, readPref(lastKey(repo.id), ''));
  }, [picked, all, repo, loaded]);
  const selected = choice === 'draft' ? null : (choice?.id ?? null);
  const [resume, setResume] = useState(false);

  // New session = a draft: an empty chat, created only when the user sends. An empty draft is dropped when
  // the user looks elsewhere; one with text or images stays in the list until sent or discarded.
  const [automation, setAutomation] = useState<{ initial?: Partial<AutomationInput> }>();
  const [runDraft, setRunDraft] = useState<ReturnType<typeof prepareDraft>>();
  const [draftOpen, setDraftOpen] = useState(false);
  const [draftActive, setDraftActive] = useState(false);
  const [draftUnsent, setDraftUnsent] = useState(false);
  const [draftProv, setDraftProv] = useState<ProviderId>('claude');
  const [draftRepo, setDraftRepo] = useState<string | undefined>(undefined);
  const [draftKey, setDraftKey] = useState(0);
  const activeDraft = useRef(draftKey);
  const [integrationDraft, setIntegrationDraft] = useState<{
    key: string;
    service: string | undefined;
    repoId: string | undefined;
  }>();
  const openingSend = useRef<{ sessionId: string; lift: OpeningSend } | null>(null);
  useLayoutEffect(
    () => () => {
      openingSend.current = null;
    },
    [],
  );
  const [draftPreset, setDraftPreset] = useState<DraftPreset | undefined>(undefined);
  const [wantRepo, setWantRepo] = useState<{ id: string | null; n: number } | undefined>(undefined);
  /** A session another screen asked for that is not shown yet (see the SELECT_SESSION effect below). */
  const [wanted, setWanted] = useState<string | null>(null);
  const startDraft = useCallback(
    (repoId?: string, preset?: DraftPreset, source?: typeof integrationDraft | typeof runDraft) => {
      const run = source && 'scope' in source ? source : undefined;
      const integration = source && 'service' in source ? source : undefined;
      setAutomation(undefined);
      setRunDraft(run);
      // A draft is a choice made by hand: a session still waited for must not take its place later.
      switching.cancel();
      setLoadingRepo(undefined);
      setWanted(null);
      openingSend.current = null;
      // A repository's + names it; the general + clears an earlier pick, unless it leads back to an unsent draft.
      const differentDraft = source?.key !== (integrationDraft?.key ?? runDraft?.key);
      if (differentDraft && !repoId && !preset) setWantRepo(undefined);
      else if (repoId || preset || (!draftUnsent && !integration))
        setWantRepo({ id: repoId ?? null, n: Date.now() });
      setDraftPreset(preset);
      setIntegrationDraft(integration);
      if (preset || differentDraft) setDraftUnsent(false);
      if (!draftOpen || preset || differentDraft) setDraftKey(++activeDraft.current);
      setDraftOpen(true);
      setDraftActive(true);
    },
    [draftOpen, draftUnsent, integrationDraft?.key, runDraft?.key, switching],
  );
  const selectDraft = useCallback(() => {
    setAutomation(undefined);
    switching.cancel();
    // The draft can already be active beneath a pending repository preview.
    setLoadingRepo(undefined);
    setWanted(null);
    openingSend.current = null;
    setDraftActive(true);
  }, [switching]);
  const openDraft = useCallback(() => startDraft(), [startDraft]);
  const lastDraftRequest = useRef(0);
  const integrationRequest = useIntegrationDraftRequest();
  useLayoutEffect(() => {
    const normal = !!draftRequest && lastDraftRequest.current !== draftRequest;
    if (draftRequest) lastDraftRequest.current = draftRequest;
    if (onboardingDraftNeeded(normal, !!integrationDraft || !!runDraft, !!integrationRequest)) openDraft();
    if (!integrationRequest) return;
    if (!integrationDraftRequests.take(integrationRequest)) return;
    const { service, prompt } = integrationRequest;
    const key =
      integrationDraft?.service === service && integrationDraft
        ? integrationDraft.key
        : prepareIntegrationDraft(service, prompt);
    startDraft(undefined, undefined, { key, service, repoId: repo?.id });
  }, [draftRequest, integrationDraft, integrationRequest, openDraft, repo?.id, runDraft, startDraft]);
  const openDraftWith = useCallback((preset: DraftPreset) => startDraft(undefined, preset), [startDraft]);
  /** The + on a repository heading (All repositories): a new session that starts in that repository. */
  const openDraftIn = useCallback((repoId: string) => startDraft(repoId), [startDraft]);
  const dropDraft = useCallback(() => {
    setDraftKey(++activeDraft.current);
    setRunDraft(undefined);
    setDraftOpen(false);
    setDraftActive(false);
    setDraftUnsent(false);
    setIntegrationDraft(undefined);
  }, []);

  // Keep the destination read-only until the entire window switches repositories.
  // Opening a sub-agent's transcript remembers the session it was opened from, for its Back button; anything
  // else the user selects starts afresh. `reveal`: the lane to show again after Back.
  const [trail, setTrail] = useState<Trail>([]);
  const [reveal, setReveal] = useState<LaneReveal | undefined>(undefined);
  const from = useRef<string | null>(null);
  from.current = automation ? 'automations' : draftActive ? null : selected;
  const go = useCallback(
    async (id: string | null, lift?: OpeningSend, item?: string) => {
      setAutomation(undefined);
      setWanted(null);
      openingSend.current = null;
      const target = id ? allRef.current.find((s) => s.id === id) : undefined;
      const current = switching.begin(id);
      setLoadingRepo(
        target && target.repoId !== repo?.id && !lift ? { target, from: repo?.id, current } : undefined,
      );
      if (target && target.repoId !== repo?.id) {
        try {
          const next = await api.call('repo.get', { repoId: target.repoId });
          if (!current()) return false;
          setLoadingRepo(undefined);
          const live = allRef.current.find((s) => s.id === id);
          if (currentRepo.current !== repo?.id || !live || live.archived !== target.archived) {
            switching.cancel();
            return false;
          }
          setRepo(next);
        } catch (e) {
          if (!current()) return false;
          setLoadingRepo(undefined);
          switching.cancel();
          toast((e as Error).message, 'error');
          return false;
        }
      }
      // Ignore callbacks from the outgoing chat even before React commits the selection.
      from.current = id;
      if (id && lift) openingSend.current = { sessionId: id, lift };
      setInspecting(null);
      setJump(id && item ? { id, item } : undefined);
      setSelectedState(id ? { id, archived: target?.archived } : null);
      setDraftActive(false);
      if (!draftUnsent) setDraftOpen(false);
      const repoId = target?.repoId ?? repo?.id;
      // A restart opens the session, not one of its sub-agents.
      if (repoId && id)
        writePref(lastKey(repoId), sidebarAnchor(id, new Map(allRef.current.map((s) => [s.id, s]))));
      return true;
    },
    [api, repo, setRepo, toast, draftUnsent, switching],
  );
  // The chat reads it when it opens; switching that chat to the terminal and back must not jump there again.
  useEffect(() => {
    if (reveal) setReveal(undefined);
  }, [reveal]);
  const select = useCallback(
    async (id: string | null, details = false, lift?: OpeningSend, item?: string) => {
      const target = id ? allRef.current.find((s) => s.id === id) : undefined;
      const at = from.current;
      if (!(await go(id, lift, item))) return;
      if (details && target) {
        if (target.backend === 'claude-native') writePref(`native-view:${target.id}`, 'chat');
        setInspecting(target.id);
      }
      setReveal(undefined);
      setTrail((t) => follow(t, target, at));
    },
    [go],
  );

  const openActivity = useCallback(
    (id: string, item?: string) => void select(id, false, undefined, item),
    [select],
  );
  useEffect(() => {
    if (jump) setJump(undefined);
  }, [jump]);

  // Clear the sidebar selection in the archive render itself, then keep the draft active even
  // when another chat is available or Undo restores the archived chat.
  useLayoutEffect(() => {
    if (!loaded) return;
    if (choice === 'draft') {
      setSelectedState(null);
      if (!draftActive && !integrationRequest && !automation) openDraft();
    } else if (choice?.id !== picked?.id || choice?.archived !== picked?.archived) {
      setSelectedState(choice ? { id: choice.id, archived: choice.archived } : null);
    }
  }, [loaded, choice, picked, draftActive, integrationRequest, automation, openDraft]);

  // Code review and Preview show where this chat works. Runs again whenever this tab is shown, so a checkout picked
  // there by hand lasts until the user is back here.
  const open = draftActive ? undefined : all.find((s) => s.id === selected && s.repoId === repo?.id);
  const openPath = open?.worktreePath ?? null;
  useEffect(() => {
    if (loaded) followChat(openPath);
  }, [loaded, openPath, followChat]);

  // Another screen asks for a session (the branch picker opens a worktree's session, "Open chat" on a toast).
  // The request may come while this tab is hidden (the listener is off then) or before the list has the
  // session, so it is kept (`wanted`) until the session is there. Selecting something by hand (a session, a
  // new draft, the open draft) drops it.
  useEffect(() => {
    const on = (e: Event) => setWanted(takeSessionSelect() ?? (e as CustomEvent<string>).detail);
    const waiting = takeSessionSelect();
    if (waiting) setWanted(waiting);
    window.addEventListener(SELECT_SESSION, on);
    return () => window.removeEventListener(SELECT_SESSION, on);
  }, []);
  useEffect(() => {
    if (wanted && all.some((s) => s.id === wanted)) void select(wanted);
  }, [wanted, all, select]);

  // ⌘N: new session.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openDraft();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [openDraft]);

  // Archive: stops the CLI but keeps the chat. A running session asks first.
  const [archiving, setArchiving] = useState<{ sessions: SessionSummary[]; title: string } | null>(null);
  const cancelArchive = useCallback(() => setArchiving(null), []);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const doArchive = async (targets: SessionSummary[]) => {
    const ids = targets.map((t) => t.id);
    if (ids.every((id) => leaving.has(id))) return;
    setLeaving((cur) => new Set([...cur, ...ids]));
    const before = allRef.current;
    const { done, error } = await eachUntilError(targets, (t) =>
      api.call('session.archive', { sessionId: t.id, archived: true }),
    );
    setLeaving((cur) => new Set([...cur].filter((id) => !ids.includes(id))));
    toast(
      archivedText(targets, done.length, error),
      error ? 'error' : 'info',
      done.length
        ? { label: 'Undo', run: () => void unarchiveAll(undoSet(before, allRef.current, done)) }
        : undefined,
    );
  };
  const archiveOne = (s: SessionSummary) => {
    if (liveInSubtree(all, s).length > 0) setArchiving({ sessions: [s], title: `“${s.title}”` });
    else void doArchive([s]);
  };
  const archiveFinished = (_parent: SessionSummary, kids: SessionSummary[]) => void doArchive(kids);
  const unarchiveAll = async (ids: string[]) => {
    const { error } = await eachUntilError(ids, (sessionId) =>
      api.call('session.archive', { sessionId, archived: false }),
    );
    if (error) toast(error, 'error');
  };
  const unarchive = (s: SessionSummary) => void unarchiveAll([s.id]);
  const confirmArchive = () => {
    const a = archiving;
    setArchiving(null);
    if (a) void doArchive(a.sessions);
  };

  // A deleted chat takes its unsent message along.
  useEvent('session.removed', (e) => clearDraft(e.sessionId));

  // Freeze both kinds of archive entries for the confirmation. Validate task revisions
  // first so a stale task selection never starts chat deletion.
  const [deleting, setDeleting] = useState<ReturnType<typeof archiveDeletion>>(null);
  const cancelDelete = useCallback(() => setDeleting(null), []);
  const [removeTasks] = useDeleteArchivedTasks();
  const [runDelete, deleteBusy] = useAction(async () => {
    if (!deleting) return;
    await deleteArchived(
      deleting,
      removeTasks,
      cancelDelete,
      (ids) => api.call('session.delete', { sessionIds: ids, confirm: true }),
      toast,
    );
  });
  const askDelete = (ids: string[], tasks?: RepoTaskSnapshot['archived']) => {
    if (deleteBusy) return toast('Still deleting archived items. Try again once deletion finishes.', 'info');
    const selection = archiveDeletion(all, ids, tasks);
    if (!selection) return toast('Nothing to delete: these chats still have active sub-sessions', 'info');
    setDeleting(selection);
  };
  const cur = all.find((s) => s.id === selected);
  const initialOpening =
    openingSend.current && openingSend.current.sessionId === cur?.id ? openingSend.current.lift : undefined;
  useLayoutEffect(() => {
    if (initialOpening) openingSend.current = null;
  }, [initialOpening]);
  const parent = cur?.parentId ? all.find((s) => s.id === cur.parentId) : undefined;
  const backTo = backTarget(trail, cur, all);
  const back = cur &&
    backTo && {
      id: backTo.id,
      title: backTo.title,
      run: () => {
        setTrail((t) => stepBack(t, backTo.id));
        setReveal({ lane: cur.id, n: Date.now() });
        void go(backTo.id);
      },
    };
  const showDraft = draftActive || (loaded && !cur);
  const mountDraft = showDraft || (draftOpen && draftUnsent);
  const busyRepos = useMemo(() => busyRepoIds(all), [all]);
  const pending =
    loadingRepo?.current() && loadingRepo.from === repo?.id
      ? all.find(
          (s) =>
            s.id === loadingRepo.target.id &&
            s.repoId === loadingRepo.target.repoId &&
            s.archived === loadingRepo.target.archived,
        )
      : undefined;
  const openChatId = automation || showDraft ? null : selected;
  // The chat's useSyncExternalStore subscription is active before the parent passive effect.
  useEffect(() => switching.mounted(openChatId));
  const sidebar = useMemo(() => taskRows(all), [all]);
  const taskView = taskViewFor(openChatId, inspecting, from, setInspecting);
  const showAutomations = (initial?: Partial<AutomationInput>) => {
    switching.cancel();
    setLoadingRepo(undefined);
    setWanted(null);
    setAutomation(initial ? { initial } : {});
  };
  const automationNav = { active: !!automation, open: () => showAutomations() };
  const continueRun = (run: AutomationRun) => {
    if (!repos.some((r) => r.id === run.job.repoId && !r.hidden))
      return toast('Reopen the repository to continue.', 'error');
    const draft = prepareDraft(run);
    if (mountDraft && runDraft?.key === draft.key) return selectDraft();
    if (runSending(draft.key)) return toast('This run is already starting.', 'info');
    if (!currentDraft(draft.key)) writeDraft(draft.key, draft.text);
    startDraft(run.job.repoId, { provider: run.job.provider }, draft);
  };
  const tree = narrow ? (
    <SessionRail
      visits={visits}
      onPress={switching.press}
      onCancelPress={switching.abandon}
      sessions={sidebar}
      onTask={(id) => void select(id, true)}
      selected={pending?.id ?? openChatId}
      perms={perms}
      onSelect={select}
      onNew={openDraft}
      automation={automationNav}
    />
  ) : (
    <SessionTree
      loaded={loaded}
      sessions={sidebar}
      onTask={(id) => void select(id, true)}
      visits={visits}
      onPress={switching.press}
      onCancelPress={switching.abandon}
      byBackend={byBackend}
      selected={pending?.id ?? openChatId}
      perms={perms}
      onSelect={select}
      draft={
        draftOpen || showDraft
          ? { provider: draftProv, repoId: draftRepo, selected: !automation && showDraft && !pending }
          : undefined
      }
      onNew={openDraft}
      automation={automationNav}
      onNewIn={openDraftIn}
      onResume={() => setResume(true)}
      onSelectDraft={selectDraft}
      onArchive={archiveOne}
      onUnarchive={unarchive}
      onArchiveFinished={archiveFinished}
      leaving={leaving}
      onDelete={askDelete}
    />
  );

  return (
    <>
      <SessionSidebar repo={repo?.id} sessions={all} leaving={leaving} draft={draftUnsent}>
        {tree}
      </SessionSidebar>
      {automation ? (
        <section className="panel grow ag-main">
          <Automations
            {...automation}
            onContinue={continueRun}
            onIntegrations={() => overlays.openIntegrations()}
          />
        </section>
      ) : pending ? (
        <SwitchingChat key={pending.id} session={pending} />
      ) : showDraft ? null : cur && cur.backend === 'claude-native' && !cur.parentId ? (
        // Claude native mode (W3): a chat from Claude's transcript + hooks by default; its TUI on a toggle.
        <NativeSwitch
          key={cur.id}
          s={cur}
          taskOpen={taskView.expanded}
          chat={(x) => (
            <Chat
              initialItem={jump?.id === cur.id ? jump.item : undefined}
              onMapOpen={openActivity}
              s={cur}
              parent={parent}
              sessions={repoSessions}
              taskSessions={all}
              taskView={taskView}
              info={byBackend.get(cur.backend)}
              perms={perms}
              repoPath={repo?.path}
              onSelect={select}
              reveal={reveal}
              headerExtra={x.headerExtra}
              aboveComposer={x.aboveComposer}
              initialOpening={initialOpening}
              onStartNew={openDraftWith}
              onAutomate={showAutomations}
            />
          )}
          terminal={(x) => (
            <>
              <NativeSessionView
                s={cur}
                taskView={taskView}
                sessions={repoSessions}
                info={byBackend.get(cur.backend)}
                headerExtra={x.headerExtra}
                onSelect={select}
                onStartNew={openDraftWith}
              />
              {x.taskDialog && (
                <TaskHeader
                  {...taskView}
                  dialogOnly
                  session={cur}
                  sessions={all}
                  task={taskFor(cur, all)}
                  creating={false}
                  onOpen={select}
                />
              )}
            </>
          )}
        />
      ) : cur ? (
        <Chat
          initialItem={jump?.id === cur.id ? jump.item : undefined}
          onMapOpen={openActivity}
          key={cur.id}
          s={cur}
          parent={parent}
          sessions={repoSessions}
          taskSessions={all}
          taskView={taskView}
          info={byBackend.get(cur.backend)}
          perms={perms}
          repoPath={repo?.path}
          onSelect={select}
          back={back}
          reveal={reveal}
          initialOpening={initialOpening}
          onStartNew={openDraftWith}
          onAutomate={showAutomations}
        />
      ) : (
        <section className="panel grow rel" aria-busy="true">
          <Empty>
            <span role="status">Loading sessions…</span>
          </Empty>
        </section>
      )}
      {mountDraft && (
        <div style={{ display: !automation && showDraft && !pending ? 'contents' : 'none' }}>
          <DraftChat
            key={draftKey}
            agents={agents}
            busyRepos={busyRepos}
            onRepo={setDraftRepo}
            wantRepo={wantRepo}
            preset={draftPreset}
            integration={integrationDraft}
            onRegularDraft={openDraft}
            autoFocus={!automation && showDraft && !pending}
            runDraft={runDraft}
            onProvider={setDraftProv}
            onUnsent={(unsent) => {
              setDraftUnsent(unsent);
              // Also the draft that shows by itself when there is no session: it is kept like any other.
              if (unsent) setDraftOpen(true);
            }}
            onDiscard={draftActive ? dropDraft : undefined}
            // In an empty workspace the draft was implicit. Pin it before session.created can
            // auto-select the new chat while the first prompt is still being delivered.
            onStarting={selectDraft}
            onCreated={async (n, lift) => {
              if (activeDraft.current !== draftKey) return;
              // Keep the preview while a different repo opens. A later click takes precedence.
              if (from.current === null && !switching.pending()) await select(n.id, false, lift);
              if (activeDraft.current === draftKey) dropDraft();
            }}
          />
        </div>
      )}
      <HandoffHost sessions={repoSessions} onStarted={(n) => select(n.id)} />
      {archiving && (
        <ConfirmModal
          title={`Archive ${archiving.title}?`}
          glyph="archive"
          body="It is still working. Archiving stops the agent now and moves the session, with its sub-agents, to Archived. The chat is kept and you can unarchive it later."
          confirmLabel="Stop and archive"
          danger
          onConfirm={confirmArchive}
          onCancel={cancelArchive}
          testId="archive-modal"
          confirmTestId="confirm-archive"
        />
      )}
      {deleting && (
        <ConfirmModal
          title={`Delete ${deleting.title}?`}
          glyph="trash"
          glyphTone="bad"
          body={deleting.body}
          busy={deleteBusy}
          confirmLabel="Delete permanently"
          danger
          onConfirm={() => void runDelete()}
          onCancel={cancelDelete}
          testId="delete-modal"
          confirmTestId="confirm-delete"
        />
      )}
      {resume && repo && (
        <ResumeDialog
          repoId={repo.id}
          agents={agents}
          onClose={() => setResume(false)}
          onCreated={(n) => {
            setResume(false);
            select(n.id);
          }}
        />
      )}
    </>
  );
}
