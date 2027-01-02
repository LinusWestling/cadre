import { randomUUID } from 'node:crypto';
import type { SessionState } from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import type { Logger } from '../../../core/log.ts';
import type { Pty } from '../../terminal/index.ts';
import type { BackendSink, PromptHooks } from '../backend.ts';
import {
  analyzeScreen,
  BLOCK_MESSAGES,
  ENTER,
  type GateBlock,
  GateError,
  type GateState,
  hasImages,
  imageNote,
  isSideQuestion,
  pasteShown,
  planInjection,
  promptMatches,
  sanitizePrompt,
} from './gate.ts';
import type { HeadlessScreen } from './screen.ts';
import { PagedAnswer, readSideQuestion, sidePanelOpen } from './sideQuestion.ts';
import type { NativeTiming } from './timing.ts';

/** What prompt delivery needs from its session. */
export interface DeliveryHost {
  sessionId: string;
  gate: GateState;
  screen: HeadlessScreen;
  sink: BackendSink;
  log: Logger;
  timing: NativeTiming;
  state(): SessionState;
  setState(state: SessionState, statusLine?: string): void;
  closed(): boolean;
  compacting(): boolean;
  /** Send a single Esc if the terminal still shows a safe, active turn. */
  interrupt(shouldSend: () => boolean): Promise<boolean | undefined>;
  turn(): number;
  /** Claude took a typed prompt and has not begun to answer: Esc now would put it back in the input box. */
  unanswered(): boolean;
  /** Bumped on every (re)spawn: a side answer from an older process is not waited for. */
  generation(): number;
  /** The live PTY; throws the gate's `exited` error when there is none. */
  pty(): Pty;
  /** The queued message (`attention().queued`) changed. */
  queuedChanged(): void;
}

interface Held {
  startupPrefix?: () => string;
  dropped: boolean;
  /** Wants the running turn stopped first: by the follow-up setting, or by Send now. */
  interrupt?: 'setting' | 'now';
  canDeliver?: PromptHooks['canDeliver'];
  delivery?: TrackedPrompt;
}

/** `canDeliver` is read before every step that could interrupt or type: a phone can lose its access meanwhile. */
function hold(canDeliver: PromptHooks['canDeliver'], delivery: TrackedPrompt | undefined): Held {
  let stopped = false;
  return {
    get dropped() {
      return stopped || canDeliver?.() === false;
    },
    set dropped(value) {
      stopped = value;
    },
    canDeliver,
    ...(delivery ? { delivery } : {}),
  };
}

interface TrackedPrompt {
  itemId: string;
  sent(): void;
  reject(error: unknown): void;
}

interface Confirm {
  text: string;
  from: 'desktop' | 'device';
  resolve: () => void;
  /** Typed during a turn: Claude holds it in its own queue and submits it later. */
  queuedInClaude: boolean;
  /** Asked again when Claude's queue is lost and this is typed anew. */
  canDeliver?: PromptHooks['canDeliver'];
  delivery?: TrackedPrompt;
}

/** How long Claude may take to answer a side question, and reading a long answer may take. */
const SIDE_ANSWER_MS = 60_000;
const SIDE_SCROLL_MS = 15_000;
const SIDE_INCOMPLETE =
  '(Part of this long answer may be missing: it could not be read to the end for certain.)';
const ARROW_DOWN = '\x1b[B';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();

/**
 * The daemon's writes into Claude's input box (§4.3 rules 1–6): one serialized paste at a time,
 * confirmed by UserPromptSubmit (or the screen), with `/btw` side answers read off the screen.
 * gate.ts decides whether a write is allowed; this module waits, writes and confirms.
 */
export class PromptDelivery {
  readonly #host: DeliveryHost;
  /** Prompts not yet typed into Claude, in order; Stop marks them dropped. */
  readonly #held = new Set<Held>();
  #replay: Confirm[] = [];
  #sendQueued?: string;
  #interrupting = false;
  #chain: Promise<void> = Promise.resolve();
  readonly #confirms = new Set<Confirm>();
  /** The message held until Claude's input box is free (a dialog or startup in the way). */
  #queued: { text: string; dropped: boolean; startupOrDialog?: boolean } | null = null;
  /** A dropped paste can still appear after Stop. Do not mix it with another message. */
  #abandoned: { generation: number; revision: number; lead: string } | undefined;

