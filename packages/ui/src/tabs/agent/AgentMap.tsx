import type { AgentBackendInfo, ChatItem, PermissionRequest, SessionSummary } from '@aieditor/shared';
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import type { Agents } from '../../domains/agents/data.ts';
import { effortName } from '../../domains/agents/effort.ts';
import { useTranscript } from '../../domains/sessions/data.ts';
import { agentParts } from '../../domains/sessions/list.ts';
import { Art } from './MapArt.tsx';
import { type FeedTarget, MapFeed, type OpenTranscript } from './MapFeed.tsx';
import {
  type Activity,
  activity,
  branchMessage,
  excerpt,
  mapFamily,
  mapTitles,
  merged,
  moving,
  phase,
  readers,
  type Snapshot,
  summary,
  tint,
  unread,
  visibleRequests,
} from './mapActivity.ts';
import { useMapMotion, useWires } from './mapMotion.ts';
import './agentMap.css';

export { directBranches } from './mapActivity.ts';

export function useAgentView(
  lead: SessionSummary,
  sessions: SessionSummary[],
  perms: PermissionRequest[],
  byBackend?: Agents['byBackend'],
) {
  const { groups, branches } = useMemo(() => mapFamily(sessions, lead.id), [sessions, lead.id]);
  const agents = useMemo(() => [lead, ...branches], [lead, branches]);
  const requests = useMemo(
    () => (branches.length ? visibleRequests(agents, perms) : []),
    [agents, branches, perms],
  );
  const [mode, set] = useState<'chat' | 'map'>();
  const [focus, focusOn] = useState('');
  const [attention, show] = useState<FeedTarget>();
  const choose = (id: string) => {
    focusOn(id);
    show(undefined);
  };
  const available = branches.length > 0;
  const active = available && mode === 'map';
  const filter = agents.some((s) => s.id === focus) ? focus : '';
  useEffect(() => {
    if (!available) {
      set(undefined);
      show(undefined);
    }
    if (!available || !filter) focusOn('');
  }, [available, filter]);
  const enter = (id: string) => {
    choose(id);
    set('map');
  };
  const chat = useCallback(() => {
    set('chat');
    show(undefined);
  }, []);
  const controls = available && (
    <>
      <Segmented<'chat' | 'map'>
        ariaLabel="Conversation view"
        size="s"
        className="am-switch"
        value={active ? 'map' : 'chat'}
        options={[
          { value: 'chat', label: 'Chat', icon: 'mail', testid: 'map-chat' },
          { value: 'map', label: 'Agent map', icon: 'hub', testid: 'map-open' },
        ]}
        onChange={(value) => (value === 'chat' ? chat() : set(value))}
      />
      {requests[0] && (
        <button
          type="button"
          className="btn sm am-attention"
          onClick={() => {
            enter(requests[0]?.sessionId ?? '');
            if (requests[0]) show({ kind: 'ask', id: requests[0].id });
          }}
        >
          <Icon name="lock" size="s" />
          {requests.length} {requests.length === 1 ? 'needs' : 'need'} you <Icon name="cr" size="s" />
        </button>
      )}
    </>
  );
  return {
    lead,
    byBackend,
    groups,
    branches,
    agents,
    requests,
    active,
    visited: mode !== undefined,
    filter,
    choose,
    attention,
    locate: (id: string) => {
      enter(lead.id);
      show({ kind: 'item', id });
    },
    sending: (id: string) => {
      choose('');
      show({ kind: 'send', id });
    },
    chat,
    controls,
  };
}

type View = ReturnType<typeof useAgentView>;

function Reader({ id, report }: { id: string; report: (id: string, snapshot: Snapshot) => void }) {
  const { items, loaded, error } = useTranscript(id);
  useEffect(() => {
    if (loaded || error) report(id, { items: excerpt(items), failed: !!error });
  }, [id, items, loaded, error, report]);
  return null;
}

function Tag({ status }: { status: string }) {
  return (
    <span className="am-tag">
      {status === 'Done' ? <Icon name="check" size="s" /> : <span className="am-dot" />}
      {status}
    </span>
  );
}

function Badge({ count }: { count: number | undefined }) {
  return count ? <span className="am-badge">{count} new</span> : null;
}

const symbols: Record<Activity, string> = {
  Working: 'cloud',
  Reading: 'file',
  Editing: 'edit',
  Running: 'term',
  'Needs you': 'warn',
  'Sign in': 'lock',
  Stopping: 'clock',
  Stopped: 'stop',
  Idle: 'moon',
  Paused: 'clock',
  Failed: 'x',
  Done: 'check',
};

