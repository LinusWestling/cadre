import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import {
  type ChatItem,
  type HubPromptResult,
  PROVIDERS,
  type ProviderId,
  type ProviderUsage,
  type SessionSummary,
  type Settings,
  STARTER_TOUR,
  type WhileWorking,
} from '@aieditor/shared';
import { fail, RpcFailure } from '../../core/errors.ts';
import type { Logger } from '../../core/log.ts';
import type { BackendSession, ErrorClass, PromptAuthority } from '../agents/backend.ts';
import { afterDiscard, promptGuidance } from './guidance.ts';
import { loadImages, saveImages } from './images.ts';
import { inlinePrompt } from './longPrompt.ts';
import {
  type HubDelivery,
  type HubDeliveryResult,
  limitStatus,
  type PromptImage,
  type PromptSource,
} from './registry.ts';
import type { Entry, PendingPrompt } from './store.ts';
import { findItem, now, systemItem } from './timeline.ts';

const MAX_RATE_RETRIES = 5;
const HUB_START_MS = 20_000;
const HUB_RESUME_START_MS = 120_000;
const HELD_PROMPT = 'The messages above arrived while you waited for a login.';

/** What prompt delivery needs from the registry that owns the entries. */
export interface DeliveryHost {
  dataDir: string;
  prompts(): Settings['prompts'];
  tasksAvailable(): boolean;
  taskAdmin(e: Entry): boolean;
  shared(e: Entry): boolean;
  log: Logger;
  item(e: Entry, op: 'append' | 'replace', item: ChatItem): void;
  update(e: Entry, patch: Partial<SessionSummary>): void;
  /** The registry owns detaching and draining this CLI, including during shutdown. */
  closeSignedOut(e: Entry, live: BackendSession): void;
  save(e: Entry, immediate?: boolean): Promise<boolean> | undefined;
  usage(e: Entry, raw: unknown): void;
  claimSlot(e: Entry): void;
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
  #order = 0;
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
    const card = p.itemId ? findItem(e, p.itemId) : undefined;
    if (card?.kind === 'user' && card.delivery !== 'queued') {
      const { sentAt: _sent, ...item } = card;
      this.#host.item(e, 'replace', { ...item, delivery: 'queued' });
    }
    const rest = e.pendingPrompts ?? [];
    if (first) {
      const after = rest.findIndex((other) => (other.order ?? Infinity) > (p.order ?? 0));
      e.pendingPrompts = rest.toSpliced(after < 0 ? rest.length : after, 0, p);
    } else e.pendingPrompts = [...rest, p];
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
      this.#run(e, p, role, p.itemId ? 'queue' : undefined);
    }
  }

  /** session.prompt, after the registry's checks: record the message, then send, queue or keep it. */
  async prompt(
    e: Entry,
    text: string,
    from: PromptSource,
    {
      images,
      whileWorking,
      stopped,
      recorded,
      canDeliver,
      clientSendId,
      background,
    }: {
      images?: PromptImage[];
      whileWorking?: WhileWorking;
      stopped?: () => boolean;
      recorded?: () => void;
      canDeliver?: PromptAuthority;
      clientSendId?: string;
      background: boolean;
    },
  ): Promise<void> {
    const id = randomUUID();
    const saved = images?.length ? await saveImages(this.#host.dataDir, e.summary.id, images) : undefined;
    const cancelled = stopped?.() || (canDeliver && !canDeliver());
    if (!cancelled) {
      try {
        this.#host.claimSlot(e);
      } catch (error) {
        // Only this attempt's files are unreferenced. Older messages keep their attachments.
        if (saved) await Promise.allSettled(saved.files.map((file) => rm(file.path, { force: true })));
        throw error;
      }
    }
    const queued = (!e.live || busy(e)) && (saved?.files.length || !e.live?.isSideQuestion?.(text.trim()));
    const delivery = cancelled ? 'not-sent' : 'queued';
    const queueUntil =
      queued && e.summary.state === 'running' && whileWorking !== 'interrupt'
        ? (e.live?.queueUntil?.(text) ?? 'turn')
        : undefined;
    this.#host.item(e, 'append', {
      kind: 'user',
      id,
      at: now(),
      text,
      source: from,
      ...(text.trim() === '/task delete'
        ? {
            deleteTaskId: e.summary.task?.id,
            deleteTaskRevision: e.summary.taskRevision ?? 0,
            deleteTaskRepoId: e.summary.taskRepoId ?? e.summary.repoId,
          }
        : {}),
      ...(clientSendId ? { clientSendId } : {}),
      ...(saved?.refs.length ? { images: saved.refs } : {}),
      delivery,
      ...(queueUntil ? { queueUntil } : {}),
    });
    if (cancelled) return;
    const prompt = {
      text,
      source: from,
      itemId: id,
      ...(canDeliver ? { canDeliver } : {}),
      ...(background ? { background: true } : {}),
      ...(saved ? { files: saved.files, images: saved.refs } : {}),
    };
    if (!e.live) {
      this.#keep(e, prompt);
      if (e.starting) return;
      const started = this.#host.retry(e.summary.id);
      recorded?.();
      await started;
      return;
    }
    if (!background) this.sendReports(e);
    this.#run(e, prompt, 'new', whileWorking);
  }

  /** session.unsent: advance the queue, or send or discard a prompt that Stop dropped. */
  async unsent(e: Entry, itemId: string, action: 'send' | 'discard'): Promise<void> {
    const it = findItem(e, itemId);
    if (it?.kind === 'user' && it.delivery === 'queued' && action === 'send') {
      if (e.summary.state === 'waiting')
        fail(
          'conflict',
          'The agent is waiting for your answer. Answer its request first, then this is sent.',
        );
      if (!e.live && !e.starting && e.pendingPrompts?.some((p) => p.itemId === itemId))
        await this.#host.retry(e.summary.id);
      else if (e.summary.state === 'running' && !e.stopTimer && !e.limitLive) e.live?.sendNow?.(itemId);
      return;
    }
    if (it?.kind !== 'user' || it.delivery !== 'not-sent')
      return fail('not_found', 'this message was already sent or discarded');
    if (action === 'discard') {
      if (e.firstPrompt === itemId) e.firstPrompt = afterDiscard(e.items);
      this.#host.item(e, 'replace', { ...it, delivery: 'discarded' });
      return;
    }
    // Its images go with it again (read back from the session's image folder).
    const stop = e.promptStop;
    const files = it.images?.length
      ? await loadImages(this.#host.dataDir, e.summary.id, it.images).catch(() =>
          fail('not_found', 'an image of this message is no longer available'),
        )
      : undefined;
    if (findItem(e, itemId) !== it || stop !== e.promptStop) return;
    this.#host.claimSlot(e);
    this.#host.item(e, 'replace', { ...it, delivery: 'queued' });
    const prompt = { text: it.text, source: it.source, itemId: it.id, files, images: it.images };
    if (!e.live) {
      this.#keep(e, prompt);
      if (e.starting) return;
      await this.#host.retry(e.summary.id);
      return;
    }
    this.#run(e, prompt, 'new', 'queue');
  }

  /** The backend just started: send the prompts that waited for it, in order. False when there were none. */
  sendPending(e: Entry): boolean {
    this.cancelConnect(e);
    const list = this.#take(e);
    this.#sendAll(e, list);
    return list.length > 0;
  }

  /** The CLI could not start: the messages that wait for it say so in the chat until they are sent. */
  startFailed(e: Entry): void {
    this.cancelConnect(e, true);
    for (const p of e.pendingPrompts ?? []) {
      const it = p.itemId ? findItem(e, p.itemId) : undefined;
      if (it?.kind === 'user' && it.delivery !== 'queued')
        this.#host.item(e, 'replace', { ...it, delivery: 'queued' });
    }
  }

  /** Timer or manual Retry. Remove revoked sends before assigning the retry role to the head. */
  resend(e: Entry): void {
    this.cancelConnect(e);
    const retrying = Boolean(e.rate);
    if (e.rate) clearTimeout(e.rate.timer);
    this.#sendAll(e, this.#take(e), retrying);
  }

  /** Stop: a waiting rate-limit retry is dropped with its prompt (the first waiting one). */
  cancelRetry(e: Entry): void {
    if (!e.rate) return;
    clearTimeout(e.rate.timer);
    e.rate = undefined;
    const first = e.pendingPrompts?.[0];
    if (first?.itemId) this.#mark(e, first.itemId, 'not-sent');
    const rest = e.pendingPrompts?.slice(1) ?? [];
    e.pendingPrompts = rest.length ? rest : undefined;
    this.#host.save(e);
    this.#host.update(e, { state: 'idle', statusLine: 'stopped' });
  }

  /** A mode change or failed launch cancels only what a phone with limited access sent. */
  cancelConnect(e: Entry, failedStart = false): void {
    const pending = e.pendingPrompts;
    if (!pending?.length) return;
    if (e.rate && pending[0]?.canDeliver && !pending[0].canDeliver()) this.cancelRetry(e);
    const rest = e.pendingPrompts?.filter((p) => {
      const may = p.canDeliver?.() ?? 'full';
      if (may === 'full' || (may && !failedStart)) return true;
      if (p.itemId) this.#mark(e, p.itemId, 'not-sent');
      return false;
    });
    e.pendingPrompts = rest?.length ? rest : undefined;
  }

  /** Stop also drops user messages waiting for a CLI to start or resume. */
  cancelPending(e: Entry): void {
    const waiting = e.pendingPrompts;
    if (!waiting?.length) return;
    const rest = waiting.filter((p) => {
      const it = p.itemId ? findItem(e, p.itemId) : undefined;
      if (it?.kind !== 'user' || it.delivery !== 'queued') return true;
      this.#mark(e, it.id, 'not-sent');
      return false;
    });
    if (rest.length === waiting.length) return;
    e.pendingPrompts = rest.length ? rest : undefined;
    this.#host.save(e);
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
  ): Promise<HubDeliveryResult> {
    const failed = (reason: string): HubPromptResult => ({
      delivered: false,
      started: false,
      state: to.summary.state,
      reason,
    });
    if (msg.deliver === false) return failed('Recorded in the transcript only');
    if (to.summary.archived) return failed('Session is archived');
    if (to.childExternalId) return failed('CLI sub-agents cannot be prompted directly');
    const nativeReport =
      msg.direction === 'report' && to.summary.backend === 'claude-native' && msg.keepForRetry !== false;
    const keep = async (reason: string): Promise<HubPromptResult> => {
      if (
        msg.keepForRetry === false ||
        msg.resumeAfterLimit ||
        (msg.direction !== 'message' && !nativeReport)
      )
        return failed(reason);
      const message = {
        fromSessionId: msg.fromSessionId,
        body,
        ...(nativeReport ? { kind: 'report' as const } : {}),
      };
      to.pendingHub = [...(to.pendingHub ?? []), message];
      if (nativeReport) {
        // A concurrent prompt must not hand this off while the wait fallback is still possible.
        this.#saving.add(message);
        const saved = await this.#host.save(to, true);
        this.#saving.delete(message);
        if (!saved) {
          to.pendingHub = to.pendingHub.filter((p) => p !== message);
          return failed('Could not save the report for the parent');
        }
      } else this.#host.save(to);
      return {
        ...failed(nativeReport ? reason : `${reason}. Message kept for session Retry.`),
        queued: true,
      };
    };
    const loginNeeded = () => to.summary.state === 'login-needed';
    const login = {
      started: false,
      state: 'login-needed' as const,
      reason: `The user has to log in to ${PROVIDERS[to.summary.provider].label} again; the session goes on by itself after that`,
      login_needed: {
        provider: to.summary.provider,
        since: to.summary.loginNeededAt ?? now(),
      },
    };
    const hold = (): HubPromptResult => {
      if (msg.direction === 'task') to.heldHub = 'task';
      else to.heldHub ??= true;
      this.note(to, body);
      return { ...login, delivered: false, queued: true };
    };
    // Its CLI may show its login screen, with the user in it: nothing typed now would arrive.
    if (loginNeeded()) return hold();
    if (to.summary.state === 'paused' && !msg.resumeAfterLimit)
      return keep(limitStatus(to.summary.usagePause ?? {}));
    const activeLimit = () => {
      const hit = this.#host.limit(to.summary.provider);
      return hit && (!hit.resetsAt || Date.parse(hit.resetsAt) > Date.now()) ? hit : undefined;
    };
    const limit = activeLimit();
    if (limit) return keep(limitStatus(limit));
    if (msg.resumeAfterLimit && !to.summary.usagePause) return failed('Session is no longer usage-paused');

    to.hubStop ??= new AbortController();
    const stopped = to.hubStop.signal;
    if (stopped.aborted) return failed(String(stopped.reason));
    const busy = !nativeReport && this.#queueWhileBusy(to, msg, body, stopped);
    if (busy) return busy;
    const timeout = new AbortController();
    const signal = AbortSignal.any([stopped, timeout.signal, ...(msg.signal ? [msg.signal] : [])]);
    let timer: NodeJS.Timeout | undefined;
    let handedOver = false;
    let backendFailure: ErrorClass | undefined;
    const deliver = async () => {
      if (to.starting) await to.starting;
      signal.throwIfAborted();
      // That start found the login expired: another one now would only find the same.
      if (loginNeeded()) throw new Error(login.reason);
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
      if (resuming) await this.#host.resume(to, stopped, msg.resumeAfterLimit || stale);
      signal.throwIfAborted();
      if (!to.live || to.live.isAlive?.() === false)
        throw new Error(
          `Could not ${opts.resume === false ? 'start the session again' : 'resume session'}: ${to.startError ?? to.summary.statusLine ?? 'CLI unavailable'}`,
        );
      const latest = activeLimit();
      if (latest) throw new Error(limitStatus(latest));
      this.#host.claimSlot(to);
      if (nativeReport) return; // Queue outside the race: a Stop during persistence must not enqueue twice.
      const live = to.live;
      const guidance = msg.direction === 'task' ? to.pluginGuidance : undefined;
      if (guidance) delete to.pluginGuidance;
      handedOver = true;
      await live
        .deliverHubMessage((guidance ?? '') + body, msg.fromSessionId, signal)
        .catch((error: Error & { failure?: ErrorClass }) => {
          if (guidance && to.live === live) to.pluginGuidance = guidance;
          backendFailure = error.failure;
          if (error.failure?.code === 'auth-expired') this.#closeSignedOut(to, live);
          throw error;
        });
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
      if (nativeReport) {
        clearTimeout(timer);
        const queued = await keep('Waiting for Claude to pick up the report');
        this.sendReports(to);
        return queued;
      }
      if (to.summary.state === 'paused') return failed(limitStatus(to.summary.usagePause ?? {}));
      // The turn it started ended on the login: the CLI has the message and goes on with it.
      if (loginNeeded()) return { ...login, delivered: true, queued: true };
      if (to.summary.state === 'error')
        return { ...failed(`No turn started: ${to.summary.statusLine ?? 'error'}`), delivered: true };
      return { delivered: true, started: true, state: to.summary.state };
    } catch (error) {
      if (loginNeeded()) return hold();
      const reason = error instanceof Error ? error.message : String(error);
      if (nativeReport && timeout.signal.aborted) return keep(reason);
      const refused = backendFailure?.code === 'limit' || backendFailure?.code === 'rate-limited';
      // Stop can win while launch is pending. Before handover no CLI could have accepted the body.
      if (
        (!handedOver && (!signal.aborted || (stopped.aborted && !to.closing && !to.summary.archived))) ||
        (refused && (!signal.aborted || to.summary.state === 'paused'))
      )
        return keep(reason);
      if (
        handedOver &&
        (timeout.signal.aborted ||
          (error as { data?: { delivery?: string } } | null)?.data?.delivery === 'unconfirmed')
      ) {
        const warning = `Hub message delivery unconfirmed. ${reason}`;
        this.#system(to, 'warn', warning, 'hub-unconfirmed');
        return { ...failed(warning), unconfirmed: true };
      }
      if (to.summary.state === 'paused' && !signal.aborted)
        return failed(limitStatus(to.summary.usagePause ?? {}));
      return failed(reason);
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    }
  }

  /**
   * A live session in the middle of a turn: its backend holds the message until that turn ends (ACP queue,
   * native asyncRewake), which can take far longer than the confirm timeout. Hand it over without a timeout
   * and answer queued, so the sender neither waits nor sends it again. The sender was told it is kept, so if the
   * backend lets go of it (a stop, a usage pause, shutdown, a closed CLI) it becomes a note on the next prompt.
   * Not when the CLI may already have it (steering accepted but not confirmed): a note would send it twice.
   */
  #queueWhileBusy(
    to: Entry,
    msg: HubDelivery,
    body: string,
    stopped: AbortSignal,
  ): HubPromptResult | undefined {
    const state = to.summary.state;
    const live = to.live;
    if (state !== 'running' && state !== 'waiting') return undefined;
    if (to.starting || msg.resumeAfterLimit || !live || live.isAlive?.() === false) return undefined;
    void live.deliverHubMessage(body, msg.fromSessionId, stopped).catch((error: unknown) => {
      const unconfirmed =
        (error as { data?: { delivery?: string } } | null)?.data?.delivery === 'unconfirmed';
      this.#host.log.warn('hub message held for a busy session was not taken', {
        session: to.summary.id,
        error: String(error),
        unconfirmed,
      });
      if (unconfirmed)
        this.#system(
          to,
          'warn',
          'The agent did not confirm the queued hub message. Check its conversation before sending again.',
          'hub-unconfirmed',
        );
      else this.note(to, body);
    });
    return {
      delivered: false,
      started: false,
      queued: true,
      state,
      reason: 'The session is busy: the message is kept and its CLI gets it as soon as it can take it',
    };
  }

  // Claude's hook takes the message out of its queue only on pickup. A confirmation deadline would
  // abort that queue and lose the report. Keep the envelope with the parent until the hook takes it,
  // even if the child archives or the parent has to start again. Retry must not add a second waiter.
  // Restart delivery is at least once. A crash between hook pickup and saving the removal
  // can replay the report because the hook has no durable receipt.
  readonly #saving = new WeakSet<object>();
  readonly #sending = new WeakMap<object, BackendSession>();

  sendReports(e: Entry): void {
    const live = e.live;
    if (!e.pendingHub?.length || !live || e.closing || e.summary.archived || live.isAlive?.() === false)
      return;
    for (const report of e.pendingHub) {
      if (report.kind !== 'report' || this.#saving.has(report) || this.#sending.get(report) === live)
        continue;
      e.hubStop ??= new AbortController();
      if (e.hubStop.signal.aborted) return;
      this.#sending.set(report, live);
      void live.deliverHubMessage(report.body, report.fromSessionId, e.hubStop.signal).then(
        () => {
          e.pendingHub = e.pendingHub?.filter((p) => p !== report) ?? [];
          this.#host.save(e, true);
        },
        () => {
          if (this.#sending.get(report) === live) this.#sending.delete(report);
        },
      );
    }
  }

  /** Send refused direct messages over the hub transport when the session is retried. */
  async retryHub(e: Entry, signal: AbortSignal): Promise<void> {
    this.sendReports(e);
    const waiting = e.pendingHub?.filter((p) => p.kind !== 'report') ?? [];
    for (const message of waiting) {
      if (signal.aborted || !e.live) return;
      if (!e.pendingHub?.includes(message)) continue;
      e.pendingHub = e.pendingHub.filter((p) => p !== message);
      this.#host.save(e);
      const result = await this.hub(
        e,
        {
          fromSessionId: message.fromSessionId,
          toSessionId: e.summary.id,
          direction: 'message',
          text: message.body,
          signal,
        },
        message.body,
        { resume: false },
      );
      if (!result.started && !result.queued && !result.unconfirmed)
        this.#system(
          e,
          'warn',
          `Hub message delivery was not confirmed. ${result.reason ?? ''}`,
          'hub-unconfirmed',
        );
    }
  }

  /** Back at work without a restart (the user logged in inside the CLI): send the hub messages kept meanwhile. */
  releaseHeld(e: Entry): void {
    if (!e.heldHub || !e.live) return;
    this.#run(e, { text: HELD_PROMPT, source: 'desktop' }, 'new');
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
    this.#host.update(e, { state: 'login-needed', statusLine: 'login needed' });
  }

  /** An ACP agent that lost its login: the next start uses the new one, what is still in this CLI waits for it. */
  #closeSignedOut(e: Entry, live: BackendSession): void {
    this.#signedOut.add(live);
    this.#host.closeSignedOut(e, live);
  }

  /** Record what the backend knows about a queued message. */
  #mark(e: Entry, itemId: string, delivery: 'sent' | 'not-sent' | 'unconfirmed'): void {
    const it = findItem(e, itemId);
    if (it?.kind !== 'user' || it.delivery !== 'queued') return;
    this.#host.item(e, 'replace', { ...it, delivery, ...(delivery === 'sent' ? { sentAt: now() } : {}) });
  }

  /** Send a prompt to the live backend without awaiting the turn; failures land in the transcript. */
  #run(e: Entry, prompt: PendingPrompt, rate: RateRole, whileWorking?: WhileWorking): void {
    const { text, source: from, itemId: queuedId, files: images, canDeliver } = prompt;
    const live = e.live;
    if (!live) return;
    if (canDeliver && !canDeliver()) {
      if (queuedId) this.#mark(e, queuedId, 'not-sent');
      return;
    }
    const item = queuedId ? findItem(e, queuedId) : undefined;
    let waiting = item?.kind === 'user' && item.delivery === 'queued' ? queuedId : undefined;
    let advice: ReturnType<typeof promptGuidance> | undefined;
    let accepted = false;
    const started = () => {
      accepted = true;
      guidance = undefined;
      // Queued commands can still be cancelled. Change offer eligibility only once the CLI takes the message.
      if (advice) {
        if (advice.replacesOffer && e.summary.taskOffer) this.#host.update(e, { taskOffer: undefined });
        e.canOfferTask = advice.canOffer ? 'create' : advice.canExtend ? 'extend' : undefined;
        advice = undefined;
      }
      if (queuedId && e.firstPrompt === queuedId) delete e.firstPrompt;
      if (waiting) this.#mark(e, waiting, 'sent');
      waiting = undefined;
    };
    const sideQuestion = !images?.length && live.isSideQuestion?.(text.trim()) === true;
    const heldTask = !sideQuestion && e.heldHub === 'task' && !!e.notes?.length;
    const regularPrompt =
      queuedId && !prompt.background && !text.trimStart().startsWith('/') && text.trim() !== STARTER_TOUR;
    let guidance = !sideQuestion && (heldTask || regularPrompt) ? e.pluginGuidance : undefined;
    // A batch can dispatch several queued prompts before the first onStart arrives.
    if (guidance) delete e.pluginGuidance;
    const notes = !sideQuestion && e.notes?.length ? `${e.notes.join('\n')}\n\n` : '';
    const taken = notes ? { notes: e.notes ?? [], hub: e.heldHub } : undefined;
    if (notes) {
      e.notes = [];
      e.heldHub = undefined;
      this.#host.save(e);
    }
    if (rate === 'new' && e.rate) {
      clearTimeout(e.rate.timer);
      e.rate = undefined;
    }
    // A failed prompt is kept with its images (and its queued card) for Retry / the sign-in resend.
    const failed = { ...prompt, order: ++this.#order };
    // The CLI did not take the prompt: its notes (and the hub messages among them) go with the next one.
    const restoreNotes = () => {
      if (!taken) return;
      e.notes = [...taken.notes, ...(e.notes ?? [])];
      if (taken.hub === 'task') e.heldHub = 'task';
      else e.heldHub ??= taken.hub;
      this.#host.save(e);
    };
    let body = text;
    try {
      body = inlinePrompt(this.#host.dataDir, e.summary.id, text);
    } catch (err) {
      this.#host.log.warn('could not save a long message to a file', { error: String(err) });
    }
    if (!prompt.background && queuedId && item?.kind === 'user' && e.hubConnected && !sideQuestion) {
      if (e.firstPrompt === true) {
        e.firstPrompt = queuedId;
        this.#host.save(e);
      }
      const first = e.firstPrompt === queuedId;
      advice = promptGuidance(
        text,
        this.#host.prompts(),
        first,
        this.#host.tasksAvailable() ? Boolean(e.summary.task) : undefined,
        first && this.#host.shared(e),
        this.#host.taskAdmin(e),
      );
    }
    const prefix = heldTask ? (guidance ?? '') + notes : notes + (guidance ?? '');
    const result = live.prompt(prefix + (advice?.prefix ?? '') + body, from, {
      onStart: started,
      canDeliver: canDeliver && (() => e.live === live && canDeliver()),
      images,
      itemId: queuedId,
      whileWorking,
    });
    void result.then(
      () => {
        started();
        // Only the retried prompt ends its retry: another prompt's success leaves the armed retry running.
        if (rate === 'retry' && e.rate) {
          clearTimeout(e.rate.timer);
          e.rate = undefined;
        }
      },
      (err: Error & { failure?: ErrorClass; cancelled?: boolean; notSent?: boolean }) => {
        if (guidance && e.live === live) e.pluginGuidance = guidance;
        if (err.cancelled) {
          if (waiting || (heldTask && !accepted)) restoreNotes();
          // Stopped before the CLI ever saw it: say so and offer Send / Discard (never lose it silently).
          if (waiting) this.#mark(e, waiting, 'not-sent');
          return;
        }
        const delivery =
          err instanceof RpcFailure
            ? (err.data as { gate?: string; delivery?: string } | undefined)
            : undefined;
        if (
          delivery?.gate ||
          delivery?.delivery === 'unconfirmed' ||
          (err instanceof RpcFailure && err.code === 'bad_request')
        ) {
          const canRetry =
            delivery?.delivery !== 'unconfirmed' &&
            err instanceof RpcFailure &&
            (err.code === 'conflict' ||
              err.code === 'bad_request' ||
              delivery?.gate === 'dialog-after-paste');
          if (canRetry) restoreNotes();
          if (waiting) this.#mark(e, waiting, canRetry ? 'not-sent' : 'unconfirmed');
          this.#system(e, 'error', err.message, canRetry ? 'prompt-not-sent' : 'prompt-delivery-error');
          return;
        }
        if (this.#signedOut.has(live) && !e.closing) {
          // An earlier prompt found the user signed out and closed this CLI: wait for sign-in behind it.
          restoreNotes();
          this.#keep(e, failed);
          return;
        }
        // `notSent`: the CLI exited before the backend handed this one over, so it can be sent again.
        if (err.notSent || e.closing || !e.live) {
          if (err.notSent && (waiting || (heldTask && !accepted))) restoreNotes();
          if (waiting) this.#mark(e, waiting, err.notSent ? 'not-sent' : 'unconfirmed');
          return;
        }
        const f = err.failure ?? { code: 'agent-error' };
        if (f.code === 'auth-expired') {
          restoreNotes();
          this.#keep(e, failed, true);
          this.#closeSignedOut(e, live);
          this.signedOut(e, err.message);
          return;
        }
        if (f.code === 'rate-limited') {
          restoreNotes();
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
          restoreNotes();
          this.#keep(e, failed, true);
          this.#system(e, 'error', err.message, 'limit');
          this.#host.update(e, { state: 'error', statusLine: 'limit reached' });
          return;
        }
        if (waiting) this.#mark(e, waiting, 'unconfirmed');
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
        this.resend(e);
      }, secs * 1000),
    };
  }
}
