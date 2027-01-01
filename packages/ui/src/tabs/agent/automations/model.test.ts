import {
  type Automation,
  type AutomationRun,
  automationInput,
  nextAutomationTime,
  type SessionState,
  type SessionSummary,
} from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { knownTools } from '../../../domains/connectors/tools.ts';
import {
  changeScheduleKind,
  type Draft,
  displayTime,
  draftNextTime,
  draftOf,
  inputOf,
  inVisibleRepos,
  nameFromPrompt,
  newDraft,
  runStatus,
  sameFields,
  stepCell,
  supportedMode,
  typedTime,
  untilTime,
  writePrompt,
} from './model.ts';

const HOUR = 3_600_000;
const base = (): Draft => ({
  ...newDraft({ repoId: 'storefront', provider: 'codex' }),
  name: 'Morning triage',
  prompt: 'Triage the new issues',
});

describe('what the editor saves', () => {
  it('names an automation after the first words of its prompt', () => {
    expect(nameFromPrompt('  Triage new Sentry issues.\nThen label them!  ')).toBe(
      'Triage new Sentry issues',
    );
    expect(nameFromPrompt('Check the deploy, then tell me\nwhat broke')).toBe('Check the deploy, then tell');
    // Not cut off in the middle of a thought.
    expect(nameFromPrompt('Look at new crashes in Sentry since yesterday')).toBe('Look at new crashes');
    expect(nameFromPrompt('The')).toBe('The');
    expect(nameFromPrompt('')).toBe('');
    expect(nameFromPrompt('x'.repeat(150))).toHaveLength(100);
  });

  it('saves an empty name as the prompt’s first words, and never saves its own bookkeeping', () => {
    const draft: Draft = { ...base(), name: '   ', integration: 'sentry', auto: true };
    const saved = inputOf(draft);
    expect(saved.name).toBe('Triage the new issues');
    expect(saved).not.toHaveProperty('auto');
    expect(saved.integration).toBe('sentry');
    expect(inputOf({ ...draft, name: '  Morning triage  ' }).name).toBe('Morning triage');
    // No integration chosen is no integration in the saved automation.
    expect(inputOf({ ...draft, integration: undefined })).not.toHaveProperty('integration');
  });

  it('can be saved again after editing a saved automation', () => {
    const saved = { ...inputOf(base()), id: 'one', revision: 3, nextAt: 1 };
    expect(automationInput.safeParse(inputOf(draftOf(saved))).error).toBeUndefined();
  });

  it('keeps what is typed when it names no integration', () => {
    const typed = writePrompt(base(), 'Tidy the changelog', knownTools([]));
    expect(typed).toEqual({ ...base(), prompt: 'Tidy the changelog' });
    const picked = { ...base(), integration: 'sentry', auto: false };
    expect(writePrompt(picked, 'Tidy it', knownTools([])).prompt).toBe('Tidy it');
  });

  it('picks the integration the prompt names, and leaves a choice made by hand', () => {
    const tools = knownTools([]);
    const empty = newDraft({ repoId: 'storefront', provider: 'codex' });
    const typed = writePrompt(empty, 'Triage Sentry issues', tools);
    expect(typed).toMatchObject({ prompt: 'Triage Sentry issues', integration: 'sentry', auto: true });
    expect(writePrompt(typed, 'Triage the issues', tools).integration).toBeUndefined();
    const byHand: Draft = { ...empty, prompt: 'Triage Sentry issues', integration: 'posthog', auto: false };
    expect(writePrompt(byHand, 'Triage Sentry issues', tools)).toMatchObject({ integration: 'posthog' });
  });

  it('sees no change when only the switch differs', () => {
    const a = base();
    expect(sameFields(a, { ...a, enabled: false })).toBe(true);
    expect(sameFields(a, { ...a, auto: true })).toBe(true);
    expect(sameFields(a, { ...a, prompt: 'Something else' })).toBe(false);
    expect(sameFields(a, { ...a, name: 'Something else' })).toBe(false);
    expect(sameFields(a, { ...a, integration: 'sentry' })).toBe(false);
    expect(sameFields(a, { ...a, schedule: { ...a.schedule, time: '09:00' } })).toBe(false);
    expect(sameFields(a, { ...a, schedule: { ...a.schedule, kind: 'daily' } })).toBe(false);
  });
});

