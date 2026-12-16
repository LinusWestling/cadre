import type { BackendId, ChatItem, ProviderId, SessionSummary } from '@aieditor/shared';
import type { RecoveryGate } from './recoveryGate.ts';
import type { HubReports } from './reports.ts';
import type { HubDeps } from './service.ts';

/** How often a CLI is asked for its login while one of its sessions waits for one. */
const POLL_MS = 15_000;
/** A CLI the user logged in to in its own terminal goes on by itself: it gets this long before it is restarted. */
const SETTLE_MS = 5_000;
/** After one session was resumed, the next waits until that one worked or failed. An expired login fails at once. */
const HOLD_MS = 20_000;
/** A session that lands on an expired login again is left alone this long before the next automatic try. */
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000];
/** What only a working login produces. */
const REPLY: ReadonlySet<ChatItem['kind']> = new Set(['agent', 'thought', 'tool', 'plan']);

export interface LoginResumeTiming {
  pollMs?: number;
  settleMs?: number;
}

const waits = (s: SessionSummary) => s.state === 'login-needed' && !s.archived && s.origin !== 'subagent';

/**
 * Sessions that stopped on an expired login go on once the login works again (D101), one at a time, the
 * parent before its children. Proof that it works, per CLI: the user says so, the CLI reports another login
 * than when the sessions stopped, or a session of that CLI gets a reply. "Signed in" alone proves nothing:
 * the CLI can say it all the while.
 */
export class HubLoginResumes {
  /** Waiting sessions and since when. */
  readonly #waiting = new Map<string, number>();
  /** Sessions that stopped on their login and have not worked since: their parent hears when they do. */
  readonly #stopped = new Set<string>();
  readonly #proof = new Map<BackendId, number>();
  /** The login each CLI reported when its sessions stopped. Absent after an app start: any login counts. */
  readonly #before = new Map<BackendId, Promise<string | undefined>>();
  readonly #tries = new Map<string, { count: number; at: number }>();
  /** Sessions whose CLI could not start after the login (no login problem): they get their next tries too. */
  readonly #unstarted = new Set<string>();
  #hold?: { id: string; until: number } | undefined;
  #timer?: NodeJS.Timeout | undefined;
  #poll?: NodeJS.Timeout | undefined;
  #started = false;
  #disposed = false;

  readonly #deps: HubDeps;
  readonly #reports: HubReports;
  readonly #hasSlot: (parentId: string, provider: ProviderId) => boolean;
  readonly #gate: RecoveryGate;
  readonly #pollMs: number;
  readonly #settleMs: number;

  constructor(
    deps: HubDeps,
    reports: HubReports,
    hasSlot: (parentId: string, provider: ProviderId) => boolean,
    gate: RecoveryGate,
  ) {
    this.#deps = deps;
    this.#reports = reports;
    this.#hasSlot = hasSlot;
    this.#gate = gate;
    this.#pollMs = deps.loginTiming?.pollMs ?? POLL_MS;
    this.#settleMs = deps.loginTiming?.settleMs ?? SETTLE_MS;
    gate.onRelease(() => this.schedule());
  }