function ModelLine({ session, backend }: { session: SessionSummary; backend: AgentBackendInfo | undefined }) {
  const { model, effort } = agentParts(session, backend?.models);
  const child = session.origin === 'subagent';
  const level = effort ?? (child ? undefined : backend?.defaultEffort);
  const label = level
    ? `${effortName(level)} effort`
    : child
      ? 'Effort unknown'
      : backend && !backend.efforts?.length
        ? 'No effort setting'
        : 'Default effort';
  return (
    <span className="am-model" title={`${model} · ${label}`}>
      <span className="ell">{model}</span>
      <span className="am-effort" data-level={level}>
        {level && (
          <span className="am-bars" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        )}
        {label}
      </span>
    </span>
  );
}

function Node({
  active,
  s,
  snapshot,
  name,
  backend,
  worker,
  working,
  status,
  selected,
  select,
  request,
  count,
}: {
  s: SessionSummary;
  worker: boolean;
  name: string;
  backend: AgentBackendInfo | undefined;
  working: number;
  snapshot: Snapshot | undefined;
  status: ReturnType<typeof activity>;
  active: boolean;
  selected: boolean;
  select: () => void;
  request: PermissionRequest | undefined;
  count: number | undefined;
}) {
  const { visual } = status;
  const message = branchMessage(s, snapshot, working, request);
  const tone = moving(visual) ? 'working' : tint(visual);
  return (
    <button
      type="button"
      className={`bare am-node ${tone}${worker ? ' am-worker' : ''}`}
      data-activity={visual}
      aria-pressed={selected}
      data-agent={s.id}
      data-parent={s.parentId}
      onClick={select}
    >
      <span className="row gap-2">
        {!worker && <Icon name={symbols[visual]} />}
        <b className="ell" title={s.title}>
          {name}
        </b>
        <Badge count={count} />
        <Tag status={visual} />
      </span>
      <ModelLine session={s} backend={backend} />
      {!worker && (
        <span className="am-message ell" title={message}>
          {message}
        </span>
      )}
      <Art active={active} state={visual} branch={s.id} />
    </button>
  );
}

