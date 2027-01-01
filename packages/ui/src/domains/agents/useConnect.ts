import { type AgentBackendInfo, APP_NAME, HARNESSES, PROVIDERS } from '@aieditor/shared';
import { useCallback, useState, useSyncExternalStore } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { useApp } from '../../state/app.tsx';
import { runInTerminal } from '../../state/terminalLink.ts';
import { useUsage } from '../usage/data.ts';
import {
  type ConnectWait,
  checkSummary,
  closesPrevious,
  commandFailure,
  installerFor,
  loginCommandFor,
  loginUnconfirmed,
  STALL_MS,
  snapshotOutcome,
} from './connectLogic.ts';
import { closeSetupTerminal, setupCommandKey } from './setupTerminal.ts';

export type CommandResult = (info: AgentBackendInfo | undefined) => void;

type Watch = {
  wait: ConnectWait;
  terminalId?: string;
  poll?: ReturnType<typeof setTimeout>;
  stall?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  off?: () => void;
  stopped?: boolean;
  launch?: Promise<{ id: string }>;
  cancel?: () => Promise<void>;
};

const watches = new WeakMap<ApiClient, Watch>();
const events = new EventTarget();
function notify() {
  events.dispatchEvent(new Event('change'));
}
function subscribe(cb: () => void) {
  events.addEventListener('change', cb);
  return () => events.removeEventListener('change', cb);
}
function clear(watch: Watch) {
  clearTimeout(watch.poll);
  clearTimeout(watch.stall);
  clearTimeout(watch.deadline);
  watch.off?.();
}

