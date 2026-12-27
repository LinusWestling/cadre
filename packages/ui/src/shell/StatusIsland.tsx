import { PROVIDERS, type SessionSummary } from '@aieditor/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Dot } from '../design/Dot.tsx';
import { Icon } from '../design/Icon.tsx';
import { PortalPopover } from '../design/Popover.tsx';
import { RollingNumber } from '../design/RollingNumber.tsx';
import { PermissionButtons, usePermissionAnswer } from '../domains/sessions/components/PermissionButtons.tsx';
import { usePermissions, useSessions, useSpawnRequests } from '../domains/sessions/data.ts';
import { cleanLine } from '../domains/sessions/list.ts';
import { isQuestionRequest, permissionActions } from '../domains/sessions/logic.ts';
import { useApp } from '../state/app.tsx';
import { overlays } from '../state/overlays.ts';
import { selectSession } from '../state/reviewLink.ts';
import { type Island, type IslandAsk, islandOf, islandPanelKey, justFinished, workingIds } from './island.ts';

type Receipt = { id: string; text: string };

import './statusIsland.css';

/** Sessions that ended their turn while this is mounted, until looked at. */
function useFinished(sessions: SessionSummary[]): [ReadonlySet<string>, () => void] {
  const [finished, setFinished] = useState<ReadonlySet<string>>(() => new Set());
  const before = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const now = justFinished(before.current, sessions);
    before.current = workingIds(sessions);
    if (now.length > 0) setFinished((cur) => new Set([...cur, ...now]));
  }, [sessions]);
  return [finished, () => setFinished(new Set())];
}

/** Long enough that a double click meant for the last request cannot answer this one. */
const ARM_MS = 600;
/** The cards behind the front one: queue depth only, at most two. */
export const stackDepth = (count: number) => Math.min(2, Math.max(0, count - 1));

/**
 * The receipt for an answer the daemon confirmed, or null when it is not for the request on show. A late
 * confirmation for a request that already left the front must never pass for the next one's answer, and an
 * option the request does not offer is no answer at all.
 */
export function confirmedReceipt(
  answered: IslandAsk,
  front: string | undefined,
  optionId: string,
  note = false,
): Receipt | null {
  if (!answered.perm || front !== answered.perm.id) return null;
  const { actions, plan } = permissionActions(answered.perm);
  const action = actions.find((a) => a.optionId === optionId);
  if (!action) return null;
  const word = plan
    ? action.label
    : action.side === 'allow'
      ? 'Allowed'
      : note
        ? 'Denied with a note'
        : 'Denied';
  return { id: answered.id, text: `${word} · ${answered.session.title}` };
}

/**
 * The status island (idea: Kokonut UI): while Code review, Preview or Settings is open, one pill in the top bar
 * says what the agents do and opens to answer a request without leaving the screen. It never opens by itself:
 * a panel with an Allow button must not appear under a moving pointer. Mounted only off the Agent tab, whose
 * sidebar says the same. It shares its room with the update chip (`.top-live`).
 */
export function StatusIsland() {
  const { list: sessions } = useSessions();
  const perms = usePermissions();
  const spawns = useSpawnRequests();
  const [finished, clearFinished] = useFinished(sessions);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const live = islandOf({ sessions, perms, spawns, finished });
  const [leaving, setLeaving] = useState<{ island: Island; receipt: Receipt } | null>(null);
  // The event removing a permission can beat its RPC reply. Pin the answering card through both.
  const [pending, hold] = useState<Island | null>(null);
  const island = leaving?.island ?? pending ?? live;
  const visit = useRef(0);
  const generation = visit.current;
  useEffect(() => {
    if (!leaving) return;
    const folded = setTimeout(() => setAnchor(null), 260);
    const done = setTimeout(() => setLeaving(null), 1250);
    return () => {
      clearTimeout(folded);
      clearTimeout(done);
    };
  }, [leaving]);
  // Answered, or something else to say: an open panel does not turn into another one under the pointer.
  const state = islandPanelKey(island);
  const [opened, remember] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the state changes
  useEffect(() => setAnchor(null), [state]);
  // Closed while the focus was in it: back to the pill. A click elsewhere moves the focus itself.
  useEffect(() => {
    if (!anchor) return;
    return () => {
      if (!document.activeElement || document.activeElement === document.body) anchor.focus();
    };
  }, [anchor]);
  if (!island) return null;
  const close = () => {
    if (leaving) return;
    visit.current++;
    hold(null);
    setAnchor(null);
    if (island.state === 'done') clearFinished();
  };
  const front = island.state === 'need' ? island.asks[0] : undefined;
  const depth = front ? stackDepth(island.count) : 0;
  const answered: OnAnswer = async (request, option, note, response) => {
    if (!front || pending || leaving) return;
    hold(island);
    const ok = await response;
    // The resolution event may have removed the card before its reply. Never close a newer visit.
    if (generation !== visit.current) return;
    hold(null);
    if (!ok) return;
    const receipt = confirmedReceipt(front, request, option, note);
    if (receipt) setLeaving({ island, receipt });
  };
  const tone =
    island.state === 'need' ? 'wait' : island.state === 'run' ? 'run' : island.failed ? 'err' : 'ok';
  return (
    <>
      <button
        type="button"
        className="pill isl desk"
        data-state={island.state}
        data-testid="status-island"
        title={leaving?.receipt.text ?? island.label}
        aria-label={leaving?.receipt.text ?? island.label}
        aria-expanded={anchor !== null && !leaving}
        aria-haspopup="dialog"
        onClick={(e) => {
          if (leaving) return;
          visit.current++;
          remember(state);
          if (anchor) close();
          else setAnchor(e.currentTarget);
        }}
      >
        {leaving ? (
          <span className="row gap-1 ell isl-receipt" data-testid="status-island-receipt" role="status">
            <Icon name="check" size="s" />
            {leaving.receipt.text}
          </span>
        ) : (
          <>
            <Dot tone={tone} />
            <span className="isl-t">{island.label}</span>
            <span className="isl-n">
              <RollingNumber value={island.count} />
            </span>
          </>
        )}
      </button>
      <span className="vh" role="status">
        {island.state === 'need' ? island.label : ''}
      </span>

      {anchor && opened === state && (
        <PortalPopover
          anchor={anchor}
          align="right"
          width={360}
          onClose={close}
          className={front ? 'isl-pop isl-stack' : 'isl-pop'}
          {...(front ? { unfold: leaving ? ('close' as const) : ('open' as const) } : {})}
          testId="status-island-panel"
        >
          {depth > 0 && <div aria-hidden="true" className={depth === 2 ? 'isl-back two' : 'isl-back'} />}
          <div inert={!!leaving}>
            <FocusBox of={front?.id ?? island.state}>
              <Panel island={island} onClose={close} onAnswered={answered} />
              {depth > 0 && <div className="t3 xs mt-2">{island.count - 1} more after this one</div>}
            </FocusBox>
          </div>
        </PortalPopover>
      )}
    </>
  );
}

