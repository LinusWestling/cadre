import { type ChatItem, type PermissionRequest, PROVIDERS, type SessionSummary } from '@aieditor/shared';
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
import { useTranscript } from '../../domains/sessions/data.ts';
import type { LaneBoard } from '../../domains/sessions/lanes.ts';
import { statusText } from '../../domains/sessions/list.ts';
import { Art, Seed } from './MapArt.tsx';
import { type FeedTarget, MapFeed, type OpenTranscript } from './MapFeed.tsx';
import {
  type Activity,
  activity,
  directBranches,
  excerpt,
  merged,
  moving,
  phase,
  readers,
  type Snapshot,
  summary,
  tint,
  unread,
  visibleRequests,
  words,
} from './mapActivity.ts';
import { useMapMotion, useWires } from './mapMotion.ts';
import './agentMap.css';

export { directBranches };

export function useAgentView(
  lead: SessionSummary,
  sessions: SessionSummary[],
  perms: PermissionRequest[],
  board?: LaneBoard,
) {
  const branches = useMemo(
    () => directBranches(sessions, lead.id, board).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [sessions, lead.id, board],
  );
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
    enter,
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

function Node({
  active,
  s,
  snapshot,
  status,
  selected,
  select,
  request,
  count,
}: {
  s: SessionSummary;
  snapshot: Snapshot | undefined;
  status: ReturnType<typeof activity>;
  active: boolean;
  selected: boolean;
  select: () => void;
  request: PermissionRequest | undefined;
  count: number | undefined;
}) {
  const { visual } = status;
  const tone = moving(visual) ? 'working' : tint(visual);
  const last =
    snapshot?.items.findLast(
      (i) => i.kind === 'hub' && i.direction === 'report' && i.fromSessionId === s.id,
    ) ?? snapshot?.items.findLast((i) => i.kind === 'agent' && !!i.text.trim());
  const tool = status.tool ?? snapshot?.items.findLast((i) => i.kind === 'tool')?.toolCall;
  const message =
    request?.title ??
    s.plan?.step ??
    (last
      ? last.kind === 'hub'
        ? `Report · “${last.text}”`
        : words(last)
      : s.archived
        ? 'Work complete'
        : statusText(s, false).text);
  const evidence = [
    request ? [request.kind, 'permission'].join(' ') : (tool?.title ?? s.recent?.at(-1)?.title),
    s.plan?.total ? `${s.plan.done}/${s.plan.total} steps` : null,
    s.changes?.files ? `${s.changes.files} ${s.changes.files === 1 ? 'file' : 'files'}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      className={`bare am-node ${tone}`}
      data-activity={visual}
      aria-pressed={selected}
      data-agent={s.id}
      onClick={select}
    >
      <span className="row gap-2">
        <Icon name={symbols[visual]} />
        <b className="ell" title={s.title}>
          {s.title}
        </b>
        <Badge count={count} />
        <Tag status={visual} />
      </span>
      <span className="am-message ell" title={message}>
        {message}
      </span>
      <span className="am-evidence row gap-1">
        <Icon name={request ? 'lock' : tool ? 'term' : 'file'} size="s" />
        <span className="ell" title={evidence}>
          {evidence || `${PROVIDERS[s.provider].label} · ${s.toolCount ?? 0} tool calls`}
        </span>
      </span>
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
    const graph = useWires(JSON.stringify(branches.map((s) => s.id)), active ? filter : '');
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
    const nodes = branches.map((s) => {
      const snapshot = snapshots.get(s.id);
      return {
        s,
        snapshot,
        status: activity(state(s), snapshot?.failed ? undefined : snapshot?.items, s.recent),
      };
    });
    const done = branches.filter((s) => state(s) === 'Done').length;
    const tools = agents.reduce((n, s) => n + (s.toolCount ?? 0), 0);
    const latest = snapshots.get(lead.id)?.items.findLast((i) => i.kind === 'agent');
    const update =
      summary(agents, requests) ?? (latest ? words(latest).trim() : statusText(lead, false).text);
    const toggle = (s: SessionSummary) => choose(filter === s.id ? '' : s.id);
    return (
      <div className="am-map" inert={!active}>
        {active && watched.map((s) => <Reader key={s.id} id={s.id} report={report} />)}
        <div className="am-field">
          <div className="am-paper" />
          <div className="am-brief">
            <div className="row gap-2">
              <span className="am-label">
                <Icon name="bolt" size="s" />
                Session update
              </span>
              <span className="am-progress">
                {branches.slice(0, 10).map((s, i) => (
                  <i key={s.id} className={i < done ? 'on' : ''} />
                ))}
              </span>
              <span className="sm t2">
                {done} of {branches.length} done
              </span>
            </div>
            <b className="ell" title={update}>
              {update}
            </b>
          </div>
          <div className="am-viewport">
            <div className="am-graph" ref={graph}>
              <svg className="am-links" aria-hidden="true">
                {nodes.map(({ s, status }) => (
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
                  <span className="sm t2">
                    {PROVIDERS[lead.provider].label} · {state(lead)}
                  </span>
                </span>
              </button>
              <div className="am-stack">
                {nodes.map(({ s, status, snapshot }) => (
                  <Node
                    active={active}
                    key={s.id}
                    s={s}
                    status={status}
                    request={requests.find((r) => r.sessionId === s.id)}
                    snapshot={snapshot}
                    selected={filter === s.id}
                    select={() => toggle(s)}
                    count={unseen.get(s.id)}
                  />
                ))}
              </div>
            </div>
          </div>
          <div className="am-count row gap-2 sm t2">
            <Icon name="hub" size="s" />
            {branches.length} {branches.length === 1 ? 'agent' : 'agents'} · {tools} tool calls
            <span className="sp" />
            {filter ? (
              <button className="bare acc" type="button" onClick={() => choose('')}>
                Show all
              </button>
            ) : (
              <span>Select an agent to follow</span>
            )}
          </div>
        </div>
        <MapFeed
          active={active}
          key={filter}
          agents={agents}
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
  const { active, branches, requests } = view;
  const root = useRef<HTMLDivElement>(null);
  useMapMotion(root, active, !!branches.length);
  return (
    <div className={`fill am-scene ${active ? 'am-on' : ''}`} ref={root}>
      <div className="am-thread col" inert={active}>
        {branches.length > 0 && (
          <div className="am-strip">
            <button className="bare am-brand" type="button" onClick={() => view.enter('')}>
              <Seed />
              {branches.length} {branches.length === 1 ? 'agent' : 'agents'}
            </button>
            {branches.slice(0, 4).map((s) => {
              const status = phase(
                s,
                requests.some((r) => r.sessionId === s.id),
              );
              return (
                <button
                  type="button"
                  key={s.id}
                  className={`btn sm am-chip ${tint(status)}`}
                  title={`${s.title} · ${status}`}
                  onClick={() => view.enter(s.id)}
                >
                  <Icon name="agent" size="s" />
                  <span className="ell">{s.title}</span>
                  <Tag status={status} />
                </button>
              );
            })}
            {branches.length > 4 && (
              <button className="bare t2" type="button" onClick={() => view.enter('')}>
                +{branches.length - 4}
              </button>
            )}
          </div>
        )}
        {children}
      </div>
      {branches.length > 0 && view.visited && <Graph view={view} items={items} extra={extra} open={open} />}
    </div>
  );
}
