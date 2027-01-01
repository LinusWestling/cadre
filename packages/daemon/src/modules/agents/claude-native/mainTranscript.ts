import { randomUUID } from 'node:crypto';
import type { ChatItem } from '@aieditor/shared';
import type { Logger } from '../../../core/log.ts';
import type { BackendSink } from '../backend.ts';
import { modelAlias, TranscriptTail } from './transcript.ts';

export interface MainTranscriptOpts {
  sink: BackendSink;
  log: Logger;
  /** A resume whose older replies are already in the saved chat. */
  skipOlder: boolean;
  /** The model id behind a reply written since this launch. */
  noteModel: (id: string) => void;
  /** `broken` changed: the view switches between chat and terminal. */
  brokenChanged: () => void;
}

/**
 * The main thread's replies from Claude's transcript, reconciled with Stop's `last_assistant_message`
 * (shown first when the file lags behind), and whether the transcript can be followed at all.
 */
export class MainTranscript {
  readonly #tail: TranscriptTail;
  readonly #o: MainTranscriptOpts;
  readonly #launchedAt = Date.now() - 1000;
  /**
   * Turns in a row whose reply never reached us through the transcript, even after the turn
   * (Claude often writes the line just after Stop, so Stop's text comes first; that is normal).
   */
  #missedTurns = 0;
  #broken = false;
  #agentTextThisTurn = false;
  #turnAt = 0;
  #replied = false;
  /** Replies shown from Stop's last_assistant_message, by text → item id, until the transcript has them. */
  readonly #fallbackTexts = new Map<string, string>();
  /** Replies shown from Stop that the transcript has not confirmed yet (this turn). */
  #unmatchedFallbacks = 0;

  constructor(o: MainTranscriptOpts) {
    this.#o = o;
    const sink = o.sink;
    this.#tail = new TranscriptTail((e) => {
      // Something was read: the tail is alive (recovers a view that fell back to the terminal).
      if (this.#broken) this.#check(false);
      if (o.skipOlder && Date.parse(e.at) < this.#launchedAt) return;
      // Only replies written since this launch (a resume re-reads older ones).
      if (e.model && Date.parse(e.at) >= this.#launchedAt) o.noteModel(e.model);
      if (e.kind === 'agent') {
        // By its time: the last turn's reply can be written after this turn began.
        if (Date.parse(e.at) >= this.#turnAt) this.#replied = true;
        if (e.shortened) {
          sink.item('append', e.model ? { ...e, model: modelAlias(e.model) } : e);
          return;
        }
        this.#agentTextThisTurn = true;
        // Already shown from Stop's last_assistant_message (the transcript lagged behind the hook).
        const shown = this.#fallbackTexts.get(e.text.trim());
        if (shown) {
          this.#fallbackTexts.delete(e.text.trim());
          this.#unmatchedFallbacks = Math.max(0, this.#unmatchedFallbacks - 1);
          this.#missedTurns = 0;
          this.#check();
          // Same reply, now with the model that wrote it (the turn header names it).
          if (e.model) sink.item('replace', { ...e, id: shown, model: modelAlias(e.model) });
          return;
        }
        sink.item('append', e.model ? { ...e, model: modelAlias(e.model) } : e);
        return;
      }
      const { model: _m, ...item } = e;
      sink.item('append', item);
    });
  }

  get path(): string | null {
    return this.#tail.path;
  }

  /** The chat view cannot be built from the transcript: the view shows the TUI. */
  get broken(): boolean {
    return this.#broken;
  }

  /** A reply written since the last UserPromptSubmit was read. */
  get replied(): boolean {
    return this.#replied;
  }

  follow(file: string): void {
    this.#tail.follow(file);
  }

  poll(): Promise<void> {
    return this.#tail.poll();
  }

  stop(): void {
    this.#tail.stop();
  }

  /** UserPromptSubmit: a new turn. */
  turnStarted(): void {
    // The last turn's reply never showed up in the transcript, even late.
    if (this.#unmatchedFallbacks > 0) this.#missedTurns += 1;
    this.#unmatchedFallbacks = 0;
    this.#agentTextThisTurn = false;
    this.#turnAt = Date.now();
    this.#replied = false;
    // Not cleared: a queued prompt is submitted right after Stop, before the transcript has caught up
    // with the reply Stop showed; clearing here made that late line a second copy after the prompt.
    this.#check(false);
  }

  /** Stop (after a poll): `last` stands in when the transcript had no reply this turn. */
  turnEnded(last: string | undefined, model: string | undefined): void {
    // Fallback when the transcript can't be read (format changed, file missing).
    if (!this.#agentTextThisTurn && last?.trim()) {
      const item: ChatItem = {
        kind: 'agent',
        id: randomUUID(),
        at: new Date().toISOString(),
        text: last,
        ...(model ? { model } : {}),
      };
      this.#fallbackTexts.set(last.trim(), item.id);
      this.#unmatchedFallbacks += 1;
      if (this.#fallbackTexts.size > 20)
        this.#fallbackTexts.delete(this.#fallbackTexts.keys().next().value as string);
      this.#o.sink.item('append', item);
    } else if (this.#agentTextThisTurn) this.#missedTurns = 0;
    this.#check();
  }

  #check(turnEnded = true): void {
    // No path yet is "not known yet" until a turn has ended: a new session starts as a chat.
    // Likewise an unreadable file: Claude creates it only with the first prompt, so a session left
    // idle for over 10 s has a followed path that does not exist yet. That is not a failure until a
    // turn has ended (and it recovers on its own, see the entry callback).
    const broken = (turnEnded && (!this.#tail.path || this.#tail.failing)) || this.#missedTurns >= 2;
    if (broken === this.#broken) return;
    this.#broken = broken;
    if (broken) this.#o.log.warn('native: transcript not readable, chat view falls back to the terminal');
    this.#o.brokenChanged();
  }
}
