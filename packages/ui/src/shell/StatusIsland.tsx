import { PROVIDERS, type SessionSummary } from '@aieditor/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Dot } from '../design/Dot.tsx';
import { Icon } from '../design/Icon.tsx';
import { PortalPopover } from '../design/Popover.tsx';
import { RollingNumber } from '../design/RollingNumber.tsx';
import { PermissionButtons, usePermissionAnswer } from '../domains/sessions/components/PermissionButtons.tsx';
import { usePermissions, useSessions, useSpawnRequests } from '../domains/sessions/data.ts';
import { cleanLine } from '../domains/sessions/list.ts';
import { isQuestionRequest } from '../domains/sessions/logic.ts';
import { useApp } from '../state/app.tsx';
import { overlays } from '../state/overlays.ts';
import { selectSession } from '../state/reviewLink.ts';
import { type Island, type IslandAsk, islandOf, islandPanelKey, justFinished, workingIds } from './island.ts';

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
  const island = islandOf({ sessions, perms, spawns, finished });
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
    setAnchor(null);
    if (island.state === 'done') clearFinished();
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
        title={island.label}
        aria-label={island.label}
        aria-expanded={anchor !== null}
        aria-haspopup="dialog"
        onClick={(e) => {
          remember(state);
          if (anchor) close();
          else setAnchor(e.currentTarget);
        }}
      >
        <Dot tone={tone} />
        <span className="isl-t">{island.label}</span>
        <span className="isl-n">
          <RollingNumber value={island.count} />
        </span>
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
          className={island.state === 'need' && island.count > 1 ? 'isl-pop ask-stack' : 'isl-pop'}
          testId="status-island-panel"
        >
          <FocusBox of={island.state === 'need' ? (island.asks[0]?.id ?? '') : island.state}>
            <Panel island={island} onClose={close} />
          </FocusBox>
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

function Panel({ island, onClose }: { island: Island; onClose: () => void }) {
  const { setTab } = useApp();
  const open = (id: string) => {
    onClose();
    overlays.closeSettings();
    selectSession(id);
    setTab('agent');
  };
  if (island.state === 'need') {
    // One at a time, the oldest first: a list would move the next request under a second click.
    const first = island.asks[0] as IslandAsk;
    return (
      <>
        <Ask key={first.id} ask={first} onOpen={() => open(first.session.id)} />
        {island.count > 1 && <div className="t3 xs">{island.count - 1} more after this one</div>}
      </>
    );
  }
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

/** Long enough that a double click meant for the last request cannot answer this one. */
const ARM_MS = 600;

function Ask({ ask, onOpen }: { ask: IslandAsk; onOpen: () => void }) {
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
        <Answer perm={perm} armed={armed} />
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

function Answer({ perm, armed }: { perm: Perm; armed: boolean }) {
  const state = usePermissionAnswer(perm, true);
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
      <PermissionButtons req={perm} state={state} locked={!armed} layout="inline" hints={false} />
    </>
  );
}