  /** The app started: sessions that waited when it closed go on if their CLI is logged in now. */
  start(): void {
    this.#started = true;
    for (const s of this.#deps.sessions.list()) if (waits(s)) this.#track(s);
    void this.#ask();
  }

  sessionChanged(s: SessionSummary): void {
    if (!this.#started) return;
    if (!waits(s)) {
      if (this.#startAgain(s)) return;
      this.#waiting.delete(s.id);
      this.#unstarted.delete(s.id);
      if (s.archived || s.state === 'stopped' || s.state === 'done') this.sessionGone(s.id);
      return;
    }
    if (this.#waiting.get(s.id) === this.#since(s)) return;
    // The login failed just now, whatever spoke for it before.
    this.#proof.delete(s.backend);
    this.#before.set(s.backend, this.#login(s.backend));
    this.#track(s);
  }

  sessionGone(id: string): void {
    this.#waiting.delete(id);
    this.#unstarted.delete(id);
    this.#stopped.delete(id);
    this.#tries.delete(id);
    if (this.#hold?.id === id) this.#hold = undefined;
  }

  /** A session's chat got an item: a reply of the agent shows that its CLI's login works. */
  activity(sessionId: string, item: ChatItem): void {
    if (!REPLY.has(item.kind) || (!this.#waiting.size && !this.#stopped.size)) return;
    const s = this.#deps.sessions.get(sessionId);
    if (!s || s.state === 'login-needed') return;
    if (this.#stopped.delete(sessionId)) {
      this.#tries.delete(sessionId);
      if (this.#hold?.id === sessionId) this.#hold = undefined;
      if (s.origin === 'hub')
        void this.#reports.notice(
          s,
          `${s.title} had stopped because its login expired. It works again.`,
          true,
        );
    }
    const at = Date.parse(item.at);
    const proves = this.#sessions().some((w) => w.backend === s.backend && at > this.#since(w));
    if (proves) this.#proven(s.backend);
  }

  /** The user says the login is renewed. */
  loginDone(provider: ProviderId): void {
    for (const s of this.#sessions()) {
      if (s.provider !== provider) continue;
      this.#tries.delete(s.id);
      this.#proof.set(s.backend, Date.now() - this.#settleMs);
    }
    this.schedule();
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#poll);
  }

  #since(s: SessionSummary): number {
    return Date.parse(s.loginNeededAt ?? s.updatedAt);
  }

  #startAgain(s: SessionSummary): boolean {
    return this.#unstarted.has(s.id) && s.state === 'error' && !s.archived;
  }

  #track(s: SessionSummary): void {
    this.#unstarted.delete(s.id);
    this.#waiting.set(s.id, this.#since(s));
    this.#stopped.add(s.id);
    if (this.#hold?.id === s.id) this.#hold = undefined;
    this.#armPoll();
    this.schedule();
  }

  /** The waiting sessions, parents first. */
  #sessions(): SessionSummary[] {
    return [...this.#waiting.keys()]
      .flatMap((id) => this.#deps.sessions.get(id) ?? [])
      .filter((s) => waits(s) || this.#startAgain(s))
      .sort((a, b) => a.depth - b.depth || a.createdAt.localeCompare(b.createdAt));
  }

  #proven(backend: BackendId): void {
    if (!this.#proof.has(backend)) this.#proof.set(backend, Date.now());
    this.schedule();
  }

  /** What a CLI says about its login: 'out', 'in <its expiry>', or undefined when it cannot tell. */
  async #login(backend: BackendId): Promise<string | undefined> {
    const info = await this.#deps.sessions
      .backend(backend)
      ?.probe()
      .catch(() => undefined);
    const status = info?.login.status;
    if (status === 'signed-in') return `in ${info?.login.expiresAt ?? ''}`;
    return status === 'signed-out' || status === 'expired' ? 'out' : undefined;
  }

  #armPoll(): void {
    if (this.#poll || this.#disposed || !this.#waiting.size) return;
    this.#poll = setTimeout(() => {
      this.#poll = undefined;
      void this.#ask();
    }, this.#pollMs).unref();
  }

  async #ask(): Promise<void> {
    for (const backend of new Set(this.#sessions().map((s) => s.backend))) {
      if (this.#proof.has(backend)) continue;
      const known = this.#before.has(backend);
      const asked = this.#before.get(backend);
      const [before, login] = [await asked, await this.#login(backend)];
      // Another session stopped meanwhile: compare with its login the next time.
      if (this.#disposed || this.#before.get(backend) !== asked) continue;
      // Seen signed out: the next login counts, also when it looks like the one before. And a CLI that could
      // not answer when the session stopped: this answer is the one to compare with.
      if (login === 'out' || (known && before === undefined && login !== undefined))
        this.#before.set(backend, Promise.resolve(login));
      else if (login !== undefined && login !== before) this.#proven(backend);
    }
    this.#armPoll();
  }

  /** When the session may be resumed, or undefined while nothing says its login works. */
  #due(s: SessionSummary): number | undefined {
    const proof = this.#proof.get(s.backend);
    if (proof === undefined) return undefined;
    if (s.origin === 'hub' && s.parentId && !this.#hasSlot(s.parentId, s.provider)) return undefined;
    return Math.max(proof + this.#settleMs, this.#tries.get(s.id)?.at ?? 0, this.#hold?.until ?? 0);
  }

  /** Also called when a slot frees up. */
  schedule(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#disposed || this.#gate.busy) return;
    const due = this.#sessions().flatMap((s) => this.#due(s) ?? []);
    if (!due.length) return;
    this.#timer = setTimeout(
      () => {
        this.#timer = undefined;
        if (this.#gate.busy) return;
        const next = this.#sessions().find((s) => (this.#due(s) ?? Number.POSITIVE_INFINITY) <= Date.now());
        if (!next) return this.schedule();
        // The gate's release schedules the next one.
        void this.#gate.run(() => this.#resume(next));
      },
      Math.max(0, Math.min(...due) - Date.now()),
    ).unref();
  }

  async #resume(s: SessionSummary): Promise<void> {
    const count = this.#tries.get(s.id)?.count ?? 0;
    const pause = RETRY_MS[Math.min(count, RETRY_MS.length - 1)] as number;
    this.#tries.set(s.id, { count: count + 1, at: Date.now() + pause });
    this.#hold = { id: s.id, until: Date.now() + HOLD_MS };
    this.#deps.log.info('resuming after a login', { session: s.id, attempt: count + 1 });
    const after = await this.#deps.sessions.retry(s.id).catch((error: unknown) => {
      this.#hold = undefined;
      this.#deps.log.warn('could not resume after a login', { session: s.id, error: String(error) });
      return undefined;
    });
    // Its CLI did not start, for another reason than the login: try again later, a few times.
    if (after?.state !== 'error' || after.archived || !this.#stopped.has(s.id)) return;
    this.#hold = undefined;
    if (count + 1 >= RETRY_MS.length) return;
    this.#unstarted.add(s.id);
    this.#waiting.set(s.id, this.#since(s));
  }
}
