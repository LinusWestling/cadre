import { APP_NAME } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useAction } from '../api/action.ts';
import { useRpc } from '../api/hooks.ts';
import { Dot } from '../design/Dot.tsx';
import { useEscape } from '../design/hooks/useEscape.ts';
import { Icon } from '../design/Icon.tsx';
import { Glyph } from '../design/layout.tsx';
import { Modal } from '../design/Modal.tsx';
import { Popover } from '../design/Popover.tsx';
import { useSetupCommand } from '../domains/agents/useConnect.ts';
import { useNoteDrafts } from '../domains/plan/drafts.ts';
import { isBusy } from '../domains/sessions/logic.ts';
import { useApp } from '../state/app.tsx';
import { desktop } from '../state/desktop.ts';
import { idleRestart, restartIfIdle, useIdleRestart } from '../state/idleRestart.ts';
import { overlays, useOverlays } from '../state/overlays.ts';
import { useUpdate } from '../state/update.ts';
import { updateChip } from '../state/updateChip.ts';
import { parseUpdateNotes, updateCompareUrl, updateSummary } from '../state/updateNotes.ts';

interface Running {
  sessions: number;
  children: number;
  devServers: string[];
  remote: boolean;
}

/** What quitting stops, read from the daemon (D14): sessions (children included), dev servers, remote access. */
function useRunning(active: boolean): Running | null {
  const { api, repo } = useApp();
  const [r, setR] = useState<Running | null>(null);
  useEffect(() => {
    if (!active) {
      setR(null);
      return;
    }
    let live = true;
    (async () => {
      const [sessions, remote] = await Promise.all([
        api.call('session.list', {}).catch(() => []),
        api.call('remote.status', {}).catch(() => null),
      ]);
      const recent = repo ? [repo.id] : [];
      const servers = (
        await Promise.all(recent.map((id) => api.call('devserver.state', { repoId: id }).catch(() => [])))
      ).flat();
      const configs = repo ? await api.call('devserver.configs', { repoId: repo.id }).catch(() => []) : [];
      const live_ = sessions.filter((s) => ['running', 'waiting', 'starting', 'idle'].includes(s.state));
      if (!live) return;
      setR({
        sessions: live_.length,
        children: live_.filter((s) => s.parentId).length,
        devServers: servers
          .filter((s) => s.status === 'running' || s.status === 'starting')
          .map((s) => {
            const c = configs.find((x) => x.id === s.configId);
            return c ? `“${c.name}” on port ${c.port}` : s.configId;
          }),
        remote: remote?.state === 'on' || remote?.state === 'starting',
      });
    })();
    return () => {
      live = false;
    };
  }, [active, api, repo]);
  return r;
}

function UnsavedNotes({ close }: { close: () => void }) {
  const { drafts, dirty } = useNoteDrafts();
  return (
    <Modal
      title="Unsaved notes"
      onClose={close}
      footer={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={dirty.some((d) => d.status === 'saving')}
            onClick={() => drafts.clear()}
          >
            Discard edits
          </button>
          <button type="button" className="btn pri" onClick={() => drafts.flushAll(true)}>
            Retry
          </button>
        </>
      }
    >
      {dirty.map(({ note, error }) => (
        <div key={note.id} className="plan-row">
          <span className="ell grow">{note.text || 'Untitled'}</span>
          <span>{error?.message ?? 'Saving…'}</span>
          <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(note.text)}>
            Copy text
          </button>
        </div>
      ))}
    </Modal>
  );
}

