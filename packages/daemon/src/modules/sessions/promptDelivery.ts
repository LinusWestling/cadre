import { randomUUID } from 'node:crypto';
import type { ChatItem, HubPromptResult, ProviderId, ProviderUsage, SessionSummary } from '@aieditor/shared';
import { fail, RpcFailure } from '../../core/errors.ts';
import type { Logger } from '../../core/log.ts';
import type { PromptImage as BackendPromptImage, BackendSession, ErrorClass } from '../agents/backend.ts';
import { loadImages, saveImages } from './images.ts';
import { inlinePrompt } from './longPrompt.ts';
import { type HubDelivery, limitStatus, type PromptImage, type PromptSource } from './registry.ts';
import type { Entry, PendingPrompt } from './store.ts';
import { findItem, now, systemItem } from './timeline.ts';

const MAX_RATE_RETRIES = 5;
const HUB_START_MS = 20_000;
const HUB_RESUME_START_MS = 120_000;

/** What prompt delivery needs from the registry that owns the entries. */
export interface DeliveryHost {
  dataDir: string;
  log: Logger;
  item(e: Entry, op: 'append' | 'replace', item: ChatItem): void;
  update(e: Entry, patch: Partial<SessionSummary>): void;
  save(e: Entry): void;
  usage(e: Entry, raw: unknown): void;
  /** session.retry: (re)start the session, which then sends what is pending. */
  retry(sessionId: string): Promise<unknown>;
  resume(e: Entry, signal: AbortSignal, recycle?: boolean): Promise<void>;
  limit(provider: ProviderId): ProviderUsage['limitHit'];
}

/**
 * How a send relates to the rate-limit retry (`e.rate`): `new` (a fresh prompt: drops a waiting retry),
 * `retry` (the rate-limited prompt itself: its attempts are counted) or `behind` (sent in the same batch
 * after it: leaves the retry and its count alone).
 */
type RateRole = 'new' | 'retry' | 'behind';

/** Sent during a running step: the CLI picks it up when the step ends; the chat labels it "Queued". */
const busy = (e: Entry) =>
  Boolean(e.live) && (e.summary.state === 'running' || e.summary.state === 'waiting');

/**
 * Getting user prompts, hub messages and notes to the agent: what waits for a start (pending prompts
 * and notes), how each delivery ended (queued / sent / not sent) and
 * rate-limit retries (`rate`). The only code that changes those entry fields.
 */
export class PromptDelivery {
  #host: DeliveryHost;
  /** CLIs this code closed because the user was signed out: prompts still in them wait for sign-in too. */
  #signedOut = new WeakSet<BackendSession>();

  constructor(host: DeliveryHost) {
    this.#host = host;
  }

