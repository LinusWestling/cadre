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

/** Connection work belongs to the API client so changing Settings sections leaves the watcher running. */
const watches = new WeakMap<ApiClient, { backend: BackendId; timer: ReturnType<typeof setTimeout> }>();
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
  const waiting = useSyncExternalStore(subscribe, () => watches.get(api)?.backend ?? null);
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
    (backend: BackendId, done: (a: AgentBackendInfo) => boolean, then?: (a: AgentBackendInfo) => void) => {
      stop();
      let tries = 0;
      const poll = async () => {
        const list = await recheck().catch(() => []);
        if (watches.get(api) !== current) return;
        const a = list.find((x) => x.backend === backend);
        if (a && done(a)) {
          stop();
          void refresh().catch(() => {});
          if (a.login.status === 'signed-in') void recheck(true).catch(() => {});
          then?.(a);
        } else if (++tries < 100) current.timer = setTimeout(poll, 3000);
        else stop();
      };
      const current = { backend, timer: setTimeout(poll, 3000) };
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
        (a) => a.login.status === 'signed-in',
        () => toast(`${label} signed in`),
      );
    },
    [api, repo, copy, watch, toast],
  );

  /** Install in the terminal drawer, then go straight on to the CLI's sign-in. */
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
        (a) => a.installed,
        (a) => {
          if (a.login.status === 'signed-in') toast(`${label} installed and signed in`);
          else if (loginCommandFor(a)) signIn(a);
          else toast(`${label} installed`);
        },
      );
    },
    [api, repo, copy, watch, signIn, toast],
  );

  return { checking, waiting, check, signIn, install, stopWaiting: stop, copy };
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
  const state = connectState(info);
  const waiting = !!info && connect.waiting === info.backend;
  return (
    <span className="row" style={{ gap: 4, flexShrink: 0 }}>
      {state === 'missing' &&
        info &&
        (waiting ? (
          <button type="button" className="btn sm" onClick={connect.stopWaiting} title="Stop waiting">
            <span className="dot run" />
            Installing…
          </button>
        ) : INSTALL_ARGV[info.backend] && api.role === 'desktop' ? (
          <button
            type="button"
            className="btn sm pri"
            title={`Runs ${INSTALL_BACKEND[info.backend]} in the terminal, then signs you in`}
            onClick={() => {
              connect.install(info);
            }}
          >
            <Icon name="download" size="s" />
            Install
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
        (waiting ? (
          <button type="button" className="btn sm" onClick={connect.stopWaiting} title="Stop waiting">
            <span className="dot run" />
            Waiting…
          </button>
        ) : (
          <button
            type="button"
            className="btn sm pri"
            title={loginCommandFor(info)?.join(' ')}
            onClick={() => {
              connect.signIn(info);
            }}
          >
            Sign in
          </button>
        ))}
      {!compact && (
        <button
          type="button"
          className="btn sm ghost"
          disabled={connect.checking}
          title="Check all agents again"
          aria-label="Re-check all agents"
          onClick={() => void connect.check()}
        >
          <Icon name="refresh" size="s" />
          Re-check all
        </button>
      )}
    </span>
  );
}
