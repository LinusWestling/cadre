import { INACTIVE_AFTER_MS, inactiveSince, type SessionSummary } from '@aieditor/shared';
import type { HubReports } from './reports.ts';
import type { HubDeps } from './service.ts';

/** How long a session may be inactive, and how often the hub looks. Tests shorten both. */
export interface InactivityTiming {
  afterMs: number;
  everyMs: number;
}

const DEFAULT_TIMING: InactivityTiming = { afterMs: INACTIVE_AFTER_MS, everyMs: 60_000 };

function question(children: { s: SessionSummary; ms: number; below: number }[]): string {
  const one = children.length === 1;
  return [
    `Hub question: ${one ? 'a session you started has' : `${children.length} sessions you started have`} been inactive for a while. Archive ${one ? 'it' : 'them'}?`,
    ...children.map(
      ({ s, ms, below }) =>
        `- ${s.title} (${s.id}): ${s.state}, inactive for ${Math.max(1, Math.floor(ms / 60_000))} min${below ? `, with ${below} below it` : ''}`,
    ),
    'Yes: call archive_session with its session_id. That stops its CLI, takes it and everything below it off the list, and keeps the chat.',
    'No (you still need it, or it waits for an answer from the user): do nothing. You are not asked about it again unless it works again.',
  ].join('\n');
}

/**
 * Inactive agents leave the list (D102). A hub child that has not worked for 15 minutes is put to its parent as
 * one question, which the parent answers with `archive_session` or by doing nothing. A CLI's own sub-agent has no
 * process and nothing to decide: it is archived without a question, also while its parent's turn goes on.
 */
export class HubInactivity {
  readonly #d: HubDeps;
  readonly #reports: HubReports;
  /** The hub still checks whether this session's first turn starts. */
  readonly #verifying: (sessionId: string) => boolean;
  readonly #after: number;
  readonly #startedAt = Date.now();
  readonly #timer: NodeJS.Timeout;
  /** Asked about, with the start of that inactive time: a session that worked since is a new question. */
  readonly #asked = new Map<string, number>();
  /** Asked about while the parent was idle, but the question did not arrive. */
  readonly #missed = new Set<string>();

  constructor(deps: HubDeps, reports: HubReports, verifying: (sessionId: string) => boolean) {
    this.#d = deps;
    this.#reports = reports;
    this.#verifying = verifying;
    const { afterMs, everyMs } = deps.inactivityTiming ?? DEFAULT_TIMING;
    this.#after = afterMs;
    this.#timer = setInterval(() => this.#check(), everyMs);
    this.#timer.unref();
  }

  sessionGone(sessionId: string): void {
    this.#asked.delete(sessionId);
    this.#missed.delete(sessionId);
  }

  dispose(): void {
    clearInterval(this.#timer);
  }

  #check(): void {
    if (!(this.#d.autoArchive?.() ?? true)) return;
    const now = Date.now();
    const kids = new Map<string, SessionSummary[]>();
    for (const s of this.#d.sessions.list())
      if (s.parentId && !s.archived) kids.set(s.parentId, [...(kids.get(s.parentId) ?? []), s]);
    const below = (id: string): SessionSummary[] => (kids.get(id) ?? []).flatMap((s) => [s, ...below(s.id)]);

    for (const [parentId, children] of kids) {
      const parent = this.#d.sessions.get(parentId);
      if (!parent || parent.archived) continue;
      const due: { s: SessionSummary; since: number; ms: number; below: number }[] = [];
      for (const s of children) {
        const since = inactiveSince(s);
        if (since === undefined || now - since < this.#after) continue;
        const tree = below(s.id);
        if ([s, ...tree].some((x) => this.#busy(x))) continue;
        if (s.origin === 'subagent') this.#archive(s);
        else if (
          s.origin === 'hub' &&
          (this.#asked.get(s.id) !== since || (this.#missed.has(s.id) && parent.state === 'running')) &&
          this.#mayAsk(parent, since)
        )
          due.push({ s, since, ms: now - since, below: tree.length });
      }
      if (!due.length) continue;
      for (const { s, since } of due) {
        this.#asked.set(s.id, since);
        this.#missed.delete(s.id);
      }
      const { state } = parent;
      void this.#reports
        .noticeForChildren(
          due.map(({ s }) => s),
          question(due),
        )
        .then((arrived) => {
          // An idle parent that could not be started is asked when it works again, not woken over and over.
          if (!arrived && state === 'idle') for (const { s } of due) this.#missed.add(s.id);
        });
      this.#d.log.info('asked about inactive hub children', { parent: parentId, count: due.length });
    }
  }

  /** It works, waits for someone, or goes on by itself later. */
  #busy(s: SessionSummary): boolean {
    return (
      inactiveSince(s) === undefined ||
      // Hub children continue after a restart of the app; a CLI's own sub-agents do not.
      (!!s.interruptedAt && s.origin !== 'subagent') ||
      // It stopped with the app while a usage limit held it: it continues after the reset.
      !!s.usagePause ||
      !!s.background ||
      this.#verifying(s.id) ||
      this.#d.sessions.permissions(s.id).length > 0
    );
  }

  /**
   * A working parent can always be asked. An idle one is woken only when that is worth a turn: not when the user
   * stopped it, not about children left from before this start of the app, and not when it is a hub child itself
   * (its own parent is asked about it, and archiving it takes its children along).
   */
  #mayAsk(parent: SessionSummary, since: number): boolean {
    if (parent.state === 'running') return true;
    return (
      parent.state === 'idle' &&
      parent.origin !== 'hub' &&
      parent.statusLine !== 'stopped' &&
      since >= this.#startedAt
    );
  }

  #archive(s: SessionSummary): void {
    void this.#d.sessions.archive(s.id, true).then(
      () => this.#d.log.info('archived inactive sub-agent', { child: s.id }),
      (e) => this.#d.log.warn('archiving an inactive sub-agent failed', { child: s.id, error: String(e) }),
    );
  }
}
