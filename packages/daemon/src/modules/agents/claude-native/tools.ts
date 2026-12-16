import path from 'node:path';
import type {
  AskQuestion,
  FileChange,
  PermissionKind,
  PermissionOption,
  PlanEntry,
  QuestionAnswers,
  ToolKind,
} from '@aieditor/shared';
import { HUB_MCP_NAME } from '@aieditor/shared';
import { isWithin } from '../../../core/paths.ts';

/** Map Claude Code hook payloads (tool_name + tool_input) to the app's tool and permission model. */

type Input = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function toolKind(name: string): ToolKind {
  if (name.startsWith(`mcp__${HUB_MCP_NAME}__`)) return 'hub';
  switch (name) {
    case 'Bash':
    case 'BashOutput':
    case 'KillShell':
      return 'execute';
    case 'Read':
    case 'NotebookRead':
      return 'read';
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return 'edit';
    case 'Grep':
    case 'Glob':
    case 'LS':
      return 'search';
    case 'WebFetch':
    case 'WebSearch':
      return 'fetch';
    case 'Task':
    case 'Agent':
      return 'agent';
    default:
      return 'other';
  }
}

/** Claude Code's TodoWrite input (`todos[{content,status,activeForm}]`) as plan entries; undefined for any other tool. */
export function planFromTodos(name: string, input: Input): PlanEntry[] | undefined {
  if (name !== 'TodoWrite' || !Array.isArray(input.todos)) return undefined;
  const out: PlanEntry[] = [];
  for (const t of input.todos as unknown[]) {
    if (!t || typeof t !== 'object') continue;
    const r = t as Input;
    const content = str(r.content)?.trim();
    if (!content) continue;
    const status = r.status === 'completed' || r.status === 'in_progress' ? r.status : 'pending';
    const activeForm = str(r.activeForm)?.trim();
    out.push({ content, status, ...(activeForm ? { activeForm } : {}) });
  }
  return out;
}

export function toolPath(input: Input): string | undefined {
  return str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
}

/** One-line title in Claude's own style: `Bash(npm test)`, `Read(src/a.ts)`. */
/**
 * `Bash(npm test)` (Claude's own idiom: status line, approval question), or with `bare` just the
 * argument for the chat row, whose kind chip (SHELL, READ, EDIT…) already names a built-in tool.
 * MCP and unknown tools keep their name.
 */
export function toolTitle(name: string, input: Input, cwd: string, bare = false): string {
  const rel = (p: string) => (path.isAbsolute(p) && isWithin(cwd, p) ? path.relative(cwd, p) : p);
  const asked = name === 'AskUserQuestion' ? askQuestions(input) : undefined;
  const arg =
    (asked ? asked.map((q) => q.header ?? q.question).join(', ') : undefined) ??
    str(input.command) ??
    str(input.description) ??
    (toolPath(input) ? rel(toolPath(input) as string) : undefined) ??
    str(input.pattern) ??
    str(input.url) ??
    str(input.query) ??
    '';
  const short = name.startsWith('mcp__') ? name.split('__').slice(2).join('__') || name : name;
  // "Read me.md" alone would read as the verb and "me.md" (formatTool): such a file keeps the Name(arg) form.
  const verbLike = arg.toLowerCase().startsWith(`${name.toLowerCase()} `);
  if (bare && arg && !verbLike && !name.startsWith('mcp__') && toolKind(name) !== 'other')
    return oneLine(arg, 120);
  return arg ? `${short}(${oneLine(arg, 120)})` : short;
}

export function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Line counts for Edit / MultiEdit / Write, for the rail's "Changed files" (no revert in native mode). */
export function toolChanges(name: string, input: Input, cwd: string): FileChange[] | undefined {
  const p = toolPath(input);
  if (!p || toolKind(name) !== 'edit') return undefined;
  const lines = (s: unknown) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);
  let additions = 0;
  let deletions = 0;
  if (name === 'Write') additions = lines(input.content);
  else if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    for (const e of input.edits as Input[]) {
      additions += lines(e.new_string);
      deletions += lines(e.old_string);
    }
  } else {
    additions = lines(input.new_string ?? input.new_source);
    deletions = lines(input.old_string);
  }
  const rel = path.isAbsolute(p) && isWithin(cwd, p) ? path.relative(cwd, p) : p;
  return [{ path: rel, additions, deletions, revertible: false }];
}

interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

const isHunk = (h: unknown): h is Hunk => {
  const x = h as Hunk;
  return (
    typeof x === 'object' &&
    x !== null &&
    [x.oldStart, x.oldLines, x.newStart, x.newLines].every((n) => Number.isInteger(n) && n >= 0) &&
    Array.isArray(x.lines) &&
    x.lines.every((l) => typeof l === 'string' && /^[ +\-\\]/.test(l))
  );
};

/**
 * Revertible changes from an edit's PostToolUse `tool_response` (best effort: Claude Code's
 * `structuredPatch` hunks, or `type: 'create'` + `content` for a new file). Anything that does not
 * look exactly like that keeps the counts-only change from PreToolUse.
 */