/** Holds the keyboard focus while the panel is open, also when the request that had it was answered. */
function FocusBox({ of, children }: { of: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another request takes the focus again
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, [of]);
  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-label="Agent status" className="isl-box">
      {children}
    </div>
  );
}

type OnAnswer = (request: string, option: string, note: boolean, response: Promise<boolean>) => void;

function Panel({
  island,
  onClose,
  onAnswered,
}: {
  island: Island;
  onClose: () => void;
  onAnswered: OnAnswer;
}) {
  const { setTab } = useApp();
  const open = (id: string) => {
    onClose();
    overlays.closeSettings();
    selectSession(id);
    setTab('agent');
  };
  const first = island.state === 'need' ? island.asks[0] : undefined;
  if (first) {
    // One at a time, the oldest first: a list would move the next request under a second click.
    return <Ask key={first.id} ask={first} onOpen={() => open(first.session.id)} onAnswered={onAnswered} />;
  }
  if (island.state === 'need') return null;
  return (
    <div className="stack isl-list">
      {island.sessions.map((s) => (
        <button
          type="button"
          key={s.id}
          className="it"
          onClick={() => open(s.id)}
          data-testid="status-island-session"
        >
          <Dot tone={island.state === 'run' ? 'run' : s.state === 'error' ? 'err' : 'ok'} />
          <span className="ell">{s.title}</span>
          <span className="it-hint">
            {s.statusLine ? cleanLine(s.statusLine) : PROVIDERS[s.provider].label}
          </span>
        </button>
      ))}
    </div>
  );
}

function Ask({ ask, onOpen, onAnswered }: { ask: IslandAsk; onOpen: () => void; onAnswered: OnAnswer }) {
  const { labelOf, repos, repo } = useApp();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(t);
  }, []);
  const { session, perm } = ask;
  const home = session.repoId !== repo?.id ? repos.find((r) => r.id === session.repoId) : undefined;
  return (
    <div className="stack gap-2" data-testid="status-island-ask">
      <div>
        <b className="sm">{session.title}</b>
        <div className="t3 xs">
          {[
            ask.subagent ? `Sub-agent “${ask.subagent}”` : PROVIDERS[session.provider].label,
            home && labelOf(home),
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
      {perm && answerable(perm) ? (
        <Answer perm={perm} armed={armed} onAnswered={onAnswered} />
      ) : (
        <div className="t2 sm">
          {ask.spawn
            ? 'Wants to start a new session.'
            : !perm
              ? session.statusLine
                ? cleanLine(session.statusLine)
                : 'Waits for your answer.'
              : isQuestionRequest(perm)
                ? 'Has a question for you.'
                : perm.title}
        </div>
      )}
      <button
        type="button"
        className="btn sm ghost isl-open"
        onClick={onOpen}
        data-testid="status-island-open"
      >
        {perm && answerable(perm) ? 'Open session' : 'Answer in the session'}
        <Icon name="cr" size="s" />
      </button>
    </div>
  );
}

type Perm = NonNullable<IslandAsk['perm']>;
/** Questions, limit changes and plans need what the chat shows around them. */
const answerable = (p: Perm) => !isQuestionRequest(p) && !p.limitRaise && p.detail.tool !== 'switch_mode';

const WHAT: Partial<Record<Perm['kind'], string>> = {
  shell: 'Wants to run a command',
  network: 'Wants to use the network',
  'outside-repo': 'Wants to work outside the repository',
  edit: 'Wants to edit files',
  mcp: 'Wants to use a tool',
};

function Answer({ perm, armed, onAnswered }: { perm: Perm; armed: boolean; onAnswered: OnAnswer }) {
  const state = usePermissionAnswer(perm);
  const what = perm.detail.command ?? perm.detail.url ?? perm.detail.paths?.join('\n') ?? perm.title;
  return (
    <>
      <div className="t2 sm">{WHAT[perm.kind] ?? 'Needs your permission'}</div>
      <div className={`isl-cmd${perm.detail.command ? ' sh' : ''}`}>{what}</div>
      {perm.detail.cwd && (
        <div className="t3 xs ell" title={perm.detail.cwd}>
          In {perm.detail.cwd}
        </div>
      )}
      <PermissionButtons
        req={perm}
        state={{
          ...state,
          answer: (id, note = false) => {
            const response = state.answer(id, note);
            if (id) onAnswered(perm.id, id, note, response);
            return response;
          },
        }}
        locked={!armed}
        layout="inline"
        hints={false}
      />
    </>
  );
}
