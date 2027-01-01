import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { useMemo } from 'react';
import { IconButton } from '../../../design/controls.tsx';
import { Dot, type DotTone } from '../../../design/Dot.tsx';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { Pane } from '../../../design/Pane.tsx';
import type { SessionVisits } from '../../../domains/sessions/attention.ts';
import type { Tree } from '../../../domains/sessions/list.ts';
import { stateDot } from '../../../domains/sessions/logic.ts';
import { sidebarAnchor } from '../../../domains/sessions/subagents.ts';
import { TaskGroupButton, useTaskNavigation } from './TaskNavigation.tsx';
import { useAttentionOrder } from './useAttentionOrder.ts';

function* rowsOf(tree: Tree, sessions = tree.roots): Generator<SessionSummary> {
  for (const s of sessions) {
    yield s;
    yield* rowsOf(tree, tree.kids.get(s.id) ?? []);
  }
}

/** Collapsed icon rail for narrow windows (sh-narrow): dots still show state. */
export function SessionRail({
  sessions,
  visits,
  selected: open,
  perms,
  onSelect,
  onPress,
  onCancelPress,
  automation,
  onNew,
}: {
  sessions: SessionSummary[];
  visits: SessionVisits;
  selected: string | null;
  perms: PermissionRequest[];
  onSelect: (id: string) => void;
  onPress: (id: string) => void;
  onCancelPress: () => void;
  automation: { active: boolean; open: () => void };
  onNew: () => void;
}) {
  // Like the sidebar: an archived sub-agent is shown by the session it ran in.
  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const selected = open && sidebarAnchor(open, byId);
  const { groups, activeTasks, ranks, pointer } = useAttentionOrder(sessions, perms, visits);
  const tasks = useTaskNavigation(groups);
  return (
    <>
      {tasks.pane && (
        <Pane as="aside" className="side sx sx-task-rail">
          {tasks.pane}
        </Pane>
      )}
      <Pane
        as="aside"
        ref={tasks.chats}
        hidden={!!tasks.pane}
        className="irail"
        data-testid="session-rail"
        {...pointer}
      >
        <span className="btn icon ghost" title="Sessions">
          <Icon name="side" />
        </span>
        <button
          type="button"
          className={automation.active ? 'ib on' : 'ib'}
          title="Automations"
          aria-label="Automations"
          aria-pressed={automation.active}
          onClick={automation.open}
        >
          <Icon name="cycle" />
        </button>
        {groups.map(({ g, tree }) => {
          return (
            <div key={g.repoId} className={`sx-rail-group${g.needs > 0 ? ' need' : ''}`}>
              <TaskGroupButton rail group={g} active={activeTasks} open={tasks.open} />
              {[...rowsOf(tree)].map((s) => {
                const rank = ranks.get(s.id)?.rank;
                const status =
                  rank === 0 ? ' · Needs you' : rank === 1 ? ' · Ready' : rank === 2 ? ' · Working' : '';
                const tone =
                  rank === 1
                    ? 'ok'
                    : s.state === 'error'
                      ? 'err'
                      : rank === 0
                        ? 'wait'
                        : rank === 2
                          ? 'run'
                          : (stateDot(s.state) as DotTone);
                return (
                  <button
                    type="button"
                    key={s.id}
                    className={`ib${s.id === selected ? ' on' : ''}`}
                    title={`${g.name} · ${s.title}${status}`}
                    onPointerDown={(e) => {
                      if (s.id !== selected && e.button === 0 && e.isPrimary) onPress(s.id);
                    }}
                    onPointerCancel={onCancelPress}
                    onPointerLeave={onCancelPress}
                    onClick={() => onSelect(s.id)}
                  >
                    <Avatar provider={s.provider} />
                    <Dot tone={tone} />
                  </button>
                );
              })}
            </div>
          );
        })}
        <span className="sp" />
        <IconButton icon="plus" label="New session" ghost onClick={onNew} />
      </Pane>
    </>
  );
}
