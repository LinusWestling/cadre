import type { ProviderId, SessionTask, SkillInfo } from '@aieditor/shared';
import { useEffect, useRef } from 'react';
import { PortalPopover } from '../../design/Popover.tsx';
import { useSkills as useRepoSkills } from '../../domains/agents/knowledge/data.ts';
import { skillInsert, TASK_COMMAND, TASK_DETAILS, taskSuggestions } from '../../domains/sessions/slash.ts';
import { taskStatus } from '../../domains/sessions/task.ts';
import { useSettings } from '../../domains/settings/data.ts';
import { useApp } from '../../state/app.tsx';

export { skillInsert, slashMatches, slashQuery } from '../../domains/sessions/slash.ts';

/** The skills list for the open repo, shared by the composer and its menu. */
export function useSkills(active = true): SkillInfo[] {
  const { repo } = useApp();
  const { settings } = useSettings();
  const skills = useRepoSkills(repo?.id, active).skills ?? [];
  if (!active) return [];
  if (settings?.prompts.taskCommand.enabled === false) return skills;
  return [TASK_COMMAND, ...skills.filter((s) => s.name !== 'task' || s.source === 'plugin')];
}

export function slashOptionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}

/** Its header and the full list (agent.css .ag-slash-list). */
const SLASH_MENU_H = 330;

/** Pop-up next to the composer while a `/word` is typed (at the start or after a space): ↑↓ move, ⏎/⇥ insert, esc closes. */
export function SlashMenu({
  anchor,
  id,
  items,
  task,
  provider,
  active,
  onPick,
  onHover,
  onClose,
}: {
  /** The composer. */
  anchor: HTMLElement;
  id: string;
  items: SkillInfo[];
  task?: SessionTask;
  provider: ProviderId;
  active: number;
  onPick: (s: SkillInfo) => void;
  onHover: (i: number) => void;
  onClose: () => void;
}) {
  const suggestions = taskSuggestions(task);
  const list = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the highlighted row changes
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <PortalPopover
      anchor={anchor}
      width={Math.min(560, anchor.offsetWidth)}
      fit={SLASH_MENU_H}
      onClose={onClose}
      className="ag-slash-pop"
      testId="slash-menu"
    >
      <div className="row ag-slash-hd" onMouseDown={(e) => e.preventDefault()}>
        {task && items.includes(TASK_COMMAND) ? (
          <>
            <span className="grow ell b" title={task.title}>
              {task.title}
            </span>
            <span className="t2 sm">{taskStatus(task).progress}</span>
          </>
        ) : (
          <span className="cap grow">Skills</span>
        )}
        <span className="t3 xs">↑↓ · ⏎ or ⇥ insert · esc close</span>
      </div>
      <div
        ref={list}
        id={id}
        className="ag-slash-list"
        role="listbox"
        aria-label="Skills"
        // The scrollbar too: the menu is there only while the text box has the focus.
        onMouseDown={(e) => e.preventDefault()}
      >
        {items.length === 0 && (
          <div className="t3 sm ag-slash-none">
            No skill matches. Skills live in .agents/skills (every agent) or .claude/skills (Claude only).
          </div>
        )}
        {items.map((s, i) => (
          <button
            type="button"
            role="option"
            tabIndex={-1}
            id={slashOptionId(id, i)}
            aria-selected={i === active}
            key={
              s === TASK_DETAILS ? 'task-details' : `${s.scope}:${s.source ?? ''}:${s.plugin ?? ''}:${s.name}`
            }
            className={`it ag-slash-it${i === active ? ' on' : ''}`}
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(s)}
            data-testid="slash-item"
          >
            <span className="mono sm ag-nogrow">
              {s === TASK_DETAILS
                ? suggestions.action
                : s === TASK_COMMAND || provider === 'claude'
                  ? skillInsert(s, provider).trim()
                  : s.name}
            </span>
            <span className="t3 xs ell grow">
              {s === TASK_COMMAND
                ? suggestions.command
                : s === TASK_DETAILS
                  ? suggestions.hint
                  : s.description}
            </span>
            <span className="t3 xs ag-nogrow">
              {s === TASK_DETAILS
                ? ''
                : s === TASK_COMMAND
                  ? 'built in'
                  : s.source === 'plugin'
                    ? s.plugin
                    : s.scope === 'repo'
                      ? 'repo'
                      : ''}
            </span>
          </button>
        ))}
      </div>
    </PortalPopover>
  );
}
