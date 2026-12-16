import { open, readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ChatItem, ToolCall } from '@aieditor/shared';
import { changesFromResponse, responseText, toolChanges, toolKind, toolPath, toolTitle } from './tools.ts';
import { isSyntheticPrompt, modelAlias, parseTranscriptLine, type TranscriptEntry } from './transcript.ts';

/**
 * A Claude Code sub-agent (Task / Agent tool) writes its own transcript next to the parent's:
 *
 *   <claude dir>/projects/<project slug>/<parent session uuid>/subagents/agent-<agentId>.jsonl
 *   <claude dir>/projects/<project slug>/<parent session uuid>/subagents/agent-<agentId>.meta.json
 *
 * Every record there has `isSidechain: true` and `agentId`; the first `user` record (string
 * content) is the task prompt the parent gave, then come `assistant` records (one content block
 * each: thinking / text / tool_use) and `user` records carrying `tool_result` blocks.
 * `meta.json` has `{ agentType, description, toolUseId, finished, … }`.
 *
 * How a sub-agent session is linked to its file (most to least reliable):
 *  1. `agent_id` of the SubagentStart/Stop hooks IS the file's `agent-<agentId>` (the session's
 *     externalId). The folder comes from the parent's `transcript_path` (live) or, after a restart,
 *     from the parent's Claude session uuid.
 *  2. The hook's `agent_transcript_path` (SubagentStop) when present.
 *  3. Fallback (a future Claude version renaming the file): the folder's `meta.json` with the same
 *     `agentType` as the session whose file starts closest to the session's creation (±15 s).
 * Format drift never throws: unknown records and unreadable files just yield nothing.
 */

/** The model (alias) and effort a sub-agent really runs at, whatever its parent asked for. */
export interface SubagentRun {
  model?: string;
  effort?: string;
}

export type SubagentEntry =
  | TranscriptEntry
  | { kind: 'user'; id: string; at: string; text: string }
  /** What wrote this record: Claude's own note of the model and effort a sub-agent runs at. */
  | ({ kind: 'run'; id: string } & SubagentRun)
  | { kind: 'tool_use'; id: string; at: string; toolId: string; name: string; input: Record<string, unknown> }
  | {
      kind: 'tool_result';
      id: string;
      at: string;
      toolId: string;
      text: string;
      failed: boolean;
      response: unknown;
    };

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Plain text of a tool_result `content` (string, or blocks where images/other parts are skipped). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => {
      const x = obj(b);
      return x.type === 'text' && typeof x.text === 'string' ? x.text : x.type === 'image' ? '[image]' : '';
    })
    .filter(Boolean)
    .join('\n');
}

/** One line of a sub-agent transcript. Returns [] for anything not understood. */
export function parseSubagentLine(line: string): SubagentEntry[] {
  let rec: unknown;
  try {
    rec = JSON.parse(line);
  } catch {
    return [];
  }
  const r = obj(rec);
  const at = typeof r.timestamp === 'string' ? r.timestamp : new Date().toISOString();
  const uuid = typeof r.uuid === 'string' ? r.uuid : null;
  if (r.type === 'assistant') {
    const out: SubagentEntry[] = parseTranscriptLine(line, { sidechain: true });
    const { content, model } = obj(r.message);
    const run: SubagentRun = {
      ...(typeof model === 'string' && model.startsWith('claude-') ? { model: modelAlias(model) } : {}),
      ...(typeof r.effort === 'string' && r.effort ? { effort: r.effort } : {}),
    };
    if (uuid && (run.model || run.effort)) out.push({ kind: 'run', id: `run:${uuid}`, ...run });
    if (Array.isArray(content))
      content.forEach((b) => {
        const x = obj(b);
        if (x.type === 'tool_use' && typeof x.id === 'string' && typeof x.name === 'string')
          out.push({
            kind: 'tool_use',
            id: `use:${x.id}`,
            at,
            toolId: x.id,
            name: x.name,
            input: obj(x.input),
          });
      });
    return out;
  }
  if (r.type !== 'user' || r.isMeta === true) return [];
  const content = obj(r.message).content;
  if (typeof content === 'string') {
    if (!uuid || !content.trim() || isSyntheticPrompt(content)) return [];
    return [{ kind: 'user', id: `sub:${uuid}`, at, text: content }];
  }
  if (!Array.isArray(content)) return [];
  const out: SubagentEntry[] = [];
  content.forEach((b, i) => {
    const x = obj(b);
    if (x.type === 'tool_result' && typeof x.tool_use_id === 'string')
      out.push({
        kind: 'tool_result',
        id: `result:${x.tool_use_id}`,
        at,
        toolId: x.tool_use_id,
        text: resultText(x.content),
        failed: x.is_error === true,
        response: r.toolUseResult,
      });
    else if (
      x.type === 'text' &&
      uuid &&
      typeof x.text === 'string' &&
      x.text.trim() &&
      !isSyntheticPrompt(x.text)
    )
      out.push({ kind: 'user', id: `sub:${uuid}:${i}`, at, text: x.text });
  });
  return out;
}