/** sh-quit: nothing keeps running in the background, so quitting says exactly what stops. */
export function QuitModal() {
  const { quit } = useOverlays();
  const { api } = useApp();
  const { drafts, dirty } = useNoteDrafts();
  const running = useRunning(quit);
  useEffect(() => {
    if (quit) void drafts.flushAll();
  }, [drafts, quit]);
  const setup = useSetupCommand();
  const terminal = useRpc('terminal.list', quit && api.role === 'desktop' ? {} : null);
  const commands = (terminal.data ?? []).filter((t) => t.command && t.alive);
  const activeSetup = setup && !setup.error;
  const close = () => overlays.setQuit(false);
  const doQuit = () => {
    if (desktop) desktop.quit();
    else {
      close();
    }
  };
  // Nothing would stop: quit without asking.
  useEffect(() => {
    if (
      quit &&
      !dirty.length &&
      running &&
      !terminal.loading &&
      !commands.length &&
      !activeSetup &&
      !running.sessions &&
      !running.devServers.length &&
      !running.remote &&
      desktop
    ) {
      close();
      doQuit();
    }
  });
  if (!quit || !running || (terminal.loading && api.state === 'open' && api.role === 'desktop')) return null;
  if (dirty.length) return <UnsavedNotes close={close} />;
  const items: string[] = commands.map((t) => t.title);
  if (!items.length && activeSetup)
    items.push(setup.kind === 'install' ? 'Agent installation' : 'Agent sign-in');
  if (running.sessions)
    items.push(
      `${running.sessions} running agent session${running.sessions === 1 ? '' : 's'}${running.children ? ', children included' : ''}`,
    );
  for (const d of running.devServers) items.push(`Dev server ${d}`);
  if (running.remote) items.push('Remote access · your phone shows “desktop offline”');
  return (
    <Modal
      title={`Quit ${APP_NAME}?`}
      glyph="power"
      glyphTone="warn"
      size="s"
      onClose={close}
      testId="quit-modal"
      footer={
        <>
          <button type="button" className="btn" onClick={close}>
            Keep running
          </button>
          <button type="button" className="btn danger fillb" onClick={doQuit} disabled={!desktop}>
            {items.length ? 'Quit and stop all' : `Quit ${APP_NAME}`}
          </button>
        </>
      }
    >
      {items.length ? (
        <>
          <div className="t2 sm">This stops:</div>
          <div className="card pad stack gap-2">
            {items.map((t) => (
              <div className="ck" key={t}>
                <Dot tone="run" />
                {t}
              </div>
            ))}
          </div>
          <div className="t3 sm">
            {activeSetup
              ? `Your open project is saved. If setup is incomplete, it will resume when you reopen ${APP_NAME}.`
              : 'Sessions can be resumed next time where the CLI supports it.'}
          </div>
        </>
      ) : (
        <div className="t2 sm">
          Nothing is running. {APP_NAME} keeps nothing in the background after you quit.
        </div>
      )}
      {api.role !== 'desktop' && <div className="t3 xs">Only the desktop app can quit.</div>}
    </Modal>
  );
}

/** The top-bar update chip: a ready update installs in one click when no agent session is active. */
export function UpdateChip() {
  const u = useUpdate();
  const { api, toast } = useApp();
  const { drafts } = useNoteDrafts();
  const whenIdle = useIdleRestart();
  const [openOrInstall, checkingSessions] = useAction(async () => {
    if (u.state !== 'downloaded' || !desktop || whenIdle) {
      overlays.setUpdate(true);
      return;
    }
    const sessions = await api.call('session.list', {});
    if (sessions.some((s) => isBusy(s.state))) {
      overlays.setUpdate(true);
      return;
    }
    overlays.setUpdate(true);
    await drafts.whenSaved(() => desktop?.restartForUpdate());
  });
  useEffect(() => {
    if (u.installError) toast(`Could not install the update: ${u.installError}`, 'error');
  }, [u.installError, toast]);
  const chip = updateChip(u, whenIdle);
  if (!chip) return null;
  return (
    <button
      type="button"
      className={`chip ${chip.tone} upd-chip`}
      disabled={chip.busy || checkingSessions}
      title={chip.title}
      aria-label={checkingSessions ? 'Checking…' : `${chip.label}: ${chip.title}`}
      aria-live="polite"
      onClick={() => void openOrInstall()}
      data-testid="update-chip"
    >
      <Icon name="download" size="s" />
      <span className="upd-t">{checkingSessions ? 'Checking…' : chip.label}</span>
    </button>
  );
}