const Graph = memo(
  function Graph({
    view,
    items,
    extra,
    open,
  }: {
    view: View;
    items: ChatItem[];
    extra: ReactNode;
    open: OpenTranscript;
  }) {
    const { agents, branches, filter, choose, requests, active } = view;
    const lead = view.lead;
    const graph = useWires(JSON.stringify(branches.map((s) => [s.id, s.parentId])), active ? filter : '');
    const waiting = useMemo(() => new Set(requests.map((r) => r.sessionId)), [requests]);
    const watched = useMemo(() => readers(branches, filter, waiting), [branches, filter, waiting]);
    const [children, setChildren] = useState(new Map<string, Snapshot>());
    const report = useCallback(
      (id: string, data: Snapshot) => setChildren((old) => new Map(old).set(id, data)),
      [],
    );
    const leadItems = useMemo(() => excerpt(items), [items]);
    const snapshots = useMemo(() => {
      const map = new Map<string, Snapshot>([[lead.id, { items: leadItems, failed: false }]]);
      for (const { id } of watched) {
        const data = children.get(id);
        if (data) map.set(id, data);
      }
      return map;
    }, [lead.id, leadItems, children, watched]);
    const read = useRef(new Map<string, ChatItem>());
    const unseen = new Map<string, number>();
    for (const [id, data] of snapshots)
      if (filter && filter !== id) unseen.set(id, unread(data.items, read.current.get(id)));
    useLayoutEffect(() => {
      if (!active) return;
      for (const [id, data] of snapshots) {
        const last = data.items.at(-1);
        if (last && (!filter || id === filter || !read.current.has(id))) read.current.set(id, last);
      }
      for (const id of read.current.keys()) if (!snapshots.has(id)) read.current.delete(id);
      setChildren((old) =>
        old.size === snapshots.size - 1 ? old : new Map([...old].filter(([id]) => snapshots.has(id))),
      );
    }, [active, snapshots, filter]);
    const events = useMemo(
      () => merged(agents, snapshots, filter, requests),
      [agents, snapshots, filter, requests],
    );
    const state = (s: SessionSummary) => phase(s, waiting.has(s.id));
    const tones = new Map(agents.map((s) => [s.id, s.id === lead.id ? 'lead' : tint(state(s))]));
    const nodes = new Map(
      branches.map((s) => {
        const snapshot = snapshots.get(s.id);
        return [
          s.id,
          {
            s,
            snapshot,
            status: activity(state(s), snapshot?.failed ? undefined : snapshot?.items, s.recent),
          },
        ] as const;
      }),
    );
    const done = branches.filter((s) => state(s) === 'Done').length;
    const tools = agents.reduce((n, s) => n + (s.toolCount ?? 0), 0);
    const titles = useMemo(
      () =>
        mapTitles(
          lead,
          view.groups.map((g) => g.parent),
        ),
      [lead, view.groups],
    );
    const toggle = (s: SessionSummary) => choose(filter === s.id ? '' : s.id);
    const card = (s: SessionSummary, workers: SessionSummary[] = []) => {
      const node = nodes.get(s.id);
      if (!node) return null;
      return (
        <Node
          active={active}
          key={s.id}
          {...node}
          name={titles.name(s)}
          backend={view.byBackend?.get(s.backend)}
          worker={s.parentId !== lead.id}
          working={workers.filter((w) => state(w) === 'Working').length}
          request={requests.find((r) => r.sessionId === s.id)}
          selected={filter === s.id}
          select={() => toggle(s)}
          count={unseen.get(s.id)}
        />
      );
    };
    return (
      <div className="am-map" inert={!active}>
        {active && watched.map((s) => <Reader key={s.id} id={s.id} report={report} />)}
        <div className="am-field">
          <div className="am-paper" />
          <div className="am-brief row">
            <Icon name="hub" />
            <span className="am-label">
              Agent map <span aria-hidden="true">/</span>
            </span>
            <b className="ell" title={lead.title}>
              {titles.heading}
            </b>
            <span className="sp" />
            <span className="am-progress" aria-hidden="true">
              {branches.slice(0, 10).map((s) => (
                <i key={s.id} className={state(s) === 'Done' ? 'on' : ''} />
              ))}
            </span>
            <span className="sm t2" title={summary(agents, requests)}>
              {done} of {branches.length} done
            </span>
          </div>
          <div className="am-viewport">
            <div className="am-graph" ref={graph}>
              <svg className="am-links" aria-hidden="true">
                {[...nodes.values()].map(({ s, status }) => (
                  <g key={s.id} className={tones.get(s.id)} data-activity={status.visual}>
                    <path className="am-wire" pathLength="1" opacity={filter === s.id ? 1 : 0.6} />
                    <path className="am-signal" opacity="0" data-signal={s.id} pathLength="1" />
                  </g>
                ))}
              </svg>
              <button
                type="button"
                className={`bare am-lead ${tint(state(lead))}`}
                data-activity={state(lead)}
                data-agent={lead.id}
                aria-pressed={filter === lead.id}
                onClick={() => toggle(lead)}
              >
                <Art active={active} state={state(lead)} />
                <span className="am-caption">
                  <b>Lead agent</b>
                  <Badge count={unseen.get(lead.id)} />
                  <ModelLine session={lead} backend={view.byBackend?.get(lead.backend)} />
                  <Tag status={state(lead)} />
                </span>
              </button>
              <div className="am-stack">
                {view.groups.map(({ parent, workers }) => (
                  <div className="am-fork" key={parent.id}>
                    {card(parent, workers)}
                    {workers.length > 0 && (
                      <section className="am-workers" aria-label={`Agents of ${parent.title}`}>
                        {workers.map((s) => card(s))}
                      </section>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="am-count row gap-2 sm t2">
            <Icon name="hub" size="s" />
            {branches.length} {branches.length === 1 ? 'sub-agent' : 'sub-agents'} · {tools} tool calls
            <span className="sp" />
            {filter ? (
              <button className="bare acc" type="button" onClick={() => choose('')}>
                Show all
              </button>
            ) : (
              <span>Select an agent to filter activity</span>
            )}
          </div>
        </div>
        <MapFeed
          active={active}
          key={filter}
          agents={agents}
          name={titles.name}
          visual={(id) => nodes.get(id)?.status.visual}
          events={events}
          requests={requests.filter((r) => !filter || r.sessionId === filter)}
          filter={filter}
          choose={choose}
          open={open}
          attention={view.attention}
          tones={tones}
          unseen={unseen}
          extra={extra}
          limited={!filter && branches.length > watched.length}
          failed={[...snapshots.values()].some((s) => s.failed)}
        />
      </div>
    );
  },
  (prev, next) => !prev.view.active && !next.view.active,
);

export function AgentMap({
  view,
  children,
  items,
  extra,
  open,
}: {
  view: View;
  children: ReactNode;
  items: ChatItem[];
  extra: ReactNode;
  open: OpenTranscript;
}) {
  const { active, branches } = view;
  const root = useRef<HTMLDivElement>(null);
  useMapMotion(root, active, !!branches.length);
  return (
    <div className={`fill am-scene ${active ? 'am-on' : ''}`} ref={root}>
      <div className="am-thread col" inert={active}>
        {children}
      </div>
      {branches.length > 0 && view.visited && <Graph view={view} items={items} extra={extra} open={open} />}
    </div>
  );
}