describe('when the next run is', () => {
  const now = new Date(2026, 11, 30, 12).getTime();
  const weekly = newDraft({ repoId: 'storefront', provider: 'codex' }).schedule;
  const interval = changeScheduleKind(weekly, 'interval');

  it('uses the shared clock calculation', () => {
    const monthly = { ...changeScheduleKind(weekly, 'monthly'), day: 28 };
    expect(draftNextTime(weekly, now)).toBe(nextAutomationTime(weekly, now));
    expect(draftNextTime(monthly, now)).toBe(nextAutomationTime(monthly, now));
    expect(draftNextTime(interval, now)).toBe(now + 6 * HOUR);
    expect(changeScheduleKind({ ...monthly, time: '' }, 'interval').time).toBe('08:00');
  });

  it('has none while a field is empty or out of range', () => {
    for (const hours of [0, 721, 2.5, Number.NaN])
      expect(draftNextTime({ ...interval, hours }, now), String(hours)).toBeNull();
    for (const time of ['', '24:00', '8:00', '08:60'])
      expect(draftNextTime({ ...weekly, time }, now), time).toBeNull();
  });

  it('keeps the existing deadline when editing a running interval', () => {
    const saved: Automation = {
      ...inputOf(base()),
      id: 'job',
      revision: 2,
      schedule: interval,
      nextAt: 120000,
    };
    expect(draftNextTime(interval, 60000, saved)).toBe(saved.nextAt);
    expect(draftNextTime({ ...interval, hours: 2 }, 60000, saved)).toBe(7260000);
    expect(draftNextTime(interval, 60000, { ...saved, enabled: false })).toBe(21660000);
  });
});

describe('saying when', () => {
  const now = new Date(2026, 0, 14, 9, 30).getTime();
  const at = (day: number, hour = 8, minute = 0) => new Date(2026, 0, 14 + day, hour, minute).getTime();

  it('names the day the way a person would', () => {
    expect(displayTime(at(0), now)).toBe('Today 08:00');
    expect(displayTime(at(1), now)).toBe('Tomorrow 08:00');
    expect(displayTime(at(-1), now)).toBe('Yesterday 08:00');
    const weekday = new Date(at(2));
    expect(displayTime(at(2), now)).toBe(`${weekday.toLocaleDateString('en', { weekday: 'long' })} 08:00`);
    const far = new Date(at(20));
    expect(displayTime(at(20), now)).toBe(
      `${far.getDate()} ${far.toLocaleDateString('en', { month: 'short' })} 08:00`,
    );
    expect(displayTime(at(0, 21, 5), now)).toBe('Today 21:05');
  });

  it('counts down in the largest unit that still helps', () => {
    expect(untilTime(now, now)).toBe('now');
    expect(untilTime(now + 20_000, now)).toBe('now');
    expect(untilTime(now - 5 * 60_000, now)).toBe('now');
    expect(untilTime(now + 40 * 60_000, now)).toBe('in 40 min');
    expect(untilTime(now + 3 * HOUR, now)).toBe('in 3 h');
    expect(untilTime(now + (3 * 24 + 17) * HOUR, now)).toBe('in 3 d 17 h');
    expect(untilTime(now + (10 * 24 + 5) * HOUR, now)).toBe('in 10 d');
  });
});

