import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BackgroundTasks,
  runsUntilStopped,
  type TasksLeft,
  taskNotes,
} from '../src/modules/agents/claude-native/background.ts';

afterEach(() => vi.useRealTimers());

const HOUR = 60 * 60_000;
const shell = (command: string, id = command) => ({ id, type: 'shell', status: 'running', command });
const stop = (tasks: unknown[], crons: unknown[] = []) => ({
  hook_event_name: 'Stop',
  background_tasks: tasks,
  session_crons: crons,
});
function tasks() {
  const told: TasksLeft[] = [];
  const left = new BackgroundTasks((l) => told.push(l));
  return { left, told };
}

describe('what keeps a chat from being finished (D126)', () => {
  it.each([
    ['a build', [shell('npm run build')]],
    ['tests', [shell('npm test')]],
    ['a CI wait', [{ ...shell('until gh pr checks 1; do sleep 20; done'), type: 'monitor' }]],
    ['a workflow', [{ id: 'w', type: 'workflow', status: 'running', name: 'review' }]],
    ['a command an older version does not name', [{ id: 's', type: 'shell', status: 'running' }]],
  ])('%s does', (_, list) => {
    const { left, told } = tasks();
    left.turnEnded(stop(list));
    expect(told).toEqual([{ background: 1, lingering: 0 }]);
    left.dispose();
  });

  it.each([
    ['a comment watch', { id: 'm', type: 'monitor', status: 'running', description: 'comments' }],
    ['a server', shell('cd app && npm run dev')],
    ['a followed log', { ...shell('tail -f daemon.log | grep error'), type: 'monitor' }],
    ['a type we do not know', { id: 'x', type: 'artifact_watch', status: 'running' }],
  ])('%s does not, but still needs the CLI', (_, task) => {
    const { left, told } = tasks();
    left.turnEnded(stop([task]));
    expect(told).toEqual([{ background: 0, lingering: 1 }]);
  });

  it('a one-time timer does, a repeating schedule does not', () => {
    const { left, told } = tasks();
    left.turnEnded(stop([], [{ id: 'c1', schedule: '5 14 31 12 *', recurring: false, prompt: 'go on' }]));
    left.turnEnded(stop([], [{ id: 'c2', schedule: '0 9 * * *', recurring: true, prompt: 'check' }]));
    expect(told).toEqual([
      { background: 1, lingering: 0 },
      { background: 0, lingering: 1 },
    ]);
  });

  it('leaves out sub-agents and tasks that ended', () => {
    const { left, told } = tasks();
    left.turnEnded(
      stop([{ ...shell('a'), type: 'subagent' }, { ...shell('b'), status: 'completed' }, null, 'x']),
    );
    expect(told).toEqual([]);
  });

  it('a forgotten command stops counting after an hour, also when turns come in between', () => {
    vi.useFakeTimers();
    const { left, told } = tasks();
    left.turnEnded(stop([shell('./odd-server')]));
    vi.advanceTimersByTime(HOUR / 2);
    left.turnEnded(stop([shell('./odd-server'), shell('npm test')]));
    vi.advanceTimersByTime(HOUR / 2);
    expect(told.at(-1)).toEqual({ background: 1, lingering: 1 });
    vi.advanceTimersByTime(HOUR / 2);
    expect(told.at(-1)).toEqual({ background: 0, lingering: 2 });
    left.clear();
    expect(told.at(-1)).toEqual({ background: 0, lingering: 0 });
  });

  it('says nothing after it was put away', () => {
    vi.useFakeTimers();
    const { left, told } = tasks();
    left.turnEnded(stop([shell('npm test')]));
    left.dispose();
    vi.advanceTimersByTime(2 * HOUR);
    expect(told).toHaveLength(1);
  });

  it('knows the prompt of a repeating schedule, also one that Claude lists cut off', () => {
    const { left } = tasks();
    left.turnEnded(
      stop(
        [],
        [
          { id: '1', recurring: true, prompt: 'check the build' },
          { id: '2', recurring: true, prompt: 'a long instruction… [+40 chars]' },
          { id: '3', recurring: false, prompt: 'once' },
        ],
      ),
    );
    expect(left.isScheduled('check the build\n')).toBe(true);
    expect(left.isScheduled('a long instruction that goes on')).toBe(true);
    expect(left.isScheduled('check the build again')).toBe(false);
    expect(left.isScheduled('once')).toBe(false);
  });
});

describe('commands that run until somebody stops them', () => {
  it.each([
    'npm run dev',
    'PORT=3000 npm start',
    'pnpm dev:desktop',
    'npx vite --port 5173',
    'npx next dev',
    'npx expo start --ios',
    'python3 -m http.server 8080',
    'docker compose up',
    'tail -n 20 -f out.log',
    'npx vitest --watch',
  ])('%s', (command) => expect(runsUntilStopped(command)).toBe(true));

  it.each([
    'npm run build',
    'npm test',
    'npm run start-tests',
    'npx vite build',
    'docker compose up -d',
    'gh pr checks 12 --watch',
    'npx vitest run --watch=false',
    'tail -n 50 out.log',
    'node scripts/preview.mjs',
  ])('not %s', (command) => expect(runsUntilStopped(command)).toBe(false));
});

describe('the line of a background task that told its agent something', () => {
  const note = (summary: string, status?: string) =>
    `<task-notification>\n<task-id>t1</task-id>\n${status ? `<status>${status}</status>\n` : ''}<summary>${summary}</summary>\n</task-notification>`;

  it.each([
    [
      'Background command "Build the website" completed (exit code 0)',
      'completed',
      'Build the website · finished',
    ],
    ['Background command "Run tests" failed with exit code 1', 'failed', 'Run tests · failed'],
    ['Background command "Wait for CI" was stopped', 'killed', 'Wait for CI · stopped'],
    ['Agent "Say &quot;hi&quot; &amp; leave" finished', 'completed', 'Say "hi" & leave · finished'],
    ['Agent "Review" is waiting on its own background work', 'completed', 'Review · waiting'],
    ['Monitor event: "CI status"', undefined, 'CI status · update'],
    [
      'Background command "cd /a/b &amp;&amp; npm test" completed (exit code 0)',
      'completed',
      'npm test · finished',
    ],
  ])('%s', (summary, status, text) => {
    expect(taskNotes(note(summary, status))).toEqual([{ text, failed: status === 'failed' }]);
  });

  it('gives each task its own line, and cuts a name that is a whole script', () => {
    const lines = taskNotes(
      `${note('Agent "A" finished', 'completed')}\n${note(`Background command "${'x'.repeat(900)}" completed`, 'completed')}`,
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]?.text).toMatch(/^x{119}… · finished$/);
  });

  it('is absent for a message from another agent, and general without a summary', () => {
    expect(taskNotes(note('Stop hook feedback'))).toEqual([]);
    expect(taskNotes('<task-notification>agent done</task-notification>')).toEqual([]);
    expect(taskNotes('<task-notification><status>completed</status></task-notification>')).toEqual([
      { text: 'A background task finished', failed: false },
    ]);
  });
});
