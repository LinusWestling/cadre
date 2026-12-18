import {
  type AgentBackendInfo,
  type BackendId,
  HARNESSES,
  harnessLogin,
  installLine,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import { useCallback, useState, useSyncExternalStore } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useApp } from '../../state/app.tsx';
import { runInTerminal } from '../../state/terminalLink.ts';
import { useUsage } from '../usage/data.ts';

/** What the person should do next for one backend. */
export type ConnectState = 'ok' | 'missing' | 'signed-out' | 'expired' | 'unknown' | 'no-cli-login';

const BACKEND_IDS = Object.keys(HARNESSES) as BackendId[];
const perBackend = <T,>(f: (id: BackendId) => T) =>
  Object.fromEntries(BACKEND_IDS.map((id) => [id, f(id)])) as Record<BackendId, T>;

/** What to run (or where to go) to get each backend, as one line (from the harness registry). */
export const INSTALL_BACKEND: Record<BackendId, string> = perBackend(installLine);

/** The install as argv for the terminal drawer; null where it is only a download page. */
export const INSTALL_ARGV: Record<BackendId, string[] | null> = perBackend(
  (id) => HARNESSES[id].install.argv ?? null,
);

/** The provider's usual install: its first backend's (the Agent picker shows it). */
export const INSTALL: Record<ProviderId, string> = Object.fromEntries(
  (Object.keys(PROVIDERS) as ProviderId[]).map((p) => [
    p,
    INSTALL_BACKEND[PROVIDERS[p].backends[0] as BackendId],
  ]),
) as Record<ProviderId, string>;

/** Short backend names for the lists. */
export const BACKEND_NAME: Record<BackendId, string> = perBackend((id) => HARNESSES[id].name);

export function loginCommandFor(info: AgentBackendInfo | undefined): string[] | undefined {
  return info?.loginCommand ?? (info ? harnessLogin(info.backend) : undefined);
}

export function connectState(info: AgentBackendInfo | undefined): ConnectState {
  if (!info) return 'unknown';
  if (!info.installed) return 'missing';
  const s = info.login.status;
  if (s === 'signed-in') return 'ok';
  if (s !== 'unknown' && !loginCommandFor(info)) return 'no-cli-login';
  return s === 'signed-out' ? 'signed-out' : s === 'expired' ? 'expired' : 'unknown';
}

const METHOD: Record<string, string> = {
  'api-key': 'API key',
  subscription: 'subscription',
  native: 'subscription',
  enterprise: 'enterprise',
};

/** One honest line: "not installed", "not signed in", "signed in · subscription · Max". */
export function statusText(info: AgentBackendInfo | undefined): string {
  switch (connectState(info)) {
    case 'missing':
      return 'not installed';
    case 'signed-out':
      return 'installed, not signed in';
    case 'expired':
      return 'installed, login expired';
    case 'no-cli-login':
      return 'installed, no API key found';
    case 'unknown':
      return info ? 'installed, sign-in not confirmed' : 'not checked';
    default: {
      const l = info?.login;
      return ['signed in', l?.method ? METHOD[l.method] : undefined, l?.plan].filter(Boolean).join(' · ');
    }
  }
}

/** What a running install or sign-in is up to, for the row's buttons and its hint line. */
export type ConnectWait = {
  backend: BackendId;
  kind: 'install' | 'sign-in';
  /** No result after a while: say so and offer to try again (polling goes on until the 5-minute cap). */
  stalled?: boolean;
};

/** After this long without a result, a waiting row says it is stuck and offers Try again. */
export const STALL_MS: Record<ConnectWait['kind'], number> = { install: 90_000, 'sign-in': 45_000 };

/** The line under a row while it waits: what is happening, and what to do if nothing does. */
export function connectHint(wait: Pick<ConnectWait, 'kind' | 'stalled'>, label: string): string {
  if (wait.kind === 'install')
    return wait.stalled
      ? `${label} is still not installed. Check the terminal below for an error, then try again.`
      : `Installing ${label} in the terminal below. This usually takes under a minute.`;
  return wait.stalled
    ? `Not signed in yet. If the terminal below shows an error, fix it and try again.`
    : `Finish signing in to ${label} in your browser. This updates by itself.`;
}

/** One line after Re-check all: how many agents are ready, need a sign-in, or are missing. */
export function checkSummary(list: AgentBackendInfo[]): string {
  const byProvider = new Map<ProviderId, ConnectState[]>();
  for (const a of list) byProvider.set(a.provider, [...(byProvider.get(a.provider) ?? []), connectState(a)]);
  let ready = 0;
  let signIn = 0;
  let missing = 0;
  for (const states of byProvider.values()) {
    if (states.includes('ok')) ready++;
    else if (states.every((x) => x === 'missing')) missing++;
    else signIn++;
  }
  const parts = [
    ready ? `${ready} ready` : '',
    signIn ? `${signIn} need${signIn === 1 ? 's' : ''} a sign-in` : '',
    missing ? `${missing} not installed` : '',
  ].filter(Boolean);
  return parts.length ? `Checked: ${parts.join(' · ')}` : 'Checked: no agents found';
}

