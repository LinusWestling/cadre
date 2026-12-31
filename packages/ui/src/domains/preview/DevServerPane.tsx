import { type DevServerConfig, type DevServerState, PROVIDERS } from '@aieditor/shared';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAction } from '../../api/action.ts';
import { type RpcState, useRpc } from '../../api/hooks.ts';
import { IconButton, Segmented } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Empty } from '../../design/layout.tsx';
import { useFoldMotion } from '../../design/motion.ts';
import { useApp } from '../../state/app.tsx';
import { DevFrame } from './DevFrame.tsx';
import { devLogKey, useDevLogs } from './devLogs.ts';
import { RunConfigModal } from './RunConfigModal.tsx';
import { devices } from './viewport.ts';
import { type OpenServer, PreviewDock } from './workspace.ts';

function serverTone(status: DevServerState['status'] | undefined) {
  return status === 'running'
    ? 'run'
    : status === 'starting'
      ? 'wait'
      : status === 'crashed'
        ? 'err'
        : 'done';
}

/** pv-dev, pv-dev-stopped, pv-dev-config: run configs, live iframe on the isolated origin, logs. */
export function DevServerPane({
  states,
  sidebar,
  request,
}: {
  request?: OpenServer | undefined;
  sidebar?: HTMLElement | null;
  states: RpcState<DevServerState[]>;
}) {
  const { api, repo } = useApp();
  const repoId = repo?.id ?? '';
  const configs = useRpc('devserver.configs', repo ? { repoId } : null);
  const dock = useContext(PreviewDock);
  const [sel, setSel] = useState<string | null>(request?.configId ?? null);
  const [progress, setProgress] = useState<{ requestId: string; label: string }>();
  const activity = dock?.activity;
  const active = activity?.phase === 'acting' || activity?.phase === 'finding';
  const [takeOver, takingOver] = useAction(async (requestId: string) =>
    api.call('devserver.takeOver', { repoId, requestId }),
  );
  const currentStep = progress && progress.requestId === activity?.requestId ? progress.label : undefined;
  useEffect(() => {
    if (request) setSel(request.configId ?? null);
  }, [request]);
  const [editing, setEditing] = useState(false);
  const [width, setWidth] = useState(0);
  const [frameKey, setFrameKey] = useState(0);

  const list = configs.data ?? [];
  // Save replaces run.json: not before the file has been read (still loading, or broken).
  const editable = !!configs.data;
  // Servers an agent or a terminal started in the repo: listed after the configured ones.
  const found = (states.data ?? []).filter((s) => s.detected);
  const stateOf = (id: string) => states.data?.find((s) => s.configId === id);
  // Nothing picked yet: something that is running beats a stopped configuration.
  const pick =
    (sel &&
    (list.some((c) => c.id === sel) || found.some((s) => s.configId === sel) || request?.configId === sel)
      ? sel
      : null) ??
    list.find((c) => stateOf(c.id)?.status === 'running')?.id ??
    found[0]?.configId ??
    list[0]?.id;
  const foundSel = found.find((s) => s.configId === pick);
  const cfg: DevServerConfig | undefined = foundSel ? undefined : list.find((c) => c.id === pick);
  const state: DevServerState | undefined = foundSel ?? (cfg ? stateOf(cfg.id) : undefined);
  const det = state?.detected;
  const status = state?.status ?? 'stopped';
  const selId = state?.configId ?? cfg?.id;

  // The pane can reopen long after the previous single-use ticket expired. A ticket
  // refresh reads known proxies only. Background polls never navigate a mounted frame.
  const srcKey = `${selId}:${state?.pid}:${det?.instanceId}:${frameKey}`;
  const src = useRef<{ key: string; url: string }>(undefined);
  const [before, setBefore] = useState(states.data);
  const needTicket = !!state?.previewUrl && before === states.data && src.current?.key !== srcKey;
  const tickets = useRpc('devserver.state', needTicket ? { repoId, scope: 'known' } : null);
  const ticket = needTicket
    ? tickets.data?.find(
        (s) => s.configId === selId && s.pid === state?.pid && s.detected?.instanceId === det?.instanceId,
      )?.previewUrl
    : state?.previewUrl;
  if (ticket && src.current?.key !== srcKey) src.current = { key: srcKey, url: ticket };
  const frameSrc = src.current?.key === srcKey ? src.current.url : undefined;
  const choose = (id: string) => {
    setBefore(states.data);
    setSel(id);
  };
  const discovering =
    (!state || status === 'stopped') && ((!configs.data && configs.loading) || states.loading);
  const error = configs.error ?? states.error ?? tickets.error;
  const logKey = devLogKey(state);
  const [doing, setDoing] = useState<{ kind: 'start' | 'stop' | 'restart'; id: string } | null>(null);
  const doingRef = useRef(false);
  const [runAct] = useAction(async (kind: 'start' | 'stop' | 'restart', configId: string) => {
    if (kind !== 'start')
      await api.call('devserver.stop', {
        ...(det?.managed ?? { repoId, configId }),
        ...(det ? { pid: det.pid, instanceId: det.instanceId } : {}),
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

  const running = status === 'running' && state?.previewUrl;
  const dot = serverTone(status);
  const servers: { value: string; label: string; title?: string; testid?: string }[] = [
    ...list.map((c) => ({ value: c.id, label: `${c.name} :${c.port}` })),
    ...found.map((s) => ({
      value: s.configId,
      label: `${serverLabel(s.detected?.command ?? '')} :${s.detected?.port}`,
      title: `${s.detected?.managed ? 'Started in another workspace' : 'Started outside the app'}\n${s.detected?.command}\nin ${s.detected?.cwd}`,
      testid: 'dev-detected',
    })),
  ];

  return (
    <section className="panel grow rel" data-testid="preview-dev" data-status={status}>
      <div className="ph pv-dev-ph">
        {sidebar
          ? createPortal(
              <>
                {servers.map((s) => (
                  <button
                    type="button"
                    className={`frow${selId === s.value ? ' on' : ''}`}
                    key={s.value}
                    title={s.title ?? s.label}
                    aria-pressed={selId === s.value}
                    onClick={() => choose(s.value)}
                    data-testid={s.testid}
                  >
                    <Dot tone={serverTone(stateOf(s.value)?.status)} />
                    <span className="nm">{s.label}</span>
                  </button>
                ))}
                <p className="pv-list-note t3 xs">
                  Servers started in this repository appear here automatically.
                </p>
              </>,
              sidebar,
            )
          : servers.length > 0 && (
              <Segmented value={selId ?? ''} onChange={choose} ariaLabel="Dev server" options={servers} />
            )}
        {sidebar && <b className="ell">{servers.find((s) => s.value === selId)?.label}</b>}
        {det && (
          <>
            <Dot tone="run" />
            <span className="t2 xs ell pv-dev-det" title={det.command}>
              {det.managed ? 'Another workspace' : 'External'}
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
          value={devices.find((d) => d.width === width)?.value ?? 'custom'}
          onChange={(value) => setWidth(devices.find((d) => d.value === value)?.width ?? 0)}
          ariaLabel="Preview width"
          options={devices}
        />
        <IconButton
          icon="gear"
          label="Run configurations"
          size="s"
          ghost
          disabled={!editable}
          onClick={() => setEditing(true)}
          data-testid="dev-config-open"
        />
        {dock?.split && (
          <>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                if (request) dock.open({ ...request, configId: selId }, true);
              }}
            >
              Expand
            </button>
            <IconButton icon="x" size="s" label="Close split preview" ghost onClick={dock.close} />
          </>
        )}
      </div>

      {active && activity && (
        <div className="pv-activity row gap-2 xs" role="status">
          <Dot tone="run" />
          <b>{PROVIDERS[activity.provider].label}</b>
          <span className="grow ell">
            {activity.phase === 'finding'
              ? 'Checking server…'
              : selId && !activity.configs.includes(selId)
                ? 'Select the agent’s server'
                : currentStep || 'Waiting for page…'}
          </span>
          <button
            type="button"
            className="btn sm ghost"
            disabled={takingOver}
            onClick={() => void takeOver(activity.requestId)}
          >
            Take over
          </button>
        </div>
      )}
      {error && (
        <div className="pv-activity row gap-2 xs">
          <Dot tone="warn" />
          <span className="grow">{error.message}</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              states.reload();
              configs.reload();
              tickets.reload();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {running && frameSrc ? (
        <DevFrame
          src={frameSrc}
          key={srcKey}
          onStep={(label) => {
            if (activity) setProgress({ requestId: activity.requestId, label });
          }}
          captured={
            activity?.phase === 'finished' && currentStep === 'Taking screenshot'
              ? activity.requestId
              : undefined
          }
          localUrl={state.localUrl ?? new URL(frameSrc).origin}
          preferred={width}
          onWidth={setWidth}
          reload={() => {
            setBefore(states.data);
            setFrameKey((k) => k + 1);
          }}
        />
      ) : (
        <div className="fill">
          <Empty tone="t2" icon="globe" testId="dev-empty">
            {discovering ? (
              <>
                <div className="pv-progress" aria-hidden="true" />
                <b>Looking for development servers…</b>
              </>
            ) : !state && sel && request?.configId === sel ? (
              <>
                <b>Requested server unavailable</b>
                <button type="button" className="btn sm" onClick={states.reload}>
                  Look again
                </button>
              </>
            ) : det ? (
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
                <button
                  type="button"
                  className="btn pri"
                  disabled={!editable}
                  onClick={() => setEditing(true)}
                >
                  <Icon name="plus" size="s" />
                  Add configuration
                </button>
              </>
            ) : status === 'starting' || status === 'running' ? (
              <>
                <div className="pv-progress" aria-hidden="true" />
                <b>
                  {status === 'running' ? 'Connecting to' : 'Starting'} “{cfg.name}”…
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

      {logKey && (
        <DevServerLogs key={logKey} logKey={logKey} crashed={status === 'crashed'} request={request} />
      )}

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

function DevServerLogs({
  logKey,
  crashed,
  request,
}: {
  logKey: string;
  crashed: boolean;
  request: OpenServer | undefined;
}) {
  const logRef = useRef<HTMLDivElement>(null);
  const [folded, fold] = useState(!crashed && !request?.logs);
  useEffect(() => {
    if (crashed || request?.logs) fold(false);
  }, [crashed, request]);
  const motion = useFoldMotion(folded);
  const { logs, clear } = useDevLogs(logKey);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the tail when logs grow
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [logs, folded]);

  if (!logs) return null;
  return (
    <div ref={motion.node} className="pv-dev-logs">
      <div className="row">
        <button
          type="button"
          className="btn sm ghost"
          aria-expanded={!folded}
          onClick={(e) => {
            motion.prepare(e);
            fold(!folded);
          }}
        >
          <Icon name={folded ? 'cr' : 'cd'} />
          Logs
        </button>
        <span className="sp" />
        <button type="button" className="btn sm ghost" onClick={clear}>
          Clear
        </button>
      </div>
      {!folded && (
        <div className="term" ref={logRef} data-testid="dev-logs">
          {logs}
        </div>
      )}
    </div>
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