  constructor(host: DeliveryHost) {
    this.#host = host;
  }

  /** The message waiting for Claude's input box, for the attention card. */
  /** A message is waiting to be typed (held behind a dialog or a turn): closing the CLI now would lose it. */
  get waiting(): boolean {
    return (
      this.#held.size > 0 ||
      this.#queued !== null ||
      this.#replay.length > 0 ||
      [...this.#confirms].some((c) => c.queuedInClaude && c.delivery)
    );
  }

  get queued(): string | null {
    return this.#queued?.text ?? null;
  }

  /**
   * Rules 1–6 of §4.3. Throws `conflict` with the reason when the gate is closed; never retries.
   * Writes are serialized. Plain follow-ups use Claude's live queue, and /btw opens a side panel.
   * Other slash commands wait for idle. Approvals and unreadable input still block terminal writes.
   */
  async prompt(text: string, from: 'desktop' | 'device', hooks?: PromptHooks): Promise<void> {
    let clean: string;
    try {
      clean = sanitizePrompt(text + imageNote(hooks?.images?.map((i) => i.path) ?? []), true).text;
    } catch (e) {
      throw new RpcFailure('bad_request', (e as Error).message);
    }
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const done = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const delivery = hooks?.itemId
      ? {
          itemId: hooks.itemId,
          sent: () => {
            hooks.onStart?.();
            resolve();
          },
          reject,
        }
      : undefined;
    const held = hold(hooks?.canDeliver, delivery);
    if (hooks?.startupPrefix) held.startupPrefix = hooks.startupPrefix;
    if (
      hooks?.whileWorking === 'interrupt' &&
      this.#host.state() === 'running' &&
      !this.#interrupting &&
      !isSideQuestion(clean)
    )
      held.interrupt = 'setting';
    this.#held.add(held);
    void this.#serialize(async () => {
      try {
        await this.#prepare(held, /^[!/]/.test(clean.trimStart()) && !isSideQuestion(clean));
        const queued = await this.#inject(clean, from, held, delivery?.sent ?? hooks?.onStart);
        if (!queued || !delivery) resolve();
      } finally {
        this.#held.delete(held);
      }
    }).catch(reject);
    return done;
  }

  #serialize(run: () => Promise<void>): Promise<void> {
    const next = this.#chain.then(run);
    this.#chain = next.catch(() => {});
    return next;
  }

  get awaitingStartup(): boolean {
    return !this.#host.gate.ready || [...this.#held].some((h) => h.startupPrefix && !h.dropped);
  }

  discardStartupPrompt(itemId: string): boolean {
    const { gate } = this.#host;
    if (gate.ready || gate.injecting || this.#host.closed()) return false;
    const held = [...this.#held].find((h) => h.delivery?.itemId === itemId);
    if (!held || held.dropped) return false;
    held.dropped = true;
    return true;
  }

  sendNow(itemId: string): void {
    if (this.#interrupting || this.#host.state() !== 'running') return;
    const held = [...this.#held].find((h) => h.delivery?.itemId === itemId);
    if (held) {
      held.interrupt = 'now';
    } else if (!this.#host.compacting() && this.#inClaude(itemId)) {
      this.#sendQueued = itemId;
      // If the head is already waiting, it sees the flag. Otherwise wake the delivery chain.
      void this.#serialize(() => this.#prepare({ dropped: false }, false)).catch(() => {});
    }
  }

  #inClaude(itemId: string): boolean {
    return [...this.#confirms].some((c) => c.delivery?.itemId === itemId && c.queuedInClaude);
  }

  async #prepare(held: Held, waitForTurn: boolean): Promise<void> {
    const host = this.#host;
    while (!host.closed() && !held.dropped) {
      const state = host.state();
      const target = this.#sendQueued;
      const requested = () =>
        (target && this.#inClaude(target)) || [...this.#held].some((h) => h.interrupt && !h.dropped);
      if (state === 'running' && host.unanswered() && !host.compacting()) {
        // Sent right behind a message Claude has just taken: it waits its turn. Send now waits for the answer.
        for (const h of this.#held) if (h.interrupt === 'setting') h.interrupt = undefined;
        if (requested()) {
          await sleep(100);
          continue;
        }
      }
      if (requested() && state === 'running' && !host.compacting()) {
        this.#sendQueued = undefined;
        this.#interrupting = true;
        const turn = host.turn();
        const shouldSend = () =>
          !held.dropped && host.turn() === turn && !host.unanswered() && Boolean(requested());
        // A hook can announce work just before the spinner appears. Give the screen a moment.
        const end = Date.now() + 3000;
        try {
          while (shouldSend() && host.state() === 'running' && Date.now() < end) {
            if ((await host.interrupt(shouldSend)) !== false) break;
            await sleep(100);
          }
          // With or without confirmation, the next paste waits until Claude leaves that turn.
          while (
            !held.dropped &&
            !host.closed() &&
            (host.state() === 'running' || host.state() === 'waiting')
          )
            await sleep(100);
        } finally {
          for (const h of this.#held) h.interrupt = undefined;
          this.#interrupting = false;
        }
        continue;
      }
      // During compaction Claude can still accept plain text in its live queue. Never Esc
      // the compactor. If the input is unavailable, keep the interrupt for when work resumes.
      if (host.compacting() && held.interrupt && !waitForTurn && state === 'running') {
        const screen = await host.screen.state();
        if (!host.compacting()) continue;
        if (host.state() === 'running' && !host.gate.check(screen, Date.now())) break;
      }
      if (state === 'waiting' || host.compacting() || host.gate.dialogTools.size) {
        // A terminal dialog can return a draft without a hook changing our waiting state.
        if (state === 'waiting' && host.gate.check(await host.screen.state(), Date.now()) === 'draft') break;
        await sleep(100);
        continue;
      }
      // Restore prompts that Claude dropped before advancing past them in the queue.
      const replay = this.#replay.shift();
      if (replay) {
        const input = hold(replay.canDeliver, replay.delivery);
        this.#held.add(input);
        try {
          await this.#inject(replay.text, replay.from, input, replay.delivery?.sent);
        } catch (error) {
          replay.delivery?.reject(error);
        } finally {
          this.#held.delete(input);
        }
        continue;
      }
      if (!waitForTurn || state !== 'running') break;
      await sleep(100);
    }
    if (held.dropped) throw notSent();
    if (host.state() !== 'running') {
      // A natural turn boundary also satisfies the request that was made during that turn.
      for (const h of this.#held) h.interrupt = undefined;
      this.#sendQueued = undefined;
    }
  }

  /**
   * Stop: messages waiting for this turn to end are never sent (the chat offers Send now / Discard).
   * Return true only for the startup/dialog queue. A running turn still needs Esc during image reads.
   */
  cancel(): boolean {
    for (const h of this.#held) h.dropped = true;
    this.#sendQueued = undefined;
    this.dropQueuedInClaude(false);
    if (!this.#queued) return false;
    this.#queued.dropped = true;
    return !!this.#queued.startupOrDialog;
  }

  /** The CLI is replaced on purpose: what its own queue still held is typed into the new one. */
  restart(spawn: () => void): void {
    this.dropQueuedInClaude(true);
    const replay = this.#replay.splice(0);
    try {
      spawn();
    } catch (error) {
      for (const c of replay) c.delivery?.reject(error);
      throw error;
    }
    this.#replay.push(...replay);
    if (replay.length) void this.#serialize(() => this.#prepare({ dropped: false }, false)).catch(() => {});
  }

  /** A new or exited process: no earlier paste can be confirmed any more. */
  resetConfirms(): void {
    this.dropQueuedInClaude(false);
    this.#confirms.clear();
  }

  /**
   * Claude's turn was interrupted (Esc / Stop) and its own queue went with it: the prompts it held are
   * never submitted, so a later identical prompt typed in the terminal must not be taken for ours.
   */
  dropQueuedInClaude(replay = this.#interrupting): void {
    for (const c of this.#confirms) {
      if (!c.queuedInClaude) continue;
      this.#confirms.delete(c);
      if (replay) this.#replay.push(c);
      else c.delivery?.reject(notSent());
    }
    if (!replay) for (const c of this.#replay.splice(0)) c.delivery?.reject(notSent());
  }

  /** UserPromptSubmit of a side question this module sent: it is not a turn. */
  confirmSide(prompt: string): boolean {
    const side = [...this.#confirms].find((c) => isSideQuestion(c.text) && promptMatches(c.text, prompt));
    if (!side) return false;
    side.resolve();
    this.#confirms.delete(side);
    return true;
  }

  /** UserPromptSubmit of a prompt this module sent (the registry already recorded it). */
  confirm(prompt: string): boolean {
    // Identical captions and collapsed long pastes share a hook representation. Consume one in Enter order.
    const c = [...this.#confirms].find((candidate) => promptMatches(candidate.text, prompt));
    if (!c) return false;
    c.resolve();
    c.delivery?.sent();
    this.#confirms.delete(c);
    return true;
  }

  /** Waits for the current turn to end before a command that must not land mid-turn (queued, cancellable). */
  async waitIdle(text: string, what: 'model' | 'effort'): Promise<void> {
    const host = this.#host;
    if (host.state() !== 'running' && host.state() !== 'waiting') return;
    const q = { text, dropped: false };
    this.#queued = q;
    host.queuedChanged();
    const end = Date.now() + host.timing.queueMs;
    try {
      const cancelled = () => new RpcFailure('conflict', `The queued ${what} switch was cancelled`);
      while ((host.state() === 'running' || host.state() === 'waiting') && !host.closed()) {
        if (q.dropped) throw cancelled();
        if (Date.now() > end)
          throw new RpcFailure('conflict', `Claude is still working: switch the ${what} when it is done`);
        await sleep(150);
      }
      if (q.dropped) throw cancelled();
    } finally {
      if (this.#queued === q) {
        this.#queued = null;
        host.queuedChanged();
      }
    }
  }

  async #inject(
    clean: string,
    from: 'desktop' | 'device',
    held: Held,
    onStart: (() => void) | undefined,
  ): Promise<boolean> {
    const host = this.#host;
    const block = await this.#waitForInput(clean, held);
    if (held.dropped) throw notSent();
    if (block) throw new RpcFailure('conflict', BLOCK_MESSAGES[block], { gate: block });
    if (held.startupPrefix) {
      const prefix = held.startupPrefix();
      delete held.startupPrefix;
      if (prefix) {
        try {
          clean = sanitizePrompt(prefix + clean, true).text;
        } catch (error) {
          throw new RpcFailure('bad_request', (error as Error).message);
        }
      }
    }
    const sideQuestion = isSideQuestion(clean);
    let queuedInClaude = false;
    const generation = host.generation();
    const keyboardAt = host.gate.lastKeyboardAt;
    const revision = host.gate.keyboardRevision;
    host.gate.injecting = true;
    let confirm: Confirm | null = null;
    let accepted = false;
    try {
      const plan = planInjection(clean);
      const pty = host.pty();
      if (plan.lead) pty.write(plan.lead);
      pty.write(plan.paste);
      const images = hasImages(clean);
      if (images) this.#abandoned = { generation, revision, lead: plan.lead };
      await sleep(host.timing.settleMs);
      const ownsPaste = () =>
        !host.closed() &&
        generation === host.generation() &&
        !host.gate.exited &&
        revision === host.gate.keyboardRevision;
      const screen = images
        ? await this.#imagesRead(plan.lead, held, ownsPaste, revision)
        : await host.screen.state();
      this.#abandoned = undefined;
      const again = host.gate.check(screen, Date.now(), 'enter');
      if (held.dropped) throw notSent();
      if (!ownsPaste()) throw this.#pasteInterrupted(revision);
      if (again) {
        throw new GateError(
          'dialog-after-paste',
          `${BLOCK_MESSAGES[again]}. Your text is in Claude’s input box but was not sent.`,
        );
      }
      // A turn can finish while the image is loading. Only Enter puts this paste into Claude's queue.
      queuedInClaude = host.state() === 'running' && !sideQuestion;
      const confirmed = new Promise<void>((resolve) => {
        confirm = {
          text: clean,
          from,
          resolve,
          queuedInClaude,
          canDeliver: held.canDeliver,
          delivery: queuedInClaude ? held.delivery : undefined,
        };
        this.#confirms.add(confirm);
      });
      this.#held.delete(held);
      pty.write(plan.enter);
      if (sideQuestion) {
        await this.#showSideAnswer(clean, generation, keyboardAt, onStart);
      } else {
        // Only our own text, and only while nobody typed and no Stop took it back.
        const mayRepeat = () => !!confirm && this.#confirms.has(confirm) && !held.dropped && ownsPaste();
        const started = queuedInClaude && held.delivery ? undefined : onStart;
        await this.#confirmSent(confirmed, clean, queuedInClaude, started, mayRepeat);
      }
      accepted = true;
      // Send now was pressed while this was being typed.
      if (queuedInClaude && held.interrupt === 'now' && held.delivery) this.sendNow(held.delivery.itemId);
      return queuedInClaude;
    } catch (e) {
      if (e instanceof RpcFailure) throw e;
      const ge = e as GateError;
      host.log.warn('prompt not delivered', { session: host.sessionId, code: ge.code });
      throw new RpcFailure('agent_failed', ge.message, { gate: ge.code });
    } finally {
      // A prompt queued by Claude fires UserPromptSubmit only when Claude picks it up.
      if (confirm && (!queuedInClaude || !accepted)) this.#confirms.delete(confirm);
      host.gate.injecting = false;
    }
  }

  #pasteInterrupted(revision: number) {
    const typed = revision !== this.#host.gate.keyboardRevision;
    return new RpcFailure(
      typed ? 'agent_failed' : 'conflict',
      'The terminal changed during the paste. Check it before sending again.',
      { gate: typed ? 'not-confirmed' : 'dialog-after-paste', beforeEnter: true },
    );
  }

  /** Claude ignores Enter while it reads the images of a paste: a big one takes a second, more on a busy computer. */
  async #imagesRead(lead: string, held: Held, ownsPaste: () => boolean, revision: number) {
    const host = this.#host;
    const start = Date.now();
    const q = { text: 'Preparing images in Claude…', dropped: false };
    host.gate.injecting = 'reading-images';
    try {
      for (;;) {
        const screen = await host.screen.state();
        if (held.dropped || q.dropped) throw notSent();
        if (!ownsPaste()) throw this.#pasteInterrupted(revision);
        // Claude may ask for permission while decoding an image. Keep the queue until the dialog is answered.
        if (!host.gate.check(screen, Date.now(), 'enter') && pasteShown(screen.input.draft, lead))
          return screen;
        const elapsed = Date.now() - start;
        if (elapsed >= host.timing.queueMs)
          throw new GateError(
            'dialog-after-paste',
            'Claude has not shown the images. Check the terminal before sending again.',
          );
        if (!this.#queued && elapsed >= host.timing.imagesMs) {
          this.#queued = q;
          host.queuedChanged();
        }
        await sleep(50);
      }
    } finally {
      host.gate.injecting = true;
      if (this.#queued === q) {
        this.#queued = null;
        host.queuedChanged();
      }
    }
  }

  /**
   * Did Enter go through? UserPromptSubmit says so for ordinary prompts, but Claude's built-in
   * commands (`/compact`, `/clear`, `/model`, …) never fire it. So the input box is the fallback:
   * emptied (or replaced by the command's own picker) means Claude took the text. Only text still
   * sitting in the box is a failure; a screen we can't read is reported as unknown, not as unsent.
   */
  async #confirmSent(
    confirmed: Promise<void>,
    text: string,
    queuedInClaude: boolean,
    onStart: (() => void) | undefined,
    mayRepeat: () => boolean,
  ): Promise<void> {
    const host = this.#host;
    let hooked = false;
    let repeated = false;
    void confirmed.then(() => {
      hooked = true;
    });
    const command = text.trimStart().startsWith('/');
    let t0 = Date.now();
    for (;;) {
      if (hooked) {
        onStart?.();
        return;
      }
      const waited = Date.now() - t0;
      // A slash command gets a short look: most never send the hook, so waiting the full time is pointless.
      if (
        waited >= host.timing.confirmMs ||
        ((command || queuedInClaude) && waited >= host.timing.commandConfirmMs)
      ) {
        if (repeated || command || host.closed()) break;
        const screen = await host.screen.state();
        if (!screen.input.draft || host.gate.check(screen, Date.now(), 'enter')) break;
        if (hooked || !mayRepeat()) break;
        repeated = true;
        host.log.info('pressing Enter again', { session: host.sessionId });
        host.pty().write(ENTER);
        t0 = Date.now();
      }
      await sleep(Math.min(100, host.timing.confirmMs));
    }
    await sleep(0);
    if (hooked) {
      onStart?.();
      return;
    }
    const screen = await host.screen.state();
    if (host.closed()) throw new GateError('not-confirmed', 'Claude exited before it took the message.');
    if (screen.input.found && screen.input.draft.trim() === '') {
      host.log.info('prompt confirmed from screen', { session: host.sessionId, command });
      onStart?.();
      return;
    }
    if (command && screen.dialog !== null && !screen.input.draft.trim()) {
      onStart?.();
      return;
    }
    if (screen.input.found)
      throw new GateError(
        'not-confirmed',
        'Your text is still in Claude’s input box. Check the conversation before sending again.',
      );
    throw new GateError(
      'not-confirmed',
      'Could not tell whether Claude received this. Check the conversation before sending it again.',
    );
  }

  /**
   * Wait for the side answer, put it in the chat and close the panel. The panel covers the input box, so it
   * is closed on every way out, also when it could not be read: left open it would block every later message.
   */
  async #showSideAnswer(
    command: string,
    generation: number,
    keyboardAt: number,
    onStart: (() => void) | undefined,
  ): Promise<void> {
    const host = this.#host;
    const gate = host.gate;
    const alive = () => !host.closed() && !gate.exited && generation === host.generation();
    // Leave the terminal to anyone who has typed since the send, and to anything that asks the user.
    const mayType = () =>
      alive() &&
      gate.lastKeyboardAt === keyboardAt &&
      !gate.permissions.size &&
      !gate.elicitations.size &&
      !gate.dialogTools.size;
    const close = () => {
      // Never without a panel on screen: Esc would stop Claude's turn.
      if (mayType() && sidePanelOpen(host.screen.rows())) host.pty().write('\x1b');
    };
    let opened = false;
    const started = Date.now();
    while (alive()) {
      await host.screen.flushed();
      const panel = readSideQuestion(host.screen.rows(), command);
      if (panel && !opened) {
        opened = true;
        onStart?.();
      }
      if (panel?.answer) {
        const long = panel.scrolls ? await this.#scrollSideAnswer(command, panel.answer, mayType) : null;
        const text = (long?.lines ?? panel.answer).join('\n').trim();
        host.sink.item('append', {
          kind: 'system',
          id: randomUUID(),
          at: now(),
          level: 'info',
          code: 'claude-side-answer',
          text: long && !long.complete ? `${text}\n\n${SIDE_INCOMPLETE}` : text,
        });
        close();
        return;
      }
      if (opened && !panel && analyzeScreen(host.screen.rows()).input.found) return;
      if (Date.now() - started >= (opened ? SIDE_ANSWER_MS : host.timing.confirmMs)) break;
      await sleep(100);
    }
    await host.screen.flushed();
    close();
    throw new GateError(
      'not-confirmed',
      opened
        ? 'Claude did not answer the side question in time.'
        : 'Could not verify that Claude opened the side question.',
    );
  }

  /** The panel shows one page of a long answer: scroll to its end, a few rows per key press. */
  async #scrollSideAnswer(command: string, first: string[], mayType: () => boolean): Promise<PagedAnswer> {
    const { screen, pty } = this.#host;
    const end = Date.now() + SIDE_SCROLL_MS;
    const answer = new PagedAnswer(first);
    let page = first.join('\n');
    while (mayType() && Date.now() < end) {
      pty().write(ARROW_DOWN);
      let next = first;
      // The same page after a moment: the end, or rows that repeat.
      for (let i = 0; i < 10; i += 1) {
        await sleep(30);
        await screen.flushed();
        const shown = readSideQuestion(screen.rows(), command)?.answer;
        // Closed or covered by something else meanwhile.
        if (!shown) return answer;
        next = shown;
        if (next.join('\n') !== page) break;
      }
      page = next.join('\n');
      if (!answer.add(next)) break;
    }
    return answer;
  }

  /**
   * The gate's verdict before a write, waiting where waiting is safe (nothing is written meanwhile):
   * - Claude still starting, or a dialog on screen with no hook behind it (trust, the startup
   *   promos, pickers): the message is queued, the session shows `waiting` and the view a card,
   *   and it goes in by itself once the user has answered and the input box is free.
   * - An input box not drawn yet, or a key pressed in Claude's terminal a moment ago: brief.
   * A draft, an approval or a question from a hook still refuses at once (rules 1, 4).
   */
  async #waitForInput(text: string, prompt: Held): Promise<GateBlock | null> {
    const host = this.#host;
    const q = { text, dropped: false, startupOrDialog: true };
    const t0 = Date.now();
    let transientSince = 0;
    try {
      for (;;) {
        if (host.closed()) return 'exited';
        const screen = await host.screen.state();
        const abandoned = this.#abandoned;
        if (abandoned) {
          if (
            host.gate.exited ||
            abandoned.generation !== host.generation() ||
            abandoned.revision !== host.gate.keyboardRevision ||
            pasteShown(screen.input.draft, abandoned.lead)
          ) {
            this.#abandoned = undefined;
          } else {
            if (q.dropped || prompt.dropped) throw notSent();
            if (Date.now() - t0 >= host.timing.screenWaitMs)
              throw new RpcFailure(
                'conflict',
                'A cancelled image may still appear in Claude. Check the terminal before sending again.',
                { gate: 'draft' },
              );
            await sleep(50);
            continue;
          }
        }
        const block = host.gate.check(screen, Date.now());
        if (!block || block === 'exited') return block;
        if (q.dropped)
          throw Object.assign(new RpcFailure('conflict', 'The queued message was cancelled'), {
            cancelled: true,
          });
        if (prompt.dropped) throw notSent();
        const held = block === 'not-ready' || block === 'screen-dialog';
        const transient = block === 'screen-unknown' || block === 'typing';
        if (!held && !transient) return block;
        if (transient) {
          transientSince ||= Date.now();
          if (Date.now() - transientSince >= host.timing.screenWaitMs) return block;
        } else transientSince = 0;
        if (held && Date.now() - t0 >= host.timing.queueMs) return block;
        // Normal startup takes a moment: only a dialog, or a slow start, makes it a visible queue.
        if (!this.#queued && (screen.dialog !== null || Date.now() - t0 > 3000)) {
          this.#queued = q;
          host.queuedChanged();
        }
        if (this.#queued === q) {
          // The dialog card sits above the chat's composer (and above the TUI): point there.
          const line = screen.dialog
            ? 'Waiting for your answer'
            : 'Claude is starting: your message is queued';
          if (host.state() === 'starting') host.setState('waiting', line);
        }
        await sleep(150);
      }
    } finally {
      if (this.#queued === q) {
        this.#queued = null;
        host.queuedChanged();
      }
    }
  }
}

/** Stop came before this prompt reached Claude: the registry marks it "Not sent" (W2's contract). */
function notSent(): Error {
  return Object.assign(new RpcFailure('conflict', 'Not sent: you stopped the turn first'), {
    cancelled: true,
  });
}