  #system(e: Entry, level: 'info' | 'warn' | 'error', text: string, code?: string): void {
    this.#host.item(e, 'append', systemItem(level, text, code));
  }

  /** Keep a prompt for when the CLI runs, after those already waiting (`first`: a failed one goes ahead of them). */
  #keep(e: Entry, p: PendingPrompt, first = false): void {
    const rest = e.pendingPrompts ?? [];
    e.pendingPrompts = first ? [p, ...rest] : [...rest, p];
    this.#host.save(e);
  }

  /** Take every waiting prompt (oldest first). */
  #take(e: Entry): PendingPrompt[] {
    const list = e.pendingPrompts ?? [];
    e.pendingPrompts = undefined;
    if (list.length) this.#host.save(e);
    return list;
  }

  /** Send the waiting prompts in order; `retryFirst`: the first is the rate-limited one being retried. */
  #sendAll(e: Entry, list: PendingPrompt[], retryFirst = false): void {
    for (const [i, p] of list.entries()) {
      const role: RateRole = i > 0 ? 'behind' : retryFirst ? 'retry' : 'new';
      this.#run(e, p.text, p.source, role, p.itemId, p.files);
    }
  }

  /** session.prompt, after the registry's checks: record the message, then send, queue or keep it. */
  async prompt(e: Entry, text: string, from: PromptSource, images?: PromptImage[]): Promise<void> {
    const queued = busy(e);
    const id = randomUUID();
    const saved = images?.length ? await saveImages(this.#host.dataDir, e.summary.id, images) : undefined;
    this.#host.item(e, 'append', {
      kind: 'user',
      id,
      at: now(),
      text,
      source: from,
      ...(saved?.refs.length ? { images: saved.refs } : {}),
      ...(queued ? { delivery: 'queued' as const } : {}),
    });
    if (!e.live) {
      // Not running: keep the message (after any already waiting); signed-out sessions send it after sign-in (ag-login).
      this.#keep(e, { text, source: from, ...(saved?.files.length ? { files: saved.files } : {}) });
      if (e.summary.statusLine === 'signed out' || e.starting) return;
      await this.#host.retry(e.summary.id);
      return;
    }
    this.#run(e, text, from, 'new', queued ? id : undefined, saved?.files);
  }

  /** session.unsent: send or drop a message that was never delivered because the user stopped the turn. */
  async unsent(e: Entry, itemId: string, action: 'send' | 'discard'): Promise<void> {
    const it = findItem(e, itemId);
    if (it?.kind !== 'user' || it.delivery !== 'not-sent')
      return fail('not_found', 'this message was already sent or discarded');
    if (action === 'discard') {
      this.#host.item(e, 'replace', { ...it, delivery: 'discarded' });
      return;
    }
    // Its images go with it again (read back from the session's image folder).
    const files = it.images?.length
      ? await loadImages(this.#host.dataDir, e.summary.id, it.images).catch(() =>
          fail('not_found', 'an image of this message is no longer available'),
        )
      : undefined;
    if (e.summary.state === 'paused' && !e.summary.parentId)
      this.#host.update(e, { state: 'idle', usagePause: undefined, statusLine: 'your turn' });
    const queued = busy(e);
    this.#host.item(e, 'replace', {
      ...it,
      ...(queued ? { delivery: 'queued' as const } : { delivery: 'sent' as const, sentAt: now() }),
    });
    if (!e.live) {
      this.#keep(e, { text: it.text, source: it.source, ...(files ? { files } : {}) });
      if (e.summary.statusLine === 'signed out' || e.starting) return;
      await this.#host.retry(e.summary.id);
      return;
    }
    this.#run(e, it.text, it.source, 'new', queued ? it.id : undefined, files);
  }

  /** The backend just started: send the prompts that waited for it, in order. False when there were none. */
  sendPending(e: Entry): boolean {
    const list = this.#take(e);
    this.#sendAll(e, list);
    return list.length > 0;
  }

  /** session.retry on a running session: resend the pending prompts now (a rate-limit retry skips its wait). */
  resend(e: Entry): void {
    const retrying = Boolean(e.rate);
    if (e.rate) clearTimeout(e.rate.timer);
    this.#sendAll(e, this.#take(e), retrying);
  }

  /** Stop: a waiting rate-limit retry is dropped with its prompt (the first waiting one). */
  cancelRetry(e: Entry): void {
    if (!e.rate) return;
    clearTimeout(e.rate.timer);
    e.rate = undefined;
    const rest = e.pendingPrompts?.slice(1) ?? [];
    e.pendingPrompts = rest.length ? rest : undefined;
    this.#host.save(e);
    this.#host.update(e, { state: 'idle', statusLine: 'stopped' });
  }

  /** The session stops (archive, close, quit): no retry fires any more. */
  stopRetry(e: Entry): void {
    if (!e.rate) return;
    clearTimeout(e.rate.timer);
    e.rate = undefined;
  }

  /** Notes for the agent, prepended to its next prompt. */
  note(e: Entry, ...texts: string[]): void {
    if (!texts.length) return;
    e.notes = [...(e.notes ?? []), ...texts];
    this.#host.save(e);
  }

  /**
   * Bound hub delivery across both CLI startup and the backend's turn confirmation. `resume: false`:
   * the caller has just started a fresh CLI (spawn retry), so never start another one here.
   */
  async hub(
    to: Entry,
    msg: HubDelivery,
    body: string,
    opts: { resume?: boolean } = {},
  ): Promise<HubPromptResult> {
    const failed = (reason: string): HubPromptResult => ({
      delivered: false,
      started: false,
      state: to.summary.state,
      reason,
    });
    if (msg.deliver === false) return failed('Recorded in the transcript only');
    if (to.summary.archived) return failed('Session is archived');
    if (to.childExternalId) return failed('CLI sub-agents cannot be prompted directly');
    if (to.summary.state === 'paused' && !msg.resumeAfterLimit)
      return failed(limitStatus(to.summary.usagePause ?? {}));
    const activeLimit = () => {
      const hit = this.#host.limit(to.summary.provider);
      return hit && (!hit.resetsAt || Date.parse(hit.resetsAt) > Date.now()) ? hit : undefined;
    };
    const limit = activeLimit();
    if (limit) return failed(limitStatus(limit));
    if (msg.resumeAfterLimit && !to.summary.usagePause) return failed('Session is no longer usage-paused');

    to.hubStop ??= new AbortController();
    const stopped = to.hubStop.signal;
    if (stopped.aborted) return failed(String(stopped.reason));
    const timeout = new AbortController();
    const signal = AbortSignal.any([stopped, timeout.signal, ...(msg.signal ? [msg.signal] : [])]);
    let timer: NodeJS.Timeout | undefined;
    const deliver = async () => {
      if (to.starting) await to.starting;
      // The CLI that reported a limit may still show its limit dialog: nothing can be typed into that.
      const stale =
        !!to.limitLive &&
        to.limitLive === to.live &&
        to.summary.state !== 'running' &&
        to.summary.state !== 'waiting';
      const resuming =
        opts.resume !== false && (!to.live || to.live.isAlive?.() === false || msg.resumeAfterLimit || stale);
      const confirmMs = resuming ? HUB_RESUME_START_MS : HUB_START_MS;
      timer = setTimeout(
        () => timeout.abort(new Error(`Agent did not confirm a turn within ${confirmMs / 1000} seconds`)),
        confirmMs,
      );
      signal.throwIfAborted();
      if (resuming) {
        to.limitLive = undefined;
        await this.#host.resume(to, stopped, msg.resumeAfterLimit || stale);
      }
      signal.throwIfAborted();
      if (!to.live || to.live.isAlive?.() === false)
        throw new Error(
          `Could not ${opts.resume === false ? 'start the session again' : 'resume session'}: ${to.startError ?? to.summary.statusLine ?? 'CLI unavailable'}`,
        );
      const latest = activeLimit();
      if (latest) throw new Error(limitStatus(latest));
      await to.live.deliverHubMessage(body, msg.fromSessionId, signal);
    };

    let abort: (() => void) | undefined;
    try {
      await Promise.race([
        new Promise<never>((_, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
        }),
        deliver(),
      ]);
      if (to.summary.state === 'paused') return failed(limitStatus(to.summary.usagePause ?? {}));
      return { delivered: true, started: true, state: to.summary.state };
    } catch (error) {
      if (to.summary.state === 'paused' && !signal.aborted)
        return failed(limitStatus(to.summary.usagePause ?? {}));
      return failed(error instanceof Error ? error.message : String(error));
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    }
  }

  /** Signed out: the prompt waits for sign-in. */
  signedOut(e: Entry, msg: string): void {
    // Still signed out after a retry (nothing new in between): update that card instead of stacking another.
    const last = e.items.at(-1);
    if (last?.kind === 'system' && last.code === 'auth-expired') {
      this.#host.item(e, 'replace', {
        ...last,
        at: now(),
        text: `${msg}\nStill signed out after the retry.`,
      });
    } else this.#system(e, 'warn', msg, 'auth-expired');
    this.#host.update(e, { state: 'error', statusLine: 'signed out' });
  }

  /** Record what the backend knows about a queued message. */
  #mark(e: Entry, itemId: string, delivery: 'sent' | 'not-sent' | 'unconfirmed'): void {
    const it = findItem(e, itemId);
    if (it?.kind !== 'user' || it.delivery !== 'queued') return;
    this.#host.item(e, 'replace', { ...it, delivery, ...(delivery === 'sent' ? { sentAt: now() } : {}) });
  }

  /** Send a prompt to the live backend without awaiting the turn; failures land in the transcript. */
  #run(
    e: Entry,
    text: string,
    from: PromptSource,
    rate: RateRole,
    queuedId?: string,
    images?: BackendPromptImage[],
  ): void {
    const live = e.live;
    if (!live) return;
    let waiting = queuedId;
    const started = () => {
      if (waiting) this.#mark(e, waiting, 'sent');
      waiting = undefined;
    };
    const sideQuestion = !images?.length && live.isSideQuestion?.(text.trim()) === true;
    const notes = !sideQuestion && e.notes?.length ? `${e.notes.join('\n')}\n\n` : '';
    if (notes) {
      e.notes = [];
      this.#host.save(e);
    }
    if (rate === 'new' && e.rate) {
      clearTimeout(e.rate.timer);
      e.rate = undefined;
    }
    // A failed prompt is kept with its images (and its queued card) for Retry / the sign-in resend.
    const failed: PendingPrompt = {
      text,
      source: from,
      ...(images?.length ? { files: images } : {}),
      ...(queuedId ? { itemId: queuedId } : {}),
    };
    let body = text;
    try {
      body = inlinePrompt(this.#host.dataDir, e.summary.id, text);
    } catch (err) {
      this.#host.log.warn('could not save a long message to a file', { error: String(err) });
    }
    live.prompt(notes + body, from, { onStart: started, ...(images?.length ? { images } : {}) }).then(
      () => {
        started();
        // Only the retried prompt ends its retry: another prompt's success leaves the armed retry running.
        if (rate === 'retry' && e.rate) {
          clearTimeout(e.rate.timer);
          e.rate = undefined;
        }
      },
      (err: Error & { failure?: ErrorClass; cancelled?: boolean }) => {
        if (this.#signedOut.has(live) && !e.closing) {
          // An earlier prompt found the user signed out and closed this CLI: wait for sign-in behind it.
          this.#keep(e, failed);
          return;
        }
        if (err.cancelled && waiting) {
          // Stopped before the CLI ever saw it: say so and offer Send / Discard (never lose it silently).
          this.#mark(e, waiting, 'not-sent');
          return;
        }
        if (err.cancelled || e.closing || !e.live) return;
        const delivery =
          err instanceof RpcFailure
            ? (err.data as { gate?: string; delivery?: string } | undefined)
            : undefined;
        if (delivery?.gate || delivery?.delivery === 'unconfirmed') {
          const canRetry = err instanceof RpcFailure && err.code === 'conflict';
          if (waiting) this.#mark(e, waiting, canRetry ? 'not-sent' : 'unconfirmed');
          this.#system(e, 'error', err.message, canRetry ? 'prompt-not-sent' : 'prompt-delivery-error');
          return;
        }
        started();
        const f = err.failure ?? { code: 'agent-error' };
        if (f.code === 'auth-expired') {
          this.#keep(e, failed, true);
          this.#signedOut.add(live);
          void live.close().catch(() => {});
          e.live = undefined;
          this.signedOut(e, err.message);
          return;
        }
        if (f.code === 'rate-limited') {
          // An earlier prompt's retry is armed (or, for its batch, gave up): wait behind it; only it counts attempts.
          const behindRetry = rate === 'behind' ? e.rate || e.summary.statusLine === 'rate limited' : e.rate;
          if (rate !== 'retry' && behindRetry) {
            this.#keep(e, failed);
            return;
          }
          return this.#rateLimited(e, err.message, f.retryAfterSec, failed);
        }
        if (f.code === 'limit') {
          // The usage strip shows the limit banner (with the CLI's own message and the reset time).
          this.#host.usage(e, {
            limitHit: {
              message: err.message,
              ...(f.resetsAt
                ? { resetsAt: f.resetsAt }
                : f.retryAfterSec
                  ? { retryAfter: f.retryAfterSec }
                  : {}),
            },
          });
          this.#keep(e, failed, true);
          this.#system(e, 'error', err.message, 'limit');
          this.#host.update(e, { state: 'error', statusLine: 'limit reached' });
          return;
        }
        const report = () => {
          // The process died meanwhile: the crash card (registry's exit handling) already explains it.
          if (e.live !== live || e.closing) return;
          this.#system(e, 'error', err.message, 'agent-error');
          this.#host.update(e, { state: 'idle', statusLine: 'error · your turn' });
        };
        // stdout closes a moment before the exit event; give the crash path a chance to win.
        if (/closed stdout|connection closed/i.test(err.message)) setTimeout(report, 500);
        else report();
      },
    );
  }

  /** Rate limited: retry the same prompt after the agent's wait, up to MAX_RATE_RETRIES times. */
  #rateLimited(e: Entry, message: string, retryAfterSec: number | undefined, failed: PendingPrompt): void {
    const attempt = (e.rate?.attempt ?? 0) + 1;
    if (e.rate) clearTimeout(e.rate.timer);
    if (attempt > MAX_RATE_RETRIES) {
      e.rate = undefined;
      this.#keep(e, failed, true);
      this.#system(
        e,
        'error',
        `${message}\nGave up after ${MAX_RATE_RETRIES} attempts.`,
        'rate-limited-final',
      );
      this.#host.update(e, { state: 'error', statusLine: 'rate limited' });
      return;
    }
    const secs = retryAfterSec ?? 15;
    const retryAt = new Date(Date.now() + secs * 1000).toISOString();
    this.#host.item(e, 'append', {
      kind: 'system',
      id: `rate-${e.summary.id}`,
      at: now(),
      level: 'warn',
      code: 'rate-limited',
      text: `${message}\nretrying at ${retryAt} · attempt ${attempt} of ${MAX_RATE_RETRIES}`,
    });
    this.#host.update(e, { state: 'waiting', statusLine: `retrying in ${secs} s` });
    this.#keep(e, failed, true);
    e.rate = {
      attempt,
      timer: setTimeout(() => {
        if (!e.live || e.closing) return;
        this.#sendAll(e, this.#take(e), true);
      }, secs * 1000),
    };
  }
}
