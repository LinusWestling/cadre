import { formatTool } from '@aieditor/shared';
import type { HookPayload } from './hooks.ts';

/** What goes on after a turn. `background` holds "finished" back, `lingering` only needs the CLI to stay. */
export interface TasksLeft {
  background: number;
  lingering: number;
}

/** Something in the background may keep a chat from being finished this long: a forgotten command is no work. */
export const WORK_LIMIT_MS = 60 * 60_000;

/** Task types that end by themselves and then bring the chat back. A type we do not know holds nothing back. */
const WORK_TYPES = new Set(['shell', 'monitor', 'workflow', 'teammate', 'cloud session', 'MCP task']);

/** Commands that run until somebody stops them: servers, watchers and followed logs. */
const ENDLESS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview|watch)(?![\w-])/,
  /(?:^|[\s;&|(/])(?:vite|nodemon|http-server|live-server|serve)(?=\s*(?:$|[;&|)]|\s-|\s\.?\/|\s\d))/,
  /\b(?:next|astro|nuxt|wrangler|vinext|remix|cf)\s+(?:dev|start|preview)\b/,
  /\bexpo\s+start\b/,
  /\bhttp\.server\b|\bmanage\.py\s+runserver\b|\bflask\s+run\b|\brails\s+s(?:erver)?\b|\buvicorn\b|\bphp\s+-S\b/,
  /\bdocker[ -]compose\b(?=.*\sup\b)(?!.*\s(?:-d|--detach)\b)/,
  /\btail\s+(?:\S+\s+)*?(?:-[a-zA-Z0-9]*[fF]\b|--follow\b)/,
  // `gh pr checks --watch` ends with the checks.
  /(?:^|[;&|\n])(?!\s*gh\s)[^;&|\n]*\s--watch(?:All)?(?=\s|$)|\bcargo\s+watch\b/,
];

export const runsUntilStopped = (command: string): boolean => ENDLESS.some((re) => re.test(command));

interface Task {
  id?: unknown;
  type?: unknown;
  status?: unknown;
  command?: unknown;
}
interface Schedule {
  recurring?: unknown;
  prompt?: unknown;
}

const records = <T>(v: unknown): T[] =>
  Array.isArray(v) ? v.filter((x): x is T => typeof x === 'object' && x !== null) : [];

/**
 * What a CLI still has going after its turn, from the Stop hook. A chat is finished when nothing is left that ends
 * by itself and brings it back: builds, tests, waits for CI and one-time timers hold it back; servers, watches that
 * only listen and repeating schedules do not (D126). Sub-agents are left out: they are sessions of their own.
 */
export class BackgroundTasks {
  readonly #report: (left: TasksLeft, types: string[]) => void;
  readonly #limitMs: number;
  /** When each task was first seen after a turn: it does not count from the start again with every turn. */
  #since = new Map<string, number>();
  #work: string[] = [];
  #others = 0;
  /** For the log: never what a task is about. */
  #types: string[] = [];
  #timers = 0;
  #repeating: string[] = [];
  #told: TasksLeft = { background: 0, lingering: 0 };
  #timeout: NodeJS.Timeout | undefined;

  constructor(report: (left: TasksLeft, types: string[]) => void, limitMs = WORK_LIMIT_MS) {
    this.#report = report;
    this.#limitMs = limitMs;
  }