export function changesFromResponse(
  name: string,
  input: Input,
  response: unknown,
  cwd: string,
): FileChange[] | undefined {
  const r = response as Input | null;
  const p = toolPath(input);
  if (!r || typeof r !== 'object' || !p || toolKind(name) !== 'edit') return undefined;
  if (path.isAbsolute(p) && !isWithin(cwd, p)) return undefined;
  const rel = path.isAbsolute(p) ? path.relative(cwd, p) : p;
  const head = (from: string) => `--- ${from}\n+++ b/${rel}\n`;
  if (r.type === 'create' && typeof r.content === 'string') {
    const body = r.content.endsWith('\n') ? r.content.slice(0, -1) : r.content;
    const lines = r.content === '' ? [] : body.split('\n');
    const patch = `${head('/dev/null')}@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
    return [{ path: rel, additions: lines.length, deletions: 0, patch, revertible: lines.length > 0 }];
  }
  const hunks = r.structuredPatch;
  if (!Array.isArray(hunks) || hunks.length === 0 || !hunks.every(isHunk)) return undefined;
  let additions = 0;
  let deletions = 0;
  let patch = head(`a/${rel}`);
  for (const h of hunks) {
    patch += `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}\n`;
    for (const l of h.lines) {
      if (l.startsWith('+')) additions++;
      else if (l.startsWith('-')) deletions++;
    }
  }
  return [{ path: rel, additions, deletions, patch, revertible: true }];
}

export function permissionKind(name: string, input: Input, cwd: string): PermissionKind {
  const kind = toolKind(name);
  if (kind === 'execute') return 'shell';
  if (kind === 'fetch') return 'network';
  if (kind === 'hub') return name.endsWith('spawn_session') ? 'spawn' : 'mcp';
  if (name.startsWith('mcp__')) return 'mcp';
  const p = toolPath(input);
  if (p && path.isAbsolute(p) && !isWithin(cwd, p)) return 'outside-repo';
  if (kind === 'edit') return 'edit';
  return 'other';
}

export const OPT_ALLOW = 'allow_once';
export const OPT_ALWAYS = 'allow_always';
export const OPT_DENY = 'reject_once';

/**
 * Card options. "Always" is offered only when Claude itself suggested rules, and it is applied
 * to this session only (never written to the user's settings files, D34).
 */
export function permissionOptions(hasSuggestions: boolean): PermissionOption[] {
  const opts: PermissionOption[] = [{ id: OPT_ALLOW, kind: 'allow_once', label: 'Allow once' }];
  if (hasSuggestions) opts.push({ id: OPT_ALWAYS, kind: 'allow_always', label: 'Allow for this session' });
  opts.push({ id: OPT_DENY, kind: 'reject_once', label: 'Deny' });
  return opts;
}

/** The question card's options: submit (with `answers`, permission.answer) or skip them. */
export const QUESTION_OPTIONS: PermissionOption[] = [
  { id: OPT_ALLOW, kind: 'allow_once', label: 'Submit answers' },
  { id: OPT_DENY, kind: 'reject_once', label: 'Skip' },
];

/**
 * AskUserQuestion's `questions` (Claude Code `AskUserQuestionInput`), checked field by field; undefined
 * when the input does not look like that, and the question is left to the terminal.
 */
export function askQuestions(input: Input): AskQuestion[] | undefined {
  if (!Array.isArray(input.questions) || input.questions.length === 0) return undefined;
  const out: AskQuestion[] = [];
  for (const q of input.questions as unknown[]) {
    if (!q || typeof q !== 'object') return undefined;
    const r = q as Input;
    const question = str(r.question);
    if (!question || !Array.isArray(r.options)) return undefined;
    const options: AskQuestion['options'] = [];
    for (const o of r.options as unknown[]) {
      const label = o && typeof o === 'object' ? str((o as Input).label) : undefined;
      if (!label) return undefined;
      const description = str((o as Input).description);
      options.push(description ? { label, description } : { label });
    }
    const header = str(r.header);
    out.push({ question, ...(header ? { header } : {}), options, multiSelect: r.multiSelect === true });
  }
  return out;
}

/** Only answers to the asked questions, as non-empty strings; undefined when none is left. */
export function cleanAnswers(
  questions: AskQuestion[],
  answers: QuestionAnswers,
): QuestionAnswers | undefined {
  const out: QuestionAnswers = {};
  for (const q of questions) {
    const a = answers[q.question];
    if (typeof a === 'string' && a.trim()) out[q.question] = a.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

/** `Color → Blue` lines for the finished tool call, from the answered input or the tool response. */
export function answersText(input: Input, response: unknown): string | undefined {
  const pick = (v: unknown) => (v && typeof v === 'object' ? ((v as Input).answers as unknown) : undefined);
  const answers = pick(input) ?? pick(response);
  if (!answers || typeof answers !== 'object') return undefined;
  const qs = askQuestions(input) ?? [];
  const lines = Object.entries(answers as Input)
    .filter((e): e is [string, string] => typeof e[1] === 'string')
    .map(([q, a]) => `${qs.find((x) => x.question === q)?.header ?? q} → ${a}`);
  return lines.length ? lines.join('\n') : undefined;
}

/** Stable key used to match a PermissionRequest to its PreToolUse / PostToolUse (no tool_use_id there). */
export function toolKey(agentId: string | undefined, name: string, input: unknown): string {
  return `${agentId ?? ''}\u0000${name}\u0000${stableJson(input)}`;
}

export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** Tail of a tool response for the read-only output view. */
export function responseText(resp: unknown, max = 4000): string | undefined {
  if (resp === undefined || resp === null) return undefined;
  let s: string;
  if (typeof resp === 'string') s = resp;
  else if (typeof resp === 'object') {
    const o = resp as Record<string, unknown>;
    s = [str(o.stdout), str(o.stderr), str(o.output), str(o.content)].filter(Boolean).join('\n');
    if (!s) s = JSON.stringify(resp);
  } else s = String(resp);
  return s.length > max ? `…${s.slice(-max)}` : s;
}