describe('what a run is doing', () => {
  const run: AutomationRun = {
    id: 'run',
    automationId: 'job',
    at: 1,
    status: 'started',
    sessionId: 'chat',
  };
  const session = (state: SessionState): SessionSummary => ({
    id: 'chat',
    repoId: 'storefront',
    worktreePath: '/storefront',
    provider: 'codex',
    backend: 'codex-acp',
    title: 'chat',
    state,
    mode: 'ask',
    origin: 'user',
    depth: 0,
    autoDelegate: false,
    createdAt: '2026-01-14T08:00:00.000Z',
    updatedAt: '2026-01-14T08:00:00.000Z',
  });

  it.each([
    ['starting', 'Working', 'think'],
    ['running', 'Working', 'think'],
    ['waiting', 'Needs your approval', 'wait'],
    ['login-needed', 'Needs you to sign in', 'wait'],
    ['paused', 'Waiting for your plan’s limit', 'wait'],
    ['error', 'Stopped by an error', 'failed'],
    ['stopped', 'Stopped', 'rest'],
    ['idle', 'Finished', 'done'],
    ['done', 'Finished', 'done'],
  ] as const)('says a %s session is: %s', (state, label, shape) => {
    expect(runStatus(run, [session(state)])).toMatchObject({ label, shape });
  });

  it('links only the matching session, including after archive and restore', () => {
    const chat = session('done');
    expect(runStatus(run, [{ ...chat, archived: true }])).toMatchObject({
      label: 'Archived',
      sessionId: 'chat',
    });
    expect(runStatus(run, [chat])).toMatchObject({ label: 'Finished', sessionId: 'chat' });
  });

  it('distinguishes a missing session from a run that never started', () => {
    expect(runStatus(run, [])).toEqual({ label: 'Session unavailable', shape: 'rest' });
    expect(runStatus({ ...run, sessionId: undefined }, [])).toEqual({ label: 'Finished', shape: 'done' });
    expect(runStatus({ ...run, status: 'failed' }, [session('running')])).toEqual({
      label: 'Did not start',
      shape: 'failed',
      tone: 'err',
    });
  });

  it('is working from the moment it starts, whatever its session says', () => {
    expect(runStatus({ ...run, status: 'starting' }, [])).toMatchObject({ label: 'Working' });
    expect(runStatus({ ...run, status: 'starting' }, [session('done')])).toMatchObject({ label: 'Working' });
    expect(runStatus(run, [session('idle'), { ...session('running'), id: 'other' }])).toMatchObject({
      label: 'Finished',
    });
  });
});

it('drops a mode the newly picked agent lacks and keeps one it has', () => {
  const info = {
    modes: [
      { mode: 'ask' as const, native: 'default' },
      { mode: 'yolo' as const, native: null },
    ],
  };
  expect(supportedMode('yolo', info)).toBeUndefined();
  expect(supportedMode('ask', info)).toBe('ask');
  expect(supportedMode('yolo', undefined)).toBe('yolo');
});

it('filters a historical run when its repository is hidden or missing', () => {
  const job = inputOf(base());
  const hidden: Automation = { ...job, repoId: 'private', id: 'hidden', revision: 1, nextAt: 1 };
  const shown: Automation = { ...job, id: 'shown', revision: 1, nextAt: 1 };
  expect(inVisibleRepos([shown, hidden], [{ id: 'storefront' }], (item) => item.repoId)).toEqual([shown]);
});

describe('typedTime', () => {
  it.each([
    ['9', '09:00'],
    ['930', '09:30'],
    ['0907', '09:07'],
    ['9:30', '09:30'],
    ['23.59', '23:59'],
  ])('reads %s', (text, time) => expect(typedTime(text)).toBe(time));

  it.each(['', '24', '12:60', '9:3', 'noon'])('refuses %j', (text) => expect(typedTime(text)).toBeNull());
});

describe('stepCell', () => {
  it('moves in rows and stays inside the grid', () => {
    expect(stepCell(0, 'ArrowRight', 6, 36)).toBe(1);
    expect(stepCell(20, 'ArrowDown', 6, 36)).toBe(26);
    expect(stepCell(35, 'ArrowDown', 6, 36)).toBe(35);
    expect(stepCell(0, 'ArrowLeft', 6, 36)).toBe(0);
    expect(stepCell(8, 'End', 6, 36)).toBe(35);
  });

  it('leaves above the first row and ignores other keys', () => {
    expect(stepCell(3, 'ArrowUp', 6, 36)).toBe(-1);
    expect(stepCell(3, 'a', 6, 36)).toBeNull();
  });
});
