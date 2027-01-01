import {
  type AgentBackendInfo,
  type ApprovalMode,
  type Automation,
  type AutomationInput,
  type AutomationRun,
  modelLabel,
  nextAutomationTime,
  PROVIDERS,
  type RecentRepo,
  type SessionSummary,
} from '@aieditor/shared';
import type { DotTone } from '../../../design/index.ts';
import type { OrbShape } from '../../../design/orb.ts';
import { noticeTool, type Tool, type ToolPick } from '../../../domains/connectors/tools.ts';

type Schedule = AutomationInput['schedule'];
const HOUR = 3_600_000;

/** What the prompt box edits. The integration also remembers whether the text picked it. */
export type Draft = Omit<AutomationInput, 'integration'> & ToolPick;

/** The text to edit, of a saved automation or of one that is yet to be created. */
export function draftOf(saved: AutomationInput | Automation): Draft {
  // What the daemon keeps about it is not the user's to edit, and it refuses to get it back.
  const { integration, id: _id, revision: _revision, nextAt: _nextAt, ...input } = saved as Automation;
  return { ...input, integration, auto: false };
}

export function inputOf({ integration, auto: _auto, ...input }: Draft): AutomationInput {
  return {
    ...input,
    name: input.name.trim() || nameFromPrompt(input.prompt),
    ...(integration ? { integration } : {}),
  };
}

export function newDraft(start: Pick<AutomationInput, 'repoId' | 'provider'> & Partial<AutomationInput>) {
  return draftOf({
    name: '',
    prompt: '',
    enabled: true,
    schedule: { kind: 'weekly', hours: 6, time: '08:00', day: 1 },
    ...start,
  });
}

export function writePrompt(draft: Draft, prompt: string, tools: readonly Tool[]): Draft {
  const { integration, auto } = noticeTool(draft, draft.prompt, prompt, tools);
  return { ...draft, prompt, integration, auto };
}

/** Words a name cannot end on. */
const OPEN_ENDED = new Set(
  'a an the and or of in on at to for from with by since that which my our its all any every is are has have when if then'.split(
    ' ',
  ),
);

/** The first words of the prompt, for an automation created without a name. */
export function nameFromPrompt(prompt: string) {
  const first =
    prompt
      .trim()
      .split(/[\n!?]|\.(?:\s|$)/)
      .find((s) => s.trim()) ?? '';
  const words = first.trim().split(/\s+/).slice(0, 5);
  while (words.length > 1 && OPEN_ENDED.has(words.at(-1)?.toLowerCase() ?? '')) words.pop();
  return words
    .join(' ')
    .replace(/[,;:]$/, '')
    .slice(0, 100);
}

const EDITED = [
  'name',
  'prompt',
  'repoId',
  'provider',
  'backend',
  'model',
  'effort',
  'mode',
  'integration',
] as const;

/** Whether an edit would change anything. The switch is saved on its own. */
export function sameFields(a: AutomationInput | Draft, b: AutomationInput | Draft) {
  return (
    EDITED.every((key) => a[key] === b[key]) &&
    a.schedule.kind === b.schedule.kind &&
    a.schedule.time === b.schedule.time &&
    a.schedule.day === b.schedule.day &&
    a.schedule.hours === b.schedule.hours
  );
}

export function agentLabel(job: Pick<AutomationInput, 'provider' | 'model' | 'effort'>) {
  return [PROVIDERS[job.provider].label, job.model && modelLabel(job.model, undefined), job.effort]
    .filter(Boolean)
    .join(' · ');
}

export function currentRepoId(
  repos: readonly Pick<RecentRepo, 'id'>[],
  ...preferred: (string | undefined)[]
) {
  return preferred.find((id) => repos.some((repo) => repo.id === id)) ?? repos[0]?.id ?? '';
}

export function inVisibleRepos<T>(
  items: readonly T[],
  repos: readonly Pick<RecentRepo, 'id'>[],
  idOf: (item: T) => string,
) {
  const ids = new Set(repos.map((repo) => repo.id));
  return items.filter((item) => ids.has(idOf(item)));
}

/** A mode the newly picked agent lacks falls back to the default instead of failing every run. */
export function supportedMode(
  mode: ApprovalMode | undefined,
  info: Pick<AgentBackendInfo, 'modes'> | undefined,
) {
  return info?.modes.find((row) => row.mode === mode)?.native === null ? undefined : mode;
}

