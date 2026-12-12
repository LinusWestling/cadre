import type { GitStatus } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useEvent, useRpc } from '../api/hooks.ts';
import { useDialogFocus } from '../design/hooks/useDialogFocus.ts';
import { useSettings } from '../domains/settings/data.ts';
import { Onboarding } from '../features/onboarding/Onboarding.tsx';
import { CommandPalette, useGlobalShortcuts } from '../features/palette/Palette.tsx';
import { RemoteOverlay } from '../features/remote/RemoteOverlay.tsx';
import { RemoteSettings } from '../features/remote/settings.tsx';
import { SettingsPage } from '../features/settings/SettingsPage.tsx';
import { TerminalDrawer } from '../features/terminal/Terminal.tsx';
import { useApp } from '../state/app.tsx';
import { desktop } from '../state/desktop.ts';
import { overlays, useOverlays } from '../state/overlays.ts';
import { AgentTab } from '../tabs/agent/AgentTab.tsx';
import { PreviewTab } from '../tabs/preview/PreviewTab.tsx';
import { FolderReview } from '../tabs/review/FolderReview.tsx';
import { ReviewTab } from '../tabs/review/ReviewTab.tsx';
import { QuitModal, UpdatePrompt } from './Prompts.tsx';
import { TopBar } from './TopBar.tsx';

/** First run: the desktop shows onboarding until it is finished, but only on an empty data dir (no repo yet). */
function useFirstRun(): { show: boolean; done: () => void } {
  const { api, conn } = useApp();
  const { settings, patch } = useSettings();
  const recent = useRpc('repo.recent', api.role === 'desktop' ? {} : null);
  const [finished, setFinished] = useState(false);
  const known = !!recent.data?.length;
  // A data dir that already has repositories is not a first run: remember that quietly.
  useEffect(() => {
    if (settings && !settings.onboarded && known) void patch({ onboarded: true });
  }, [settings, known, patch]);
  const show =
    conn === 'open' &&
    api.role === 'desktop' &&
    !!settings &&
    !settings.onboarded &&
    recent.data !== undefined &&
    !known &&
    !finished;
  return {
    show,
    done: () => {
      setFinished(true);
      void patch({ onboarded: true });
    },
  };
}

/** Getting started (D42): the Code review and Preview steps count once their tab has been opened. */
function useChecklistVisits(tab: string): void {
  const { settings, patch } = useSettings();
  const c = settings?.checklist;
  useEffect(() => {
    if (!c || c.dismissed) return;
    if (tab === 'review' && !c.reviewed) void patch({ checklist: { reviewed: true } });
    if (tab === 'preview' && !c.previewed) void patch({ checklist: { previewed: true } });
  }, [tab, c, patch]);
}

/** App frame: top bar + the active tab's body (or settings), plus the shell's overlays. */
export function Shell() {
  const { api, conn, repo, restoring, tab, toastMsg } = useApp();
  const { settings: settingsPage, onboarding } = useOverlays();
  const statusRpc = useRpc('git.status', repo && repo.kind === 'repo' ? { repoId: repo.id } : null);
  const [status, setStatus] = useState<GitStatus | undefined>();
  const firstRun = useFirstRun();
  useChecklistVisits(api.role === 'desktop' ? tab : '');
  useEffect(() => setStatus(statusRpc.data), [statusRpc.data]);
  useEvent('git.changed', (s) => s.repoId === repo?.id && setStatus(s));
  useGlobalShortcuts();
  useEffect(
    () =>
      desktop?.onMenu?.((e) => {
        if (e.action === 'quit') overlays.setQuit(true);
        else if (e.action === 'settings') overlays.openSettings();
      }),
    [],
  );

  useDialogFocus();

  const toast = toastMsg && (
    <div className={`toast app ${toastMsg.level}`} role={toastMsg.level === 'error' ? 'alert' : 'status'}>
      {toastMsg.text}
    </div>
  );
  // Onboarding still mounts the terminal drawer and toasts: Install / Sign in run in that terminal.
  const dock = (
    <>
      <TerminalDrawer />
      {toast}
    </>
  );
  if (firstRun.show) return <Onboarding onDone={firstRun.done} dock={dock} />;
  if (onboarding) return <Onboarding again onDone={overlays.closeOnboarding} dock={dock} />;

  return (
    <div className="win app">
      <TopBar status={status} />
      {conn !== 'open' && (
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
      <div className="body">
        {settingsPage && <SettingsPage remote={<RemoteSettings />} />}
        {!settingsPage && restoring && <div data-testid="restoring" />}
        {!settingsPage && !restoring && tab === 'agent' && <AgentTab status={status} />}
        {!settingsPage && !restoring && tab === 'review' && repo?.kind === 'folder' && <FolderReview />}
        {!settingsPage && !restoring && tab === 'review' && repo?.kind !== 'folder' && (
          <ReviewTab status={status} error={statusRpc.error} reload={statusRpc.reload} />
        )}
        {!settingsPage && !restoring && tab === 'preview' && <PreviewTab />}
      </div>
      <TerminalDrawer />
      {api.role === 'desktop' && <RemoteOverlay />}
      <CommandPalette status={status} />
      <UpdatePrompt />
      <QuitModal />
      {toast}
    </div>
  );
}
