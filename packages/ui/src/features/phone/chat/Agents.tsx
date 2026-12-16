import type { PermissionRequest } from '@aieditor/shared';
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../../../design/hooks/useNow.ts';
import { Icon } from '../../../design/Icon.tsx';
import { useAgents } from '../../../domains/agents/data.ts';
import { isLive } from '../../../domains/sessions/archive.ts';
import { useTranscript } from '../../../domains/sessions/data.ts';
import {
  boardOpen,
  capLanes,
  type LaneBoard,
  type LaneSession,
  laneAxis,
  laneSpan,
  laneSteps,
  lanesTitle,
  laneTime,
  laneTone,
  type Span,
  unfinishedFirst,
} from '../../../domains/sessions/lanes.ts';
import { agentLabel, statusText } from '../../../domains/sessions/list.ts';
import { lastWords } from '../logic.ts';

const MAX = 4;

/**
 * The agents at work for this chat, one under the other on a shared time line: the desktop's lanes without what
 * needs a pointer. Stays over the message box; folded into its heading when all is done, and while a request
 * needs the room (`tight`). A tap opens an agent's own chat.
 */
export function Agents({
  board,
  perms,
  tight,
  onOpen,
}: {
  board: LaneBoard;
  perms: PermissionRequest[];
  tight: boolean;
  onOpen: (sessionId: string) => void;
}) {
  const { lanes } = board;
  const live = lanes.some(({ s }) => isLive(s));
  const waiting = useMemo(() => new Set(perms.map((p) => p.sessionId)), [perms]);
  const [picked, setPicked] = useState<boolean | null>(null);
  const open = boardOpen(picked, lanes, waiting, tight);
  const [all, setAll] = useState(false);
  const now = useNow(1000, live);
  const { byBackend } = useAgents();
  const [spans, setSpans] = useState<Readonly<Record<string, Span>>>({});
  const report = (id: string, s: Span) =>
    setSpans((cur) => (cur[id]?.start === s.start && cur[id]?.end === s.end ? cur : { ...cur, [id]: s }));
  const shown = unfinishedFirst(all ? lanes : capLanes(lanes, MAX, waiting), waiting);
  const starts = shown.map(({ s }) => spans[s.id] ?? { start: Date.parse(s.createdAt) });
  // Without the lead's own row the line starts with the first agent.
  const axis = laneAxis(Math.min(...starts.map((s) => s.start)), starts, now);
  return (
    <section className="pagents" data-testid="ph-agent-lanes">
      <button type="button" className="pagents-h" aria-expanded={open} onClick={() => setPicked(!open)}>
        <b>{lanesTitle(lanes, waiting)}</b>
        <Icon name={open ? 'cu' : 'cd'} size="s" />
      </button>
      {open && (
        <div className="pagents-l">
          {shown.map((l) => (
            <Agent
              key={l.s.id}
              lane={l}
              agent={agentLabel(l.s, byBackend.get(l.s.backend)?.models)}
              perms={perms}
              waiting={waiting.has(l.s.id)}
              axis={axis}
              now={now}
              onSpan={report}
              onOpen={onOpen}
            />
          ))}
          {lanes.length > shown.length && (
            <button type="button" className="pagents-all" onClick={() => setAll(true)}>
              Show all {lanes.length}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function Agent({
  lane: { s, depth },
  agent,
  perms,
  waiting,
  axis,
  now,
  onSpan,
  onOpen,
}: {
  lane: LaneSession;
  /** The model and effort it runs at: "Opus 5.5 · high". */
  agent: string;
  perms: PermissionRequest[];
  waiting: boolean;
  axis: { from: number; to: number };
  now: number;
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
  const tone = laneTone(
    s,
    waiting || (isLive(s) && steps.some((x) => x.kind === 'wait' && x.end === undefined)),
  );
  const step = steps.at(-1);
  const what =
    tone === 'need'
      ? 'Needs you'
      : tone === 'run'
        ? (step?.text ?? statusText(s, false).text)
        : tone === 'bad'
          ? statusText({ ...s, archived: false }, false).text
          : lastWords(items)
            ? `Finished: ${lastWords(items)}`
            : 'Finished';
  const bar = (start: number, end: number): CSSProperties => {
    const pct = (t: number) => Math.min(100, Math.max(0, ((t - axis.from) / (axis.to - axis.from)) * 100));
    return { left: `${pct(start)}%`, width: `${Math.max(0, pct(end) - pct(start))}%` };
  };
  return (
    <button
      type="button"
      className="pagent"
      style={depth ? { paddingLeft: Math.min(depth, 3) * 14 } : undefined}
      onClick={() => onOpen(s.id)}
      data-testid="ph-agent"
    >
      <span className="pagent-t">
        <span
          className={`dot ${tone === 'need' ? 'wait' : tone === 'run' ? 'run' : tone === 'bad' ? 'err' : 'done'}`}
          aria-hidden="true"
        />
        <b className="ell">{s.title}</b>
        <span>{laneTime(Math.max(0, (span.end ?? now) - span.start))}</span>
      </span>
      <span className="pagent-line" aria-hidden="true">
        <i className="life" style={bar(span.start, span.end ?? now)} />
        {steps.map((x) => (
          <i key={x.id} className={x.kind} style={bar(x.start, x.end ?? now)} />
        ))}
      </span>
      <span className="pagent-b">
        <span className={`pagent-w ell${tone === 'need' ? ' need' : ''}`}>{what}</span>
        <span className="pagent-m">{agent}</span>
      </span>
    </button>
  );
}