/** Connection work belongs to the API client so changing Settings sections leaves the watcher running. */
const watches = new WeakMap<ApiClient, { wait: ConnectWait; timer: ReturnType<typeof setTimeout> }>();
const watchEvents = new EventTarget();

/** Sign in / install / re-check actions. The CLI's own login runs in the terminal drawer; no token passes through us. */
export function useConnect(recheck: (refreshModels?: boolean) => Promise<AgentBackendInfo[]>) {
  const { api, repo, toast } = useApp();
  const { refresh } = useUsage();
  const [checking, setChecking] = useState(false);
  const subscribe = useCallback((cb: () => void) => {
    watchEvents.addEventListener('change', cb);
    return () => watchEvents.removeEventListener('change', cb);
  }, []);
  const wait = useSyncExternalStore(subscribe, () => watches.get(api)?.wait ?? null);
  const stop = useCallback(() => {
    clearTimeout(watches.get(api)?.timer);
    watches.delete(api);
    watchEvents.dispatchEvent(new Event('change'));
  }, [api]);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const list = await recheck(true);
      void refresh().catch(() => {});
      toast(checkSummary(list));
      return list;
    } catch (e) {
      toast((e as Error).message, 'error');
      return [];
    } finally {
      setChecking(false);
    }
  }, [recheck, refresh, toast]);

  const copy = useCallback(
    (text: string, what: string) =>
      navigator.clipboard?.writeText(text).then(
        () => toast(`${what} copied: ${text}`),
        () => toast(text),
      ) ?? toast(text),
    [toast],
  );

  /** Re-check every 3 s (for up to 5 min) until `done` holds for this backend, then `then`. */
  const watch = useCallback(
    (
      backend: BackendId,
      kind: ConnectWait['kind'],
      done: (a: AgentBackendInfo) => boolean,
      then?: (a: AgentBackendInfo) => void,
    ) => {
      stop();
      let tries = 0;
      const since = Date.now();
      const poll = async () => {
        const list = await recheck().catch(() => []);
        if (watches.get(api) !== current) return;
        const a = list.find((x) => x.backend === backend);
        if (a && done(a)) {
          stop();
          void refresh().catch(() => {});
          if (a.login.status === 'signed-in') void recheck(true).catch(() => {});
          then?.(a);
          return;
        }
        if (++tries >= 100) return stop();
        if (!current.wait.stalled && Date.now() - since >= STALL_MS[kind]) {
          current.wait = { ...current.wait, stalled: true };
          watchEvents.dispatchEvent(new Event('change'));
        }
        current.timer = setTimeout(poll, 3000);
      };
      const current = { wait: { backend, kind } as ConnectWait, timer: setTimeout(poll, 3000) };
      watches.set(api, current);
      watchEvents.dispatchEvent(new Event('change'));
    },
    [api, recheck, refresh, stop],
  );

  const signIn = useCallback(
    (info: AgentBackendInfo) => {
      const cmd = loginCommandFor(info);
      if (!cmd) return;
      const label = PROVIDERS[info.provider].label;
      const ok = api.role === 'desktop' && runInTerminal(cmd, repo?.path ?? '', `${label} sign-in`);
      if (!ok) {
        copy(cmd.join(' '), 'Sign-in command');
        return;
      }
      watch(
        info.backend,
        'sign-in',
        (a) => a.login.status === 'signed-in',
        () => toast(`${label} signed in`),
      );
    },
    [api, repo, copy, watch, toast],
  );

  /**
   * Install in the terminal drawer. The sign-in is the person's next click, never started for them: it opens a
   * browser, which must not come as a surprise.
   */
  const install = useCallback(
    (info: AgentBackendInfo) => {
      const argv = INSTALL_ARGV[info.backend];
      const label = PROVIDERS[info.provider].label;
      const ok =
        !!argv && api.role === 'desktop' && runInTerminal(argv, repo?.path ?? '', `${label} install`);
      if (!ok) {
        const url = HARNESSES[info.backend].install.url;
        if (!argv && url) window.open(url, '_blank', 'noopener');
        else copy(INSTALL_BACKEND[info.backend], 'Install command');
        return;
      }
      watch(
        info.backend,
        'install',
        (a) => a.installed,
        (a) => {
          if (a.login.status === 'signed-in') toast(`${label} installed and signed in`);
          else if (loginCommandFor(a)) toast(`${label} installed. Next: Sign in, which opens your browser.`);
          else toast(`${label} installed`);
        },
      );
    },
    [api, repo, copy, watch, toast],
  );

  return { checking, wait, check, signIn, install, stopWaiting: stop, copy };
}

