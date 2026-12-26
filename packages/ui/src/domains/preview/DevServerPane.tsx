import type { DevServerConfig, DevServerState } from '@aieditor/shared';
import { useEffect, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { type RpcState, useEvent, useRpc } from '../../api/hooks.ts';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { useApp } from '../../state/app.tsx';
import { RunConfigModal } from './RunConfigModal.tsx';

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI colour codes from process logs
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/** pv-dev, pv-dev-stopped, pv-dev-config: run configs, live iframe on the isolated origin, logs. */
export function DevServerPane({ states }: { states: RpcState<DevServerState[]> }) {
  const { api, repo } = useApp();
  const repoId = repo?.id ?? '';
  const configs = useRpc('devserver.configs', repo ? { repoId } : null);
  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [logs, setLogs] = useState('');
  const [logFrom, setLogFrom] = useState(0);
  const logRef = useRef<HTMLDivElement>(null);

  const list = configs.data ?? [];
  // Servers an agent or a terminal started in the repo: listed after the configured ones.
  const found = (states.data ?? []).filter((s) => s.detected);
  const stateOf = (id: string) => states.data?.find((s) => s.configId === id);
  // Nothing picked yet: something that is running beats a stopped configuration.
  const pick =
    (sel && (list.some((c) => c.id === sel) || found.some((s) => s.configId === sel)) ? sel : null) ??
    list.find((c) => stateOf(c.id)?.status === 'running')?.id ??
    found[0]?.configId ??
    list[0]?.id;
  const foundSel = found.find((s) => s.configId === pick);
  const cfg: DevServerConfig | undefined = foundSel ? undefined : list.find((c) => c.id === pick);
  const state: DevServerState | undefined = foundSel ?? (cfg ? stateOf(cfg.id) : undefined);
  const det = state?.detected;
  const status = state?.status ?? 'stopped';
  const selId = state?.configId ?? cfg?.id;

  // A reload mints a new ticket URL; the frame keeps the one it opened with until it is reloaded.
  const src = useRef<{ k: string; url: string } | null>(null);
  const srcKey = `${selId}:${state?.pid}:${frameKey}`;
  // The ticket in what the tab already had may have run out: the first page opens with a fresh one.
  const [before] = useState(states.data);
  const fresh = states.data !== before;
  const { reload } = states;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the pane opens
  useEffect(() => {
    if (before) reload();
  }, []);
  if (fresh && state?.previewUrl && src.current?.k !== srcKey)
    src.current = { k: srcKey, url: state.previewUrl };
  const frameSrc = state?.previewUrl ? src.current?.url : undefined;

  useEvent('devserver.log', (l) => {
    if (l.repoId === repoId && l.configId === cfg?.id) setLogs((cur) => (cur + l.chunk).slice(-60_000));
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload logs when the selected config changes
  useEffect(() => {
    setLogFrom(0);
    if (!cfg || !repo) return setLogs('');
    // A previous config's tail landing after the switch must not become this config's log text.
    let live = true;
    api.call('devserver.logs', { repoId, configId: cfg.id, tail: 500 }).then(
      (t) => live && setLogs(t),
      () => live && setLogs(''),
    );
    return () => {
      live = false;
    };
  }, [api, repoId, cfg?.id]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the tail when logs grow
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [logs]);

  const [doing, setDoing] = useState<{ kind: 'start' | 'stop' | 'restart'; id: string } | null>(null);
  const doingRef = useRef(false);
  const [runAct] = useAction(async (kind: 'start' | 'stop' | 'restart', configId: string) => {
    if (kind !== 'start')
      await api.call('devserver.stop', {
        ...(det?.managed ?? { repoId, configId }),
        ...(det ? { pid: det.pid } : {}),
      });
    if (kind !== 'stop') await api.call('devserver.start', { repoId, configId });
  });
  const act = (kind: 'start' | 'stop' | 'restart') => {
    if (!selId || doingRef.current) return;
    doingRef.current = true;
    setDoing({ kind, id: selId });
    void runAct(kind, selId).then(() => {
      doingRef.current = false;
      setDoing(null);
      states.reload();
    });
  };
  const now = doing?.id === selId ? doing?.kind : undefined;
  const [saveConfigs] = useAction(async (next: DevServerConfig[]) => {
    await api.call('devserver.saveConfigs', { repoId, configs: next });
    configs.reload();
    states.reload();
    setEditing(false);
  });

  const visibleLogs = logs.slice(logFrom).replace(ANSI, '');
  const running = status === 'running' && state?.previewUrl;
  const dot =
    status === 'running' ? 'run' : status === 'starting' ? 'wait' : status === 'crashed' ? 'err' : 'done';

  return (
    <section className="panel grow rel" data-testid="preview-dev" data-status={status}>
      <div className="ph pv-dev-ph">
        {list.length + found.length > 0 && (
          <Segmented
            value={selId ?? ''}
            onChange={setSel}
            ariaLabel="Dev server"
            options={[
              ...list.map((c) => ({ value: c.id, label: `${c.name} :${c.port}` })),
              ...found.map((s) => ({
                value: s.configId,
                label: `${serverLabel(s.detected?.command ?? '')} :${s.detected?.port}`,
                title: `${s.detected?.managed ? 'Started in another workspace' : 'Started outside the app'}\n${s.detected?.command}\nin ${s.detected?.cwd}`,
                testid: 'dev-detected',
              })),
            ]}
          />
        )}
        {det && (
          <>
            <Dot tone="run" />
            <span className="t2 xs ell pv-dev-det" title={det.command}>
              running · {det.managed ? 'started in another workspace' : 'started outside the app'}
            </span>
            <button
              type="button"
              className="btn sm ghost"
              title={`Ends process ${det.pid}: ${det.command}`}
              disabled={!!doing}
              aria-busy={now === 'stop'}
              onClick={() => void act('stop')}
            >
              <Icon name="stop" size="s" />
              {now === 'stop' ? 'Stopping…' : 'Stop'}
            </button>
          </>
        )}
        {cfg && (
          <>
            <Dot tone={dot} />
            <span className="t2 xs" data-testid="dev-status">
              {status === 'running'
                ? 'running'
                : status === 'starting'
                  ? 'starting…'
                  : status === 'crashed'
                    ? `crashed${state?.exitCode !== undefined ? ` (exit ${state.exitCode})` : ''}`
                    : 'stopped'}
            </span>
            {(status === 'running' || status === 'starting' || now === 'stop' || now === 'restart') &&
            now !== 'start' ? (
              <>
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={!!doing}
                  aria-busy={now === 'stop'}
                  onClick={() => void act('stop')}
                >
                  <Icon name="stop" size="s" />
                  {now === 'stop' ? 'Stopping…' : 'Stop'}
                </button>
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={!!doing}
                  aria-busy={now === 'restart'}
                  onClick={() => void act('restart')}
                >
                  <Icon name="refresh" size="s" />
                  {now === 'restart' ? 'Restarting…' : 'Restart'}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn sm pri"
                disabled={!!doing}
                aria-busy={now === 'start'}
                onClick={() => void act('start')}
              >
                <Icon name="play" size="s" />
                {now === 'start' ? 'Starting…' : status === 'crashed' ? 'Restart' : 'Start'}
              </button>
            )}
          </>
        )}
        <span className="sp" />
        <Segmented
          value={phone ? 'phone' : 'desktop'}
          onChange={(v) => setPhone(v === 'phone')}
          ariaLabel="Preview width"
          options={[
            { value: 'desktop', label: null, icon: 'monitor', title: 'Desktop width' },
            { value: 'phone', label: null, icon: 'phone', title: 'Phone width' },
          ]}
        />
        <IconButton
          icon="gear"
          label="Run configurations"
          size="s"
          ghost
          onClick={() => setEditing(true)}
          data-testid="dev-config-open"
        />
      </div>

      {running && frameSrc ? (
        <div className="pv-dev-stage">
          <div className={`devframe${phone ? ' pv-phone' : ''}`}>
            <div className="devbar">
              <IconButton
                icon="cl"
                label="Back to start"
                size="s"
                ghost
                onClick={() => setFrameKey((k) => k + 1)}
              />
              <IconButton
                icon="refresh"
                label="Reload"
                size="s"
                ghost
                onClick={() => setFrameKey((k) => k + 1)}
              />
              <div className="in grow pv-dev-url">
                <span className="mono xs t2 ell">
                  {state?.localUrl ?? new URL(state.previewUrl as string).origin}
                </span>
              </div>
            </div>
            <iframe
              key={srcKey}
              title="Dev server preview"
              src={frameSrc}
              sandbox="allow-scripts allow-forms allow-same-origin"
              referrerPolicy="no-referrer"
              data-testid="dev-frame"
              className="pv-dev-frame"
            />
          </div>
        </div>
      ) : (
        <div className="fill">
          <Empty tone="t2" icon="globe" testId="dev-empty">
            {det ? (
              <>
                <b>Opening :{det.port}…</b>
                <span className="mono t3 xs">{det.command}</span>
              </>
            ) : !cfg ? (
              <>
                <b>No dev server running</b>
                <span className="t3 xs">
                  A server an agent starts in this repo (npm run dev and the like) shows up here by itself. Or
                  save its command and port to start it from here.
                </span>
                <button type="button" className="btn pri" onClick={() => setEditing(true)}>
                  <Icon name="plus" size="s" />
                  Add configuration
                </button>
              </>
            ) : status === 'starting' || status === 'running' ? (
              <>
                <b>
                  {status === 'running' ? 'Opening' : 'Starting'} “{cfg.name}”…
                </b>
                <span className="mono t3 xs">
                  {status === 'running' ? `port ${cfg.port}` : `waiting for port ${cfg.port}`}
                </span>
              </>
            ) : (
              <>
                <b>
                  “{cfg.name}” is {status === 'crashed' ? 'not running: it crashed' : 'not running'}
                </b>
                <span className="mono t3 xs">
                  {cfg.command} → port {cfg.port}
                </span>
                <button
                  type="button"
                  className="btn pri"
                  disabled={!!doing}
                  aria-busy={!!now}
                  onClick={() => void act('start')}
                >
                  <Icon name="play" size="s" />
                  {now
                    ? now === 'stop'
                      ? 'Stopping…'
                      : now === 'restart'
                        ? 'Restarting…'
                        : 'Starting…'
                    : status === 'crashed'
                      ? 'Restart'
                      : 'Start'}
                </button>
              </>
            )}
          </Empty>
        </div>
      )}

      <div className="pv-dev-logs">
        <div className="row">
          <span className="cap">Logs</span>
          <span className="sp" />
          <button type="button" className="btn sm ghost" onClick={() => setLogFrom(logs.length)}>
            Clear
          </button>
        </div>
        <div className="term" ref={logRef} data-testid="dev-logs">
          {det ? (
            <i>Its output goes to whoever started it (the agent's or terminal's log), not here.</i>
          ) : (
            visibleLogs || (status === 'stopped' ? <i>No output yet.</i> : null)
          )}
        </div>
      </div>

      {editing && (
        <RunConfigModal
          initial={list}
          canSave={true}
          onClose={() => setEditing(false)}
          onSave={(next) => void saveConfigs(next)}
        />
      )}
    </section>
  );
}

/** `node /repo/node_modules/.bin/vite --port 5173` → `vite`: the program, not the runtime. */
export function serverLabel(command: string): string {
  const words = command.split(/\s+/).filter(Boolean);
  const base = (w: string) => w.split(/[\\/]/).pop() ?? w;
  const runtime = /^(node(js)?|bun|deno|python[0-9.]*|ruby|php|npx|pnpm|yarn|npm|uv|uvx)$/;
  for (const w of words) {
    if (w.startsWith('-')) continue;
    const b = base(w);
    if (!runtime.test(b)) return b.replace(/\.(c|m)?js$/, '');
  }
  return base(words[0] ?? 'server');
}