/** The model and effort of a whole transcript: the last ones noted (a continued sub-agent may have changed). */
export function subagentRun(text: string): SubagentRun {
  const out: SubagentRun = {};
  for (const line of text.split('\n'))
    for (const e of parseSubagentLine(line))
      if (e.kind === 'run') {
        if (e.model) out.model = e.model;
        if (e.effort) out.effort = e.effort;
      }
  return out;
}

const MAX_FILE = 96 * 1024 * 1024;

/**
 * The whole chat of a finished sub-agent, from its file. Tool calls are paired with their results
 * (ids `tool:<tool_use_id>`, the same ids the hooks use, so merging never duplicates). Calls with
 * no result are `cancelled`: the sub-agent is over.
 */
export function buildSubagentItems(text: string, sessionId: string, cwd: string): ChatItem[] {
  const items: ChatItem[] = [];
  const calls = new Map<
    string,
    { at: number; call: ToolCall; name: string; input: Record<string, unknown> }
  >();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    for (const e of parseSubagentLine(line)) {
      if (e.kind === 'agent') {
        const { model: _m, ...rest } = e;
        items.push({ ...rest, ...(e.model ? { model: e.model } : {}) });
      } else if (e.kind === 'thought') {
        const { model: _m, ...rest } = e;
        items.push(rest);
      } else if (e.kind === 'user')
        items.push({ kind: 'user', id: e.id, at: e.at, text: e.text, source: 'desktop' });
      else if (e.kind === 'tool_use') {
        const fp = toolPath(e.input);
        const call: ToolCall = {
          id: e.toolId,
          sessionId,
          kind: toolKind(e.name),
          title: toolTitle(e.name, e.input, cwd, true),
          status: 'cancelled',
          locations: fp ? [{ path: fp }] : undefined,
          changes: toolChanges(e.name, e.input, cwd),
          startedAt: e.at,
          endedAt: e.at,
        };
        calls.set(e.toolId, { at: items.length, call, name: e.name, input: e.input });
        items.push({ kind: 'tool', id: `tool:${e.toolId}`, at: e.at, toolCall: call });
      } else if (e.kind === 'tool_result') {
        const c = calls.get(e.toolId);
        if (!c) continue;
        const changes = e.failed ? undefined : changesFromResponse(c.name, c.input, e.response, cwd);
        const done: ToolCall = {
          ...c.call,
          status: e.failed ? 'failed' : 'completed',
          output: responseText(e.text) ?? undefined,
          endedAt: e.at,
          ...(changes ? { changes } : {}),
        };
        c.call = done;
        items[c.at] = { kind: 'tool', id: `tool:${e.toolId}`, at: c.call.startedAt, toolCall: done };
      }
    }
  }
  return items;
}

export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/** Folder of a parent's sub-agent files from its main transcript path (`…/<project>/<uuid>.jsonl`). */
export function subagentDirFor(parentTranscript: string): string {
  return path.join(parentTranscript.replace(/\.jsonl$/, ''), 'subagents');
}

export function subagentFile(dir: string, agentId: string): string {
  return path.join(dir, `agent-${agentId}.jsonl`);
}

/**
 * Find a finished sub-agent's file with nothing but what the app persisted: the parent's Claude
 * session uuid, the agent id, and (fallback) the agent type and creation time.
 */
export async function locateSubagentFile(o: {
  root?: string;
  parentSessionId: string;
  agentId: string;
  agentType?: string;
  createdAt?: string;
}): Promise<string | null> {
  const projects = path.join(o.root ?? claudeDir(), 'projects');
  const slugs = await readdir(projects).catch(() => [] as string[]);
  for (const slug of slugs) {
    const dir = path.join(projects, slug, o.parentSessionId, 'subagents');
    const names = await readdir(dir).catch(() => null);
    if (!names) continue;
    const exact = subagentFile(dir, o.agentId);
    if (names.includes(path.basename(exact))) return exact;
    // Fallback: same agent type, started closest to when the session was created.
    const t = o.createdAt ? Date.parse(o.createdAt) : Number.NaN;
    if (!o.agentType || Number.isNaN(t)) continue;
    let best: { file: string; d: number } | null = null;
    for (const n of names.filter((x) => x.endsWith('.meta.json'))) {
      try {
        const meta = obj(JSON.parse(await readFile(path.join(dir, n), 'utf8')));
        if (meta.agentType !== o.agentType) continue;
        const file = path.join(dir, `${n.slice(0, -'.meta.json'.length)}.jsonl`);
        const first = (await readFile(file, 'utf8').catch(() => '')).split('\n', 1)[0] ?? '';
        const at = Date.parse(obj(JSON.parse(first)).timestamp as string);
        const d = Math.abs(at - t);
        if (d <= 15_000 && (!best || d < best.d)) best = { file, d };
      } catch {
        // unreadable pair: skip
      }
    }
    if (best) return best.file;
  }
  return null;
}

