import type { AgentBackendInfo, BackendId, GitStatus } from '@aieditor/shared';
import { Activity, useCallback, useEffect, useRef, useState } from 'react';
import { useEvent, useRpc } from '../api/hooks.ts';
import { useDialogFocus } from '../design/hooks/useDialogFocus.ts';
import { Modal } from '../design/Modal.tsx';
import { Pane, Panes } from '../design/Pane.tsx';
import { LoginNotices } from '../domains/agents/LoginNotices.tsx';
import { chooseSetupAgent } from '../domains/onboarding/data.ts';
import { PreviewDock, usePreviewDock } from '../domains/preview/workspace.ts';
import { saveCrashReportChoice } from '../domains/settings/CrashReports.tsx';
import { useSettings } from '../domains/settings/data.ts';
import { AgentSetup } from '../features/onboarding/AgentSetup.tsx';
import { Onboarding, SetupBar, SetupConnection } from '../features/onboarding/Onboarding.tsx';
import { ProjectStep } from '../features/onboarding/ProjectStep.tsx';
import { WorkspaceEntrance } from '../features/onboarding/WorkspaceEntrance.tsx';
import { RemoteOverlay } from '../features/remote/RemoteOverlay.tsx';
import { RemoteSettings } from '../features/remote/settings.tsx';
import { PromptReviews } from '../features/settings/PromptSettings.tsx';
import { SettingsPage } from '../features/settings/SettingsPage.tsx';
import { SignedInMoment } from '../features/signedIn/SignedInMoment.tsx';
import { TerminalButton, TerminalDrawer } from '../features/terminal/Terminal.tsx';
import { RepoOverride, useApp, useView } from '../state/app.tsx';
import { desktop } from '../state/desktop.ts';
import { overlays, useOverlays } from '../state/overlays.ts';
import { AgentTab } from '../tabs/agent/AgentTab.tsx';
import { PreviewTab } from '../tabs/preview/PreviewTab.tsx';
import { FolderReview } from '../tabs/review/FolderReview.tsx';
import { ReviewTab } from '../tabs/review/ReviewTab.tsx';
import { CrashReportPrompt, QuitModal, UpdateChip, UpdatePrompt } from './Prompts.tsx';
import { startupView, useConnectionNotice } from './startup.ts';
import { TopBar } from './TopBar.tsx';
import { TABS, useTabMotion, visitedTabs } from './tabMotion.ts';
import { useGlobalShortcuts } from './useGlobalShortcuts.ts';

