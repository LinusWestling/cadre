import type { NativeAttention } from '@aieditor/shared';
import { analyzeScreen, type GateState, parseDialog } from './gate.ts';
import type { HeadlessScreen } from './screen.ts';

export interface AttentionSource {
  screen: HeadlessScreen;
  gate: GateState;
  /** Everything but the dialog, read once the screen has caught up. */
  facts(): Omit<NativeAttention, 'dialog'>;
  closed(): boolean;
  /** `native.attention`: only on a change. */
  emit?: (a: NativeAttention) => void;
}

/** A terminal dialog to answer, a queued message, or a transcript that cannot be followed (`native.attention`). */
export class AttentionFeed {
  readonly #src: AttentionSource;
  #key = 'null';
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(src: AttentionSource) {
    this.#src = src;
  }

  async read(): Promise<NativeAttention> {
    const { screen, gate } = this.#src;
    await screen.flushed();
    const rows = screen.rows();
    // Approvals and questions that come through hooks have their own cards (rail): not repeated here.
    const hooked = gate.permissions.size + gate.elicitations.size + gate.dialogTools.size > 0;
    const st = analyzeScreen(rows);
    // A timed-out card can only be answered in Claude. Its multi-page choices aren't safe to replay.
    const dialog = gate.terminalDialogs.size
      ? { title: null, options: [] }
      : st.dialog && !hooked
        ? (parseDialog(rows) ?? { title: null, options: [] })
        : null;
    const f = this.#src.facts();
    return {
      sessionId: f.sessionId,
      terminalId: f.terminalId,
      dialog,
      queued: f.queued,
      transcript: f.transcript,
    };
  }

  /** The screen changed: re-read shortly. */
  schedule(): void {
    if (this.#timer || this.#src.closed()) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.emit();
    }, 150);
  }

  emit(): void {
    if (!this.#src.emit || this.#src.closed()) return;
    void this.read().then((a) => {
      const key = JSON.stringify([a.dialog, a.queued, a.transcript]);
      if (key === this.#key || this.#src.closed()) return;
      this.#key = key;
      this.#src.emit?.(a);
    });
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
