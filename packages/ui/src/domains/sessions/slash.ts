import { PROVIDER_IDS, type ProviderId, type SessionTask, type SkillInfo } from '@aieditor/shared';

export const TASK_COMMAND: SkillInfo = {
  name: 'task',
  description: 'Draft a task from this chat',
  scope: 'repo',
  path: '',
  linkedInto: [...PROVIDER_IDS],
  claude: 'linked',
};

/** Local alternative to sending /task. It is never inserted as an agent skill. */
export const TASK_DETAILS: SkillInfo = { ...TASK_COMMAND, path: 'task-details' };

export function taskSuggestions(task?: SessionTask) {
  return task
    ? { command: 'Update this task from your message', action: 'View task and evidence', hint: 'Details' }
    : {
        command: TASK_COMMAND.description,
        action: 'Write criteria myself',
        hint: 'Start with the chat title',
      };
}

export function withTaskDetails(matches: SkillInfo[], enabled: boolean) {
  return enabled ? matches.flatMap((s) => (s === TASK_COMMAND ? [s, TASK_DETAILS] : [s])) : matches;
}

/** What the composer inserts for a skill: Claude Code calls `/name` (`/plugin:name`); other agents get asked. */
export function skillInsert(s: SkillInfo, provider: ProviderId): string {
  if (s === TASK_COMMAND) return '/task ';
  if (provider === 'claude') return s.source === 'plugin' ? `/${s.plugin}:${s.name} ` : `/${s.name} `;
  return `Use the ${s.name} skill: `;
}

/** Skills this agent can use, filtered by what follows the slash (name first, then description). */
export function slashMatches(skills: SkillInfo[], provider: ProviderId, q: string): SkillInfo[] {
  const mine = skills.filter((s) => s.linkedInto.includes(provider) && !s.name.endsWith('.md'));
  const full = (s: SkillInfo) => (s.source === 'plugin' ? `${s.plugin}:${s.name}` : s.name).toLowerCase();
  const starts = mine.filter((s) => full(s).startsWith(q) || s.name.toLowerCase().startsWith(q));
  const rest = mine.filter(
    (s) => !starts.includes(s) && (full(s).includes(q) || s.description.toLowerCase().includes(q)),
  );
  return [...starts, ...rest];
}

/** The names a token may carry for these skills, lower case (`name`, and `plugin:name` for plugin skills). */
export function skillNames(skills: SkillInfo[], provider: ProviderId): Set<string> {
  const out = new Set<string>();
  for (const s of slashMatches(skills, provider, '')) {
    out.add(s.name.toLowerCase());
    if (s.source === 'plugin' && s.plugin) out.add(`${s.plugin}:${s.name}`.toLowerCase());
  }
  return out;
}

/** A `/word` being typed: where its slash is and what follows it (lower case). */
export interface SlashTrigger {
  start: number;
  query: string;
}

/**
 * The `/word` that ends at the caret, when it starts the box or follows whitespace and the caret is
 * at the end of the word. Null otherwise (paths like `src/app`, or a caret in the middle of a word).
 */
export function slashTrigger(text: string, caret: number = text.length): SlashTrigger | null {
  const m = /(^|\s)\/([\w:.-]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const next = text.charAt(caret);
  if (next && !/\s/.test(next)) return null;
  return { start: m.index + (m[1] ?? '').length, query: (m[2] ?? '').toLowerCase() };
}

/** The `/word` being typed when the box holds only that word (kept for callers that do not track the caret). */
export function slashQuery(text: string): string | null {
  const t = slashTrigger(text);
  return t && t.start === 0 ? t.query : null;
}

/** A text edit plus where the caret goes afterwards. */
export interface TextEdit {
  text: string;
  caret: number;
}

/**
 * The Skills button: puts a `/` at the caret (replacing a selection) and keeps the rest of the text.
 * Adds a space before it after a word and after it before a word, so it starts a `/word` of its own.
 * When the caret already ends a `/word`, nothing changes.
 */
export function insertSlash(text: string, selStart: number, selEnd: number = selStart): TextEdit {
  if (selStart === selEnd && slashTrigger(text, selStart)) return { text, caret: selStart };
  const before = text.slice(0, selStart);
  const after = text.slice(selEnd);
  const pad = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  const head = `${before}${pad}/`;
  return { text: `${head}${tail}${after}`, caret: head.length };
}

/** Replaces the `/word` at `trigger` (up to the caret) with a skill's insert text. */
export function applySkill(text: string, trigger: SlashTrigger, caret: number, insert: string): TextEdit {
  const before = text.slice(0, trigger.start);
  let after = text.slice(caret);
  if (insert.endsWith(' ') && after.startsWith(' ')) after = after.slice(1);
  return { text: `${before}${insert}${after}`, caret: before.length + insert.length };
}

/** A skill reference in a message, shown as a chip: `/name` or `Use the name skill:`. */
export interface SkillToken {
  start: number;
  end: number;
  name: string;
}

const SLASH_TOKEN = /(^|\s)\/([\w.-]+(?::[\w.-]+)?)(?=\s|$)/g;
const ASK_TOKEN = /(^|\s)(Use the ([\w:.-]+) skill:)(?=\s|$)/g;

/**
 * Skill references in `text` whose names are in `known` (from `skillNames`).
 * Without a skill list, only the opening reference is highlighted.
 */
export function skillTokens(text: string, known?: ReadonlySet<string>): SkillToken[] {
  const out: SkillToken[] = [];
  const lead = text.length - text.trimStart().length;
  const keep = (start: number, name: string) => (known ? known.has(name.toLowerCase()) : start === lead);
  for (const m of text.matchAll(SLASH_TOKEN)) {
    const start = (m.index ?? 0) + (m[1] ?? '').length;
    const name = m[2] ?? '';
    if (keep(start, name)) out.push({ start, end: start + 1 + name.length, name });
  }
  for (const m of text.matchAll(ASK_TOKEN)) {
    const start = (m.index ?? 0) + (m[1] ?? '').length;
    const name = m[3] ?? '';
    if (keep(start, name)) out.push({ start, end: start + (m[2] ?? '').length, name });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Text cut into plain runs and skill tokens, in order, for drawing. */
export function splitTokens(text: string, tokens: SkillToken[]): { text: string; token: boolean }[] {
  const out: { text: string; token: boolean }[] = [];
  let at = 0;
  for (const t of tokens) {
    if (t.start < at) continue;
    if (t.start > at) out.push({ text: text.slice(at, t.start), token: false });
    out.push({ text: text.slice(t.start, t.end), token: true });
    at = t.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), token: false });
  return out;
}

/**
 * Backspace with the caret right after a skill token removes the whole token (chip behaviour).
 * Null when the caret is anywhere else, so the key does its normal job.
 */
export function backspaceToken(text: string, caret: number, known: ReadonlySet<string>): TextEdit | null {
  const t = skillTokens(text, known).find((x) => x.end === caret);
  if (!t) return null;
  return { text: text.slice(0, t.start) + text.slice(t.end), caret: t.start };
}
