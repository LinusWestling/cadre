/**
 * Transcript JSONL like Claude Code 2.1.x writes it (record shapes from research/claude-native-mode.md §2),
 * under `$CLAUDE_CONFIG_DIR/projects/<cwd with non-alphanumerics → '-'>/<session-id>.jsonl`.
 * Without CLAUDE_CONFIG_DIR the mock uses a temp root, never the user's ~/.claude.
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_NAME } from '@aieditor/shared';

export const MOCK_CLAUDE_VERSION = '2.1.318';

export function configRoot(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR || path.join(os.tmpdir(), `${APP_NAME}-mock-claude`);
}

export function projectDirName(cwd: string): string {
  const name = cwd.replace(/[^A-Za-z0-9]/g, '-');
  return name.length > 200 ? `${name.slice(0, 180)}-${hash(name)}` : name;
}

function hash(s: string): string {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (h >>> 0).toString(16);
}

export function transcriptPath(env: NodeJS.ProcessEnv, cwd: string, sessionId: string): string {
  return path.join(configRoot(env), 'projects', projectDirName(cwd), `${sessionId}.jsonl`);
}

export class Transcript {
  readonly path: string;
  #sessionId: string;
  #cwd: string;
  #last: string | null = null;
  #agentId?: string;

  constructor(file: string, sessionId: string, cwd: string, agentId?: string) {
    this.path = file;
    this.#sessionId = sessionId;
    this.#cwd = cwd;
    if (agentId) this.#agentId = agentId;
    mkdirSync(path.dirname(file), { recursive: true });
    if (!existsSync(file)) writeFileSync(file, '');
  }

  /** A sub-agent transcript: `<session-id>/subagents/agent-<id>.jsonl` + `.meta.json`. */
  subagent(agentId: string, meta: Record<string, unknown>): Transcript {
    const dir = path.join(path.dirname(this.path), this.#sessionId, 'subagents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `agent-${agentId}.meta.json`), `${JSON.stringify(meta)}\n`);
    return new Transcript(path.join(dir, `agent-${agentId}.jsonl`), this.#sessionId, this.#cwd, agentId);
  }

  #write(rec: Record<string, unknown>): string {
    const uuid = randomUUID();
    const full = {
      ...rec,
      uuid,
      parentUuid: this.#last,
      isSidechain: this.#agentId !== undefined,
      ...(this.#agentId ? { agentId: this.#agentId } : {}),
      timestamp: new Date().toISOString(),
      sessionId: this.#sessionId,
      cwd: this.#cwd,
      version: MOCK_CLAUDE_VERSION,
      // Like the CLI: every reply notes the effort it was written at.
      ...(rec.type === 'assistant' && this.#agentId ? { effort: 'medium' } : {}),
    };
    appendFileSync(this.path, `${JSON.stringify(full)}\n`);
    this.#last = uuid;
    return uuid;
  }

  user(text: string, origin: 'human' | 'task-notification' | 'hook' = 'human', promptId?: string): string {
    return this.#write({
      type: 'user',
      promptId: promptId ?? randomUUID(),
      message: { role: 'user', content: text },
      origin: { kind: origin },
      promptSource: origin === 'human' ? 'typed' : 'hook',
      turnOrigin: origin,
    });
  }

  assistantText(text: string, model: string, usage: Record<string, number>): string {
    return this.#write({
      type: 'assistant',
      message: {
        id: `msg_mock_${randomUUID().slice(0, 8)}`,
        model,
        role: 'assistant',
        stop_reason: 'end_turn',
        usage,
        content: [{ type: 'text', text }],
      },
    });
  }

  toolUse(id: string, name: string, input: unknown, model: string): string {
    return this.#write({
      type: 'assistant',
      message: {
        id: `msg_mock_${randomUUID().slice(0, 8)}`,
        model,
        role: 'assistant',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id, name, input }],
      },
    });
  }

  toolResult(
    id: string,
    content: string,
    structured: unknown,
    decision?: { decision: string; source: string },
  ) {
    return this.#write({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] },
      toolUseResult: structured,
      ...(decision ? { permissionDecision: decision } : {}),
    });
  }

  /** Non-chat records the real file mixes in (readers must skip unknown types). */
  other(type: string, data: Record<string, unknown>): void {
    this.#write({ type, ...data });
  }
}

/** Plain user/assistant text from an existing transcript, for --resume. */
export function readChat(file: string): { role: 'user' | 'assistant'; text: string }[] {
  if (!existsSync(file)) return [];
  const out: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
      const c = r.message?.content;
      if (r.type === 'user' && typeof c === 'string') out.push({ role: 'user', text: c });
      if (r.type === 'assistant' && Array.isArray(c))
        for (const b of c as { type: string; text?: string }[])
          if (b.type === 'text' && b.text) out.push({ role: 'assistant', text: b.text });
    } catch {
      // ignore partial lines
    }
  }
  return out;
}