/** App frame: top bar + the active tab's body (or settings), plus the shell's overlays. */
export function Shell() {
  const {
    api,
    conn,
    repo,
    previewRepo,
    restoring,
    tab,
    setTab,
    toastMsg,
    toast: notifyAutomation,
  } = useApp();
  // A session that starts, waits or finishes notifies as any other. Only a run without one is told here.
  useEvent('automations.notice', ({ name, problem }) =>
    notifyAutomation(`${name} did not start. ${problem}`, 'error'),
  );
  const { settings, error: settingsError, reload, save } = useSettings();
  const { settings: settingsPage, onboarding } = useOverlays();
  // Code review, Preview and the commands act on the checkout the open chat works in.
  const { repo: view, pending } = useView();
  const statusRpc = useRpc('git.status', view && view.kind === 'repo' ? { repoId: view.id } : null);
  const [latest, setStatus] = useState<GitStatus | undefined>();
  const status = !pending && latest?.repoId === view?.id ? latest : undefined;
  const [setup, setSetup] = useState<boolean>();
  const showConnection = useConnectionNotice(
    conn,
    setup !== undefined,
    setup === undefined && !settings && !!settingsError,
  );
  const startup = startupView(
    setup,
    conn,
    settings?.onboarded,
    api.role === 'device',
    restoring,
    showConnection,
  );
  if (startup === 'first-run') setSetup(true);
  if (startup === 'workspace') setSetup(false);
  useEffect(() => {
    if (setup !== undefined || conn !== 'open' || settings || !settingsError) return;
    const timer = setTimeout(() => void reload().catch(() => {}), 2000);
    return () => clearTimeout(timer);
  }, [setup, conn, settings, settingsError, reload]);
  const firstRun = setup === true;
  const replay = onboarding && !firstRun && !settingsPage;
  const [connectedBackends, setConnectedBackends] = useState<BackendId[]>([]);
  const [changingProject, setChangingProject] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState('');
  const [entrance, setEntrance] = useState(false);
  const savingSetup = useRef(false);
  const windowFrame = useRef<HTMLDivElement>(null);
  const endEntrance = useCallback(() => setEntrance(false), []);
  const [draftRequest, setDraftRequest] = useState<{ firstRun: boolean }>();
  const returnToTask = (agent?: AgentBackendInfo, firstRun = false) => {
    setConnectedBackends([]);
    chooseSetupAgent(agent?.backend, repo?.id);
    setTab('agent');
    setDraftRequest({ firstRun });
    overlays.closeOnboarding();
  };
  const finish = async (crash: boolean | undefined, shareAnalytics: boolean, agent?: AgentBackendInfo) => {
    if (savingSetup.current) return;
    savingSetup.current = true;
    setFinishing(true);
    setFinishError('');
    try {
      if (crash !== undefined) await saveCrashReportChoice(crash);
      await save({ onboarded: true, shareAnalytics });
      overlays.closeSettings();
      setEntrance(true);
      setSetup(false);
      returnToTask(agent, true);
    } catch {
      setFinishError('Couldn’t save your choices.');
    } finally {
      savingSetup.current = false;
      setFinishing(false);
    }
  };
  const closeSetup = () => {
    setChangingProject(false);
    setConnectedBackends([]);
    overlays.closeOnboarding();
  };
  const dock = usePreviewDock(pending ? undefined : view?.id);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([tab]));
  const mounted = visitedTabs(visited, tab, dock.split);
  if (mounted !== visited) setVisited(mounted);
  useEffect(() => setStatus(statusRpc.data), [statusRpc.data]);
  useEvent('git.changed', (s) => s.repoId === view?.id && setStatus(s));
  useGlobalShortcuts(firstRun);
  useEffect(
    () =>
      desktop?.onMenu?.((e) => {
        if (e.action === 'quit') overlays.setQuit(true);
        else if (e.action === 'settings') overlays.openSettings();
      }),
    [],
  );

  useDialogFocus();

  // Never the main checkout in the place of the one still being looked up.
  const finding = pending && !firstRun && !settingsPage && tab !== 'agent';
  const body = useTabMotion(firstRun || restoring || settingsPage ? null : tab);
  const toast = toastMsg && (
    <div
      className={`toast app ${toastMsg.level}${toastMsg.action ? ' act' : ''}`}
      role={toastMsg.level === 'error' ? 'alert' : 'status'}
    >
      {toastMsg.text}
      {toastMsg.action && (
        <button type="button" className="btn sm" onClick={toastMsg.action.run} data-testid="toast-action">
          {toastMsg.action.label}
        </button>
      )}
    </div>
  );
  if (setup === undefined) {
    return (
      <div className="win app startup">
        {startup === 'connection' && (
          <SetupConnection onRetry={conn === 'open' ? () => void reload().catch(() => {}) : undefined} />
        )}
      </div>
    );
  }
  return (
    <div className={`win app${firstRun ? ' setup-window' : ''}`} ref={windowFrame}>
      {(firstRun || entrance) && (
        <div className={firstRun ? 'setup-stage' : 'setup-departure'} inert={entrance}>
          <SetupBar
            actions={
              <>
                <TerminalButton />
                <UpdateChip />
              </>
            }
          />
          <Onboarding
            leaving={entrance}
            onDone={(crash, analytics, agent) => void finish(crash, analytics, agent)}
            hidden={!!settingsPage}
            disconnected={showConnection}
            finishing={finishing}
            error={finishError}
          />
        </div>
      )}
      {!firstRun && (
        <RepoOverride repo={view}>
          <TopBar status={status} home={previewRepo ?? repo} />
        </RepoOverride>
      )}
      {!firstRun && <LoginNotices />}
      {!firstRun && api.role === 'desktop' && settingsPage !== 'knowledge' && <PromptReviews notice />}
      {!firstRun && showConnection && (
        <span className={`chip ${conn === 'unauthorized' ? 'bad' : 'warn'} conn`} data-testid="conn">
          {conn === 'unauthorized'
            ? 'Not authorized: reopen from the app or pair this device'
            : `Daemon ${conn}…`}
          {conn === 'offline' && (
            <button type="button" className="btn sm" onClick={() => api.connect()} data-testid="conn-retry">
              Retry
            </button>
          )}
        </span>
      )}
      {(!firstRun || settingsPage) && (
        <PreviewDock.Provider value={dock}>
          <Panes className="body" ref={body}>
            {settingsPage && <SettingsPage remote={<RemoteSettings />} />}
            {!firstRun && !settingsPage && restoring && (
              <Pane as="div" className="grow" data-testid="restoring" />
            )}
            {!firstRun &&
              !restoring &&
              TABS.filter((t) => mounted.has(t)).map((t) => (
                // A tab that was opened stays mounted while another one shows: its selection, scroll position,
                // open file and loaded page are there on return. Hidden, its effects (key handlers, timers) are off.
                <Activity
                  key={t}
                  mode={
                    !settingsPage &&
                    (tab === t || (t === 'preview' && dock.split)) &&
                    !(finding && t !== 'agent')
                      ? 'visible'
                      : 'hidden'
                  }
                >
                  {t === 'agent' && (
                    <AgentTab status={status} draftRequest={draftRequest} deferDraftFocus={entrance} />
                  )}
                  {t === 'review' && (
                    <RepoOverride repo={view}>
                      {view?.kind === 'folder' ? (
                        <FolderReview />
                      ) : (
                        <ReviewTab status={status} error={statusRpc.error} reload={statusRpc.reload} />
                      )}
                    </RepoOverride>
                  )}
                  {/* Keyed: a kept Preview must not show one repository's file with another's actions. */}
                  {t === 'preview' && (
                    <RepoOverride repo={view}>
                      <PreviewTab key={view?.id ?? 'none'} />
                    </RepoOverride>
                  )}
                </Activity>
              ))}
            {finding && <Pane as="div" className="grow" data-testid="finding-checkout" />}
          </Panes>
        </PreviewDock.Provider>
      )}
      {replay && changingProject && (
        <Modal title="Change project" size="xl" closeButton onClose={() => setChangingProject(false)}>
          <ProjectStep single onNext={() => setChangingProject(false)} />
        </Modal>
      )}
      {replay && !changingProject ? (
        <AgentSetup
          connectedBackends={connectedBackends}
          onConnected={(id) =>
            setConnectedBackends((current) => [...current.filter((prior) => prior !== id), id])
          }
          terminalButton={<TerminalButton />}
          onClose={closeSetup}
          onFinish={returnToTask}
          onBack={() => {
            setChangingProject(true);
          }}
          dock={<TerminalDrawer />}
        />
      ) : (
        <TerminalDrawer />
      )}
      {api.role === 'desktop' && settingsPage !== 'remote' && <RemoteOverlay />}
      {!firstRun && !entrance && settings?.onboarded === true && <CrashReportPrompt />}
      {entrance && <WorkspaceEntrance workspace={windowFrame} onDone={endEntrance} />}
      <SignedInMoment />
      <UpdatePrompt />
      <QuitModal />
      {toast}
    </div>
  );
}
