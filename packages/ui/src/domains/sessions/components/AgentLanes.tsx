import type { ChatItem, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../../../design/hooks/useNow.ts';
import { Icon } from '../../../design/Icon.tsx';
import { useAgents } from '../../agents/data.ts';
import { isLive } from '../archive.ts';
import { useTranscript } from '../data.ts';
import {
  boardOpen,
  capLanes,
  type LaneBoard,
  type LaneSession,
  type LaneStep,
  laneAxis,
  laneSpan,
  laneSteps,
  lanesTitle,
  laneTicks,
  laneTime,
  laneTone,
  type Span,
  STEP_LABEL,
  type StepKind,
} from '../lanes.ts';
import { agentLabel, lampOf } from '../list.ts';
import './lanes.css';

const MAX_LANES = 8;
/** What the user opened or closed by hand, kept while the app runs: opening a transcript and coming back remounts the chat. */
const openByHand = new Map<string, boolean>();

/** Ask the board to open and show (focus) one agent's lane. */
export interface LaneReveal {
  lane: string;
  /** Changes with every request, so the same lane can be asked for twice. */
  n: number;
}

/**
 * The agents at work for a chat, side by side on one time line (idea: Agent Lanes by Kokonut UI): who does what,
 * who is slow, who waits for the user. It stays between the chat and the message box, so running agents are
 * always in sight: open while something runs, folded into its heading when all is done. A click on a lane opens
 * that agent's transcript.
 */
export function AgentLanes({
  board,
  lead,
  leadEffort,
  leadItems,
  perms,
  reveal,
  onOpen,
  compact = false,
}: {
  /** A persistent agent strip already shows the live sessions. */
  compact?: boolean;
  board: LaneBoard;
  /** Name of the session that started them ("Opus 5.5"). */
  lead: string;
  leadEffort?: string | undefined;
  leadItems: ChatItem[];
  perms: PermissionRequest[];
  reveal?: LaneReveal | undefined;
  onOpen: (sessionId: string) => void;
}) {
  const { lanes } = board;
  const waiting = useMemo(() => new Set(perms.map((p) => p.sessionId)), [perms]);
  const live = lanes.some(({ s }) => isLive(s));
  const [picked, setPicked] = useState(() => openByHand.get(board.id));
  const open = boardOpen(picked, lanes, waiting, compact);
  const setOpen = (v: boolean) => {
    openByHand.set(board.id, v);
    setPicked(v);
  };
  const root = useRef<HTMLDivElement>(null);
  const wanted = reveal && lanes.some(({ s }) => s.id === reveal.lane) ? reveal : undefined;
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request
  useEffect(() => {
    const w = wantedRef.current;
    if (!w) return;
    setOpen(true);
    // After the lanes are drawn: a folded board opens in this very update.
    const frame = requestAnimationFrame(() => {
      root.current?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(w.lane)}"]`)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [wanted?.n]);

  return (
    <div className={`ln-board${open ? ' open' : ''}`} data-testid="agent-lanes" ref={root}>
      <button type="button" className="ln-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'cd' : 'cr'} size="s" />
        <span>{lanesTitle(lanes, waiting)}</span>
      </button>
      {open && (
        <Lanes
          board={board}
          lead={lead}
          leadEffort={leadEffort}
          leadItems={leadItems}
          perms={perms}
          waiting={waiting}
          live={live}
          keep={wanted?.lane}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

interface Hover {
  step: LaneStep;
  who: string;
}

function Lanes({
  board,
  lead,
  leadEffort,
  leadItems,
  perms,
  waiting,
  live,
  keep,
  onOpen,
}: {
  board: LaneBoard;
  lead: string;
  leadEffort?: string | undefined;
  leadItems: ChatItem[];
  perms: PermissionRequest[];
  waiting: ReadonlySet<string>;
  live: boolean;
  keep: string | undefined;
  onOpen: (sessionId: string) => void;
}) {
  const now = useNow(1000, live);
  const { byBackend } = useAgents();
  const [all, setAll] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  /** Where the user dragged the marker (epoch ms); null follows the work. */
  const [mark, setMark] = useState<number | null>(null);
  /* Each lane reads its own transcript and reports how long it ran: the axis needs the longest. */
  const [spans, setSpans] = useState<Readonly<Record<string, Span>>>({});
  const report = (id: string, s: Span) =>
    setSpans((cur) => (cur[id]?.start === s.start && cur[id]?.end === s.end ? cur : { ...cur, [id]: s }));
  const capped = all ? board.lanes : capLanes(board.lanes, MAX_LANES, waiting);
  const shown = board.lanes.filter((l) => capped.includes(l) || l.s.id === keep);
  const axis = laneAxis(
    Date.parse(board.turnAt),
    shown.map(({ s }) => spans[s.id] ?? { start: Date.parse(s.createdAt) }),
    now,
  );
  const len = axis.to - axis.from;
  const pct = (t: number) => Math.min(100, Math.max(0, ((t - axis.from) / len) * 100));
  const until = mark === null ? axis.to : Math.min(Math.max(mark, axis.from), axis.to);
  const leadSteps = useMemo(() => laneSteps(leadItems).filter((x) => x.kind !== 'wait'), [leadItems]);
  const leadIn = leadSteps.filter((x) => x.start < axis.to && (x.end ?? now) > axis.from);
  const geo: Geometry = { pct, until, now, onHover: setHover };

  const track = useRef<HTMLDivElement>(null);
  const dragTo = (x: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r?.width) return;
    const f = Math.min(1, Math.max(0, (x - r.left) / r.width));
    // The right edge is "now": the marker follows the work again.
    setMark(f > 0.985 ? null : axis.from + f * len);
  };
  const keys = (e: KeyboardEvent) => {
    const step = len / 40;
    const to =
      e.key === 'ArrowLeft'
        ? until - step
        : e.key === 'ArrowRight'
          ? until + step
          : e.key === 'Home'
            ? axis.from
            : e.key === 'End'
              ? axis.to
              : null;
    if (to === null) return;
    e.preventDefault();
    setMark(to >= axis.to ? null : Math.max(axis.from, to));
  };

  return (
    <div className="ln-in" style={{ '--ln-n': shown.length } as CSSProperties}>
      <div className="ln-rows">
        <div className="ln-row lead">
          <span className="ln-name">
            <i className="ln-lead" aria-hidden="true" />
            <span className="ln-t">{lead}</span>
          </span>
          <span className="ln-ag">{leadEffort}</span>
          <Track steps={leadIn} who={lead} geo={geo} />
          <span className="ln-len" />
        </div>
        {shown.map((l, i) => (
          <Lane
            key={l.s.id}
            lane={l}
            agent={agentLabel(l.s, byBackend.get(l.s.backend)?.models)}
            index={i}
            perms={perms}
            waiting={waiting.has(l.s.id)}
            geo={geo}
            onSpan={report}
            onOpen={onOpen}
          />
        ))}
        <div className="ln-row axis">
          <span className="ln-name" />
          <span className="ln-ag" />
          <div
            className="ln-axis"
            ref={track}
            role="slider"
            tabIndex={0}
            aria-label="Show the lanes as they were at"
            aria-valuemin={0}
            aria-valuemax={Math.round(len / 1000)}
            aria-valuenow={Math.round((until - axis.from) / 1000)}
            aria-valuetext={mark === null ? (live ? 'now' : 'the end') : laneTime(until - axis.from)}
            onKeyDown={keys}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              dragTo(e.clientX);
            }}
            onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && dragTo(e.clientX)}
            data-testid="lanes-axis"
          >
            {laneTicks(len).map((t) => (
              <span key={t} className="ln-tick" style={{ left: `${(t / len) * 100}%` }}>
                {laneTime(t)}
              </span>
            ))}
            <span className="ln-mark" style={{ left: `${pct(until)}%` }} />
          </div>
          <span className="ln-len">
            {mark !== null && (
              <button type="button" className="bare" onClick={() => setMark(null)}>
                {live ? 'Now' : 'End'}
              </button>
            )}
          </span>
        </div>
      </div>
      <div className="ln-f">
        {hover ? (
          <>
            <span className="t3">
              {hover.step.failed ? `${STEP_LABEL[hover.step.kind]} failed` : STEP_LABEL[hover.step.kind]}
            </span>
            <span className={`ln-what${hover.step.mono ? ' mono' : ''}`}>{hover.step.text}</span>
            <span className="t3">{laneTime((hover.step.end ?? now) - hover.step.start)}</span>
          </>
        ) : (
          <div className="ln-key" aria-hidden="true">
            {(['search', 'read', 'edit', 'run', 'wait'] as StepKind[]).map((k) => (
              <span key={k}>
                <i className={`ln-s ${k}`} />
                {STEP_LABEL[k]}
              </span>
            ))}
          </div>
        )}
        {board.lanes.length > shown.length && (
          <button type="button" className="ln-all acc" onClick={() => setAll(true)}>
            Show all {board.lanes.length}
          </button>
        )}
      </div>
    </div>
  );
}

interface Geometry {
  pct: (t: number) => number;
  /** Nothing after this moment is drawn. */
  until: number;
  now: number;
  onHover: (h: Hover | null) => void;
}

/** One sub-agent: its name, its steps in time and how long it took. The whole row opens its transcript. */
function Lane({
  lane: { s, depth },
  agent,
  index,
  perms,
  waiting,
  geo,
  onSpan,
  onOpen,
}: {
  lane: LaneSession;
  /** The model and effort it runs at: "Opus 5.5 · high". */
  agent: string;
  index: number;
  perms: PermissionRequest[];
  waiting: boolean;
  geo: Geometry;
  onSpan: (id: string, s: Span) => void;
  onOpen: (id: string) => void;
}) {
  const { items } = useTranscript(s.id);
  const span = useMemo(() => laneSpan(s, items), [s, items]);
  const report = useRef(onSpan);
  report.current = onSpan;
  useEffect(() => report.current(s.id, span), [s.id, span]);
  const steps = useMemo(
    () =>
      laneSteps(
        items,
        perms.filter((p) => p.sessionId === s.id),
        isLive(s),
      ),
    [items, perms, s],
  );
  // Claude's own request for a sub-agent is filed under its parent: the awaiting step tells whose it is.
  const tone = laneTone(
    s,
    waiting || (isLive(s) && steps.some((x) => x.kind === 'wait' && x.end === undefined)),
  );
  const state =
    s.state === 'login-needed'
      ? 'login needed'
      : tone === 'need'
        ? 'needs you'
        : tone === 'run'
          ? 'working'
          : s.state === 'paused'
            ? 'paused'
            : tone === 'bad'
              ? 'stopped'
              : 'finished';
  const indent = { '--ln-in': `${Math.min(depth, 3) * 14}px` } as CSSProperties;
  const length = laneTime(Math.max(0, (span.end ?? geo.now) - span.start));
  return (
    <button
      type="button"
      className="ln-row ln-btn"
      data-lane={s.id}
      data-testid="agent-lane"
      data-tone={tone || 'done'}
      aria-label={`${s.title}, ${agent}, ${state}, ${length}. Open its transcript`}
      onClick={() => onOpen(s.id)}
    >
      <span className="ln-name" style={indent}>
        <i className={`sx-dot ${lampOf(tone, tone === '')}`} />
        <span className="ln-t" title={title(s)}>
          {s.title}
        </span>
      </span>
      <span className="ln-ag" style={indent} title={agent} data-testid="lane-agent">
        {agent}
      </span>
      <Track steps={steps} who={s.title} geo={geo} span={span} stem={index + 1} />
      <span className={`ln-len${tone === 'need' ? ' need' : ''}`}>{length}</span>
    </button>
  );
}

const title = (s: SessionSummary) =>
  s.agentType && !['general-purpose', 'Sub-agent'].includes(s.agentType)
    ? `${s.title} · ${s.agentType}`
    : s.title;

function Track({
  steps,
  who,
  geo,
  span,
  stem,
}: {
  steps: LaneStep[];
  who: string;
  geo: Geometry;
  span?: Span;
  /** How many rows up the lead is: the line that shows where this sub-agent was started. */
  stem?: number;
}) {
  const { pct, until, now } = geo;
  const bar = (start: number, end: number) => {
    const left = pct(start);
    return { left: `${left}%`, width: `${Math.max(0, pct(Math.min(end, until)) - left)}%` };
  };
  return (
    <span className="ln-track" aria-hidden="true">
      {span && span.start <= until && (
        <>
          <i className="ln-stem" style={{ left: `${pct(span.start)}%`, '--ln-up': stem } as CSSProperties} />
          <i className="ln-life" style={bar(span.start, span.end ?? now)} />
        </>
      )}
      {steps.map(
        (x) =>
          x.start <= until && (
            <i
              key={x.id}
              className={`ln-s ${x.kind}${x.failed ? ' bad' : ''}`}
              style={bar(x.start, x.end ?? now)}
              onPointerEnter={() => geo.onHover({ step: x, who })}
              onPointerLeave={() => geo.onHover(null)}
            />
          ),
      )}
    </span>
  );
}