export function changeScheduleKind(schedule: Schedule, kind: Schedule['kind']): Schedule {
  if (schedule.kind === kind) return schedule;
  return {
    kind,
    day: 1,
    hours: Math.min(720, Math.max(1, schedule.hours)),
    time: schedule.time || '08:00',
  };
}

/** What was typed as a time: 9, 930, 9:30 and 09.30 all read. `null` until it is one. */
export function typedTime(text: string): string | null {
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?$/.exec(text.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return null;
  return `${two(Number(m[1]))}:${m[2] ?? '00'}`;
}

/** Where a key goes in a grid of cells: -1 above the first row, `null` when the key is not for the grid. */
export function stepCell(from: number, key: string, columns: number, count: number): number | null {
  const last = count - 1;
  if (key === 'ArrowRight') return Math.min(last, from + 1);
  if (key === 'ArrowLeft') return Math.max(0, from - 1);
  if (key === 'ArrowDown') return from + columns > last ? from : from + columns;
  if (key === 'ArrowUp') return from < columns ? -1 : from - columns;
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  return null;
}

/** `null` while a field is empty or out of range. */
export function draftNextTime(schedule: Schedule, now: number, existing?: Automation) {
  if (schedule.kind === 'interval') {
    if (!Number.isInteger(schedule.hours) || schedule.hours < 1 || schedule.hours > 720) return null;
  } else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) {
    return null;
  }
  return nextAutomationTime(schedule, now, existing);
}

const two = (n: number) => String(n).padStart(2, '0');
export function clock(at: number) {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** `Today 08:00`, `Monday 08:00`, `14 Jan 08:00`. */
export function displayTime(at: number, now: number) {
  const date = new Date(at);
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  // Rounded: a day is 23 or 25 hours when the clocks change.
  const days = Math.round((midnight(at) - midnight(now)) / (24 * HOUR));
  const day =
    days === 0
      ? 'Today'
      : days === 1
        ? 'Tomorrow'
        : days === -1
          ? 'Yesterday'
          : days > 1 && days < 7
            ? date.toLocaleDateString('en', { weekday: 'long' })
            : `${date.getDate()} ${date.toLocaleDateString('en', { month: 'short' })}`;
  return `${day} ${clock(at)}`;
}

/** `in 3 d 17 h`, `in 40 min`. */
export function untilTime(at: number, now: number) {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours} h`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `in ${days} d${rest && days < 7 ? ` ${rest} h` : ''}`;
}

export interface RunStatus {
  sessionId?: string;
  label: string;
  shape: OrbShape;
  tone?: Extract<DotTone, 'run' | 'warn' | 'err'>;
}

// Session and run snapshots can arrive separately. Only link to a chat we can open.
export function runStatus(run: AutomationRun, sessions: readonly SessionSummary[]): RunStatus {
  if (run.status === 'failed') return { label: 'Did not start', shape: 'failed', tone: 'err' };
  if (run.status === 'starting') return { label: 'Working', shape: 'think', tone: 'run' };
  if (!run.sessionId) return { label: 'Finished', shape: 'done' };
  const chat = sessions.find((s) => s.id === run.sessionId);
  if (!chat) return { label: 'Session unavailable', shape: 'rest' };
  return { sessionId: chat.id, ...sessionStatus(chat) };
}

function sessionStatus({ state, archived }: SessionSummary): RunStatus {
  if (archived) return { label: 'Archived', shape: 'rest' };
  if (state === 'starting' || state === 'running') return { label: 'Working', shape: 'think', tone: 'run' };
  if (state === 'waiting') return { label: 'Needs your approval', shape: 'wait', tone: 'warn' };
  if (state === 'login-needed') return { label: 'Needs you to sign in', shape: 'wait', tone: 'warn' };
  if (state === 'paused') return { label: 'Waiting for your plan’s limit', shape: 'wait', tone: 'warn' };
  if (state === 'error') return { label: 'Stopped by an error', shape: 'failed', tone: 'err' };
  if (state === 'stopped') return { label: 'Stopped', shape: 'rest' };
  return { label: 'Finished', shape: 'done' };
}
