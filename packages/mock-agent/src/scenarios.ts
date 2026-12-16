/**
 * Scenario files (`packages/mock-agent/scenarios/*.json`): scripted sessions that follow the
 * wireframes' tide-table story. A prompt picks one with `#scenario:<name>`; otherwise the
 * default runs on the first turn and `chat` on later turns. See scenarios/README.md.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PlanEntryStep {
  content: string;
  status?: 'pending' | 'in_progress' | 'completed';
  priority?: 'high' | 'medium' | 'low';
}

export type Step =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'read'; path: string; outsideRepo?: boolean }
  | { type: 'search'; query: string; title?: string; result?: string }
  | {
      type: 'edit';
      path: string;
      /** Replace this text (first match). Missing → `replace` is appended at the end. */
      find?: string;
      replace?: string;
      /** Write the whole file (creates it). */
      content?: string;
      title?: string;
    }
  | { type: 'delete'; path: string }
  | {
      type: 'execute';
      command: string;
      /** Streamed one line at a time into the tool card. Never actually run. */
      output?: string[];
      durationMs?: number;
      exitCode?: number;
      network?: boolean;
      outsideRepo?: boolean;
    }
  | { type: 'fetch'; url: string; title?: string; result?: string }
  | { type: 'plan'; entries: PlanEntryStep[] }
  | { type: 'subagent'; title: string; description?: string; steps: Step[]; result?: string }
  | { type: 'pause'; ms: number }
  | {
      /** Usage report (drop 2 scenarios): see usage.ts for the per-persona channel. */
      type: 'usage';
      sessionPct?: number;
      weeklyPct?: number;
      resetsInMin?: number;
      weeklyResetsInMin?: number;
      contextUsed?: number;
      contextSize?: number;
      costUsd?: number;
    }
  | {
      /** Hub MCP tool call (drop 2): the mock is a real MCP client of the hub server. */
      type: 'hub';
      tool: string;
      args: Record<string, unknown>;
      title?: string;
      /** Skipped when the prompt runs again after an expired login: it was done the first time. */
      once?: boolean;
      /** Text shown when no hub server was passed in session/new. */
      offline?: string;
      /** Keep the (final) result for `{{name.path}}` placeholders in later hub args. */
      save?: string;
      /** Follow up like an agent would: `pending` → wait({request_id}), `timed_out` → wait again. */
      follow?: boolean;
      /**
       * Branches on the outcome. `denied` runs when the hub says `denied` or refuses the call (isError);
       * `then` runs otherwise. Inside them `{{result.…}}` is this call's result (e.g. `{{result.reason}}`).
       */
      then?: Step[];
      denied?: Step[];
    }
  | {
      /** AskUserQuestion (claude-tui dialog). Over ACP it is plain text and the first option is taken. */
      type: 'question';
      question: string;
      options: string[];
      /** Chip label (Claude's `header`); default "Question". */
      header?: string;
      /** One per option; default "Use <label>.". */
      descriptions?: string[];
      multiSelect?: boolean;
    }
  | {
      /** Failure (drop 2): crash | auth | rate | quota | usage-limit. */
      type: 'fail';
      kind: 'crash' | 'auth' | 'rate' | 'quota' | 'usage-limit';
      message?: string;
      /** auth: fail only the first time in a session (the retry after sign-in goes through). */
      once?: boolean;
      retryAfterSec?: number;
      resetsInMin?: number;
    };

export interface Scenario {
  name: string;
  title: string;
  summary: string;
  /** Wireframe ids this scenario reaches (coverage table). */
  screens: string[];
  /** Fail session/new instead of running (expired login on new). */
  failOnNew?: 'auth';
  steps: Step[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCENARIO_DIR = path.resolve(here, '../scenarios');

let cache: Map<string, Scenario> | null = null;

export function loadScenarios(dir = SCENARIO_DIR): Map<string, Scenario> {
  if (cache && dir === SCENARIO_DIR) return cache;
  const map = new Map<string, Scenario>();
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.json')) continue;
    const s = JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Scenario;
    if (s.name !== f.slice(0, -5))
      throw new Error(`scenario ${f}: name "${s.name}" must match the file name`);
    map.set(s.name, s);
  }
  if (dir === SCENARIO_DIR) cache = map;
  return map;
}

export function getScenario(name: string): Scenario {
  const s = loadScenarios().get(name);
  if (!s) throw new Error(`unknown scenario "${name}" (see packages/mock-agent/scenarios/README.md)`);
  return s;
}

const TAG = /(^|\s)#scenario:([a-z0-9][a-z0-9-]*)/i;

/** `#scenario:<name>` anywhere in the prompt picks a scenario; the tag is stripped from the text. */
export function parseScenarioTag(text: string): { name: string | null; text: string } {
  const m = TAG.exec(text);
  if (!m) return { name: null, text };
  const stripped = (text.slice(0, m.index) + (m[1] ?? '') + text.slice(m.index + m[0].length))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { name: (m[2] ?? '').toLowerCase(), text: stripped };
}

/** Which scenario a prompt runs: the tag, else MOCK_SCENARIO / `default` on turn 1, `chat` later. */
export function pickScenario(
  text: string,
  turn: number,
  env = process.env,
): { scenario: Scenario; text: string } {
  const { name, text: clean } = parseScenarioTag(text);
  // hub.handoff (D35) starts a session whose first prompt points at read_session.
  const handoff = turn === 0 && /\bread_session\b/.test(clean);
  const fallback = handoff ? 'handoff' : turn === 0 ? env.MOCK_SCENARIO || 'default' : 'chat';
  return { scenario: getScenario(name ?? fallback), text: clean };
}