  /** A turn ended. Versions that list nothing leave nothing. */
  turnEnded(p: HookPayload): void {
    const tasks = records<Task>(p.background_tasks).filter(
      (t) => t.status === 'running' && t.type !== 'subagent',
    );
    const crons = records<Schedule>(p.session_crons);
    this.#types = [...tasks.map((t) => String(t.type)), ...crons.map(() => 'schedule')];
    const before = this.#since;
    this.#since = new Map();
    this.#work = [];
    this.#others = 0;
    tasks.forEach((t, i) => {
      const command = typeof t.command === 'string' ? t.command : undefined;
      const works =
        WORK_TYPES.has(String(t.type)) &&
        // A monitor without a command waits for events from elsewhere: comments, a socket, an MCP server.
        !(t.type === 'monitor' && !command) &&
        !(command && runsUntilStopped(command));
      if (!works) {
        this.#others += 1;
        return;
      }
      const id = typeof t.id === 'string' ? t.id : `${String(t.type)} ${i}`;
      this.#since.set(id, before.get(id) ?? Date.now());
      this.#work.push(id);
    });
    this.#timers = crons.filter((c) => c.recurring === false).length;
    const repeating = crons.filter((c) => c.recurring !== false);
    this.#others += repeating.length;
    this.#repeating = repeating.map((c) => (typeof c.prompt === 'string' ? c.prompt : '')).filter(Boolean);
    this.#tell();
  }

  /** The CLI started again or is gone, and its tasks with it. */
  clear(): void {
    this.#since.clear();
    this.#types = [];
    this.#work = [];
    this.#others = 0;
    this.#timers = 0;
    this.#repeating = [];
    this.#tell();
  }

  dispose(): void {
    clearTimeout(this.#timeout);
  }

  /** Did a repeating schedule send this prompt? Claude lists a long one cut off, with a note about the rest. */
  isScheduled(prompt: string): boolean {
    const got = prompt.trim();
    return this.#repeating.some((p) => {
      const cut = p.search(/…? ?\[\+\d+ chars\]\s*$/);
      return cut < 0 ? got === p.trim() : got.startsWith(p.slice(0, cut).trim());
    });
  }

  #tell(): void {
    clearTimeout(this.#timeout);
    const now = Date.now();
    const ends = this.#work
      .map((id) => (this.#since.get(id) ?? now) + this.#limitMs)
      .filter((at) => at > now);
    const left = {
      background: ends.length + this.#timers,
      lingering: this.#others + this.#work.length - ends.length,
    };
    if (ends.length) {
      this.#timeout = setTimeout(() => this.#tell(), Math.min(...ends) - now);
      this.#timeout.unref();
    }
    if (left.background === this.#told.background && left.lingering === this.#told.lingering) return;
    this.#told = left;
    this.#report(left, this.#types);
  }
}

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&amp;': '&' };
const NAME_MAX = 120;

export interface TaskNote {
  text: string;
  failed: boolean;
}

/**
 * One line per task a `<task-notification>` prompt tells about: its name and what became of it. Empty when it is no
 * task but a message handed over by our own Stop hook.
 */
export function taskNotes(prompt: string): TaskNote[] {
  const out: TaskNote[] = [];
  for (const [, body = ''] of prompt.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const status = /<status>(\w+)<\/status>/.exec(body)?.[1];
    const summary = /<summary>([\s\S]*?)<\/summary>/
      .exec(body)?.[1]
      ?.replace(/&(?:lt|gt|quot|amp);/g, (e) => ENTITIES[e] ?? e)
      .replace(/\s+/g, ' ')
      .trim();
    if (!status && (!summary || summary === 'Stop hook feedback')) continue;
    const named = /^(?:Background command|Agent|Monitor(?: event:)?) "(.+)"(.*)$/.exec(summary ?? '');
    if (!named) {
      out.push({ text: clip(summary || 'A background task finished'), failed: status === 'failed' });
      continue;
    }
    const [, name = '', rest = ''] = named;
    const how = /own background work/.test(rest)
      ? 'waiting'
      : !status
        ? 'update'
        : status === 'completed'
          ? 'finished'
          : status === 'failed'
            ? 'failed'
            : 'stopped';
    // Without a description the name is the command itself.
    const title = /^cd\s/.test(name) ? formatTool('execute', name).text : name;
    out.push({ text: `${clip(title)} · ${how}`, failed: status === 'failed' });
  }
  return out;
}

const clip = (s: string) => (s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1).trimEnd()}…` : s);