export async function readSubagentFile(file: string): Promise<string | null> {
  const st = await stat(file).catch(() => null);
  if (!st || st.size > MAX_FILE) return null;
  return readFile(file, 'utf8').catch(() => null);
}

/** Enough for the last replies, also behind a screenshot or two. */
const RUN_TAIL = 8 * 1024 * 1024;

/** The last `max` bytes of a file (its first line may be cut: parsers skip that); null when unreadable. */
async function readEnd(file: string, max: number): Promise<string | null> {
  const f = await open(file, 'r').catch(() => null);
  if (!f) return null;
  try {
    const { size } = await f.stat();
    const buf = Buffer.alloc(Math.min(size, max));
    const { bytesRead } = await f.read(buf, 0, buf.length, size - buf.length);
    return buf.toString('utf8', 0, bytesRead);
  } catch {
    return null;
  } finally {
    await f.close();
  }
}

/** Agent types that say nothing about the task: the sidebar hides them. */
export const GENERIC_AGENT_TYPES = new Set(['general-purpose', 'Sub-agent']);

export interface SubagentMeta {
  agentType?: string;
  description?: string;
  model?: string;
}

/** `agent-<id>.meta.json` next to the sub-agent's transcript; null when missing or unreadable. */
export async function readSubagentMeta(dir: string, agentId: string): Promise<SubagentMeta | null> {
  try {
    const m = obj(JSON.parse(await readFile(path.join(dir, `agent-${agentId}.meta.json`), 'utf8')));
    const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    return { agentType: s(m.agentType), description: s(m.description), model: s(m.model) };
  } catch {
    return null;
  }
}

/**
 * The sidebar title of a sub-agent: the task description the parent gave, else the first line of
 * the task prompt (trimmed to ~60 chars), else the agent type.
 */
export function subagentTitle(o: { description?: string; prompt?: string; agentType?: string }): string {
  const flat = (s: string | undefined) => s?.replace(/\s+/g, ' ').trim();
  const d = flat(o.description);
  if (d) return d.slice(0, 120);
  const first = o.prompt
    ?.split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (first) return first.length > 60 ? `${first.slice(0, 59).trimEnd()}…` : first;
  return o.agentType?.trim() || 'Sub-agent';
}

/** Claude's own sub-agent files, read back to fill a finished sub-agent's chat after a restart (sessions' backfill). */
export interface SubagentHistory {
  /** The sub-agent's transcript file: by agent id, else the same type started closest to `createdAt`. */
  locate(o: {
    parentSessionId: string;
    agentId: string;
    agentType?: string;
    createdAt?: string;
  }): Promise<string | null>;
  /** From the `meta.json` next to `file`: the task description as a sidebar title, and the agent type. */
  meta(file: string, agentId: string): Promise<{ title?: string; agentType?: string } | null>;
  /** The model and effort the sub-agent ran at; null when the file is missing. Reads only its end. */
  run(file: string): Promise<SubagentRun | null>;
  /** The transcript as chat items of session `sessionId`; null when missing, empty or too large. */
  items(file: string, sessionId: string, cwd: string): Promise<ChatItem[] | null>;
}

/** The history reader over Claude's config dir (`root`, default `~/.claude`). */
export function subagentHistory(root?: string): SubagentHistory {
  return {
    locate: (o) => locateSubagentFile({ ...o, ...(root ? { root } : {}) }),
    meta: async (file, agentId) => {
      const m = await readSubagentMeta(path.dirname(file), agentId);
      if (!m) return null;
      return {
        ...(m.description ? { title: subagentTitle({ description: m.description }) } : {}),
        ...(m.agentType ? { agentType: m.agentType } : {}),
      };
    },
    run: async (file) => {
      const text = await readEnd(file, RUN_TAIL);
      return text ? subagentRun(text) : null;
    },
    items: async (file, sessionId, cwd) => {
      const text = await readSubagentFile(file);
      return text ? buildSubagentItems(text, sessionId, cwd) : null;
    },
  };
}
