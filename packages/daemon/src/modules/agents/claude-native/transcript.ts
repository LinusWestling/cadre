import { existsSync, readdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { type ChatItem, CLAUDE_MODEL_ALIASES } from '@aieditor/shared';

/**
 * Best-effort reader for Claude Code's transcript JSONL (research §2). The format is internal
 * and changes between versions, so hooks stay the primary source; this only adds the agent's
 * prose and thinking, which no hook carries live. Rules:
 *  - unknown record types, malformed lines and unexpected shapes are ignored, never fatal;
 *  - user records are skipped: prompts come from UserPromptSubmit, tool results from PostToolUse;
 *  - `<task-notification>` prompts (synthetic, from background sub-agents) are never shown;
 *  - sidechain (sub-agent) records are skipped here;
 *  - synthetic assistant records (model `<synthetic>`, written by Claude Code itself) are skipped.
 */

export type TranscriptEntry =
  | Extract<ChatItem, { kind: 'agent' }>
  | { kind: 'thought'; id: string; at: string; text: string; model?: string };

/** Parse one JSONL line. Returns [] for anything we don't understand. */
export function parseTranscriptLine(line: string, o: { sidechain?: boolean } = {}): TranscriptEntry[] {
  let rec: unknown;
  try {
    rec = JSON.parse(line);
  } catch {
    return [];
  }
  if (!rec || typeof rec !== 'object') return [];
  const r = rec as Record<string, unknown>;
  if (r.type !== 'assistant' || (r.isSidechain === true && !o.sidechain)) return [];
  const msg = r.message as Record<string, unknown> | undefined;
  // Claude Code's own stand-ins (model "<synthetic>"), e.g. "No response requested." after an
  // interrupted turn is resumed: not the agent's words, and never this turn's reply.
  if (msg?.model === '<synthetic>') return [];
  const content = msg?.content;
  if (!Array.isArray(content)) return [];
  const base = typeof r.uuid === 'string' ? r.uuid : typeof msg?.id === 'string' ? msg.id : null;
  if (!base) return [];
  const at = typeof r.timestamp === 'string' ? r.timestamp : new Date().toISOString();
  // The model that wrote it (a `/model` typed in the terminal shows up here first).
  const model = typeof msg?.model === 'string' && /^claude-/.test(msg.model) ? { model: msg.model } : {};
  const out: TranscriptEntry[] = [];
  content.forEach((b, i) => {
    if (!b || typeof b !== 'object') return;
    const block = b as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      out.push({ kind: 'agent', id: `${base}:${i}`, at, text: block.text, ...model });
    } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
      const entry = { id: `${base}:${i}`, at, text: block.thinking, ...model };
      // Claude Code stores some mid-turn messages as shortened thinking blocks with this marker.
      out.push(
        r.staysIfReplyIsCut === true
          ? { kind: 'agent', ...entry, shortened: true }
          : { kind: 'thought', ...entry },
      );
    }
  });
  return out;
}

/** `claude-haiku-5-5` → `haiku` (the chips and turn headers speak aliases); unknown ids stay as they are. */
export function modelAlias(id: string): string {
  return CLAUDE_MODEL_ALIASES.find((a) => a.id !== 'opusplan' && id.includes(`-${a.id}-`))?.id ?? id;
}

/** True for prompts Claude Code injects itself (background task completion), not the user's. */
export function isSyntheticPrompt(prompt: string): boolean {
  return prompt.trimStart().startsWith('<task-notification>');
}

/**
 * Does Claude have a saved conversation `id`? It writes `<config>/projects/<cwd, non-alphanumerics
 * as ->/<id>.jsonl` only once the first prompt is submitted, and `--resume` of an id without one exits 1.
 * Long paths get a shortened folder name, so every project folder is searched as a fallback.
 */
export function hasTranscript(configDir: string, cwd: string, id: string): boolean {
  const projects = path.join(configDir, 'projects');
  const file = `${id}.jsonl`;
  if (existsSync(path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), file))) return true;
  try {
    return readdirSync(projects).some((dir) => existsSync(path.join(projects, dir, file)));
  } catch {
    return false;
  }
}

const MAX_CHUNK = 8 * 1024 * 1024;

/** Tails one transcript file by polling its size (cheap, and works where fs.watch is flaky). */
export class TranscriptTail<E extends { id: string } = TranscriptEntry> {
  #path: string | null = null;
  #offset = 0;
  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<void> | null = null;
  #failingSince = 0;
  readonly #seen = new Set<string>();
  readonly #onEntry: (e: E) => void;
  readonly #intervalMs: number;
  readonly #parse: (line: string) => E[];

  /** `parse` defaults to the main transcript's; a sub-agent's file passes its own (see subagent.ts). */
  constructor(onEntry: (e: E) => void, intervalMs = 400, parse?: (line: string) => E[]) {
    this.#onEntry = onEntry;
    this.#intervalMs = intervalMs;
    this.#parse = parse ?? ((l) => parseTranscriptLine(l) as unknown as E[]);
  }

  get path(): string | null {
    return this.#path;
  }

  /** Reads of the followed file have failed for over 10 s (the chat view falls back to the terminal). */
  get failing(): boolean {
    return this.#failingSince > 0 && Date.now() - this.#failingSince > 10_000;
  }

  /** Follow `file` (from a hook's `transcript_path`). A new path (e.g. after /clear) restarts at 0. */
  follow(file: string): void {
    if (file === this.#path) return;
    this.#path = file;
    this.#offset = 0;
    this.#timer ??= setInterval(() => void this.poll(), this.#intervalMs);
    void this.poll();
  }

  /** Read whatever was appended. Public so hooks (Stop) can force a read before using the result. */
  poll(): Promise<void> {
    // A caller (Stop) must see everything appended so far: join a read in progress, then read again.
    const run = async () => {
      if (this.#inFlight) await this.#inFlight;
      await this.#read();
    };
    const p = run();
    this.#inFlight = p.finally(() => {
      if (this.#inFlight === p) this.#inFlight = null;
    });
    return p;
  }

  async #read(): Promise<void> {
    if (!this.#path) return;
    const file = this.#path;
    try {
      const fh = await open(file, 'r');
      this.#failingSince = 0;
      try {
        const { size } = await fh.stat();
        if (size < this.#offset) this.#offset = 0;
        if (size === this.#offset) return;
        const buf = Buffer.alloc(Math.min(size - this.#offset, MAX_CHUNK));
        const { bytesRead } = await fh.read(buf, 0, buf.length, this.#offset);
        if (file !== this.#path) return;
        // Only consume complete lines, at byte level, so a UTF-8 sequence is never split.
        const nl = buf.subarray(0, bytesRead).lastIndexOf(0x0a);
        if (nl < 0) {
          if (bytesRead === MAX_CHUNK) this.#offset += bytesRead; // a giant line: skip it
          return;
        }
        this.#offset += nl + 1;
        for (const line of buf.subarray(0, nl).toString('utf8').split('\n')) {
          if (!line.trim()) continue;
          for (const e of this.#parse(line)) {
            if (this.#seen.has(e.id)) continue;
            this.#seen.add(e.id);
            this.#onEntry(e);
          }
        }
      } finally {
        await fh.close();
      }
    } catch {
      // Not there yet, rotated, or unreadable: best-effort, try again next tick.
      this.#failingSince ||= Date.now();
    }
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