/** A setup command and its probe belong to the connection, so Settings and setup can share their progress. */
export function useConnect(recheck: (refreshModels?: boolean) => Promise<AgentBackendInfo[]>, quiet = false) {
  const { api, repo, toast } = useApp();
  const { refresh } = useUsage();
  const [checking, setChecking] = useState(false);
  const [summary, setSummary] = useState('');
  const wait = useSyncExternalStore(subscribe, () => watches.get(api)?.wait ?? null);

  const check = useCallback(
    async (refreshModels = true) => {
      setChecking(true);
      try {
        const list = await recheck(refreshModels);
        const prior = watches.get(api);
        const detected = list.find((agent) => agent.backend === prior?.wait.backend);
        if (
          prior?.wait.error &&
          detected?.installed &&
          (prior.wait.kind === 'install' || detected.login.status === 'signed-in')
        ) {
          clear(prior);
          watches.delete(api);
          notify();
        }
        const result = checkSummary(list);
        setSummary(result);
        toast(result);
        void refresh().catch(() => {});
        return list;
      } catch (e) {
        const message = (e as Error).message;
        setSummary(`Check failed. ${message}`);
        toast(message, 'error');
        return undefined;
      } finally {
        setChecking(false);
      }
    },
    [api, recheck, refresh, toast],
  );

  const copy = useCallback(
    (text: string, what: string) =>
      navigator.clipboard?.writeText(text).then(
        () => toast(`${what} copied`),
        () => toast(text),
      ) ?? toast(text),
    [toast],
  );

  const run = async (
    info: Pick<AgentBackendInfo, 'backend' | 'provider'>,
    kind: ConnectWait['kind'],
    argv: string[],
    resultCallback?: CommandResult,
  ) => {
    const previous = watches.get(api);
    if (previous && (previous.stopped || (!previous.wait.error && !previous.wait.stalled))) {
      resultCallback?.(undefined);
      return;
    }
    if (previous) clear(previous);
    const watch: Watch = { wait: { backend: info.backend, kind, repoId: repo?.id } };
    watches.set(api, watch);
    notify();
    const current = () => watches.get(api) === watch && !watch.stopped && !watch.wait.error;
    const label = PROVIDERS[info.provider].label;
    const fail = (error: string) => {
      clear(watch);
      watch.wait = { ...watch.wait, stopping: false, error };
      notify();
      resultCallback?.(undefined);
    };
    const close = async (terminalId: string) => {
      await api.call('terminal.close', { terminalId }).catch(() => {});
    };
    // A retry replaces the terminal with the same key in the same project. Otherwise close the old attempt first.
    if (previous?.terminalId && closesPrevious(previous.wait, watch.wait)) await close(previous.terminalId);
    const result =
      current() &&
      runInTerminal(argv, repo?.path ?? '', `${label} ${kind}`, setupCommandKey(watch.wait), true);
    if (!result) {
      if (current())
        fail('The terminal is unavailable. Copy the command, run it yourself, then check again.');
      return;
    }
    watch.launch = result;
    let exiting = false;
    const verify = async (ended: boolean) => {
      const list = await recheck().catch(() => []);
      if (!current() || (!ended && exiting)) return;
      const a = list.find((x) => x.backend === info.backend);
      const unconfirmed = kind === 'sign-in' && a && loginUnconfirmed(a, ended);
      if (a?.installed && (kind === 'install' || a.login.status === 'signed-in' || unconfirmed)) {
        clear(watch);
        watches.delete(api);
        notify();
        if (!ended && watch.terminalId) void close(watch.terminalId);
        if (!quiet)
          toast(
            kind === 'install'
              ? `${label} installed`
              : unconfirmed
                ? `${label} finished sign-in. The CLI did not report account status.`
                : `${label} signed in`,
          );
        void refresh().catch(() => {});
        resultCallback?.(a);
        return;
      }
      if (ended)
        fail(
          kind === 'install'
            ? `The installer finished, but ${APP_NAME} could not find the CLI. Check your PATH, then check again.`
            : 'The command finished, but sign-in was not confirmed. Try again or check your account in the CLI.',
        );
      else watch.poll = setTimeout(() => void verify(false), 3000);
    };
    const complete = async (exitCode: number | null, output?: string) => {
      if (!current() || exiting) return;
      exiting = true;
      clear(watch);
      if (exitCode === 0) {
        watch.wait = { ...watch.wait, verifying: true };
        notify();
        await verify(true);
      } else {
        const data =
          output ??
          (watch.terminalId
            ? (await api.call('terminal.snapshot', { terminalId: watch.terminalId }).catch(() => null))?.data
            : undefined);
        if (current()) {
          watch.wait = { ...watch.wait, output: data?.slice(-4096) ?? watch.wait.output ?? '' };
          fail(commandFailure(kind, exitCode, data ?? ''));
        }
      }
    };
    try {
      const terminal = await result;
      if (!current()) {
        if (!watch.stopped) await close(terminal.id);
        return;
      }
      watch.terminalId = terminal.id;
      watch.wait = { ...watch.wait, terminalId: terminal.id, started: Date.now() };
      notify();
      let liveOutput = false;
      const offData = api.on('terminal.data', (event) => {
        if (!liveOutput || !current() || event.terminalId !== terminal.id) return;
        watch.wait = { ...watch.wait, output: ((watch.wait.output ?? '') + event.data).slice(-4096) };
        notify();
      });
      const offExit = api.on('terminal.exit', (ev) => {
        if (ev.terminalId === terminal.id) void complete(ev.exitCode);
      });
      // A sub-second command may have exited before the launch reply or event subscription, and an exit while
      // disconnected is not replayed: the daemon keeps the exit code, so read the terminal again.
      const reconcile = async () => {
        const snapshot = await api.call('terminal.snapshot', { terminalId: terminal.id }).catch(() => null);
        if (!current() || exiting) return;
        liveOutput = true;
        if (snapshot?.data) {
          watch.wait = { ...watch.wait, output: snapshot.data.slice(-4096) };
          notify();
        }
        const outcome = snapshotOutcome(snapshot);
        if (outcome.done) await complete(outcome.exitCode, snapshot?.data);
      };
      const offState = api.onState(() => {
        if (api.state === 'open') void reconcile();
      });
      watch.off = () => {
        offData();
        offExit();
        offState();
      };
      watch.stall = setTimeout(() => {
        if (!current() || exiting) return;
        watch.wait = { ...watch.wait, stalled: true };
        notify();
      }, STALL_MS[kind]);
      watch.deadline = setTimeout(() => {
        if (current()) {
          fail('The setup command timed out. Try again or run the command in your own terminal.');
          void close(terminal.id);
        }
      }, 300_000);
      await reconcile();
      if (current() && !exiting && kind === 'sign-in')
        watch.poll = setTimeout(() => void verify(false), 3000);
    } catch (e) {
      if (current()) fail(`Could not start the terminal. ${(e as Error).message}`);
    }
  };

  return {
    wait,
    checking,
    summary,
    check,
    copy,
    signIn(info: AgentBackendInfo, done?: CommandResult) {
      const argv = loginCommandFor(info);
      if (argv) void run(info, 'sign-in', argv, done);
      else done?.(undefined);
    },
    install(info: Pick<AgentBackendInfo, 'backend' | 'provider'>, done?: CommandResult) {
      const { argv, line } = installerFor(info.backend, api.app?.platform);
      if (argv && api.role === 'desktop') void run(info, 'install', argv, done);
      else if (done) done(undefined);
      else if (argv) void copy(line, 'Install command');
      else window.open(HARNESSES[info.backend].install.url, '_blank', 'noopener');
    },
    async stopWaiting() {
      const watch = watches.get(api);
      if (!watch) return;
      if (watch.cancel) return watch.cancel();
      watch.wait = { ...watch.wait, stopping: true };
      notify();
      watch.stopped = true;
      clear(watch);
      const closed = () => {
        if (watches.get(api) !== watch) return;
        if (quiet) watches.delete(api);
        else {
          watch.wait = { ...watch.wait, stopping: false, error: commandFailure(watch.wait.kind, null, '') };
          watch.stopped = false;
          watch.cancel = undefined;
        }
        notify();
      };
      if (!watch.launch) return closed();
      watch.cancel = closeSetupTerminal(api, watch.wait, watch.launch, closed, (e) => {
        watch.wait = {
          ...watch.wait,
          stopping: false,
          error: `Could not stop the terminal. ${e.message}`,
        };
        notify();
      });
      return watch.cancel();
    },
  };
}

export function useSetupCommand() {
  const { api } = useApp();
  return useSyncExternalStore(subscribe, () => watches.get(api)?.wait ?? null);
}