/** sh-update: macOS and Linux. Because quitting stops everything (D14), the default is to restart when idle. */
export function UpdatePrompt() {
  const { update } = useOverlays();
  const { drafts, dirty } = useNoteDrafts();
  const u = useUpdate();
  const { api } = useApp();
  const whenIdle = useIdleRestart();
  const [busy, setBusy] = useState<{ sessions: number; dev: number } | null>(null);

  useEffect(() => {
    if (!update) return;
    api.call('session.list', {}).then(
      (s) => setBusy({ sessions: s.filter((x) => isBusy(x.state)).length, dev: 0 }),
      () => setBusy({ sessions: 0, dev: 0 }),
    );
  }, [update, api]);

  // "Restart when idle": poll the sessions; restart once none is running.
  useEffect(() => {
    if (!whenIdle) return;
    const look = () =>
      restartIfIdle(
        async () => (await api.call('session.list', {})).some((s) => isBusy(s.state)),
        () => {
          overlays.setUpdate(true);
          void drafts.whenSaved(() => desktop?.restartForUpdate());
        },
      );
    const t = setInterval(() => void look(), 3000);
    return () => clearInterval(t);
  }, [whenIdle, api, drafts]);

  const close = () => overlays.setUpdate(false);
  useEscape(close, update && !dirty.length);
  if (!update) return null;
  const ready = u.state === 'downloaded';
  if (ready && dirty.length) return <UnsavedNotes close={close} />;
  const installed = desktop?.appVersion ?? api.app?.version;
  const notes = ready ? parseUpdateNotes(u.notes, u.releasesUrl) : [];
  const compareUrl = ready ? updateCompareUrl(u.releasesUrl, installed, u.version) : undefined;
  return (
    <Popover align="right" width={380} className="upd-pop" testId="update-prompt">
      <div className="row">
        <Glyph icon="download" size="l" />
        <div className="grow">
          <b>
            {ready
              ? `${APP_NAME} ${u.version} is ready`
              : u.state === 'checking'
                ? 'Checking for updates…'
                : u.state === 'available'
                  ? `${APP_NAME} ${u.version} is downloading`
                  : u.state === 'error'
                    ? 'Could not get the update'
                    : u.state === 'off'
                      ? 'This build does not update itself'
                      : `${APP_NAME} is up to date`}
          </b>
          <div className="t3 xs">
            {ready
              ? updateSummary(u.notes, installed)
              : u.state === 'error'
                ? u.releasesUrl
                  ? `You’re on ${desktop?.appVersion ?? api.app?.version}. ${APP_NAME} tries again by itself, or download the latest from GitHub Releases.`
                  : u.error
                : u.state === 'off'
                  ? `You’re on ${desktop?.appVersion ?? api.app?.version} (${u.reason}). Rebuild it from the latest checkout, or install ${APP_NAME} from GitHub Releases to get updates.`
                  : `You’re on ${desktop?.appVersion ?? api.app?.version}`}
          </div>
        </div>
      </div>
      {ready && u.installing && (
        <div className="t2 sm" role="status">
          {u.gettingVersion ? `Getting ${u.gettingVersion} first…` : 'Preparing to restart…'}
        </div>
      )}
      {ready && notes.length > 0 && (
        <div className="upd-notes">
          {notes.map((release) => (
            <section className="upd-release" key={release.version}>
              <h3>v{release.version.replace(/^v/, '')}</h3>
              <ul className="t2 sm">
                {release.items.map((item) => (
                  <li key={`${item.text}:${item.pr?.number ?? ''}`}>
                    {item.text}
                    {item.pr && (
                      <>
                        {' '}
                        <a href={item.pr.url} target="_blank" rel="noopener noreferrer">
                          #{item.pr.number}
                        </a>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {compareUrl && (
        <a className="t2 sm upd-changelog" href={compareUrl} target="_blank" rel="noopener noreferrer">
          Full changelog
        </a>
      )}
      {ready && u.installError && (
        <div className="card pad t2 xs">Could not install the update: {u.installError}</div>
      )}
      {ready && (
        <div className="card pad t2 xs">
          {whenIdle && 'The app restarts once no session is running. '}
          Restarting stops {busy?.sessions ?? 0} running session{busy?.sessions === 1 ? '' : 's'} and any dev
          server. Sessions resume where the CLI supports it.
        </div>
      )}
      <div className="acts">
        {ready ? (
          <>
            <button
              type="button"
              className="btn pri"
              disabled={u.installing}
              onClick={() => {
                idleRestart.set(!whenIdle);
                close();
              }}
              data-testid="update-when-idle"
            >
              {whenIdle ? 'Cancel restart' : 'Restart when idle'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={u.installing}
              onClick={() => {
                void drafts.whenSaved(() => desktop?.restartForUpdate());
              }}
            >
              {u.installing ? 'Updating…' : 'Restart now'}
            </button>
          </>
        ) : (
          <>
            {(u.state === 'error' || u.state === 'off') && u.releasesUrl && (
              <a
                className="btn pri"
                href={u.releasesUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="update-releases"
              >
                Open GitHub Releases
              </a>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => desktop?.checkForUpdates?.()}
              disabled={u.state === 'checking' || u.state === 'available'}
            >
              Check again
            </button>
          </>
        )}
        <span className="sp" />
        <button type="button" className="btn ghost" onClick={close}>
          {ready ? 'Later' : 'Close'}
        </button>
      </div>
    </Popover>
  );
}