/** The hint line under a backend's row while its install or sign-in runs; nothing otherwise. */
export function ConnectHint({
  info,
  connect,
}: {
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
}) {
  const wait = connect.wait;
  if (!info || wait?.backend !== info.backend) return null;
  return (
    <div
      className={`t2 xs row gap-1${wait.stalled ? ' warn-t' : ''}`}
      role="status"
      data-testid="connect-hint"
    >
      {!wait.stalled && <span className="dot run" />}
      {wait.stalled && <Icon name="warn" size="s" />}
      {connectHint(wait, PROVIDERS[info.provider].label)}
    </div>
  );
}

/** The buttons for one backend, by state. */
export function ConnectButtons({
  info,
  connect,
  compact,
}: {
  info: AgentBackendInfo | undefined;
  connect: ReturnType<typeof useConnect>;
  /** Hide the shared Re-check action when the surrounding view already provides it. */
  compact?: boolean;
}) {
  const { api } = useApp();
  const [confirmInstall, setConfirmInstall] = useState(false);
  const state = connectState(info);
  const wait = info && connect.wait?.backend === info.backend ? connect.wait : null;
  const label = info ? PROVIDERS[info.provider].label : '';
  const waitingButton = (text: string) => (
    <button type="button" className="btn sm" onClick={connect.stopWaiting} title="Stop waiting">
      <span className="dot run" />
      {text}
    </button>
  );
  return (
    <span className="row" style={{ gap: 4, flexShrink: 0 }}>
      {state === 'missing' &&
        info &&
        (wait && !wait.stalled ? (
          waitingButton('Installing…')
        ) : INSTALL_ARGV[info.backend] && api.role === 'desktop' ? (
          <button
            type="button"
            className="btn sm pri"
            title={`Runs ${INSTALL_BACKEND[info.backend]} in the terminal`}
            onClick={() => setConfirmInstall(true)}
            data-testid="connect-install"
          >
            <Icon name={wait ? 'refresh' : 'download'} size="s" />
            {wait ? 'Try again' : 'Install'}
          </button>
        ) : (
          <button
            type="button"
            className="btn sm"
            title={INSTALL_BACKEND[info.backend]}
            onClick={() => connect.install(info)}
          >
            <Icon name="copy" size="s" />
            {INSTALL_ARGV[info.backend] ? 'Copy install command' : 'Download'}
          </button>
        ))}
      {(state === 'signed-out' || state === 'expired' || state === 'unknown') &&
        info &&
        loginCommandFor(info) &&
        api.role === 'desktop' &&
        (wait && !wait.stalled ? (
          waitingButton('Waiting for sign-in…')
        ) : (
          <button
            type="button"
            className="btn sm pri"
            title={`Runs ${loginCommandFor(info)?.join(' ')} in the terminal and opens your browser`}
            onClick={() => connect.signIn(info)}
            data-testid="connect-sign-in"
          >
            {wait ? 'Try again' : 'Sign in'}
          </button>
        ))}
      {wait?.stalled && (
        <button type="button" className="btn sm ghost" onClick={connect.stopWaiting}>
          Cancel
        </button>
      )}
      {!compact && (
        <button
          type="button"
          className="btn sm ghost"
          disabled={connect.checking}
          title="Check all agents again"
          aria-label="Re-check all agents"
          aria-busy={connect.checking}
          onClick={() => void connect.check()}
          data-testid="connect-recheck"
        >
          {connect.checking ? <span className="dot run" /> : <Icon name="refresh" size="s" />}
          {connect.checking ? 'Checking…' : 'Re-check all'}
        </button>
      )}
      {confirmInstall && info && (
        <ConfirmModal
          title={`Install ${label}?`}
          glyph="download"
          body={
            <div className="stack gap-2">
              <span>This runs one command in a terminal below:</span>
              <code className="mono sm">{INSTALL_BACKEND[info.backend]}</code>
              <span className="t2 sm">
                It usually takes under a minute.
                {loginCommandFor(info)
                  ? ` Then you sign in to ${label} with your browser; nothing opens until you click Sign in.`
                  : ''}
              </span>
            </div>
          }
          confirmLabel="Install"
          onCancel={() => setConfirmInstall(false)}
          onConfirm={() => {
            setConfirmInstall(false);
            connect.install(info);
          }}
          testId="connect-install-confirm"
          confirmTestId="connect-install-go"
        />
      )}
    </span>
  );
}
