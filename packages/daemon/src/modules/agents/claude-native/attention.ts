import { randomUUID } from 'node:crypto';
import {
  folderTrustChoices,
  type NativeAttention,
  type NativeDialog,
  type ParsedParams,
} from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import { analyzeScreen, dialogRows, type GateState, PASTE_END, PASTE_START, parseDialog } from './gate.ts';
import type { HeadlessScreen } from './screen.ts';

const KEYS = {
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  tab: '\t',
  space: ' ',
  backspace: '\x7f',
  enter: '\r',
  escape: '\x1b',
};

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
  #reply: { id: string; snapshot: string } | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(src: AttentionSource) {
    this.#src = src;
  }

  async read(): Promise<NativeAttention> {
    await this.#src.screen.flushed();
    return { ...this.#src.facts(), dialog: this.#dialog() };
  }

  #dialog(): NativeDialog | null {
    const { screen, gate } = this.#src;
    const rows = screen.rows();
    const st = analyzeScreen(rows);
    // A timed-out question or an MCP elicitation can have multiple pages. Show one
    // step at a time and never guess a sequence of answers from the original card.
    const manual = gate.needsTerminal || gate.elicitations.size > 0;
    const hooked = gate.permissions.size > 0 || gate.dialogTools.size > 0;
    if (this.#src.closed() || gate.exited || (!manual && (!st.dialog || hooked))) {
      this.#reply = null;
      return null;
    }
    const visible = dialogRows(rows);
    const context = visible
      .map((r) => r.text)
      .join('\n')
      .trimEnd()
      .slice(-8000);
    const parsed = manual ? null : parseDialog(visible);
    const dialog = parsed ?? { title: null, options: [] };
    // A live permission must use its own card. Never send input to the chat box,
    // even if a hook is late or the conversation contains dialog-like text.
    if (gate.injecting) this.schedule(); // Recheck when prompt delivery releases the keyboard.
    if (!context || st.input.found || gate.injecting || gate.permissions.size) {
      this.#reply = null;
      return dialog;
    }
    const snapshot = JSON.stringify([manual, dialog, visible.map((r) => [r.text, r.inverse, r.bg])]);
    if (this.#reply?.snapshot !== snapshot) this.#reply = { id: randomUUID(), snapshot };
    return { ...dialog, reply: { id: this.#reply.id, context } };
  }

  invalidate(): void {
    this.#reply = null;
    this.schedule();
  }

  /** Called after flushing xterm. Check, consume and write in the same synchronous turn. */
  consume(id: string, action: ParsedParams<'native.answer'>['action']) {
    const d = this.#dialog();
    if (d?.reply?.id !== id) {
      this.schedule();
      throw new RpcFailure('conflict', 'Claude’s question changed. Check the latest prompt.');
    }
    let data: string;
    if ('option' in action) {
      const from = d.options.find((o) => o.selected)?.n;
      if (!from || !d.options.some((o) => o.n === action.option))
        throw new RpcFailure('bad_request', 'This option is unavailable');
      const delta = action.option - from;
      data = (delta > 0 ? KEYS.down : KEYS.up).repeat(Math.abs(delta)) + KEYS.enter;
    } else if ('text' in action) {
      // A single letter or digit can be a shortcut. Paste longer text without Enter.
      data = /^[a-z0-9]$/i.test(action.text) ? action.text : PASTE_START + action.text + PASTE_END;
    } else data = KEYS[action.key];
    this.invalidate();
    const declined = 'option' in action && folderTrustChoices(d)?.exit === action.option;
    return { data, declined };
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
